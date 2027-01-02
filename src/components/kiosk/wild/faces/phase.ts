/** Phase: one closed curve of light that turns with the minute and opens into another on the hour, the time in front of it.
 *  A port of the accepted picture. All numbers are u: a 1180 x 820 wall. Time comes only from the state the driver gives. */
import type { Box, FlatLayout, LiveFace, SceneIo } from "../engine.ts";
import { liveScene, type LiveState } from "../live.ts";
import { DIGITS, KERN, LETTERS } from "./phase-glyphs.ts";
import { clamp, hex, KNOTS, paint, smooth, type Mix, type Rect, type Tones } from "./phase-light.ts";

const LINE = 566, HIGH = 300, EDGE = 1132, CELL = 194, GAP = 24, TEXT = { x: 1130, y: 765, widest: 590 };
const MS = 510, WRITE = 120, SOFT = 220; // ms, ms, u: the digits' change
const FADE = 4, LEAD = 3, STEP = { day: 10, minute: 60 }, MORPH = 5, HOUR = 0.7; // s
const BACK = 0.42, DAY = 86400, TAU = Math.PI * 2;
const FLIP = 4000, LEAVE = 1200, SMALL = 0.84, PIN = [1132, 434]; // ms, ms, then the night digits' size and the point it shrinks about
export const LOOK = {
  day: { ramp: ["#f3f1a6", "#6fd6ae", "#0a9aa6", "#1746a0"], ink: "#0c1544", text: "#0c1544", beam: "#0a9aa6", wet: "#172e80", calm: 0.45, g: 1.1, e: 0.55 },
  // The beam and the wet ink stay under the text's light: a minute written at night never flashes.
  night: { ramp: ["#020706", "#051c1b", "#0e3a36", "#2a6052"], ink: "#3b5144", text: "#486555", beam: "#2a6052", wet: "#486555", calm: 0.72, g: 1.3, e: 0.5 },
};
/** The host's Admin word over the night picture. */
export const adminInk = "#5a9478";
export interface Sweeps { fine: readonly number[]; quick: readonly number[] }
/** [sweeps, points a sweep]. */
export const SWEEPS: Sweeps = { fine: [5000, 2400], quick: [1100, 900] };
const RES = { fine: 1.5, quick: 0.6 }; // pixels a unit, at most
const SLICE = { fine: 3.5, quick: 7.5 }; // ms, under the 4 and 8 a slice may take: a step is only guessed by the last one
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

/** u between flat glyphs. */
const GAP_FLAT = 40;

/** One line in whole digits, real widths and ink-tight (the outlines have no side bearings), centred on the day digits so the
 *  board's travel starts there. The colon is raised in the data. */
