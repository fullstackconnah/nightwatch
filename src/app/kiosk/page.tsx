"use client";

import dynamic from "next/dynamic";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { KioskSurface } from "@/components/kiosk/kiosk-surface";
import { AT_REST, KioskWildHost } from "@/components/kiosk/wild/host";
import { KioskNightOverlay, useKioskPeriod } from "@/components/kiosk/kiosk-display";
import { KioskListSheet } from "@/components/kiosk/kiosk-list";
import { KioskPinPad } from "@/components/kiosk/kiosk-pin-pad";
import { KioskDoorbellModal, useDoorbellWatch } from "@/components/kiosk/kiosk-doorbell";
import { doorLinkDecision, hasDoorParam, withoutDoorParam } from "@/lib/kiosk-door-link";
import { lockKiosk, refreshKioskElevation } from "@/lib/kiosk-client";
import { useNow } from "@/lib/use-now";
import { useKioskAutoUpdate } from "@/lib/use-kiosk-auto-update";

// The ?perf=1 smoothness check; a normal visit never loads it.
const KioskPerfReadout = dynamic(
  () => import("@/components/kiosk/kiosk-perf-readout").then((m) => m.KioskPerfReadout),
  { ssr: false },
);

// Interactions slide the elevation window, but there's no need to hit the
// network on every single tap inside a fast run of clicks — this floor keeps
// /api/auth/kiosk/refresh calls sane while still feeling instant to a person
// touching the screen.
const SLIDE_MIN_INTERVAL_MS = 15_000;

// Tapping the night overlay wakes the full layout so the tablet stays usable
// after dark, then lets it settle back into the calm clock-only state once
// nobody's touched it for a minute.
const NIGHT_WAKE_MS = 60_000;

// The layout choice is DEVICE-local (localStorage), not server config.
// Glance — the distance-first, wall-mounted-tablet layout — is the default
// for a fresh device: that's the primary use case this app is built for.
// Standard is a deliberate opt-out for a bench/desk device viewed up close,
// and once someone picks it explicitly it keeps winning (see the resolving
// effect below). `?layout=` overrides for testing/demos, same contract as
// ?period=.
//
// redesign-06 §5 repurposes what these two values MEAN without touching the
// key or the override contract: KioskSurface now merges Glance and Standard
// into one surface that changes shape, so "glance" selects that merged,
// auto-returning behaviour (mode animates glance⇄full on interaction/idle)
// while "standard" pins the surface to full and disables auto-return — see
// kiosk-appearance.tsx's relabelled copy ("Auto" / "Always full") for how
// this reads to whoever's picking it.
type KioskLayout = "standard" | "glance";
const LAYOUT_STORAGE_KEY = "kiosk-layout";

function isKioskLayout(v: string | null): v is KioskLayout {
  return v === "standard" || v === "glance";
}

// useKioskPeriod reads useSearchParams (the ?period= test override), which
// Next requires behind a Suspense boundary for the static prerender of this
// page — hence the thin default-export wrapper. The fallback is null on
// purpose: the shell paints on hydration a frame later anyway.
export default function KioskPage() {
  return (
    <Suspense fallback={null}>
      <KioskPageInner />
    </Suspense>
  );
}

