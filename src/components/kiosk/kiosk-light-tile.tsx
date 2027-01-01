"use client";

/* The Sunroom lamp keys: each light is one key that is its own dimmer, and its colour lights the tray.
   What a touch means, what is shown while waiting and the colours are src/lib/kiosk-lamp.ts; the look is
   kiosk/sunroom/board.css (`.sr-lamp`). Other themes keep LightTile in kiosk-hub.tsx. */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { HOLD_MS, dropHold, gestureBusy, lampColour, lampDelays, lampGesture, lampQueue, liveHolds, pressTimer, shownLight, type Gesture, type GestureEvent, type Holds } from "@/lib/kiosk-lamp";
import { lampLight } from "@/lib/sunroom-light";
import type { HaActionRequest, HaLight } from "@/lib/types/ha";

export const WRITE_AFTER_MS = 280;
/** HA reports a fade late and the poll can be a minute away at night, so ask again while a hold stands. */
const REREAD_MS = [2000, 5500, 8500];

interface LampHa {
  runAction: (req: HaActionRequest) => Promise<boolean>;
  revalidate: () => void;
}

/** What the keys show: the feed, overlaid with what was just asked for. */
export interface Paint {
  day: string;
  night: string;
}

export function useLampHolds(ha: LampHa, lights: HaLight[]) {
  const [holds, setHolds] = useState<Holds>({});
  const [tick, setTick] = useState(0);
  const seq = useRef(0);
  const sent = useRef<Holds>({});
  const held = useRef(new Set<string>());
  /** The lamp last touched on this screen: what "Adjust" opens. */
  const touched = useRef<string | null>(null);
  // The 280 ms timer outlives renders: it must call the runAction of the moment.
  const haRef = useRef(ha);
  haRef.current = ha;
  const [queue] = useState(lampQueue);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    const live = liveHolds(holds, lights, held.current, Date.now());
    if (live !== holds) {
      // A released hold is not something a cancelled slide may bring back.
      for (const id of Object.keys(holds)) if (!live[id]) delete sent.current[id];
      return setHolds(live);
    }
    const ends = Object.entries(holds).filter(([id]) => !held.current.has(id)).map(([, h]) => h.at + HOLD_MS);
    if (!ends.length) return;
    const timer = setTimeout(() => setTick((n) => n + 1), Math.max(0, Math.min(...ends) - Date.now()));
    return () => clearTimeout(timer);
  }, [holds, lights, tick]);

  const ask = useCallback((id: string, on: boolean, pct?: number) => {
    const hold = { seq: ++seq.current, on, pct, at: Date.now() };
    touched.current = id;
    setHolds((all) => ({ ...all, [id]: hold }));
    return hold;
  }, []);

  const send = useCallback(
    (req: HaActionRequest & { on: boolean }) => {
      const id = req.entityId;
      const hold = ask(id, req.on, req.brightnessPct);
      sent.current[id] = hold;
      queue(id, () =>
        haRef.current.runAction(req).then((ok) => {
          if (ok) return;
          if (sent.current[id] === hold) delete sent.current[id];
          setHolds((all) => dropHold(all, id, hold.seq));
        }),
      );
      for (const ms of REREAD_MS)
        setTimeout(() => {
          if (mounted.current) haRef.current.revalidate();
        }, ms);
    },
    [ask, queue],
  );

  /** A cancelled slide: back to the last thing actually sent, if it still stands, else the feed. */
  const revert = useCallback((id: string) => {
    setHolds((all) => {
      const { [id]: _gone, ...rest } = all;
      const last = sent.current[id];
      return last && Date.now() - last.at < HOLD_MS ? { ...rest, [id]: last } : rest;
    });
  }, []);

  const setHeld = useCallback((id: string, is: boolean) => {
    if (is) touched.current = id;
    if (held.current.has(id) === is) return;
    if (is) held.current.add(id);
    else held.current.delete(id);
    setTick((n) => n + 1);
  }, []);

  // An off lamp reports no colour and no level: keep the last ones, so its light fades out as itself.
  const last = useRef(new Map<string, { paint?: Paint; pct?: number }>());
  for (const light of lights) {
    const seen = last.current.get(light.entityId) ?? {};
    const hs = light.on ? lampColour(light) : null;
    if (hs) seen.paint = { day: lampLight(hs[0], hs[1], false), night: lampLight(hs[0], hs[1], true) };
    if (light.on && light.brightnessPct !== null) seen.pct = light.brightnessPct;
    last.current.set(light.entityId, seen);
  }

  // Stable while nothing changed, so memo(LightsSection) still holds.
  return useMemo(
    () => ({ shown: lights.map((l) => shownLight(l, holds[l.entityId])), seen: last.current, touched, ask, send, revert, setHeld }),
    [lights, holds, ask, send, revert, setHeld],
  );
}

