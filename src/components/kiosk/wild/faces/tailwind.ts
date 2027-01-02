/** Tailwind: hours over minutes, each row trailing its own streak, the whole wall tipped up by 5 degrees. A port of the
 *  accepted picture, still at rest. Everything is laid out on a level sheet and tipped by the paint, so travel is along x. */
import { liveScene, type LiveState } from "../live.ts";
import type { Box, FlatLayout, LiveFace, SceneIo } from "../engine.ts";
import { DIGITS, KERN, LETTERS } from "./tailwind-glyphs.ts";

const UP = Math.tan((5 * Math.PI) / 180), CAP = 292, TOP = 306, BAND = 318; // cap height; a row's band starts TOP above its baseline
const RIGHT = { h: 1116, m: 1084, text: 1052 }, BASE = { h: 424, m: 750, text: 818 }; // each row is set back 32 px along the slant
const PITCH = 240.4, WIDE = 248.4, MS = 1180, FLIP = 4000, EDGE = 80;
const SMALL = 0.8, MIDDLE = [1150, 410]; // the night wall's size, and the stage point it draws in about
export const INK = {
  day: { ground: "#cf3a08", far: "#c0142e", near: "#6c0846", digit: "#fff6e6", text: "#fff6e6" },
  night: { ground: "#050104", far: "#12030a", near: "#260509", digit: "#6b4435", text: "#8c5f4e" },
};
const DUSKY = "#74101c"; // the ground goes down through deep red, or it would turn brown on the way
const ROWS = ["h", "m"] as const;
type Row = (typeof ROWS)[number];
type Mode = keyof typeof INK;

const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const smooth = (v: number) => { v = clamp(v); return v * v * (3 - 2 * v); };
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const rgb = (c: string) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
const mix = (a: string, b: string, k: number) => { const p = rgb(a), q = rgb(b); return "#" + p.map((v, i) => Math.round(lerp(v, q[i], k)).toString(16).padStart(2, "0")).join(""); };
const groundAt = (e: number) => (e < 0.5 ? mix(INK.day.ground, DUSKY, 2 * e) : mix(DUSKY, INK.night.ground, 2 * e - 1));
const bezier = (u: number) => {
  if (u <= 0) return 0;
  if (u >= 1) return 1;
  let a = 0, b = 1;
  for (let i = 0; i < 26; i++) {
    const s = (a + b) / 2;
    if (3 * (1 - s) ** 2 * s * 0.12 + 3 * (1 - s) * s * s * 0.2 + s ** 3 < u) a = s;
    else b = s;
  }
  const s = (a + b) / 2;
  return 3 * (1 - s) ** 2 * s * 0.8 + 3 * (1 - s) * s * s + s ** 3;
};

// Streaks: smooth noise by row of ink says how long each one lives and how strong it is.
let seed = 7;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const noise = (step: number) => {
  const k = Array.from({ length: Math.ceil((2 * BAND) / step) + 3 }, rnd);
  return (y: number) => { const i = Math.floor(y / step); return lerp(k[i], k[i + 1], smooth(y / step - i)); };
};
const n1 = noise(41), n2 = noise(12), n3 = noise(5), LIFE: number[] = [], FORCE: number[] = [];
for (let y = 0; y < 2 * BAND; y++) {
  LIFE[y] = 45 + 400 * (0.42 * n1(y) + 0.43 * n2(y) + 0.15 * n3(y)) ** 2.1;
  FORCE[y] = 0.62 + 0.38 * (0.75 * n2(y) + 0.25 * n3(y));
}
// Lanes: slices of the strip, cut where the streaks are faintest, so the lean of a moving row shows no step.
const LANES: Record<Row, { y: number; high: number }[]> = { h: [], m: [] };
for (const r of ROWS) {
  const o = r === "m" ? BAND : 0;
  for (let y = 0; y < BAND; ) {
    let best = BAND, low = 9;
    if (BAND - y > 26)
      for (let c = y + 8; c < y + 22; c++) if (FORCE[c + o] * LIFE[c + o] < low || low === 9) { low = FORCE[c + o] * LIFE[c + o]; best = c; }
    LANES[r].push({ y, high: best - y });
    y = best;
  }
}

