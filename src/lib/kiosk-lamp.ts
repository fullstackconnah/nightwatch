/* The Sunroom lamp key: what a finger on it means, what the key shows while it waits for Home Assistant,
   when the tray light goes dark, which colour a lamp is and the order writes leave in. No DOM; events and
   times come in, and the one timer is the queue's stuck-send limit. */

import type { HaLight } from "@/lib/types/ha";

/* ── the gesture ────────────────────────────────────────────────────────── */

const START_PX = 8;
const RESTS = [25, 50, 75];
const REST_WITHIN = 2;
/** How long a finger rests on a key before its sheet opens. */
export const PRESS_MS = 500;
/** Returns the disarm. */
export function pressTimer(fire: () => void): () => void {
  const timer = setTimeout(fire, PRESS_MS);
  return () => clearTimeout(timer);
}

export type GestureEvent =
  | { type: "down"; id: number; x: number; y: number; width: number; level: number; dimmable: boolean; available?: boolean }
  /** PRESS_MS after "down". */
  | { type: "hold" }
  | { type: "move"; id: number; x: number; y: number }
  | { type: "up"; id: number }
  /** pointercancel, or (no id) the key unmounting. */
  | { type: "cancel"; id?: number }
  | { type: "click"; keyboard: boolean; available?: boolean }
  /** An arrow key on the slider. */
  | { type: "key"; pct: number }
  /** 280 ms after the last movement. */
  | { type: "rest" };

export type GestureEffect =
  | { type: "ask" | "write"; pct: number }
  | { type: "arm" | "disarm" | "toggle" | "revert" | "open" };

export interface Gesture {
  phase: "idle" | "down" | "dim" | "dead";
  id: number;
  x: number;
  y: number;
  width: number;
  /** The level the key had when touched, 0 for off. */
  from: number;
  dimmable: boolean;
  /** The finger has not moved 8 px: a hold can still open the sheet. */
  still: boolean;
  /** Which way the slide started. */
  sign: number;
  /** The level asked for by this gesture, and the one still to be sent. */
  level: number | null;
  pending: number | null;
  /** The next pointer click is the tail of a slide or a cancel. */
  swallow: boolean;
  rest: number | null;
}

const IDLE: Gesture = { phase: "idle", id: 0, x: 0, y: 0, width: 1, from: 0, dimmable: false, still: false, sign: 1, level: null, pending: null, swallow: false, rest: null };

