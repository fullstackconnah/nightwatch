/** Phase: one closed curve of light that turns with the minute and opens into another on the hour, the time in front of it.
 *  A port of the accepted picture. All numbers are u: a 1180 x 820 wall. Time comes only from the state the driver gives. */
import type { Box, SceneIo } from "../engine.ts";
import { liveScene, type LiveState } from "../live.ts";
import { DIGITS, KERN, LETTERS } from "./phase-glyphs.ts";
import { clamp, hex, KNOTS, paint, smooth, type Mix, type Rect, type Tones } from "./phase-light.ts";

const LINE = 566, HIGH = 300, EDGE = 1132, CELL = 194, GAP = 24, TEXT = { x: 1130, y: 772, widest: 590 };
const MS = 510, WRITE = 120, SOFT = 220; // ms, ms, u: the digits' change
const FADE = 4, LEAD = 3, STEP = { day: 10, minute: 60 }, MORPH = 5, HOUR = 0.7; // s
const BACK = 0.42, DAY = 86400, TAU = Math.PI * 2;
export const LOOK = {
  day: { ramp: ["#f3f1a6", "#6fd6ae", "#0a9aa6", "#1746a0"], ink: "#0c1544", text: "#0c1544", beam: "#0a9aa6", wet: "#172e80", calm: 0.45, g: 1.1, e: 0.55 },
};
export interface Sweeps { fine: readonly number[]; quick: readonly number[] }
/** [sweeps, points a sweep]. */
export const SWEEPS: Sweeps = { fine: [5000, 2400], quick: [1100, 900] };
const RES = { fine: 1.5, quick: 0.6 }; // pixels a unit, at most
const SLICE = { fine: 4, quick: 8 }; // ms
/** The driver's canvas, both pictures and the light buffer together. */
export const BUDGET = 40e6;

const wrap = (v: number) => ((v % DAY) + DAY) % DAY;
/** From `b` to `a`, the short way round the day. */
const diff = (a: number, b: number) => wrap(a - b + DAY / 2) - DAY / 2;
const hourOf = (n: number) => Math.floor(wrap(n) / 3600) % 12;
/** Seconds of the day. */
const time = (S: LiveState) => wrap(S.min * 60 + S.sec);

// Fixed cells, so a digit that stays never moves. A 1 sits in the middle of its cell, and the last digit of :11 closes up.
const AT1 = { h1: 1, h2: 0.62, m1: 0.5, m2: 0.5 };
export function plan(h: string, m: string) {
  const out: { ch: string; slot: string; x: number }[] = [];
  const put = (ch: string, slot: "h2" | "m1", x: number) => out.push({ ch, slot, x: x + (CELL - DIGITS[ch].w) * (ch === "1" ? AT1[slot] : 0.5) });
  let x = EDGE - CELL;
  out.push({ ch: m[1], slot: "m2", x: x + (CELL - DIGITS[m[1]].w) * (m[1] === "1" ? (m[0] === "1" ? 0 : 0.4) : 0.5) });
  put(m[0], "m1", (x -= CELL + GAP));
  out.push({ ch: ":", slot: "c", x: (x -= GAP + DIGITS[":"].w) });
  put(h.at(-1)!, "h2", (x -= GAP + CELL));
  if (h.length > 1) out.push({ ch: "1", slot: "h1", x: x - GAP - DIGITS["1"].w });
  return out;
}

export const digitBox = (day: { h: string; m: string }): Box => {
  const row = plan(day.h, day.m), x = Math.min(...row.map((e) => e.x));
  return [x, LINE - HIGH, Math.max(...row.map((e) => e.x + DIGITS[e.ch].w)) - x, HIGH];
};