/** One byte of ink a pixel, `wide` x BAND. Out comes RGBA, clear where the ground is bare, so it lies on any ground.
 *  A row with much ink (the foot of a 1, the bar of a 5) burns long, a thin one short: every time leaves its own wake. */
export function bake(ink: Uint8Array, wide: number, r: Row, C: { far: string; near: string }) {
  const out = new Uint8ClampedArray(wide * BAND * 4), o = r === "m" ? BAND : 0, far = rgb(C.far), near = rgb(C.near);
  const shade = new Uint8ClampedArray(1024), taper = Float32Array.from({ length: wide }, (_, x) => smooth(x / 260) * 255), mass: number[] = [];
  for (let i = 0; i < 256; i++) {
    const v = i / 255, q = clamp((v - 0.35) / 0.5);
    for (let c = 0; c < 3; c++) shade[i * 4 + c] = lerp(far[c], near[c], q);
    shade[i * 4 + 3] = 255 * clamp(v / 0.35);
  }
  for (let y = 0; y < BAND; y++) {
    let n = 0;
    for (let x = y * wide, end = x + wide; x < end; x++) n += ink[x];
    mass[y] = n;
  }
  const most = Math.max(...mass);
  for (let y = 0; y < BAND; y++) {
    let m = 0;
    for (let i = -6; i <= 6; i++) m += (mass[y + i] || 0) / 13 / most;
    const fall = Math.exp(-1 / (LIFE[y + o] * (0.14 + 1.55 * m))), f = (FORCE[y + o] * (0.8 + 0.2 * m)) / 255;
    let t = 0;
    for (let x = wide - 1, p = y * wide + x; x >= 0; x--, p--) {
      t *= fall;
      const k = x + 4 < wide ? ink[p + 4] : 0;
      if (k > t) t = k;
      const v = Math.min(255, Math.round(t * f * taper[x])) * 4, i = p * 4;
      out[i] = shade[v]; out[i + 1] = shade[v + 1]; out[i + 2] = shade[v + 2]; out[i + 3] = shade[v + 3];
    }
  }
  return out;
}

const digits = (s: string, r: Row) => [...s].map((ch, i) => ({ ch, x: RIGHT[r] - WIDE - (s.length - 1 - i) * PITCH }));
const joinOf = (s: string, r: Row) => Math.floor(digits(s, r)[0].x + DIGITS[s[0]].x0); // where the ink starts, and the streak with it

// The change: the old row leans and goes, the new one comes in behind it and brakes.
const LATE = 20, GO = 290, COME = 180, LEAN = Math.tan((12 * Math.PI) / 180);
const gone = (t: number, far: number) => far * clamp(t / GO) ** 5, leanOut = (t: number) => LEAN * smooth(t / 180);
const short = (t: number, far: number) => far * (1 - bezier((t - COME) / 700)), leanIn = (t: number) => LEAN * (1 - smooth((t - COME - 190) / 760));

interface Wheel { r: Row; s: string; shift: number; lean: number; join: number; strip: number; ink: boolean }
/** The one change from day to night, or back. Calm has none. */
const turns = (S: LiveState, t: number, P: LiveState | null) => !!P && t < FLIP && !S.calm && P.night !== S.night;

/** What is on the wall: rows back to front, the fade `e` from day (0) to night (1), and whether a minute is on the move.
 *  Night is what the state says, never the hour, and a night minute just appears. */
export function scene(S: LiveState, t = Infinity, P: LiveState | null = null) {
  const v = S.view, rows: Wheel[] = [], moving = !!P && !S.calm && !S.night && !P.night && t < MS;
  const turning = turns(S, t, P), k = turning ? smooth(t / FLIP) : 1, e = S.night ? k : 1 - k;
  const out = v[2] - Math.min(joinOf((moving ? P! : S).h, "h"), joinOf((moving ? P! : S).m, "m")) + 50, far = RIGHT.h + 30 - v[0] + 60;
  for (const r of ROWS) {
    const u = r === "m" && moving && P!.h !== S.h ? t - LATE : t;
    const add = (s: string, shift: number, lean: number, strip: number, ink: boolean) => rows.push({ r, s, shift, lean, join: joinOf(s, r), strip, ink });
    if (moving && P![r] !== S[r]) {
      add(P![r], gone(u, out), leanOut(u), 1 - smooth((u - 150) / 1000), u < GO);
      add(S[r], -short(u, far), leanIn(u), 1, u > COME);
    } else add(S[r], 0, 0, 1, true);
  }
  return { rows, e, moving, turning };
}