export function lampGesture(g: Gesture = IDLE, e: GestureEvent): [Gesture, GestureEffect[]] {
  const ignore: [Gesture, GestureEffect[]] = [g, []];
  switch (e.type) {
    case "down":
      // A second finger. The write still waiting from the last touch stays waiting.
      if (g.phase !== "idle") return ignore;
      return [{ ...IDLE, phase: "down", id: e.id, x: e.x, y: e.y, width: e.width, from: e.level, dimmable: e.dimmable && e.available !== false, still: true, pending: g.pending }, []];
    case "move": {
      if (e.id !== g.id || (g.phase !== "down" && g.phase !== "dim")) return ignore;
      const dx = e.x - g.x;
      let next = g;
      if (g.phase === "down") {
        const dy = Math.abs(e.y - g.y);
        if (dy >= START_PX && dy >= Math.abs(dx)) return [{ ...g, phase: "dead", swallow: true }, []];
        // A diagonal can be 8 px away before either axis is: no slide yet, but no hold either.
        if (Math.abs(dx) < START_PX) return Math.hypot(dx, dy) < START_PX ? ignore : [{ ...g, still: false }, []];
        // A light that cannot dim ignores the slide, but the hold is off.
        if (!g.dimmable) return [{ ...g, still: false }, []];
        next = { ...g, phase: "dim", sign: Math.sign(dx), swallow: true };
      }
      const raw = next.from + ((dx - next.sign * START_PX) * 100) / next.width;
      // An off light that has not been slid rightwards yet: nothing to ask.
      if (next.from === 0 && next.level === null && raw <= 0) return [next, []];
      const rest = RESTS.find((r) => Math.abs(raw - r) <= REST_WITHIN) ?? null;
      const level = rest ?? Math.max(1, Math.min(100, Math.round(raw)));
      const changed = level !== next.level;
      const pending = changed ? level : next.pending;
      const effects: GestureEffect[] = changed ? [{ type: "ask", pct: level }] : [];
      if (pending !== null) effects.push({ type: "arm" });
      return [{ ...next, level, pending, rest }, effects];
    }
    case "hold":
      // "dim" and "dead" have moved; idle has let go.
      return g.phase === "down" && g.still ? [{ ...g, phase: "dead", swallow: true }, [{ type: "open" }]] : ignore;
    case "up":
      return e.id === g.id && g.phase !== "idle" ? [{ ...g, phase: "idle", rest: null }, []] : ignore;
    case "cancel":
      if (e.id !== undefined && (e.id !== g.id || g.phase === "idle")) return ignore;
      // A touch that never became a slide leaves an earlier slide's waiting write alone.
      if (e.id !== undefined && g.phase !== "dim") return [{ ...g, phase: "idle", swallow: true }, []];
      return [{ ...g, phase: "idle", level: null, pending: null, swallow: true, rest: null }, [{ type: "disarm" }, { type: "revert" }]];
    case "click":
      if (g.swallow && !e.keyboard) return [{ ...g, swallow: false }, []];
      if (e.available === false) return [{ ...g, swallow: false }, []];
      // The last touch wins: a level still waiting is not sent after a tap.
      return [{ ...g, pending: null }, [{ type: "disarm" }, { type: "toggle" }]];
    case "key":
      return [{ ...g, level: e.pct, pending: e.pct }, [{ type: "ask", pct: e.pct }, { type: "arm" }]];
    case "rest":
      return g.pending === null ? ignore : [{ ...g, pending: null }, [{ type: "write", pct: g.pending }]];
  }
}

/** The level under the finger on the sheet's bar. The 12 px thumb's centre runs from 6 px in to 6 px short. */
export function barPct(x: number, left: number, width: number): number | null {
  if (width <= 12) return null;
  return 1 + Math.round(Math.max(0, Math.min(1, (x - left - 6) / (width - 12))) * 99);
}

/** The failure the sheet shows: the open lamp's, then the first not yet heard, then the newest heard (`heard` appends). */
export const sheetFailure = (ids: string[], errors: Record<string, string>, openId: string, heard: string[]) =>
  errors[openId] ? openId : (ids.find((id) => errors[id] && !heard.includes(id)) ?? heard.findLast((id) => errors[id] && ids.includes(id)));

/** A finger is on the key, or a slid level has not been sent: what a cancel has to undo. */
export const gestureBusy = (g: Gesture | undefined) => !!g && (g.phase !== "idle" || g.pending !== null);

/* ── one send at a time per light ───────────────────────────────────────── */

/** A send that has not settled by now stops holding back the next one. */
export const STUCK_MS = 5000;

type Send = () => Promise<unknown>;

/** Sends for one light leave in order, so a tap cannot overtake a slide. Only the newest waiting send is kept. */
export function lampQueue() {
  const lanes = new Map<string, { next?: Send }>();
  return (id: string, send: Send) => {
    const busy = lanes.get(id);
    if (busy) {
      busy.next = send;
      return;
    }
    const lane: { next?: Send } = {};
    lanes.set(id, lane);
    const run = (job: Send) => {
      let done = false;
      const release = () => {
        if (done) return;
        done = true;
        clearTimeout(stuck);
        const next = lane.next;
        lane.next = undefined;
        if (next) run(next);
        else lanes.delete(id);
      };
      const stuck = setTimeout(release, STUCK_MS);
      job().then(release, release);
    };
    run(send);
  };
}

/* ── showing what was asked ─────────────────────────────────────────────── */

/** The longest saved fade (5 s) plus 4 s. */
export const HOLD_MS = 9000;