const set = (s: string) => {
  let x = 0;
  const d: [string, number][] = [];
  [...s].forEach((c, i) => {
    // The em space between the date and the weather, and anything the font was not cut with, is air.
    const g = LETTERS[c];
    if (g) d.push([c, x]);
    x += (g ? g.w + (KERN[c + s[i + 1]] || 0) : c === "\u2003" ? 32 : LETTERS[" "].w);
  });
  return { s, d, w: x };
};
/** "Wednesday 30 September", then "Wed 30 September", then "Wed 30 Sep": the first that fits beside the figure. */
export function words(S: LiveState) {
  const [d, n = "", m = ""] = S.date.split(" ");
  const tail = [S.temp, S.sky && S.sky[0].toUpperCase() + S.sky.slice(1)].filter(Boolean).join(" ");
  const forms = [[d, n, m], [d.slice(0, 3), n, m], [d.slice(0, 3), n, m.slice(0, 3)]].map((v) => v.join(" ") + (tail ? "\u2003" + tail : ""));
  return set(forms.find((v) => set(v).w <= TEXT.widest) ?? forms[2]);
}

/** Only a minute that turns is written: the changed digits, in slots. */
export const span = (S: LiveState, P: LiveState) => (S.calm || S.night !== P.night ? 0 : MS);

const rgb = (c: number[], a = 1) => `rgba(${c.map(Math.round).join(",")},${+a.toFixed(3)})`;
const mix3 = (a: number[], b: number[], t: number) => a.map((v, i) => v + (b[i] - v) * t);
export interface Ink { ground: number[]; ink: number[]; text: number[]; beam: number[]; wet: number[] }
const DAY_INK: Ink = { ground: hex(LOOK.day.ramp[0]), ink: hex(LOOK.day.ink), text: hex(LOOK.day.text), beam: hex(LOOK.day.beam), wet: hex(LOOK.day.wet) };

/** The digits `ms` after a change: every changed one is cleared at once and written left to right in its own slot; the
 *  fresh ink then settles, left first. `prev` null draws them whole. */
export function paintDigits(g: CanvasRenderingContext2D, path: (d: string) => Path2D, h: string, m: string, prev: { h: string; m: string } | null, ms: number, ink: Ink) {
  const old: Record<string, string> = {};
  if (prev) for (const e of plan(prev.h, prev.m)) old[e.slot] = e.ch;
  for (const e of plan(h, m)) {
    g.save();
    g.translate(e.x, LINE);
    if (!prev || old[e.slot] === e.ch || ms >= MS) g.fillStyle = rgb(ink.ink);
    else {
      const w = DIGITS[e.ch].w, shade = g.createLinearGradient(0, 0, w, 0);
      for (let i = 0; i <= 8; i++) {
        const x = (w * i) / 8;
        const shown = clamp(((ms / WRITE) * (CELL + SOFT)) / SOFT - x / SOFT), settled = smooth((ms - (WRITE * (x + SOFT)) / (CELL + SOFT)) / (MS - WRITE));
        // The figure's own teal where the beam lands, so a half-written digit is never grey.
        shade.addColorStop(i / 8, rgb(mix3(mix3(ink.beam, ink.wet, shown ** 2), ink.ink, settled), shown));
      }
      g.fillStyle = shade;
    }
    g.fill(path(DIGITS[e.ch].d));
    g.restore();
  }
}

/** A picture of the figure: `n` the second of the day it stands for, `m` how far an opening is, null once open. */
export interface Pic { cv: HTMLCanvasElement; id: number; n: number; night: boolean; fine: boolean; m: number | null; view: Rect }
export type Want = Pick<Pic, "n" | "night" | "fine" | "m"> & { at: number; dur: number };

const poseOf = (a: number, S: LiveState) => {
  const step = S.calm ? STEP.minute : STEP.day, lead = S.calm ? 0 : LEAD;
  return wrap(Math.floor((a - lead) / step) * step);
};
/** What a figure made now from nothing stands for: never an hour that is about to be old. */
const fresh = (S: LiveState) => {
  const a = time(S), due = poseOf(a, S);
  return !S.calm && hourOf(due) !== hourOf(a + LEAD) ? wrap(Math.floor((a + LEAD) / 3600) * 3600) : due;
};

