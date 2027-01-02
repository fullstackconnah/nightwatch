// Track 08: a black disc bigger than the screen, its hole is the colon, one lamp on it. A port of the accepted lab picture;
// the light is baked once into four fans and turned on the canvas.
import type { Box } from "../engine.ts";
import type { LiveSpec, LiveState } from "../live.ts";
import { DIGITS, KERN, LETTERS } from "./track08-glyphs.ts";
import { bake, clamp, END, IN, smooth, type Fan } from "./track08-light.ts";

export const CX = 530, CY = 410, R = 626, HOLE = 46, HIGH = 300, FOOT = CY + HIGH / 2, LINE = 766, RIGHT = 1012;
const PAD = 22, GAP = 26;
export const INK = { type: "#ffffff", acid: "#d6f21a", hub: "#130f25", black: "#07060c" };

/** Where every digit stands: minutes start at the hole, hours end at it, so a leading 1 moves only when the hour does. */
export function plan(h: string, m: string) {
  const w = (c: string) => DIGITS[c].w, L = CX - HOLE - PAD, M = CX + HOLE + PAD, u = h.at(-1)!;
  const out: { ch: string; x: number; slot: "H" | "h" | "M" | "m" }[] = [];
  if (h.length > 1) out.push({ ch: "1", x: L - w(u) - GAP - w("1"), slot: "H" });
  out.push({ ch: u, x: L - w(u), slot: "h" }, { ch: m[0], x: M, slot: "M" }, { ch: m[1], x: M + w(m[0]) + GAP, slot: "m" });
  return out;
}

export const digitBox = (day: { h: string; m: string }): Box => {
  const row = plan(day.h, day.m), x = Math.min(...row.map((e) => e.x));
  return [x, FOOT - HIGH, Math.max(...row.map((e) => e.x + DIGITS[e.ch].w)) - x, HIGH];
};

/** How far left the line may start and still be 16 u inside the disc, descenders included. */
const MAXW = RIGHT - (CX - Math.sqrt((R - 16) ** 2 - (LINE + 9 - CY) ** 2));
const set = (s: string) => {
  let x = 0;
  const d: [string, number][] = [];
  const all = [...s];
  all.forEach((c, i) => {
    // Anything the font was not cut with is air.
    const g = LETTERS[c];
    if (g) d.push([c, x]);
    x += g ? g.w + (KERN[c + all[i + 1]] ?? 0) : LETTERS[" "].w;
  });
  return { s, d, w: x };
};
/** The longest date that fits, then the weather three spaces on; nothing missing leaves a gap. */
export function words(S: Pick<LiveState, "date" | "temp" | "sky">) {
  const [d = "", n = "", m = ""] = S.date.split(" ");
  const tail = [S.temp, S.sky && S.sky[0].toUpperCase() + S.sky.slice(1)].filter(Boolean).join(" ");
  const forms = [[d, n, m], [d.slice(0, 3), n, m], [d.slice(0, 3), n, m.slice(0, 3)]].map((v) => v.join(" ") + (tail ? "   " + tail : ""));
  for (const f of forms.slice(0, -1)) {
    const line = set(f);
    if (line.w <= MAXW) return line;
  }
  return set(forms[2]);
}

// The lamp, as degrees from the top. A turn starts at HOME and ends at the swing's place for the second it finishes.
export const MS = 1500, HOME = 12, SWAP = 200;
const LOW = 0.25, CALM = -8, RISE = 0.4, SLICE = 3.5, FRAME = 1 / 30; // SLICE in ms, under the 4 a slice may take
const DIM = [27, 304]; // degrees: low before the light is behind a digit, and until it has left the last one

const bez = (x1: number, y1: number, x2: number, y2: number) => (x: number) => {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  let a = 0, b = 1, t = x;
  for (let i = 0; i < 30; i++) {
    t = (a + b) / 2;
    if (3 * (1 - t) ** 2 * t * x1 + 3 * (1 - t) * t * t * x2 + t ** 3 < x) a = t;
    else b = t;
  }
  return 3 * (1 - t) ** 2 * t * y1 + 3 * (1 - t) * t * t * y2 + t ** 3;
};
const EASE = bez(0.35, 0, 0.15, 1);