const flat = (h: string, m: string): FlatLayout => {
  const row = [...h, ":", ...m].map((ch) => DIGITS[ch]);
  const wide = row.reduce((a, g) => a + g.w + GAP_FLAT, -GAP_FLAT);
  const [bx, by, bw, bh] = digitBox({ h, m });
  const k = Math.min(1, bw / wide), cap = HIGH * k, left = bx + (bw - wide * k) / 2, top = by + (bh - cap) / 2;
  let x = left;
  const glyphs = row.map((g) => {
    // FlatClock's translate(-50 -150) is cancelled here.
    const at = { d: g.d, x: x + 50 * k, y: top + cap + 150 * k, sx: k, sy: k };
    x += (g.w + GAP_FLAT) * k;
    return at;
  });
  return { box: [left, top, wide * k, cap], cap, stroke: 0, filled: true, dots: [], glyphs };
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

/** Calm swaps in one frame; a night flip is a change of its own; else a minute is written. */
export const span = (S: LiveState, P: LiveState) => (S.calm ? 0 : S.night !== P.night ? FLIP : MS);

const rgb = (c: number[], a = 1) => `rgba(${c.map(Math.round).join(",")},${+a.toFixed(3)})`;
const mix3 = (a: number[], b: number[], t: number) => a.map((v, i) => v + (b[i] - v) * t);
export interface Ink { ground: number[]; ink: number[]; text: number[]; beam: number[]; wet: number[] }
const inkOf = (L: typeof LOOK.day): Ink => ({ ground: hex(L.ramp[0]), ink: hex(L.ink), text: hex(L.text), beam: hex(L.beam), wet: hex(L.wet) });
const DAY_INK = inkOf(LOOK.day), NIGHT_INK = inkOf(LOOK.night);
// From butter to the night's green-black through the figure's own hues.
const GROUNDS = ["#f3f1a6", "#7fd6ae", "#1f8f8a", "#0b3a3a", LOOK.night.ramp[0]].map(hex);
const lum = (c: number[]) => {
  const [r, g, b] = c.map((v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
/** `from` moved toward `to` just far enough to satisfy `ok`. */
const bend = (from: number[], to: number[], ok: (c: number[]) => boolean) => {
  let a = 0, b = 1;
  for (let i = 0; i < 12; i++) ok(mix3(from, to, (a + b) / 2)) ? (b = (a + b) / 2) : (a = (a + b) / 2);
  return mix3(from, to, b);
};
/** Ground and inks `n` of the way into the night. Navy cannot hold on a half-dark ground, so the ink goes to black,
 *  changes over where black and white are equal, and comes back as phosphor. */
export function inks(n: number): Ink {
  if (n <= 0) return DAY_INK;
  if (n >= 1) return NIGHT_INK;
  const v = n * 4, j = Math.min(3, v | 0), ground = mix3(GROUNDS[j], GROUNDS[j + 1], v - j), L = lum(ground);
  const on = (kind: "ink" | "text", least: number) => {
    if (L > 0.179) return mix3([0, 0, 0], DAY_INK[kind], clamp((L - 0.2) / 0.5));
    const c = mix3([255, 255, 255], NIGHT_INK[kind], clamp((0.12 - L) / 0.1)), over = (k: number[]) => (lum(k) + 0.05) / (L + 0.05);
    // No brighter than 4.5:1 needs, so the room does not light up halfway; never under the floor.
    if (over(c) > 4.5) return bend(c, ground, (k) => over(k) <= 4.5);
    return over(c) < least ? bend(c, [255, 255, 255], (k) => over(k) >= least) : c;
  };
  const ink = on("ink", 2.05);
  return { ground, ink, text: on("text", 3.05), beam: ink, wet: ink };
}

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
  const step = S.calm || S.night ? STEP.minute : STEP.day, lead = S.calm ? 0 : LEAD;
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
  // The clock was set back: no picture on screen is ever this far ahead.
  if (diff(have.n, a) > STEP.minute + LEAD) return w(first, true, FADE);
  if (have.m !== null) return have.m < 1 ? w(have.n, false, 0, clamp((diff(a, have.n) - HOUR) / MORPH)) : w(have.n, true, 1.1);
  if (!have.fine) return w(first, true, 1);
  const step = calm || night ? STEP.minute : STEP.day, next = wrap((Math.floor(have.n / step) + 1) * step);
  if (!calm && !night && next % 3600 === 0) {
    const late = diff(a, next) - HOUR;
    if (late < 0) return { wait: -late };
    if (late < MORPH) return w(next, false, 0.3, clamp(late / MORPH));
  }
  const due = poseOf(a, S);
  // Out of date: behind, or further ahead than the next picture ever stands (a clock set back, half a day asleep).
  // A picture made for another size is replaced at once too.
  const ahead = diff(have.n, due);
  if (ahead < 0 || ahead > STEP.minute || have.view[2] !== S.view[2] - S.view[0] || have.view[3] !== S.view[3] - S.view[1]) return w(first, true, FADE);
  // A picture is held until its time comes up before the next is made; in calm and at night, in the half minute before.
  const early = calm || night ? diff(next - 30, a) : diff(have.n, due) > 0 ? diff(have.n + LEAD, a) : 0;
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
    // A picture of an older, larger size may still be held beside the new one and the buffer.
    const beside = shown ? Math.sqrt(Math.max(0, BUDGET - screen - shown.cv.width * shown.cv.height * 4) / (8 * view[2] * view[3])) * 0.997 : room;
    const fine = Math.min(RES.fine, room, beside), s = w.fine ? fine : RES.quick;
    const size = Math.ceil(view[2] * fine + 1) * Math.ceil(view[3] * fine + 1);
    if (den.length !== size) den = new Float32Array(size);
    let cv = cvs.find((c) => c !== shown?.cv);
    if (!cv) cvs.push((cv = doc.createElement("canvas")));
    // The spare may still be an older, larger size: let it go before the buffer grows.
    if (cv.width > Math.ceil(view[2] * fine)) cv.width = cv.height = 0;
    const pic: Pic = { cv, id: ++ids, n: w.n, night: w.night, fine: w.fine, m: w.m, view };
    const L: Tones = w.night ? LOOK.night : LOOK.day;
    return { want: w, pic, cv, gen: paint(cv, den, mixOf(w.n, w.m), L, view, s, sweeps[w.fine ? "fine" : "quick"]) };
  }

  const prep = (S: LiveState) => {
    const a = time(S);
    // The spare picture is on its way in, or the screen is just back.
    if (ready || fade || held(a) > 0) return;
    // Let go once it has passed: half a day later it would read as still to come.
    hold = null;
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
    if (ready) {
      const ms = diff(ready.at, a) * 1000;
      // In calm a picture that is due still waits for the page's own minute: no need to ask often.
      return ms > 0 ? Math.max(16, ms) : S.calm ? 250 : 16;
    }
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
    den = new Float32Array(0);
    if (shown && (shown.night !== S.night || shown.m !== null || Math.floor(shown.n / 3600) !== Math.floor(fresh(S) / 3600))) shown = null;
    for (const c of cvs) if (c !== shown?.cv) c.width = c.height = 0;
    if (back) hold = wrap(a + BACK);
    else if (held(a) > BACK) hold = null;
  };

  /** What is due at `a` takes its place: a fade ends, a finished picture comes in. */
  const settle = (S: LiveState) => {
    const night = S.night;
    // In calm the figure changes with the digits: the page's minute, not the seconds run on past it.
    const a = S.calm ? wrap(S.min * 60 + Math.min(S.sec, 59.999)) : time(S);
    if (shown && shown.night !== night) shown = null;
    if (ready && ready.pic.night !== night) ready = null;
    if (fade && fade.pic.night !== night) fade = null;
    // A clock set back: nothing waits longer than a picture is ever made ahead.
    if (ready && diff(ready.at, a) > STEP.minute) ready = null;
    if (fade && diff(a, fade.start) < 0) fade.start = a;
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
    const flip = !!P && P.night !== S.night && t < FLIP;
    if (!P) {
      settle(S);
      q = fade ? smooth(diff(a, fade.start) / fade.dur) : 0;
    }
    const line = words(S);
    const key = [S.h, S.m, S.night, line.s, shown?.id, fade?.pic.id, q.toFixed(3), P ? t : ""].join();
    if (key === last) return;
    last = key;
    const into = flip ? smooth(t / FLIP) : 1, n = S.night ? into : 1 - into;
    // The old light's figure leaves first; the new one comes once the change is over.
    const away = flip ? 1 - smooth(t / LEAVE) : 1;
    const ink = inks(n), [x0, y0, x1, y1] = S.view;
    g.save();
    g.fillStyle = rgb(ink.ground);
    g.fillRect(x0, y0, x1 - x0, y1 - y0);
    for (const [pic, alpha] of [[shown, 1], [fade?.pic, q]] as const) {
      if (!pic || !(alpha * away)) continue;
      g.globalAlpha = alpha * away;
      g.drawImage(pic.cv, ...pic.view);
    }
    g.globalAlpha = 1;
    g.save();
    if (n > 0) {
      const k = 1 - (1 - SMALL) * n;
      g.translate(PIN[0] * (1 - k), PIN[1] * (1 - k));
      g.scale(k, k);
    }
    paintDigits(g, path, S.h, S.m, flip ? null : P, t, ink);
    g.restore();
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
    hold = null;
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

/** The whole face: the scene, and the flat numerals the board and the picker use. Nothing to load before it. */
export const phaseFace: LiveFace = { adminInk, apart: true, flat, digitBox, mount: (io: SceneIo) => liveScene(io, phaseWall(io.doc, io.now)) };
