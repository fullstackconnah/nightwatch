// Ripe: one cut-out fruit between a serif hour and a grotesque minute, the date on its sticker. Units are the 1180 x 820 wall.
// A port of the accepted picture. The pictures are files; ground, ink, paper and words follow the fruit on screen.
import type { Box, FaceBase, LiveFace, SceneIo } from "../engine.ts";
import { liveScene, type LiveSpec, type LiveState } from "../live.ts";
import { GROT, LABEL, SERIF } from "./ripe-glyphs.ts";

/** Months are southern. `at`: middle of the fruit; `d`: its circle; `rock`: [middle angle, swing] in degrees. */
export const FRUITS = [
  { id: "plum", months: [12, 1, 2], day: { ground: "#ffc4dc", ink: "#43071a", paper: "#fff8ea" }, at: [806, 372], d: 676, rock: [0, 7] },
  { id: "apple", months: [3, 4, 5], day: { ground: "#123c2c", ink: "#ffeedd", paper: "#ffeedd" }, at: [814, 380], d: 672, rock: [0, 7] },
  { id: "lemon", months: [6, 7, 8], day: { ground: "#b4daf6", ink: "#0d1f4f", paper: "#fff8ea" }, at: [806, 380], d: 690, rock: [0, 7] },
  { id: "peach", months: [9, 10, 11], day: { ground: "#b5dcab", ink: "#0c3323", paper: "#fff8ea" }, at: [800, 376], d: 660, rock: [0, 7] },
] as const;
export type Fruit = (typeof FRUITS)[number];
export const fruitOf = (month: number): Fruit => FRUITS.find((f) => (f.months as readonly number[]).includes(month))!;

const DUSK = 22 * 60, DAWN = 5 * 60, MS = 1200, ROLL = 1100, PASTE = 300, GIVE = 1.6, RAD = Math.PI / 180;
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
const acts = (S: LiveState, t: number, P: LiveState | null): P is LiveState => !!P && t < MS && !S.calm;

export const angle = (F: Fruit, S: LiveState, t: number, P: LiveState | null) => {
  const to = now(F, S);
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

const fruit = (c: CanvasRenderingContext2D, p: Held, ang: number) => {
  const { at, d } = p.F, r = d / 2;
  c.save();
  c.translate(at[0], at[1]);
  c.rotate(ang * RAD);
  c.globalAlpha = 1;
  c.drawImage(p.img, -r, -r, d, d);
  c.restore();
};

/** The right time at once; a fruit not yet decoded comes in on a later draw. */
export function draw(c: CanvasRenderingContext2D, S: LiveState, t: number, P: LiveState | null, held: Held | null) {
  const F = held?.F ?? fruitOf(S.month), ink = F.day, v = S.view, D = digits(S, t, P);
  c.fillStyle = ink.ground;
  c.fillRect(v[0], v[1], v[2] - v[0], v[3] - v[1]);
  c.fillStyle = ink.ink;
  for (const e of D) if (e.set === "h") print(c, e);
  if (held) fruit(c, held, angle(F, S, t, P));
  c.save();
  c.translate(STICK.x, STICK.y);
  c.rotate(STICK.tilt * RAD);
  c.fillStyle = ink.paper;
  c.beginPath();
  c.ellipse(0, 0, STICK.rx, STICK.ry, 0, 0, 7);
  c.fill();
  c.fillStyle = F.day.ground === "#123c2c" ? F.day.ground : F.day.ink; // the darker of the two day colours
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
}

const release = (p: Held) => {
  p.img.src = "";
  p.dark.width = p.dark.height = 0;
};

/** The one fruit held. The old one stays until the new one is decoded. */
export function pictures(doc: Document, open: () => HTMLImageElement) {
  let held: Held | null = null;
  /** The load that is running, and for which fruit. */
  let running: { F: Fruit; img: HTMLImageElement; done: Promise<void> } | null = null;
  /** The minute whose fetch or decode failed. */
  let failed = NaN;

  /** The night copy: multiplied by a grey, at 0.8 of the side, which the smaller night cover does not show. */
  const darken = (img: HTMLImageElement) => {
    const dark = doc.createElement("canvas"), side = Math.round(img.naturalWidth * 0.8);
    dark.width = dark.height = side;
    const g = dark.getContext("2d")!;
    g.drawImage(img, 0, 0, side, side);
    g.globalCompositeOperation = "multiply";
    g.fillStyle = "rgb(23,23,23)";
    g.fillRect(0, 0, side, side);
    g.globalCompositeOperation = "destination-in";
    g.drawImage(img, 0, 0, side, side);
    return dark;
  };
  return {
    get held() {
      return held;
    },
    load(S: Pick<LiveState, "month" | "min">): Promise<void> | null {
      const F = fruitOf(S.month);
      if (held?.F === F) return null;
      if (running?.F === F) return running.done;
      if (failed === S.min) return null;
      const img = open();
      img.src = `/kiosk-ripe-${F.id}.webp`;
      const mine = () => running?.img === img;
      const done = img.decode().then(
        () => {
          if (!mine()) return void (img.src = "");
          if (held) release(held);
          held = { F, img, dark: darken(img) };
          running = null;
        },
        (e) => {
          if (mine()) {
            running = null;
            failed = S.min;
          }
          img.src = "";
          throw e;
        },
      );
      running = { F, img, done };
      return done;
    },
    free() {
      if (running) running.img.src = "";
      running = null;
      failed = NaN;
      if (held) release(held);
      held = null;
    },
  };
}

export const ripeSpec: Pick<LiveSpec, "span" | "next"> = {
  span: (S) => (S.calm ? 0 : MS),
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

/** The face without its flat numerals, which the board and the picker need. */
export function ripeFace(doc: Document = document, open: () => HTMLImageElement = () => new Image()): Omit<LiveFace, "flat"> & Pick<FaceBase, "digitBox"> & { preload(month: number): Promise<void> } {
  const store = pictures(doc, open);
  return {
    adminInk: "#968564",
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
