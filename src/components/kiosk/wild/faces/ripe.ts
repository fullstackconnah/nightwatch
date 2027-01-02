// Ripe: one cut-out fruit between a serif hour and a grotesque minute, the date on its sticker. Units are the 1180 x 820 wall.
// A port of the accepted picture. The pictures are files; ground, ink, paper and words follow the fruit on screen.
import type { Box, FaceBase, FlatLayout, LiveFace, SceneIo } from "../engine.ts";
import { liveScene, type LiveSpec, type LiveState } from "../live.ts";
import { GROT, LABEL, SERIF } from "./ripe-glyphs.ts";

/** Months are southern. `night.grey`: what the night copy of the picture is multiplied by, out of 255. `at`: middle of the fruit; `d`: its circle; `rock`: [middle angle, swing] in degrees. */
export const FRUITS = [
  { id: "plum", months: [12, 1, 2], day: { ground: "#ffc4dc", ink: "#43071a", paper: "#fff8ea" }, night: { ground: "#060103", ink: "#603f4a", paper: "#170d10", words: "#7f5663", grey: 23 }, at: [806, 372], d: 676, rock: [0, 7] },
  { id: "apple", months: [3, 4, 5], day: { ground: "#123c2c", ink: "#ffeedd", paper: "#ffeedd" }, night: { ground: "#010302", ink: "#514638", paper: "#120f0a", words: "#6d5f4e", grey: 41 }, at: [814, 380], d: 672, rock: [0, 7] },
  { id: "lemon", months: [6, 7, 8], day: { ground: "#b4daf6", ink: "#0d1f4f", paper: "#fff8ea" }, night: { ground: "#010207", ink: "#3f485c", paper: "#0c0f19", words: "#55617b", grey: 19 }, at: [806, 380], d: 690, rock: [0, 7] },
  { id: "peach", months: [9, 10, 11], day: { ground: "#b5dcab", ink: "#0c3323", paper: "#fff8ea" }, night: { ground: "#010302", ink: "#3c4d3a", paper: "#0a1109", words: "#52674e", grey: 17 }, at: [800, 376], d: 660, rock: [0, 7] },
] as const;
export type Fruit = (typeof FRUITS)[number];
export const fruitOf = (month: number): Fruit => FRUITS.find((f) => (f.months as readonly number[]).includes(month))!;

const DUSK = 22 * 60, DAWN = 5 * 60, MS = 1200, FLIP = 4000, SMALL = 0.8, ROLL = 1100, PASTE = 300, GIVE = 1.6, RAD = Math.PI / 180;
const clamp = (v: number) => Math.min(1, Math.max(0, v));
const bez = (x1: number, y1: number, x2: number, y2: number) => (x: number) => {
  let a = 0, b = 1;
  for (let i = 0; i < 24; i++) {
    const t = (a + b) / 2;
    if (3 * (1 - t) ** 2 * t * x1 + 3 * (1 - t) * t * t * x2 + t ** 3 < x) a = t;
    else b = t;
  }
  return 3 * (1 - a) ** 2 * a * y1 + 3 * (1 - a) * a * a * y2 + a ** 3;
};
const ease = bez(0.7, 0, 0.15, 1), land = bez(0.2, 0, 0, 1);

interface Placed { ch: string; set: "h" | "m"; slot: number; x: number; y: number; k: number }
/** Where each digit stands: x and y the glyph's origin. The hour's second digit keeps one middle; an hour of one digit is set larger.
 *  In the minute a 1 leans on its neighbour, so 11 is a pair and not two posts. */