/** The picture to make next, after `have`, or how many seconds until there is one to make. */
export function want(S: LiveState, have: Pic | null): Want | { wait: number } {
  const a = time(S), calm = S.calm, night = S.night, first = fresh(S);
  const w = (n: number, fine: boolean, dur: number, m: number | null = null, when = a): Want => ({ n, night, fine, m, at: when, dur: calm ? 0 : dur });
  if (!have || have.night !== night) return w(first, false, 0.12);
  if (have.m !== null) return have.m < 1 ? w(have.n, false, 0, clamp((diff(a, have.n) - HOUR) / MORPH)) : w(have.n, true, 1.1);
  if (!have.fine) return w(first, true, 1);
  const step = calm ? STEP.minute : STEP.day, next = wrap((Math.floor(have.n / step) + 1) * step);
  if (!calm && next % 3600 === 0) {
    const late = diff(a, next) - HOUR;
    if (late < 0) return { wait: -late };
    if (late < MORPH) return w(next, false, 0.3, clamp(late / MORPH));
  }
  const due = poseOf(a, S);
  if (diff(have.n, due) < 0) return w(first, true, FADE);
  // A picture is held until its time comes up before the next is made; in calm it is made in the half minute before.
  const early = calm ? diff(next - 30, a) : diff(have.n, due) > 0 ? diff(have.n + LEAD, a) : 0;
  return early > 0 ? { wait: early } : w(next, true, FADE, null, wrap(next + (calm ? 0 : LEAD)));
}

/** The figure's mix for a picture: one hour's knot, or on the hour the old one opening into it. */
const mixOf = (n: number, m: number | null): Mix => {
  const one = (p: number, share: number): Mix[number] => [KNOTS[hourOf(p)], ((p % 3600) / 3600) * TAU, share];
  return m === null ? [one(n, 1)] : [one(wrap(n - STEP.day), 1 - smooth(m)), one(n, smooth(m))];
};