const line = (S: LiveState) => S.date + (S.temp ? "   " + S.temp : "");
const wordy = (s: string) => {
  let x = 0;
  const d: [string, number][] = [];
  [...s].forEach((c, i) => { d.push([c, x]); x += (LETTERS[c] || LETTERS[" "]).w + (KERN[c + s[i + 1]] || 0); });
  return { d, w: x };
};

/** The rows of the next minute that differ from this one's, by the state's own hour and minute. */
const ahead = (S: LiveState) => {
  const m = (Number(S.m) + 1) % 60, N = { h: m ? S.h : String((Number(S.h) % 12) + 1), m: String(m).padStart(2, "0") };
  return ROWS.filter((r) => N[r] !== S[r]).map((r) => [N[r], r] as const);
};
const resting = (S: LiveState): Mode => (S.night ? "night" : "day");

/** One mount's sheets: a baked strip for each row on the wall, and one band the slices are put together on. */
export function tailwindWall(doc: Document) {
  const paths: Record<string, Path2D> = {}, strips = new Map<string, HTMLCanvasElement>();
  let band: HTMLCanvasElement | null = null;
  /** The minute change whose last frame is on the canvas. */
  let last = "";
  /** Strips baked so far: a call that had to bake one to paint does no baking ahead. */
  let baked = 0;

  const keep = (d: string) => (paths[d] ||= new Path2D(d));
  const sheet = (w: number, h: number) => {
    const el = doc.createElement("canvas");
    el.width = w;
    el.height = h;
    return el;
  };
  const leftOf = (S: LiveState) => Math.round(S.view[0]) - EDGE; // the strip starts this far off the screen
  const widthOf = (S: LiveState) => Math.ceil(S.view[2]) - leftOf(S);

  const keyOf = (s: string, r: Row, mode: Mode, S: LiveState) => [s, r, mode, widthOf(S)].join();
  /** The first strip of the next minute that is not held yet. */
  const owed = (S: LiveState) => ahead(S).find(([s, r]) => !strips.has(keyOf(s, r, resting(S), S)));

  const stripOf = (s: string, r: Row, mode: Mode, S: LiveState) => {
    const X0 = leftOf(S), wide = widthOf(S), key = keyOf(s, r, mode, S);
    let c = strips.get(key);
    if (c) return c;
    const ink = sheet(wide, BAND), g = ink.getContext("2d", { willReadFrequently: true })!;
    for (const e of digits(s, r)) {
      g.setTransform(1, 0, 0, 1, e.x - X0, TOP);
      g.fill(keep(DIGITS[e.ch].d));
    }
    const px = g.getImageData(0, 0, wide, BAND), a = new Uint8Array(wide * BAND);
    for (let i = 0; i < a.length; i++) a[i] = px.data[i * 4 + 3];
    px.data.set(bake(a, wide, r, INK[mode]));
    c = sheet(wide, BAND);
    c.getContext("2d")!.putImageData(px, 0, 0);
    ink.width = 0;
    strips.set(key, c);
    baked++;
    return c;
  };

  function draw(c: CanvasRenderingContext2D, S: LiveState, t = Infinity, P: LiveState | null = null) {
    const v = S.view, { rows, e, moving, turning } = scene(S, t, P), X0 = leftOf(S), wide = widthOf(S);
    const lights: [Mode, number][] = [["day", 1 - e], ["night", e]], tone = (k: "digit" | "text") => mix(INK.day[k], INK.night[k], e);
    // While only the minutes travel, only their band is painted: the rest of the wall is there from the frame before.
    const stamp = moving && P!.h === S.h ? [S.min, S.date, S.temp, wide, c.canvas.width, c.canvas.height].join() : "";
    const part = !!stamp && t > 0 && stamp === last;
    last = stamp;
    // Hold only what this picture draws, and at rest the next minute's rows: four strips at most.
    const modes: Mode[] = turning ? ["day", "night"] : [resting(S)], need = new Set(rows.flatMap((R) => modes.map((m) => keyOf(R.s, R.r, m, S))));
    if (!moving && !turning) for (const [s, r] of ahead(S)) need.add(keyOf(s, r, resting(S), S));
    for (const [key, el] of strips) {
      if (need.has(key)) continue;
      el.width = 0;
      strips.delete(key);
    }
    const before = baked;
    // A missing strip is baked with the band let go, so the two are never held together.
    for (const R of rows)
      for (const m of modes) {
        if (strips.has(keyOf(R.s, R.r, m, S))) continue;
        if (band) band.width = 0;
        stripOf(R.s, R.r, m, S);
      }
    c.save();
    c.transform(1, -UP, 0, 1, 0, 0);
    if (part) {
      c.beginPath();
      c.rect(v[0], BASE.m - TOP - 2, v[2] - v[0], BAND + 4);
      c.clip();
    }
    c.fillStyle = groundAt(e);
    c.fillRect(v[0], v[1] + UP * v[0] - 2, v[2] - v[0], v[3] - v[1] + UP * (v[2] - v[0]) + 4); // tipped, so it reaches past both corners
    // At night the whole wall is set smaller; the ground still fills the screen.
    if (e > 0) {
      const k = 1 - (1 - SMALL) * e, x = MIDDLE[0], y = MIDDLE[1] + UP * MIDDLE[0]; // the sheet is tipped by now
      c.translate(x, y);
      c.scale(k, k);
      c.translate(-x, -y);
    }

    band ||= sheet(wide, BAND);
    if (band.width !== wide) band.width = wide;
    const g = band.getContext("2d")!;
    for (const r of part ? (["m"] as const) : ROWS) {
      g.globalAlpha = 1;
      g.clearRect(0, 0, wide, BAND);
      for (const R of rows) {
        if (R.r !== r || R.strip <= 0) continue;
        const cut = R.join - X0;
        for (const [mode, a] of lights) {
          if (!a) continue;
          const src = stripOf(R.s, r, mode, S);
          g.globalAlpha = a * R.strip;
          for (const L of LANES[r]) {
            // The strip splits at the join: right of it rides with the digits, left of it stretches to the far end.
            const dx = Math.round(R.shift - R.lean * (L.y + L.high / 2 - TOP + CAP)), join = R.join + dx;
            if (wide - cut > 0 && join < v[2]) g.drawImage(src, cut, L.y, wide - cut, L.high, join - X0, L.y, wide - cut, L.high);
            if (join > X0) g.drawImage(src, 0, L.y, cut, L.high, 0, L.y, join - X0, L.high);
          }
        }
      }
      c.drawImage(band, X0, BASE[r] - TOP);
    }
    // Only a change needs the band again soon.
    if (!moving && !turning) band.width = 0;

    c.fillStyle = tone("digit");
    for (const R of rows) {
      if (!R.ink || (part && R.r === "h")) continue;
      for (const d of digits(R.s, R.r)) {
        c.save();
        c.transform(1, 0, -R.lean, 1, d.x + R.shift - R.lean * CAP, BASE[R.r]);
        c.fill(keep(DIGITS[d.ch].d));
        c.restore();
      }
    }
    if (!part) {
      c.fillStyle = tone("text");
      const w = wordy(line(S));
      for (const [ch, x] of w.d) {
        c.save();
        c.translate(RIGHT.text - w.w + x, BASE.text);
        c.fill(keep((LETTERS[ch] || LETTERS[" "]).d));
        c.restore();
      }
    }
    c.restore();

    // In the quiet half of the minute a resting call also bakes one strip of the next, so the change has none to bake.
    const next = t === Infinity && S.sec >= 30 && baked === before && owed(S);
    if (next) stripOf(next[0], next[1], resting(S), S);
  }

  /** ms until there is a strip to bake: at second 30, then a short gap for the other row. Else only when updated. */
  const next = (S: LiveState) => (!owed(S) ? Infinity : S.sec < 30 ? Math.ceil((30 - S.sec) * 1000) : 100);

  function free() {
    last = "";
    for (const s of strips.values()) s.width = 0;
    strips.clear();
    if (band) band.width = 0;
    band = null;
  }

  return { draw, next, free, held: () => [...strips.keys()] };
}