const plan = (h: string, m: string) => {
  const out: Placed[] = [];
  const mid = (ch: string, cx: number, y: number, k: number) => {
    const g = SERIF[ch];
    out.push({ ch, set: "h", slot: out.length, x: cx - ((g.x0 + g.x1) / 2) * k, y, k });
  };
  if (h.length > 1) {
    out.push({ ch: h[0], set: "h", slot: 0, x: 41, y: 470, k: 1 });
    mid(h[1], 413, 470, 1);
  } else mid(h, 370, 532, 1.2);
  [702, 923].forEach((x, i) => {
    const g = GROT[m[i]];
    out.push({ ch: m[i], set: "m", slot: 2 + i, x: m[i] === "1" ? (i ? x + 12 - g.x0 : x + 212 - g.x1) : x, y: 780, k: 1 });
  });
  return out;
};

/** Degrees. Within an hour the fruit rocks once across its range and back. From 10 pm to 5 am it lies as it will at dawn,
 *  which is also where 9:59 pm leaves it, so nothing turns if the night form comes a little after the hour. */
const rest = (F: Fruit, min: number, calm: boolean) => {
  const [mid, a] = F.rock;
  if (calm) return mid;
  if (min >= DUSK || min < DAWN) min = DAWN;
  return mid + (min % 120 < 60 ? a : -a) * Math.cos(((min % 60) * Math.PI) / 30);
};
/** A late tick holds `sec` at 60, which is already the next hour: stay inside this one until the minute turns. */
const now = (F: Fruit, S: LiveState) => rest(F, S.min + Math.min(S.sec, 59.99) / 60, S.calm);
/** A minute is played by day only; a night flip is a change of its own. */
const acts = (S: LiveState, t: number, P: LiveState | null): P is LiveState => !!P && t < MS && !S.calm && !S.night && !P.night;
const flips = (S: LiveState, t: number, P: LiveState | null) => !!P && t < FLIP && !S.calm && P.night !== S.night;
const smooth = (t: number) => { const k = clamp(t / FLIP); return k * k * (3 - 2 * k); };
/** 0 by day, 1 at night. */
const nightAmount = (S: LiveState, t: number, P: LiveState | null) => {
  const k = flips(S, t, P) ? smooth(t) : 1;
  return S.night ? k : 1 - k;
};
const lies = (F: Fruit, S: LiveState) => (S.night ? rest(F, DAWN, false) : now(F, S));

export const angle = (F: Fruit, S: LiveState, t: number, P: LiveState | null) => {
  const to = lies(F, S);
  if (flips(S, t, P)) return lies(F, P!) + (to - lies(F, P!)) * smooth(t);
  if (!acts(S, t, P)) return to;
  if (P.h !== S.h) {
    const k = ease(clamp(t / ROLL));
    return rest(F, S.min - 1e-6 < 0 ? 1440 - 1e-6 : S.min - 1e-6, false) * (1 - k) + to * k;
  }
  return to + ((GIVE * t) / 110) * Math.exp(1 - t / 110); // pushed and back, without a swing to the other side
};

/** Only the new time, whole, from the first frame. `s`: a pasted digit lands from 104 %. */
export const digits = (S: LiveState, t: number, P: LiveState | null) => {
  const was = acts(S, t, P) ? plan(P.h, P.m) : null;
  return plan(S.h, S.m).map((e) => ({ ...e, s: was && !was.some((o) => o.slot === e.slot && o.ch === e.ch && o.x === e.x && o.k === e.k) ? 1.04 - 0.04 * land(clamp(t / PASTE)) : 1 }));
};