export interface Hold {
  seq: number;
  on: boolean;
  /** Set by a slide; a tap only asks for on or off. */
  pct?: number;
  at: number;
}
export type Holds = Record<string, Hold>;

const agrees = (h: Hold, l: HaLight) => l.on === h.on && (h.pct === undefined || (l.brightnessPct !== null && Math.abs(l.brightnessPct - h.pct) <= 1));

/** The holds still standing: not yet agreed by the feed, not yet 9 s old, or under a finger. Same object when all stand. */
export function liveHolds(holds: Holds, lights: readonly HaLight[], held: ReadonlySet<string>, now: number): Holds {
  const live = Object.entries(holds).filter(([id, h]) => {
    const light = lights.find((l) => l.entityId === id);
    return !!light && (held.has(id) || (now - h.at < HOLD_MS && !agrees(h, light)));
  });
  return live.length === Object.keys(holds).length ? holds : Object.fromEntries(live);
}

/** A failed write gives up its own hold only, never a newer one. */
export function dropHold(holds: Holds, id: string, seq: number): Holds {
  if (holds[id]?.seq !== seq) return holds;
  const { [id]: _gone, ...rest } = holds;
  return rest;
}

export const shownLight = (light: HaLight, h: Hold | undefined): HaLight =>
  h ? { ...light, on: h.on, brightnessPct: h.on ? (h.pct ?? light.brightnessPct) : null } : light;

/* ── M4: lights go dark in turn ─────────────────────────────────────────── */

/** Transition delays (ms) for lamps that went on to off in one update, left to right. One lamp alone has none. */
export function lampDelays(wasOn: ReadonlySet<string>, lamps: readonly { id: string; on: boolean; x: number }[]): Record<string, number> {
  const went = lamps.filter((l) => !l.on && wasOn.has(l.id)).sort((a, b) => a.x - b.x);
  if (went.length < 2) return {};
  const gap = Math.min(90, 270 / (went.length - 1));
  return Object.fromEntries(went.map((l, i) => [l.id, i * gap]));
}

/* ── which colour a lamp is ─────────────────────────────────────────────── */

const byte = (v: number) => Math.max(0, Math.min(255, v));

/** A white temperature as [hue, strength], by Home Assistant's own approximation (Tanner Helland). */
export function kelvinHs(kelvin: number): [number, number] {
  const t = kelvin / 100;
  const r = t <= 66 ? 255 : byte(329.698727446 * (t - 60) ** -0.1332047592);
  const g = byte(t <= 66 ? 99.4708025861 * Math.log(t) - 161.1195681661 : 288.1221695283 * (t - 60) ** -0.0755148492);
  const b = t >= 66 ? 255 : t <= 19 ? 0 : byte(138.5177312231 * Math.log(t - 10) - 305.0447927307);
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  if (d === 0) return [0, 0];
  const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, (d / max) * 100];
}

/** [hue, strength] of the light's own colour, or null when it says nothing (a dim-only or on/off lamp, or one that is off). */
export function lampColour(light: HaLight): [number, number] | null {
  const source = light.members?.find((m) => m.available) ?? light;
  const { colour, colourMode, kelvin } = source;
  if (colourMode === "color_temp" && kelvin?.now) return kelvinHs(kelvin.now);
  if (colour && colour.h !== null && colour.s !== null) return [colour.h, colour.s];
  return kelvin?.now ? kelvinHs(kelvin.now) : null;
}

/* ── the sheet ──────────────────────────────────────────────────────────── */

export const LAMP_LEVELS = [["Low", 10], ["Half", 50], ["Full", 100]] as const;
/** Home Assistant rounds through 0-255, so a level counts within 1 point. */
export const levelLit = (pct: number | null, level: number) => pct !== null && Math.abs(pct - level) <= 1;
export const lampStatus = (l: Pick<HaLight, "on" | "brightnessPct" | "dimmable">) => (!l.on ? "Off" : l.dimmable && l.brightnessPct !== null ? `On at ${l.brightnessPct}%` : "On");