// Calm swaps in one frame; a night flip is a change of its own; by night a new minute just appears.
export const span = (S: LiveState, P: LiveState) => (S.calm ? 0 : S.night !== P.night ? FLIP : S.night ? 0 : MS);

export const adminInk = "#968564";

/** Where the digits stand at rest, in stage units, tipped as they are drawn. */
export const digitBox = (day: { h: string; m: string }): Box => {
  const boxes = ROWS.map((r) => {
    const d = digits(day[r], r), x0 = d[0].x + DIGITS[d[0].ch].x0, x1 = d.at(-1)!.x + DIGITS[d.at(-1)!.ch].x1;
    return [x0, BASE[r] - CAP - UP * x1, x1, BASE[r] - UP * x0];
  });
  const x = Math.min(...boxes.map((b) => b[0])), y = Math.min(...boxes.map((b) => b[1]));
  return [x, y, Math.max(...boxes.map((b) => b[2])) - x, Math.max(...boxes.map((b) => b[3])) - y];
};

/** The flat colon: two dots as wide as the italic's stem, the upper one further right by the italic's slope. */
const DOT = 38, DOTS_Y = [-196, -50], SLOPE = 0.228; // tan 9 degrees (Nunito Italic) and tan 4 (the lab's own)
const dot = (cy: number) => {
  const p = (i: number, r: number) => `${(DOT - SLOPE * cy + r * Math.cos((i * Math.PI) / 4)).toFixed(1)} ${(cy + r * Math.sin((i * Math.PI) / 4)).toFixed(1)}`;
  return `M${p(0, DOT)}${Array.from({ length: 8 }, (_, i) => `Q${p(i + 0.5, DOT / Math.cos(Math.PI / 8))} ${p(i + 1, DOT)}`).join("")}Z`;
};
const COLON = { d: DOTS_Y.map(dot).join(""), x0: -SLOPE * DOTS_Y[1], x1: 2 * DOT - SLOPE * DOTS_Y[0] };