const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const mix = (a: string, b: string, k: number) => { const p = rgb(a), q = rgb(b); return "#" + p.map((v, i) => Math.round(v + (q[i] - v) * k).toString(16).padStart(2, "0")).join(""); };
const lum = (h: string) => { const [r, g, b] = rgb(h).map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const ratio = (a: string, b: string) => { const p = lum(a) + 0.05, q = lum(b) + 0.05; return p > q ? p / q : q / p; };
/** A dark print that ends lighter than what is under it cannot fade there, or it would vanish where the two meet. It swaps
 *  once, to a brighter night colour where both stand out the same, and dims from there. */
const swap = (day: string, night: string, under: string, n: number) => {
  if (!n) return day;
  const lit = mix(mix(night, "#ffffff", 0.75), night, n ** 3);
  return ratio(day, under) >= ratio(lit, under) ? day : lit;
};
export const colours = (F: Fruit, n: number) => {
  const D = F.day, N = F.night, ground = mix(D.ground, N.ground, n), paper = mix(D.paper, N.paper, n);
  const light = lum(D.ground) > 0.3; // the apple's ground is dark by day, its ink light
  return { ground, paper, ink: light ? swap(D.ink, N.ink, ground, n) : mix(D.ink, N.ink, n), words: swap(light ? D.ink : D.ground, N.words, paper, n) };
};

// The sticker: an oval on the fruit's rim. Its words are set as large as the oval lets them, never under 32.
const STICK = { x: 470, y: 666, rx: 152, ry: 96, tilt: -9 }, GAP = 0.01;
const wide = (s: string, fs: number) => [...s].reduce((a, ch) => a + (LABEL[ch].w / 100 + GAP) * fs, -GAP * fs);
const words = (rows: string[]) => {
  for (let fs = 46; ; fs--) {
    const step = fs * 1.14, top = -(step * (rows.length - 1) + 0.72 * fs) / 2; // .72: height of a capital
    const out = rows.map((s, i) => ({ s, fs, w: wide(s, fs), y: top + 0.72 * fs + i * step }));
    if (fs <= 32 || out.every((r) => r.w / 2 + 9 <= STICK.rx * Math.sqrt(Math.max(0, 1 - (Math.max(Math.abs(r.y), Math.abs(r.y - 0.72 * fs)) / STICK.ry) ** 2)))) return out;
  }
};
export const lines = (S: LiveState) => {
  const i = S.date.indexOf(" ");
  return [S.date.slice(0, i), S.date.slice(i + 1), ...(S.temp ? [S.temp] : [])];
};

const paths: Record<string, Path2D> = {};
const shape = (set: "h" | "m" | "l", ch: string) => (paths[set + ch] ||= new Path2D((set === "h" ? SERIF : set === "m" ? GROT : LABEL)[ch].d));
const print = (c: CanvasRenderingContext2D, e: Placed & { s: number }) => {
  const g = (e.set === "h" ? SERIF : GROT)[e.ch], x = (g.x0 + g.x1) / 2, y = -190;
  c.save();
  c.translate(e.x + x * e.k, e.y + y * e.k);
  c.scale(e.k * e.s, e.k * e.s);
  c.translate(-x, -y);
  c.fill(shape(e.set, e.ch));
  c.restore();
};

export interface Held { F: Fruit; img: HTMLImageElement; dark: HTMLCanvasElement }

const fruit = (c: CanvasRenderingContext2D, p: Held, ang: number, n: number) => {
  const { at, d } = p.F, r = d / 2;
  c.save();
  c.translate(at[0], at[1]);
  c.rotate(ang * RAD);
  if (n < 1) {
    c.globalAlpha = 1;
    c.drawImage(p.img, -r, -r, d, d);
  }
  if (n > 0) {
    c.globalAlpha = n;
    c.drawImage(p.dark, -r, -r, d, d);
  }
  c.restore();
};

/** The right time at once; a fruit not yet decoded comes in on a later draw. */
export function draw(c: CanvasRenderingContext2D, S: LiveState, t: number, P: LiveState | null, held: Held | null) {
  const F = held?.F ?? fruitOf(S.month), n = nightAmount(S, t, P), ink = colours(F, n), v = S.view, D = digits(S, t, P);
  c.fillStyle = ink.ground;
  c.fillRect(v[0], v[1], v[2] - v[0], v[3] - v[1]);
  // At night the whole cover is set smaller about the middle of the wall; the ground still fills the screen.
  if (n > 0) {
    const k = 1 - (1 - SMALL) * n;
    c.save();
    c.translate(590, 410);
    c.scale(k, k);
    c.translate(-590, -410);
  }
  c.fillStyle = ink.ink;
  for (const e of D) if (e.set === "h") print(c, e);
  if (held) fruit(c, held, angle(F, S, t, P), n);
  c.save();
  c.translate(STICK.x, STICK.y);
  c.rotate(STICK.tilt * RAD);
  c.fillStyle = ink.paper;
  c.beginPath();
  c.ellipse(0, 0, STICK.rx, STICK.ry, 0, 0, 7);
  c.fill();
  c.fillStyle = ink.words;
  for (const r of words(lines(S))) {
    let x = -r.w / 2;
    for (const ch of r.s) {
      c.save();
      c.translate(x, r.y);
      c.scale(r.fs / 100, r.fs / 100);
      c.fill(shape("l", ch));
      c.restore();
      x += (LABEL[ch].w / 100 + GAP) * r.fs;
    }
  }
  c.restore();
  c.fillStyle = ink.ink;
  for (const e of D) if (e.set === "m") print(c, e);
  if (n > 0) c.restore();
}

const release = (p: Held) => {
  p.img.src = "";
  p.dark.width = p.dark.height = 0;
};

/** The one fruit held. The old one stays until the new one is decoded. */
export function pictures(doc: Document, open: () => HTMLImageElement) {
  let held: Held | null = null;
  /** The load that is running, and for which fruit. */
  let running: { F: Fruit; img: HTMLImageElement; done: Promise<void>; timer: ReturnType<typeof setTimeout>; min: number } | null = null;
  /** The minute whose fetch or decode failed. */
  let failed = NaN;

  /** The night copy: multiplied by a grey, at 0.8 of the side, which the smaller night cover does not show. */
  const darken = (img: HTMLImageElement, grey: number) => {
    const dark = doc.createElement("canvas"), side = Math.round(img.naturalWidth * 0.8);
    dark.width = dark.height = side;
    const g = dark.getContext("2d")!;
    g.drawImage(img, 0, 0, side, side);
    g.globalCompositeOperation = "multiply";
    g.fillStyle = `rgb(${grey},${grey},${grey})`;
    g.fillRect(0, 0, side, side);
    g.globalCompositeOperation = "destination-in";
    g.drawImage(img, 0, 0, side, side);
    return dark;
  };
  /** Stops the running load and its timer. */
  const drop = () => {
    if (!running) return;
    clearTimeout(running.timer);
    running.img.src = "";
  };
  return {
    get held() {
      return held;
    },
    load(S: Pick<LiveState, "month" | "min">): Promise<void> | null {
      const F = fruitOf(S.month);
      if (held?.F === F) return null;
      // The latest minute that asked, so a late failure waits out the minute it happens in.
      if (running?.F === F) return (running.min = S.min), running.done;
      if (failed === S.min) return null;
      drop();
      const img = open();
      img.src = `/kiosk-ripe-${F.id}.webp`;
      const mine = () => running?.img === img;
      // A hung download never settles decode(), and emptying src is not sure to reject it.
      let timer!: ReturnType<typeof setTimeout>;
      const late = new Promise<never>((_, no) => (timer = setTimeout(() => no(new Error("decode timed out")), 60_000)));
      const done = Promise.race([img.decode(), late]).then(
        () => {
          clearTimeout(timer);
          if (!mine()) return void (img.src = "");
          if (held) release(held);
          held = null; // a released picture is never drawn, even if the next line throws
          held = { F, img, dark: darken(img, F.night.grey) };
          running = null;
        },
      ).catch(
        (e) => {
          clearTimeout(timer);
          if (mine()) {
            failed = running!.min;
            running = null;
          }
          img.src = "";
          throw e;
        },
      );
      running = { F, img, done, timer, min: S.min };
      return done;
    },
    free() {
      drop();
      running = null;
      failed = NaN;
      if (held) release(held);
      held = null;
    },
  };
}

export const ripeSpec: Pick<LiveSpec, "span" | "next"> = {
  // Calm swaps in one frame; a night flip fades; by night a new minute just appears.
  span: (S, P) => (S.calm ? 0 : S.night !== P.night ? FLIP : S.night ? 0 : MS),
  next: (S) => (S.calm || S.night ? Infinity : 1000),
};

/** The digits by day, in stage units. Both sets stand on a 380 unit capital. */
const digitBox = (day: { h: string; m: string }): Box => {
  const boxes = plan(day.h, day.m).map((e) => {
    const g = (e.set === "h" ? SERIF : GROT)[e.ch];
    return [e.x + g.x0 * e.k, e.y - 380 * e.k, e.x + g.x1 * e.k, e.y];
  });
  const x = Math.min(...boxes.map((b) => b[0])), y = Math.min(...boxes.map((b) => b[1]));
  return [x, y, Math.max(...boxes.map((b) => b[2])) - x, Math.max(...boxes.map((b) => b[3])) - y];
};

/** The flat numerals' gaps, and the colon: two dots as wide as the grotesque's stem, one path because FlatClock's rects are square. */
const GAP_FLAT = 24, COLON_GAP = 34, DOT = 40, DOTS_Y = [-265, -75];
const dot = (cy: number) => {
  const p = (i: number, r: number) => `${(DOT + r * Math.cos((i * Math.PI) / 4)).toFixed(1)} ${(cy + r * Math.sin((i * Math.PI) / 4)).toFixed(1)}`;
  return `M${p(0, DOT)}${Array.from({ length: 8 }, (_, i) => `Q${p(i + 0.5, DOT / Math.cos(Math.PI / 8))} ${p(i + 1, DOT)}`).join("")}Z`;
};
const COLON = DOTS_Y.map(dot).join("");

/** One line, hour and minute on one baseline at one capital, centred on the day digits so the board's travel starts there. */
const flat: FaceBase["flat"] = (h, m): FlatLayout => {
  const colon = { d: COLON, x0: 0, x1: 2 * DOT };
  const row = [...[...h].map((ch) => SERIF[ch]), colon, ...[...m].map((ch) => GROT[ch])];
  const gaps = row.slice(1).map((g, i) => (g === colon || row[i] === colon ? COLON_GAP : GAP_FLAT));
  const span = row.reduce((a, g) => a + g.x1 - g.x0, 0) + gaps.reduce((a, g) => a + g, 0);
  const [bx, by, bw, bh] = digitBox({ h, m });
  const k = Math.min(1, bw / span), cap = 380 * k, left = bx + (bw - span * k) / 2, top = by + (bh - cap) / 2;
  let x = left;
  const glyphs = row.map((g, i) => {
    // FlatClock's translate(-50 -150) is cancelled here.
    const at = { d: g.d, x: x - g.x0 * k + 50 * k, y: top + cap + 150 * k, sx: k, sy: k };
    x += (g.x1 - g.x0 + (gaps[i] ?? 0)) * k;
    return at;
  });
  return { box: [left, top, span * k, cap], cap, stroke: 0, filled: true, dots: [], glyphs };
};

/** The whole face: the scene, and the flat numerals the board and the picker use. */
export function ripeFace(doc: Document = document, open: () => HTMLImageElement = () => new Image()): LiveFace & { preload(month: number): Promise<void> } {
  const store = pictures(doc, open);
  return {
    adminInk: "#968564",
    apart: true,
    flat,
    digitBox,
    async preload(month) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<void>((done) => (timer = setTimeout(done, 3000)));
      await Promise.race([store.load({ month, min: -1 })?.catch(() => {}), late]);
      clearTimeout(timer);
    },
    mount: (io: SceneIo) => liveScene(io, { draw: (g, S, t, P) => draw(g, S, t, P, store.held), ...ripeSpec, digitBox, load: store.load, free: store.free }),
  };
}

/** For the loader list: this month's fruit is decoded, if it comes within 3 s, before the scene first shows. */
export async function loadRipe(doc?: Document, open?: () => HTMLImageElement) {
  const face = ripeFace(doc, open);
  await face.preload(new Date().getMonth() + 1);
  return face;
}