const reach = (min: number) => 18 + 6 * ((min * 0.618034) % 1); // degrees of swing: a little different each minute
/** One slow cosine a minute. */
const swing = (min: number, sec: number) => HOME - (reach(min) * (1 - Math.cos(2 * Math.PI * clamp((sec - MS / 1000) / (60 - MS / 1000))))) / 2;
const turns = (S: LiveState, t: number) => t < MS && !S.calm;
/** Where this turn ends: the swing's place at the second it finishes. HOME on time; a late one does not jump. */
const landing = (S: LiveState, t: number) => swing(S.min, S.sec - t / 1000 + MS / 1000);
export const lamp = (S: LiveState, t = Infinity) =>
  S.calm ? CALM : turns(S, t) ? HOME + (landing(S, t) + 360 - HOME) * EASE(t / MS) : swing(S.min, S.sec);
/** The light's strength at `a` in a turn that ends at `top`. */
export const shade = (a: number, top = HOME + 360) => 1 + (LOW - 1) * Math.min(smooth((a - HOME) / (DIM[0] - HOME)), 1 - smooth((a - DIM[1]) / (top - DIM[1])));
/** A lamp that moves this fast smears: what the eye holds of the last 40 ms, as beams at most 3.5 degrees apart. */
export function beams(S: LiveState, t: number) {
  const a = lamp(S, t);
  if (!turns(S, t) || t <= 0) return { at: [a], mid: a };
  const b = lamp(S, Math.max(0, t - 40)), n = clamp(Math.ceil(Math.abs(a - b) / 3.5), 1, 8);
  return { at: Array.from({ length: n }, (_, i) => a + ((b - a) * (i + 0.5)) / n), mid: (a + b) / 2 };
}

const RAD = Math.PI / 180;
const BAND = CY - HIGH / 2 - 2; // at rest the light stays above this line, and its answer below FOOT
const DAY = 86400;