/** One line on one baseline, in the lab's digit cells, no lean and no streak, centred on the day digits. */
const flat = (h: string, m: string): FlatLayout => {
  const colonAt = h.length * WIDE + 4, minutesAt = colonAt + 2 * DOT + 32;
  const row = [
    ...[...h].map((ch, i) => ({ ...DIGITS[ch], at: i * WIDE })),
    { ...COLON, at: colonAt },
    ...[...m].map((ch, i) => ({ ...DIGITS[ch], at: minutesAt + i * WIDE })),
  ];
  const first = row[0].at + row[0].x0, span = row.at(-1)!.at + row.at(-1)!.x1 - first;
  const [bx, by, bw, bh] = digitBox({ h, m });
  const k = Math.min(1, bw / span), cap = CAP * k, left = bx + (bw - span * k) / 2, top = by + (bh - cap) / 2;
  // FlatClock's translate(-50 -150) is cancelled here.
  const glyphs = row.map((g) => ({ d: g.d, x: left + (g.at - first + 50) * k, y: top + cap + 150 * k, sx: k, sy: k }));
  return { box: [left, top, span * k, cap], cap, stroke: 0, filled: true, dots: [], glyphs };
};

export function tailwindMount(io: SceneIo) {
  const w = tailwindWall(io.doc);
  return liveScene(io, { draw: w.draw, span, next: w.next, digitBox, free: w.free });
}

/** The whole face: the scene, and the flat numerals the board and the picker use. */
export const tailwindFace: LiveFace = { adminInk, apart: true, flat, digitBox, mount: tailwindMount };