export type Lamps = ReturnType<typeof useLampHolds>;

export const UNKNOWN_PAINT: Paint = { day: "var(--sr-sunlit)", night: "var(--sr-sunlit)" };
export const paintVars = (p: Paint) => ({ "--lamp-day": p.day, "--lamp-night": p.night });

/** "Try again." never gives way; a long name takes the ellipsis. `quiet`: the open sheet is the one announcing it. */
export function LampFailed({ name, quiet, className }: { name: string; quiet?: boolean; className: string }) {
  // Fixed when the line appears: a role added later would announce the same failure again.
  const [silent] = useState(quiet);
  return (
    <p role={silent ? undefined : "alert"} title={`Couldn't change ${name}. Try again.`} className={`${className} text-bad`} data-sr-tone="bad">
      <span className="flex min-w-0">
        <span className="shrink-0">Couldn't change&nbsp;</span>
        <span className="truncate">{name}</span>.
      </span>
      <span className="shrink-0 whitespace-nowrap">&nbsp;Try again.</span>
    </p>
  );
}

interface GridProps {
  lamps: Lamps;
  columns: string;
  errors: Record<string, string>;
  onOpen: (id: string) => void;
  /** The lamp whose sheet is open. While one is, failures are announced there, not here. */
  openId?: string;
}