export function track08Wall(doc: Document = document, now: () => number = () => performance.now()) {
  const paths: Record<string, Path2D> = {}, path = (d: string) => (paths[d] ||= new Path2D(d));
  /** Day, day's answer, night, night's answer. */
  const fans: ({ cv: HTMLCanvasElement; far: number } | null)[] = [null, null, null, null];
  let job: { i: number; gen: Generator<undefined, Fan> } | null = null;
  /** The light comes up from dark once: when it began, in seconds of the day. */
  let rise: number | "done" | null = null;
  /** What the canvas holds: everything but the light, the light, and when; null when it must be painted whole. */
  let held: { all: string; light: string; abs: number } | null = null;

  const missing = (S: LiveState) => (S.night ? [2, 3, 0, 1] : [0, 1, 2, 3]).find((i) => !fans[i]);
  const whole = () => !!(fans[0] && fans[1]);

  function prep(S: LiveState) {
    const i = job?.i ?? missing(S);
    if (i === undefined) return;
    job ||= { i, gen: bake(i > 1, i % 2 === 1) };
    const t0 = now();
    let cost = 0, step: IteratorResult<undefined, Fan>;
    do {
      const t = now();
      step = job.gen.next();
      cost = now() - t;
    } while (!step.done && now() - t0 + cost < SLICE);
    if (!step.done) return;
    const { w, h, far, data } = step.value, cv = doc.createElement("canvas");
    cv.width = w;
    cv.height = h;
    const g = cv.getContext("2d")!, img = g.createImageData(w, h);
    img.data.set(data);
    g.putImageData(img, 0, 0);
    fans[job.i] = { cv, far };
    job = null;
  }

  /** ms until the next picture or slice. */
  function next(S: LiveState) {
    if (missing(S) !== undefined) return 16;
    if (rise !== "done") return 1000 * FRAME;
    // A late update leaves the second at 60: wait for it rather than spin.
    const left = S.sec >= 60 ? 1000 : (60 - S.sec) * 1000 + 2;
    // Still: the driver then repaints new weather at once.
    if (S.calm) return Infinity;
    const a = swing(S.min, S.sec);
    let ms = 66;
    while (ms < 1000 && Math.abs(swing(S.min, S.sec + ms / 1000) - a) < 0.08) ms += 10;
    return Math.min(ms, 1000, left);
  }

  function shed(g: CanvasRenderingContext2D, a: number, back: 0 | 1, power: number) {
    const f = fans[back];
    if (!f || power <= 0) return;
    g.save();
    g.translate(CX, CY);
    g.rotate(a * RAD + back * Math.PI);
    g.globalCompositeOperation = "lighter";
    g.globalAlpha = power;
    g.drawImage(f.cv, -f.cv.width / 2, -f.far);
    g.restore();
  }

  function draw(g: CanvasRenderingContext2D, S: LiveState, t = Infinity, P: LiveState | null = null) {
    const moving = !!P && turns(S, t), abs = S.min * 60 + S.sec, line = words(S), v = S.view;
    const row = moving && t < SWAP ? P : S;
    const all = [row.h, row.m, line.s, S.calm, v, g.canvas.width, g.canvas.height, moving ? "turn" : ""].join();
    const full = moving || held?.all !== all;

    let up = 0;
    if (whole()) {
      if (rise === null) rise = abs;
      // A clock set back ends it.
      // In calm the light is simply there.
      up = S.calm || rise === "done" ? 1 : (abs - rise + DAY) % DAY;
      up = up > DAY / 2 ? 1 : smooth(up / RISE);
    }
    const a = lamp(S, t), at = beams(S, t);
    const power = up * (moving ? shade(a, landing(S, t) + 360) ** (1 / 2.2) : 1);
    const light = power ? `${a.toFixed(2)},${power.toFixed(3)}` : "dark";
    // Bake slices wake the clock every 16 ms: the light itself moves at 30 a second at most.
    const same = !full && held!.light === light;
    if (!same && !full && Math.abs(abs - held!.abs) < FRAME * 0.9) return;
    // Only once the whole light is on the canvas.
    if (up === 1) rise = "done";
    if (same) return;
    held = { all, light, abs };

    // Black, the light on it, then the clear ring over the light's inner edge.
    const lit = (x: number, y: number, w: number, h: number, backs: (0 | 1)[]) => {
      g.fillStyle = INK.black;
      g.fillRect(x, y, w, h);
      for (const back of backs) {
        // The faint answer is too soft to need the smear.
        if (back) shed(g, at.mid, 1, power);
        else for (const b of at.at) shed(g, b, 0, power / at.at.length);
      }
      g.fillStyle = INK.hub;
      g.beginPath();
      g.arc(CX, CY, IN, 0, 7);
      g.fill();
    };

    // One plain rectangle per clip: two in one path send WebKit down its slow mask route.
    if (!full) {
      for (const [x, y, w, h, back] of [[CX - 290, v[1], 580, BAND - v[1], 0], [CX - 200, FOOT + 2, 400, CY + END - FOOT - 2, 1]] as const) {
        g.save();
        g.beginPath();
        g.rect(x, y, w, h);
        g.clip();
        lit(x, y, w, h, [back]);
        g.restore();
      }
      return;
    }
    g.save();
    lit(v[0], v[1], v[2] - v[0], v[3] - v[1], [0, 1]);
    g.fillStyle = INK.acid;
    g.beginPath();
    g.rect(v[0] - 9, v[1] - 9, v[2] - v[0] + 18, v[3] - v[1] + 18);
    g.moveTo(CX + R, CY);
    g.arc(CX, CY, R, 0, 7);
    g.fill("evenodd");
    g.beginPath();
    g.arc(CX, CY, HOLE, 0, 7);
    g.fill();
    g.fillStyle = g.strokeStyle = INK.type;
    g.lineWidth = 9;
    g.lineJoin = "round";
    for (const e of plan(row.h, row.m)) {
      const p = path(DIGITS[e.ch].d);
      g.save();
      g.translate(e.x, FOOT);
      g.fill(p);
      g.stroke(p);
      g.restore();
    }
    g.translate(RIGHT - line.w, LINE);
    let last = 0;
    for (const [c, x] of line.d) {
      g.translate(x - last, 0);
      last = x;
      g.fill(path(LETTERS[c].d));
    }
    g.restore();
  }

  /** Back after a sheet, the board, a hidden screen or a new size: paint it all, the light at once. The bake goes on. */
  function wake() {
    held = null;
    if (whole()) rise = "done";
  }

  function free() {
    for (const f of fans) if (f) f.cv.width = f.cv.height = 0;
    fans.fill(null);
    job = null;
    held = null;
  }

  return {
    draw, prep, next, wake, free, digitBox,
    // A turn writes a new minute only: a night flip within one does not move the lamp.
    span: (S: LiveState, P: LiveState) => (S.calm || S.min === P.min ? 0 : MS),
    /** What is held, for the tests. */
    held: () => ({ fans: fans.filter(Boolean).length, baking: !!job, bytes: fans.reduce((n, f) => n + (f ? f.cv.width * f.cv.height * 4 : 0), 0) }),
  } satisfies LiveSpec & { held(): object };
}