function KioskPageInner() {
  useKioskAutoUpdate();
  const [pinOpen, setPinOpen] = useState(false);
  // Captured at the moment whichever Admin button (night overlay, status
  // strip, or glance's floating one) was tapped — the PIN pad grows out of
  // it (container transform, kiosk-motion.ts's containerExpand). A rect
  // held from any earlier moment would go stale on the next relayout, so
  // this rides the same open callback as pinOpen itself rather than being
  // set separately.
  const [pinOrigin, setPinOrigin] = useState<DOMRect | null>(null);
  const openPinPad = useCallback((rect?: DOMRect) => {
    setPinOrigin(rect ?? null);
    setPinOpen(true);
  }, []);
  // The shopping list sheet lives here, like the doorbell modal, so it survives the header re-shaping when the PIN
  // succeeds, and so the PIN pad (rendered after it) paints above it. originRect = the List button it grows from.
  const [listSheet, setListSheet] = useState<{ originRect: DOMRect | null } | null>(null);
  const [expiresAt, setExpiresAt] = useState<number | null>(null);
  const lastSlideRef = useRef(0);
  const period = useKioskPeriod();
  // Seeded "glance" (the default — see the type comment above) for the SSR
  // pass, same value the resolving effect below falls back to when nothing
  // is stored, so there's no visible layout flash on hydration. localStorage
  // doesn't exist during SSR, hence the effect at all — same hydration-safety
  // shape as useKioskPeriod.
  const [layout, setLayout] = useState<KioskLayout>("glance");
  const [perf, setPerf] = useState(false);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    setPerf(params.get("perf") === "1");
    const override = params.get("layout");
    if (isKioskLayout(override)) {
      setLayout(override);
      return;
    }
    const stored = window.localStorage.getItem(LAYOUT_STORAGE_KEY);
    // A deliberate stored choice always wins — only fall through to the
    // "glance" seed above when the device has never chosen.
    if (isKioskLayout(stored)) setLayout(stored);
  }, []);
  const chooseLayout = useCallback((next: KioskLayout) => {
    setLayout(next);
    try {
      window.localStorage.setItem(LAYOUT_STORAGE_KEY, next);
    } catch {
      // Private-mode storage failures just mean the choice doesn't persist.
    }
  }, []);
  const [nightWoken, setNightWoken] = useState(false);
  const nightWakeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Guards a race between the capture-phase slide-on-interaction handler and
  // an explicit Lock tap: both fire from the same pointerdown, and without
  // this a slide response that resolves after the lock response could
  // silently re-elevate the surface a lock button was just pressed to close.
  const lockingRef = useRef(false);
  // Guards slideExpiry's own async gap: a response landing after unmount
  // must not call setState on a dead component. Same pattern as the mount
  // effect below, just on a ref instead of an effect-local variable since
  // slideExpiry is a stable callback that outlives any single render.
  const slideCancelledRef = useRef(false);

  // Recover an elevation that survived a reload (a wall tablet left mid-
  // session shouldn't demand the PIN again inside its own 5-minute window).
  useEffect(() => {
    let cancelled = false;
    refreshKioskElevation().then((s) => {
      // An unreachable server on mount just means "no elevation to recover" —
      // there's nothing to fall back to yet, so this stays a no-op rather
      // than adopting a half-known state.
      if (!cancelled && s.reachable && s.elevated && s.expiresAt) setExpiresAt(s.expiresAt);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const elevated = expiresAt !== null;
  const now = useNow(elevated);
  useEffect(() => {
    if (expiresAt !== null && now >= expiresAt) setExpiresAt(null);
  }, [now, expiresAt]);

  const [view, setView] = useState(AT_REST);
  const isNight = period === "night";
  const showNightOverlay = isNight && !elevated && !nightWoken;
  // Night has no display-band design of its own — the calm overlay below *is*
  // the night treatment. Once it's dismissed (a wake tap) or the surface is
  // elevated, fall back to the day band's compact layout rather than invent a
  // fifth period nobody specified.
  const displayPeriod = isNight ? "day" : period;
  // The list sheet closes when the night overlay covers it, so it does not reappear on wake.
  useEffect(() => { if (showNightOverlay) setListSheet(null); }, [showNightOverlay]);

  const wakeNight = useCallback(() => {
    setNightWoken(true);
    if (nightWakeTimerRef.current) clearTimeout(nightWakeTimerRef.current);
    nightWakeTimerRef.current = setTimeout(() => setNightWoken(false), NIGHT_WAKE_MS);
  }, []);

  // The front door watcher lives HERE, not inside KioskSurface, for one
  // structural reason: at night the surface isn't mounted at all (the overlay
  // below replaces it), and a doorbell that only works between 5am and
  // bedtime is the wrong half of the day. Mounted at this level it also
  // outranks both branches visually, so the picture appears over whichever
  // one is showing. `wakeNight` is passed as the trigger callback so
  // dismissing the modal at 2am leaves a usable surface behind it rather than
  // dropping straight back to the calm clock.
  const doorbell = useDoorbellWatch(wakeNight);

  // `/kiosk?door=1` (the desk widget's link): once per page load, after the
  // camera list has loaded, open the picture as a manual open and wake the
  // night overlay like a tap would, then drop `door` so a reload doesn't repeat.
  const doorLinkDoneRef = useRef(false);
  const doorStatus = doorbell.snapshot?.status;
  // Give up after 15 s so a late recovery never pops the picture over the wall display.
  const [doorDeadlinePassed, setDoorDeadlinePassed] = useState(false);
  useEffect(() => {
    if (!hasDoorParam(window.location.search)) return;
    const t = setTimeout(() => setDoorDeadlinePassed(true), 15_000);
    return () => clearTimeout(t);
  }, []);
  const { hasCamera: doorHasCamera, openManually: openDoorManually } = doorbell;
  useEffect(() => {
    if (doorLinkDoneRef.current) return;
    const { pathname, search, hash } = window.location;
    const decision = doorLinkDecision(search, doorStatus, doorHasCamera, doorDeadlinePassed);
    if (decision === "wait") return;
    doorLinkDoneRef.current = true;
    if (decision === "open") {
      wakeNight();
      openDoorManually();
    }
    if (hasDoorParam(search)) window.history.replaceState(window.history.state, "", withoutDoorParam(pathname, search, hash));
  }, [doorStatus, doorDeadlinePassed, doorHasCamera, openDoorManually, wakeNight]);

  // Leaving night (clock rolls past 5am, or a `?period=` override changes it)
  // drops any pending wake state rather than letting a stale timer flip it
  // back on after the fact.
  useEffect(() => {
    if (!isNight) setNightWoken(false);
  }, [isNight]);

  useEffect(() => {
    return () => {
      if (nightWakeTimerRef.current) clearTimeout(nightWakeTimerRef.current);
    };
  }, []);

  useEffect(() => {
    // Re-armed on every mount, not just cleared on unmount: StrictMode's
    // mount → cleanup → mount cycle would otherwise leave this latched true
    // after the first cleanup and silently discard every slide response for
    // the rest of the dev session.
    slideCancelledRef.current = false;
    return () => {
      slideCancelledRef.current = true;
    };
  }, []);

  const slideExpiry = useCallback(() => {
    const t = Date.now();
    if (t - lastSlideRef.current < SLIDE_MIN_INTERVAL_MS) return;
    lastSlideRef.current = t;
    refreshKioskElevation().then((s) => {
      if (slideCancelledRef.current || lockingRef.current) return;
      if (!s.reachable) {
        // A wifi blip or a restarting container is not the server saying the
        // PIN window expired — leave expiresAt exactly as it is. The wall-
        // clock expiry effect above (`if (expiresAt !== null && now >=
        // expiresAt) setExpiresAt(null)`) already ends the window honestly on
        // time with no server contact required, so nothing here can leave the
        // surface elevated forever; this branch just avoids kicking someone
        // back to the PIN pad over a dropped request. Reset the throttle so
        // the next tap retries immediately instead of sitting out the rest
        // of SLIDE_MIN_INTERVAL_MS.
        lastSlideRef.current = 0;
        return;
      }
      setExpiresAt(s.elevated && s.expiresAt ? s.expiresAt : null);
    });
  }, []);

  const lock = useCallback(async () => {
    lockingRef.current = true;
    try {
      // The person asked to lock, so the UI clears either way.
      if (!(await lockKiosk())) console.warn("kiosk lock request was not accepted by the server");
      setExpiresAt(null);
    } finally {
      lockingRef.current = false;
    }
  }, []);

  return (
    <div
      className="min-h-screen flex flex-col gap-4 px-3 py-3 md:px-5 md:py-4 lg:px-4"
      // Any tap/click anywhere on the elevated surface counts as activity —
      // capture phase so it fires even when the click lands on a button that
      // stops propagation for its own purposes.
      onPointerDownCapture={elevated ? slideExpiry : undefined}
    >
      {/* The surface's single document-level heading — visually hidden since
          a rendered "nightwatch kiosk" title would be visual noise on an
          ambient wall display, but it gives screen-reader users the heading
          outline that every other section caption on this page (promoted to
          h2/h3 elsewhere) hangs off of. */}
      <h1 className="sr-only">nightwatch kiosk</h1>

      {/* The picture clock behind the glass (?face=): renders nothing without one. Here, above the overlay and the
          board, so one canvas lives through 22:00 and 5:00. */}
      <KioskWildHost
        resting={showNightOverlay || view.resting}
        blocked={view.blocked || (showNightOverlay && (pinOpen || doorbell.open))}
        night={isNight}
        bare={showNightOverlay}
      />

      {showNightOverlay ? (
        <KioskNightOverlay onAdminClick={openPinPad} onWake={wakeNight} />
      ) : (
        // KioskSurface owns the glance⇄full merge (redesign-06 §5) — it
        // replaces both the old KioskGlance branch and the old "standard"
        // tree below. `initialMode="full"` only matters on the render where
        // this mounts fresh right after a night wake tap (nightWoken flips
        // true and showNightOverlay above goes false in the same commit);
        // every other mount rests in glance, per the contract.
        <KioskSurface
          period={displayPeriod}
          onView={setView}
          layout={layout}
          onLayoutChange={chooseLayout}
          elevated={elevated}
          expiresAt={expiresAt}
          onAdminClick={openPinPad}
          onLock={lock}
          initialMode={nightWoken ? "full" : "glance"}
          onDoorbellClick={doorbell.openManually}
          onListClick={(rect) => setListSheet({ originRect: rect ?? null })}
        />
      )}

      {perf && !showNightOverlay && <KioskPerfReadout />}

      {/* Last in the tree on purpose: it must sit above the night overlay and
          the PIN pad both, since a ring is the one event that outranks
          whatever the tablet was doing. */}
      {doorbell.open && doorbell.cameraId && (
        <KioskDoorbellModal
          cameraId={doorbell.cameraId}
          trigger={doorbell.trigger}
          onClose={doorbell.close}
          originRect={doorbell.originRect}
        />
      )}

      {listSheet && !showNightOverlay && (
        <KioskListSheet
          originRect={listSheet.originRect}
          expiresAt={expiresAt}
          onNeedPin={openPinPad}
          onClose={() => setListSheet(null)}
        />
      )}

      {pinOpen && (
        <KioskPinPad
          originRect={pinOrigin}
          onClose={() => setPinOpen(false)}
          onElevated={(exp) => {
            lastSlideRef.current = Date.now();
            setExpiresAt(exp);
            setPinOpen(false);
          }}
        />
      )}
    </div>
  );
}