export function KioskLampGrid({ lamps, columns, errors, onOpen, openId }: GridProps) {
  const { shown, seen } = lamps;
  const grid = useRef<HTMLDivElement>(null);
  const [centres, setCentres] = useState<number[]>([]);
  const [dragging, setDragging] = useState<string | null>(null);

  const ids = shown.map((l) => l.entityId).join();
  useLayoutEffect(() => {
    const el = grid.current;
    if (!el) return;
    const measure = () => setCentres(Array.from(el.children, (k) => (k as HTMLElement).offsetLeft + (k as HTMLElement).offsetWidth / 2));
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [ids]);

  // M4: set during render, so the delay and the opacity it delays land in the same style change.
  const litKey = shown.filter((l) => l.available && l.on).map((l) => l.entityId).join();
  const [dark, setDark] = useState<{ key: string; delays: Record<string, number> }>({ key: litKey, delays: {} });
  if (dark.key !== litKey) {
    const boxes = shown.map((l, i) => ({ id: l.entityId, on: l.available && l.on, x: centres[i] ?? i }));
    setDark({ key: litKey, delays: lampDelays(new Set(dark.key.split(",")), boxes) });
  }

  const failed = shown.find((l) => errors[l.entityId]);
  const height = shown.length > 3 ? 68 : 88;
  // 88 px: the text sits at the top so the level ends where the grip starts. 68 px has no room for both.

  return (
    <>
      {shown.map((l, i) => {
        const lit = l.available && l.on;
        return (
          <span
            key={l.entityId}
            aria-hidden
            className="sr-lamp-glow"
            data-on={lit}
            data-held={dragging === l.entityId || undefined}
            style={
              {
                ...paintVars(seen.get(l.entityId)?.paint ?? UNKNOWN_PAINT),
                "--x": `${centres[i] ?? 0}px`,
                "--delay": `${dark.delays[l.entityId] ?? 0}ms`,
                opacity: lit && centres.length ? `calc(var(--sr-lamp-cap) * ${(0.35 + 0.65 * ((l.brightnessPct ?? 100) / 100)).toFixed(4)})` : 0,
              } as CSSProperties
            }
          />
        );
      })}
      <div ref={grid} className={`grid gap-2 ${columns}`}>
        {shown.map((l) => (
          <LampKey
            key={l.entityId}
            light={l}
            height={height}
            paint={seen.get(l.entityId)?.paint ?? UNKNOWN_PAINT}
            lastPct={seen.get(l.entityId)?.pct}
            lamps={lamps}
            onDrag={setDragging}
            onOpen={onOpen}
          />
        ))}
      </div>
      {/* Over the heading row (board.css), so nothing moves. */}
      {failed && <LampFailed key={failed.entityId} name={failed.name} quiet={openId !== undefined} className="sr-lamp-error" />}
    </>
  );
}

interface LampKeyProps {
  light: HaLight;
  height: number;
  paint: Paint;
  lastPct?: number;
  lamps: Lamps;
  onDrag: (id: string | null) => void;
  onOpen: (id: string) => void;
}

function LampKey({ light, height, paint, lastPct, lamps, onDrag, onOpen }: LampKeyProps) {
  const id = light.entityId;
  const gesture = useRef<Gesture | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** What the key showed when a finger landed: a feed update never moves a held key, and a tap answers what was seen. */
  const [touched, setTouched] = useState<HaLight | null>(null);
  const touchedOn = useRef<boolean | null>(null);
  const [drag, setDrag] = useState<{ rest: number | null } | null>(null);
  const card = useRef(0); // stays put while the card fades out
  /** Disarms the hold; its own timer, `timer` is the write's. */
  const press = useRef<() => void>(undefined);

  const view = touched ?? light;
  const { on, available, name } = view;
  const dimmable = !!view.dimmable;
  const pct = on && dimmable ? view.brightnessPct : null;
  const fill = !available || !on ? 0 : dimmable ? (view.brightnessPct ?? lastPct ?? 100) : 100;

  const feed = (e: GestureEvent, at?: { x: number; width: number }) => {
    const [next, effects] = lampGesture(gesture.current, e);
    gesture.current = next;
    if (next.phase !== "down" || !next.still) press.current?.();
    for (const effect of effects) {
      if (effect.type === "open") {
        // Another overlay that arrived during the hold cancels it.
        if (!document.querySelector('[data-sr-overlay]')) onOpen(id);
      } else if (effect.type === "ask") {
        setTouched(null);
        lamps.ask(id, true, effect.pct);
      } else if (effect.type === "write") {
        lamps.send({ entityId: id, action: "set_light", on: true, brightnessPct: effect.pct });
      } else if (effect.type === "arm") {
        clearTimeout(timer.current);
        timer.current = setTimeout(() => feedRef.current({ type: "rest" }), WRITE_AFTER_MS);
      } else if (effect.type === "disarm") {
        clearTimeout(timer.current);
      } else if (effect.type === "toggle") {
        lamps.send({ entityId: id, action: "toggle", on: !(touchedOn.current ?? light.on) });
        touchedOn.current = null;
      } else if (effect.type === "revert") {
        lamps.revert(id);
      }
    }
    const held = next.phase === "down" || next.phase === "dim";
    if (!held) setTouched(null);
    lamps.setHeld(id, held);
    // An off lamp slid left is "dim" with no level: nothing shows.
    const dim = next.phase === "dim" && next.level !== null;
    if (dim && at) {
      card.current = Math.max(0, Math.min(at.width - 92, at.x - 46));
      setDrag({ rest: next.rest });
    } else if (!dim) setDrag(null);
    if (e.type !== "rest") onDrag(dim ? id : null);
  };
  const feedRef = useRef(feed);
  feedRef.current = feed;

  // The key going away, or the lamp dropping out, sends nothing and gives the real value back.
  // A disabled button may get no pointerup, which would leave the gesture stuck.
  const stop = useCallback(() => {
    if (gestureBusy(gesture.current)) feedRef.current({ type: "cancel" });
  }, []);
  useEffect(() => stop, [stop]);
  useEffect(() => {
    if (!light.available) stop();
  }, [light.available, stop]);

  const pointer = (type: "move" | "up" | "cancel") => (e: PointerEvent<HTMLButtonElement>) => {
    if (type !== "move") return feed({ type, id: e.pointerId });
    // A second finger moves nothing, the card included.
    if (!gesture.current || gesture.current.phase === "idle" || e.pointerId !== gesture.current.id) return;
    const box = e.currentTarget.getBoundingClientRect();
    feed({ type, id: e.pointerId, x: e.clientX, y: e.clientY }, { x: e.clientX - box.left, width: box.width });
  };

  return (
    <div
      className="sr-lamp"
      data-on={on && available}
      data-small={height < 88 ? "" : undefined}
      data-drag={drag ? "" : undefined}
      data-unavailable={available ? undefined : ""}
      style={{ ...paintVars(paint), "--p": fill, height } as CSSProperties}
      onContextMenu={(e) => e.preventDefault()}
    >
      {available && (
        <span className="sr-lamp-face" aria-hidden>
          <span className="sr-lamp-fill" />
          {dimmable && on && (
            <span className="sr-lamp-gripline">
              <span className="sr-lamp-grip" />
            </span>
          )}
          {dimmable &&
            [25, 50, 75].map((r) => <span key={r} className="sr-lamp-tick" data-hit={drag?.rest === r || undefined} style={{ left: `${r}%` }} />)}
        </span>
      )}
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-label={`Toggle ${name}`}
        title={name}
        data-lamp-key={id}
        aria-disabled={!available || undefined}
        onPointerDown={(e) => {
          if (e.button !== 0 || (gesture.current && gesture.current.phase !== "idle")) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          setTouched(light);
          touchedOn.current = light.on;
          const level = light.on ? (light.brightnessPct ?? lastPct ?? 100) : 0;
          feed({ type: "down", id: e.pointerId, x: e.clientX, y: e.clientY, width: e.currentTarget.offsetWidth, level, dimmable: !!light.dimmable, available: light.available });
          press.current = pressTimer(() => feedRef.current({ type: "hold" }));
        }}
        onPointerMove={pointer("move")}
        onPointerUp={pointer("up")}
        onPointerCancel={pointer("cancel")}
        onLostPointerCapture={pointer("cancel")}
        onClick={(e) => {
          if (e.detail === 0) touchedOn.current = null;
          feed({ type: "click", keyboard: e.detail === 0, available: light.available });
        }}
      />
      {/* Keyboard and VoiceOver: it takes no pointer, and its focus ring draws on the whole key. */}
      {dimmable && available && (
        <input
          type="range"
          min={1}
          max={100}
          step={1}
          value={on ? (view.brightnessPct ?? lastPct ?? 100) : 1}
          aria-label={`Brightness, ${name}`}
          aria-valuetext={!on ? "Off" : pct === null ? "On" : `${pct} percent`}
          onChange={(e) => feed({ type: "key", pct: Number(e.target.value) })}
        />
      )}
      <span className="sr-lamp-text" aria-hidden>
        <span className="truncate text-lg font-bold leading-tight text-ink" data-light-name="">{name}</span>
        <span className={`sr-lamp-level whitespace-nowrap ${on && available ? "text-ink" : "text-ink-dim"}`} data-light-sub="">
          {!available ? "Unavailable" : pct !== null ? <span className="font-mono" data-sr-num="">{pct}%</span> : on ? "On" : "Off"}
        </span>
      </span>
      {dimmable && (
        <span className="sr-lamp-card font-mono text-ink" data-sr-num="" aria-hidden data-show={drag ? "" : undefined} style={{ left: card.current }}>
          {pct ?? 0}%
        </span>
      )}
    </div>
  );
}
