"use client";

/* THESIS: a bottom-center "now playing" pill for the kiosk wall tablet —
   what's on the Google TV streamer (via Home Assistant), or failing that,
   what the one configured household member is watching on Jellyfin (see
   AppConfig.jellyfin.kioskUser). Hidden entirely when nothing plays: this is
   ambient, ONLY-when-relevant chrome, not a permanent fixture competing with
   the clock/weather/forecast stack for the room's attention.

   Same corner-control idiom as kiosk-glance.tsx's bottom clusters: `fixed`,
   inset baked into the node's own offset (KioskThemeScope's safe-area padding
   only reaches in-flow descendants), and stopPropagation on pointerdown/click
   so a stray tap on the pill can't also promote glance→full underneath it. */

import { Pause, Play } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useKioskNowPlaying } from "@/lib/kiosk-client";
import { useKioskPollInterval } from "@/lib/kiosk-activity";
import { cn } from "@/lib/utils";
import { useKioskTheme } from "@/components/kiosk/kiosk-theme";
import { KIOSK_EASE_OUT, KIOSK_FADE_MS } from "@/lib/kiosk-motion";
import type { NowPlayingActive } from "@/lib/types/nowplaying";

/** `docked`: the Standard board's Today cell footer: in flow at the cell foot, full width, opacity fade only (the rise is for a floating pill). */
export function KioskNowPlaying({ docked = false, onVisibleChange }: { docked?: boolean; onVisibleChange?: (visible: boolean) => void } = {}) {
  // Ambient: what's playing is a glanceable nicety, not something anyone is
  // waiting on. Backed off while idle and overnight — see
  // useKioskPollInterval's note on which polls should NOT do this.
  const pollMs = useKioskPollInterval({ active: 15_000, idle: 60_000, night: 300_000 });
  const { data, error } = useKioskNowPlaying(pollMs);
  // An error hides the pill (keepPreviousData would otherwise show stale playback) until a poll succeeds.
  const active: NowPlayingActive | null = !error && data?.status === "ok" ? data : null;

  // Same mounted/entered exit-fade idiom as kiosk-alerts.tsx's alert button:
  // `active` can flip back to null the instant playback stops, but the pill
  // stays mounted one more fade's worth of time so that reads as a fade-out
  // rather than the pill popping out of existence mid-poll.
  const [mounted, setMounted] = useState(Boolean(active));
  const [entered, setEntered] = useState(false);
  const nodeRef = useRef<HTMLDivElement>(null);
  const sr = useKioskTheme() === "sunroom";

  useEffect(() => {
    if (active) {
      setMounted(true);
      return;
    }
    setEntered(false);
    const t = setTimeout(() => setMounted(false), KIOSK_FADE_MS);
    return () => clearTimeout(t);
  }, [active]);

  // Split from the effect above so it runs AFTER `mounted` itself commits —
  // the node doesn't exist in the DOM (see `if (!mounted) return null` below)
  // on the same effect run that flips `mounted` true. A forced reflow commits
  // the opacity-0/translate-y-2 resting style before `entered` flips, so the
  // fade-in has a real "before" to transition from instead of sometimes
  // skipping straight to the resting state.
  useEffect(() => {
    if (!mounted || !active) return;
    const node = nodeRef.current;
    if (node) void node.getBoundingClientRect();
    setEntered(true);
  }, [mounted, active]);

  // The floating pill owns the bottom row: tell the surface so the corner clusters and the Glance column lift clear of it (it unmounts on Full, so cleanup resets).
  // Docked reports until it unmounts (after its fade), so the Today cell resizes once, not while the pill is still in it.
  const visible = docked ? mounted : Boolean(mounted && active);
  useLayoutEffect(() => {
    onVisibleChange?.(visible);
    return () => onVisibleChange?.(false);
  }, [visible, onVisibleChange]);

  if (!mounted || !active) return null;

  const playing = active.state === "playing";
  // State (Play/Pause) is the primary read here, not source — which title is
  // ACTIVE right now matters more at a glance than which app it's coming
  // from (a Tv-vs-MonitorPlay source glyph), so playback state always wins.
  const Icon = playing ? Play : Pause;

  return (
    <div
      ref={nodeRef}
      // Its own mask slot: it shows in full mode too, so it must not touch the glance gate (kiosk-weather-fx.ts RAIN_ZONE_SLOT).
      data-rain-zone="playing"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      className={cn(
        docked
          ? "mt-auto transition-opacity motion-reduce:transition-none"
          : "fixed left-1/2 z-(--z-toast) -translate-x-1/2 transition-[opacity,transform] motion-reduce:transition-none",
        entered
          ? "translate-y-0 opacity-100"
          : cn("opacity-0 motion-reduce:opacity-100", !docked && "translate-y-2 motion-reduce:translate-y-0"),
      )}
      style={{
        bottom: "calc(1rem + env(safe-area-inset-bottom))",
        // Duration/easing live here (not in the className) so they read from
        // the shared kiosk-motion.ts constants; `transition-property` stays
        // class-based so `motion-reduce:transition-none` (which only ever
        // overrides transition-property) still fully cancels the animation —
        // same split as kiosk-status-strip.tsx's revealStyle/revealClass.
        transitionDuration: `${KIOSK_FADE_MS}ms`,
        transitionTimingFunction: KIOSK_EASE_OUT,
      }}
    >
      <div
        role="group"
        aria-label={`Now playing: ${active.title}`}
        data-sr-np
        data-playing={playing || undefined}
        className={cn(
          docked
            ? "relative flex w-full items-center gap-2.5 overflow-hidden rounded-full bg-panel-2 py-2.5 pl-3.5 pr-4"
            : "panel relative flex max-w-[min(90vw,28rem)] items-center gap-2.5 overflow-hidden rounded-full py-2.5 pl-3.5 pr-4",
          // Paused dims the whole pill a touch — a quieter state than
          // playing, without disappearing outright (it's still relevant,
          // just not moving). Kept on this INNER node rather than the outer
          // fixed wrapper: the outer node's own opacity already carries the
          // mount/unmount fade, and stacking a second independent opacity
          // intent on the same CSS property would just overwrite it.
          !playing && "opacity-75",
        )}
      >
        {sr ? (
          <>
            <span className="sr-pip" aria-hidden />
            <span className="sr-state">{playing ? "Playing" : "Paused"}</span>
          </>
        ) : (
          <Icon size={16} className="shrink-0 text-accent" aria-hidden />
        )}
        <span key={sr ? active.title : undefined} className={cn("min-w-0 truncate text-sm", sr && "sr-np-in")}>
          <span className="text-ink">{active.title}</span>
          {active.subtitle && <span className="text-ink-dim"> — {active.subtitle}</span>}
        </span>

        {active.progress01 != null && (
          // Absolute + inset-x-0 so it spans the pill's own width regardless
          // of content length; clipped to the rounded ends by the parent's
          // `overflow-hidden` rather than rounding the bar itself, so it
          // never shows square corners poking past the pill's curve.
          <div
            className="absolute inset-x-0 bottom-0 h-0.5 origin-left bg-accent transition-transform duration-1000 ease-linear motion-reduce:transition-none"
            data-sr-np-progress
            data-sr-live
            style={{ transform: `scaleX(${Math.max(0, Math.min(1, active.progress01))})` }}
          />
        )}
      </div>
    </div>
  );
}