export function phaseWall(doc: Document = document, now: () => number = () => performance.now(), sweeps: Sweeps = SWEEPS) {
  const paths: Record<string, Path2D> = {}, path = (d: string) => (paths[d] ||= new Path2D(d));
  let cvs: HTMLCanvasElement[] = [];
  let den = new Float32Array(0);
  let shown: Pic | null = null;
  let ready: { pic: Pic; at: number; dur: number } | null = null;
  let fade: { pic: Pic; start: number; dur: number } | null = null;
  let job: { want: Want; pic: Pic; cv: HTMLCanvasElement; gen: Generator<undefined, void> } | null = null;
  let hold: number | null = null;
  let screen = 0, ids = 0, q = 0, last: string | null = null;

  const held = (a: number) => (hold === null ? 0 : diff(hold, a));

  function start(S: LiveState, w: Want) {
    const [x0, y0, x1, y1] = S.view, view: Rect = [x0, y0, x1 - x0, y1 - y0];
    // Two pictures and the light buffer, four bytes a pixel each, in what the driver's canvas leaves.
    const room = Math.sqrt((BUDGET - screen) / (12 * view[2] * view[3])) * 0.997;
    const fine = Math.min(RES.fine, room), s = w.fine ? fine : RES.quick;
    const size = Math.ceil(view[2] * fine + 1) * Math.ceil(view[3] * fine + 1);
    if (den.length !== size) den = new Float32Array(size);
    let cv = cvs.find((c) => c !== shown?.cv);
    if (!cv) cvs.push((cv = doc.createElement("canvas")));
    const pic: Pic = { cv, id: ++ids, n: w.n, night: w.night, fine: w.fine, m: w.m, view };
    const L: Tones = LOOK.day;
    return { want: w, pic, cv, gen: paint(cv, den, mixOf(w.n, w.m), L, view, s, sweeps[w.fine ? "fine" : "quick"]) };
  }

  const prep = (S: LiveState) => {
    const a = time(S);
    // The spare picture is on its way in, or the screen is just back.
    if (ready || fade || held(a) > 0) return;
    const w = want(S, shown);
    if ("wait" in w) return void (job = null);
    const j = job && job.want.n === w.n && job.want.night === w.night && job.want.fine === w.fine && (job.want.m === null) === (w.m === null) ? job : (job = start(S, w));
    const budget = j.want.fine ? SLICE.fine : SLICE.quick, t0 = now();
    let done = false, cost = 0;
    do {
      const t = now();
      done = !!j.gen.next().done;
      cost = now() - t;
    } while (!done && now() - t0 + cost < budget);
    if (done) {
      ready = { pic: j.pic, at: j.want.at, dur: j.want.dur };
      job = null;
    }
  };

  /** ms until the next picture, slice or opening; never more than a minute. */
  const next = (S: LiveState) => {
    const a = time(S);
    if (fade) return fade.dur < 1 ? 16 : 1000 / 15;
    if (ready) return Math.max(16, diff(ready.at, a) * 1000);
    if (held(a) > 0) return Math.max(16, held(a) * 1000);
    if (job) return 16;
    const w = want(S, shown);
    return "wait" in w ? Math.min(60000, Math.max(16, w.wait * 1000)) : 16;
  };

  /** Back after a sheet, the board, a hidden screen or a new size: only a picture of this hour and this light is kept. */
  const wake = (S: LiveState, back: boolean) => {
    const a = time(S);
    if (fade) shown = fade.pic;
    fade = ready = job = null;
    last = null;
    if (shown && (shown.night !== S.night || shown.m !== null || hourOf(shown.n) !== hourOf(fresh(S)))) shown = null;
    for (const c of cvs) if (c !== shown?.cv) c.width = c.height = 0;
    if (back) hold = wrap(a + BACK);
  };

  /** What is due at `a` takes its place: a fade ends, a finished picture comes in. */
  const settle = (a: number) => {
    if (fade && diff(a, fade.start) >= fade.dur) {
      shown = fade.pic;
      fade = null;
    }
    if (!fade && ready && diff(a, ready.at) >= 0) {
      const { pic, dur } = ready;
      if (dur) fade = { pic, start: a, dur };
      else shown = pic;
      ready = null;
    }
  };

  function draw(g: CanvasRenderingContext2D, S: LiveState, t = Infinity, P: LiveState | null = null) {
    screen = g.canvas.width * g.canvas.height * 4;
    const a = time(S);
    // A change keeps the figure still: the fade stands where it was.
    if (!P) {
      settle(a);
      q = fade ? smooth(diff(a, fade.start) / fade.dur) : 0;
    }
    const line = words(S);
    const key = [S.h, S.m, line.s, shown?.id, fade?.pic.id, q.toFixed(3), P ? t : ""].join();
    if (key === last) return;
    last = key;
    const ink = DAY_INK, [x0, y0, x1, y1] = S.view;
    g.save();
    g.fillStyle = rgb(ink.ground);
    g.fillRect(x0, y0, x1 - x0, y1 - y0);
    for (const [pic, alpha] of [[shown, 1], [fade?.pic, q]] as const) {
      if (!pic || !alpha) continue;
      g.globalAlpha = alpha;
      g.drawImage(pic.cv, ...pic.view);
    }
    g.globalAlpha = 1;
    paintDigits(g, path, S.h, S.m, P, t, ink);
    g.fillStyle = rgb(ink.text);
    for (const [ch, x] of line.d) {
      g.save();
      g.translate(TEXT.x - line.w + x, TEXT.y);
      g.fill(path(LETTERS[ch].d));
      g.restore();
    }
    g.restore();
  }

  const free = () => {
    for (const c of cvs) c.width = c.height = 0;
    cvs = [];
    den = new Float32Array(0);
    shown = null;
    fade = ready = job = null;
    last = null;
  };

  return {
    draw, next, prep, wake, free, span, digitBox,
    /** What is held, for the tests. */
    state: () => ({ shown, fade, ready, job }),
    /** Bytes held off the driver's canvas. */
    bytes: () => cvs.reduce((v, c) => v + c.width * c.height * 4, den.byteLength),
  };
}

export const phaseMount = (io: SceneIo) => liveScene(io, phaseWall(io.doc, io.now));
