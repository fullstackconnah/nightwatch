/** Last Light: one photographed skyline, and the time standing in the haze behind its roofs as the biggest lamp in the
 *  city. A port of the accepted picture. All numbers are u: a 1180 x 820 wall. */
import type { Box, FlatLayout, LiveFace, SceneIo } from "../engine.ts";
import { liveScene, type LiveState } from "../live.ts";
import { DIGITS, KERN, LAMPS, LETTERS, LIT, ROOF, SKY } from "./lastlight-glyphs.ts";

const PHOTO = "/kiosk-lastlight.webp", CITY: Box = [-90, 300, 1360, 556], FEET = 502, TALL = 425, UP = 101;
const HU = 354, COLON = 534.5, MT = 715, MU = 958, H1 = 167;
const SWAP = 110, AFTER = 600, GLOW = 1250, BEAT = 30, LAMP = 4, AT = [12, 50, 90]; // ms, ms, ms, ms a painted picture at least, s, s into two minutes
const INK = { day: ["#ffebc0", "#ffc869"], night: ["#6c4227", "#6c4227"] }, LINE = { day: [250, 220, 168], night: [150, 95, 62] }, RED = "36,7,1";
type Mode = keyof typeof INK;
const FLIP = 4000, SMALL = 0.72, NIGHT_AT = [590 * 0.28 + 168, 494 - 502 * 0.72]; // ms, then the night digits: size and place behind the same roofs
/** Where the dim shading of a white stands, `n` of the way into the night. */
const dim = (to: number[], n: number) => `rgb(${to.map((v) => Math.round(255 + (v - 255) * n)).join(",")})`;
const HAZE = [[7, 0.22], [17, 0.4]], WARM = [255, 98, 30]; // halation: two wide blurs in halo pixels, one colour
const HALO = [-90, -60, 1360, 780, 6]; // x, y, w, h, u a pixel

const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const soft = (x: number) => { x = clamp(x); return x * x * (3 - 2 * x); };
const ROOFS = `M${ROOF.map((p) => p.join(" ")).join("L")}`;
/** The sky above the roofline. */
export const OPEN = `${ROOFS}L1600 500L1600 -400L-400 -400L-400 495Z`;
// Everything below the roofline but the windows left on after midnight: an even-odd shape.
const ASLEEP = `${ROOFS}L1600 500L1600 1300L-400 1300L-400 495Z` + LIT.map(([x, y, w, h]) => `M${x} ${y}h${w}v${h}h${-w}z`).join("");

/** Where each digit stands: fixed centres. Only the units of :11 close up, and both of those ones are new at that minute. */
export const plan = (h: string, m: string) =>
  [h.length > 1 && (["1", H1] as const), [h.at(-1)!, HU] as const, [":", COLON] as const, [m[0], MT] as const, [m[1], m === "11" ? MU - 54 : MU] as const]
    .filter((e) => !!e)
    .map(([ch, x]) => ({ ch, x: x - DIGITS[ch].w / 2, y: FEET - (ch === ":" ? UP : 0) }));
type Digit = ReturnType<typeof plan>[number];
const has = (list: Digit[], e: Digit) => list.some((o) => o.ch === e.ch && o.x === e.x);

/** A seeded shuffle, so every round takes each lamp once in a new order. */
const order = (round: number) => {
  const o = LAMPS.map((_, i) => i);
  let s = round * 7919 + 17;
  for (let i = o.length - 1; i > 0; i--) {
    s = (s * 1103515245 + 12345) % 2147483648;
    const j = Math.floor((s / 2147483648) * (i + 1));
    [o[i], o[j]] = [o[j], o[i]];
  }
  return o;
};
const into = (S: LiveState) => (S.min % 2) * 60 + S.sec;
/** A window is on its way, or has just settled. */
const busy = (S: LiveState, tail: number) => AT.some((a) => into(S) >= a && into(S) < a + LAMP + tail);
/** The next minute, by the state's own hour. */
const ahead = (S: LiveState) => {
  const m = (Number(S.m) + 1) % 60;
  return [m ? S.h : String((Number(S.h) % 12) + 1), String(m).padStart(2, "0")] as const;
};
/** Which windows are dark (1) and which one is on its way. */
export function lamps(S: LiveState) {
  const sec = S.calm ? 0 : into(S), past = AT.filter((a) => a <= sec).length;
  const n = (S.calm ? 0 : Math.floor(S.min / 2) * 3) + past - 1, live = past > 0 && sec < AT[past - 1] + LAMP;
  const N = LAMPS.length, round = Math.floor(n / N), done = n - round * N, o = order(round);
  const off = LAMPS.map((_, i) => ((i & 1) ^ (round & 1) ^ (o.indexOf(i) <= done ? 1 : 0)) as number);
  let now = -1;
  if (live) {
    now = o[done];
    const q = soft((sec - AT[past - 1]) / LAMP);
    off[now] = off[now] ? q : 1 - q;
  }
  return { off, now };
}

// The warm light a time throws into the haze: its digits, blurred twice at a sixth of the size.
const blur = (a: Float32Array, W: number, H: number, s: number) => {
  const b = new Float32Array(a.length), r = Math.max(1, Math.round(s * 0.94)), n = 2 * r + 1;
  const run = (src: Float32Array, out: Float32Array, len: number, rows: number, step: number, hop: number) => {
    for (let j = 0; j < rows; j++) {
      let v = 0;
      const o = j * hop;
      for (let i = -r; i <= r; i++) v += i >= 0 && i < len ? src[o + i * step] : 0;
      for (let i = 0; i < len; i++) {
        out[o + i * step] = v / n;
        v += (i + r + 1 < len ? src[o + (i + r + 1) * step] : 0) - (i - r >= 0 ? src[o + (i - r) * step] : 0);
      }
    }
  };
  a = a.slice();
  for (let p = 0; p < 3; p++) {
    run(a, b, W, H, 1, W);
    run(b, a, H, W, W, 1);
  }
  return a;
};

const words = (S: LiveState) => S.date + (S.temp || S.sky ? "   " : "") + [S.temp, S.sky?.toLowerCase()].filter(Boolean).join(" ");
/** Each letter with its place, and the width: a letter the file does not hold takes a space and draws nothing. */
const set = (s: string) => {
  let x = 0;
  const d = [...s].map((c, i) => {
    const g = LETTERS[c] || LETTERS[" "], at = [g.d, x] as const;
    x += g.w + (KERN[c + s[i + 1]] || 0);
    return at;
  });
  return { d, w: x };
};

/** The box a change touches: from left of the first new digit to the right edge, down to the end of its light. */
const changeBox = (S: LiveState, P: LiveState): Box => {
  const was = plan(P.h, P.m), news = plan(S.h, S.m).filter((e) => !has(was, e)).map((e) => e.x);
  const x = Math.max(S.view[0], Math.min(...news, ...(was.length > S.h.length + 3 ? [0] : [])) - 260);
  return [x, S.view[1], S.view[2] - x, HALO[1] + HALO[3] - S.view[1]];
};

/** The one change from day to night, or back. Calm has none. */
const turns = (S: LiveState, t: number, P: LiveState | null) => !!P && t < FLIP && !S.calm && P.night !== S.night;
/** How far into the night the wall is, 0 to 1. Night is what the state says, never the hour. */
export function nightAmount(S: LiveState, t = Infinity, P: LiveState | null = null) {
  const k = turns(S, t, P) ? soft(t / FLIP) : 1;
  return S.night ? k : 1 - k;
}

// Calm swaps in one frame; a night flip is a change of its own; by night a new minute just appears.
export const span = (S: LiveState, P: LiveState) => (S.calm ? 0 : S.night !== P.night ? FLIP : S.night ? 0 : GLOW);

/** The Admin word over the night picture: the lab's warm ink. */
export const adminInk = "#bc754b";

export const digitBox = (day: { h: string; m: string }): Box => {
  const d = plan(day.h, day.m), x = d[0].x, last = d.at(-1)!;
  return [x, FEET - TALL, last.x + DIGITS[last.ch].w - x, TALL];
};

/** u between flat glyphs: the air the fixed centres leave by day. */
const GAP_FLAT = 40;

/** One line in whole digits, no roofs, real widths and ink-tight, centred on the day digits so the board's travel starts there. */
const flat = (h: string, m: string): FlatLayout => {
  const row = [...h, ":", ...m].map((ch) => ({ ch, ...DIGITS[ch] }));
  const span = row.reduce((a, g) => a + g.w + GAP_FLAT, -GAP_FLAT);
  const [bx, by, bw, bh] = digitBox({ h, m });
  const k = Math.min(1, bw / span), cap = TALL * k, left = bx + (bw - span * k) / 2, top = by + (bh - cap) / 2;
  let x = left;
  const glyphs = row.map((g) => {
    // FlatClock's translate(-50 -150) is cancelled here.
    const at = { d: g.d, x: x + 50 * k, y: top + cap + (150 - (g.ch === ":" ? UP : 0)) * k, sx: k, sy: k };
    x += (g.w + GAP_FLAT) * k;
    return at;
  });
  return { box: [left, top, span * k, cap], cap, stroke: 0, filled: true, dots: [], glyphs };
};

/** One mount's canvases and its photo. */
export function lastlightWall(doc: Document = document, open: () => HTMLImageElement = () => new Image()) {
  const paths: Record<string, Path2D> = {}, path = (d: string) => (paths[d] ||= new Path2D(d));
  const inks = new Map<string, HTMLCanvasElement>(), halos = new Map<string, HTMLCanvasElement>();
  let patches: (HTMLCanvasElement | null)[] = [];
  let city: HTMLCanvasElement | null = null, shown: HTMLCanvasElement | null = null;
  let mix: HTMLCanvasElement | null = null, grain: HTMLCanvasElement | null = null;
  let running: { img: HTMLImageElement; done: Promise<void>; timer: ReturnType<typeof setTimeout>; min: number } | null = null;
  /** The minute whose fetch or decode failed. */
  let failed = NaN;
  /** What is on the canvas, so a picture may paint only what has changed since. */
  let last: { S: LiveState; P: LiveState | null; w: number; h: number; city: unknown; t: number; lamp: number } | null = null;

  const sheet = (w: number, h: number) => {
    const el = doc.createElement("canvas");
    el.width = w;
    el.height = h;
    return el;
  };

  const load = (S: LiveState): Promise<void> | null => {
    if (city) return null;
    // The latest minute that asked, so a late failure waits out the minute it happens in.
    if (running) return (running.min = S.min), running.done;
    if (failed === S.min) return null;
    const img = open();
    img.src = PHOTO;
    const mine = () => running?.img === img;
    // A hung download never settles decode(), and emptying src is not sure to reject it.
    let timer!: ReturnType<typeof setTimeout>;
    const late = new Promise<never>((_, no) => (timer = setTimeout(() => no(new Error("decode timed out")), 60_000)));
    const done = Promise.race([img.decode(), late])
      .then(() => {
        clearTimeout(timer);
        if (!mine()) return void (img.src = "");
        const c = sheet(CITY[2] * 2, CITY[3] * 2);
        c.getContext("2d")!.drawImage(img, 0, 0);
        img.src = "";
        city = c;
        running = null;
      })
      .catch((e) => {
        clearTimeout(timer);
        if (mine()) {
          failed = running!.min;
          running = null;
        }
        img.src = "";
        throw e;
      });
    running = { img, done, timer, min: S.min };
    return done;
  };

  /** A digit at 1 px a u: drawn up on a Retina screen its edge is as soft as the photo's. */
  const inkOf = (ch: string, mode: Mode) => {
    let c = inks.get(ch + mode);
    if (c) return c;
    c = sheet(Math.ceil(DIGITS[ch].w) + 8, 440);
    const g = c.getContext("2d")!, up = ch === ":" ? UP : 0, [top, foot] = INK[mode];
    if (top === foot) g.fillStyle = top;
    else {
      const f = g.createLinearGradient(0, -TALL, 0, 0);
      f.addColorStop(0, top);
      f.addColorStop(1, foot);
      g.fillStyle = f;
    }
    g.translate(4, 430 - up);
    g.fill(path(DIGITS[ch].d));
    inks.set(ch + mode, c);
    return c;
  };

  /** A window with its lamp off: the same pixels, every lit one taken down to the wall round it. */
  const patchOf = (i: number) => {
    let c = patches[i];
    if (c) return c;
    const [x, y, w, h] = LAMPS[i], W = Math.round(w * 2), H = Math.round(h * 2);
    c = sheet(W, H);
    const g = c.getContext("2d", { willReadFrequently: true })!;
    g.drawImage(city!, (CITY[0] - x) * 2, (CITY[1] - y) * 2);
    const d = g.getImageData(0, 0, W, H), p = d.data, lum = (k: number) => p[k] * 0.3 + p[k + 1] * 0.6 + p[k + 2] * 0.1, all: [number, number][] = [];
    for (let k = 0; k < p.length; k += 4) all.push([lum(k), k]);
    all.sort((a, b) => a[0] - b[0]);
    const [lo, k0] = all[Math.floor(all.length * 0.2)], wall = [p[k0], p[k0 + 1], p[k0 + 2]];
    for (let k = 0; k < p.length; k += 4) {
      const e = Math.min((k / 4) % W, W - 1 - ((k / 4) % W), Math.floor(k / 4 / W), H - 1 - Math.floor(k / 4 / W));
      p[k + 3] = 255 * clamp((lum(k) - lo) / 40) * clamp(e / 2 + 0.2);
      p[k] = wall[0];
      p[k + 1] = wall[1];
      p[k + 2] = wall[2];
    }
    g.putImageData(d, 0, 0);
    return (patches[i] = c);
  };

  const haloOf = (h: string, m: string) => {
    const key = h + m;
    let c = halos.get(key);
    if (c) {
      halos.delete(key);
      halos.set(key, c);
      return c;
    }
    const [x, y, wide, high, q] = HALO, W = Math.ceil(wide / q), H = Math.ceil(high / q);
    c = sheet(W, H);
    const g = c.getContext("2d", { willReadFrequently: true })!;
    g.setTransform(1 / q, 0, 0, 1 / q, -x / q, -y / q);
    g.clip(path(OPEN));
    g.fillStyle = "#fff";
    for (const e of plan(h, m)) {
      g.save();
      g.translate(e.x, e.y);
      g.fill(path(DIGITS[e.ch].d));
      g.restore();
    }
    const d = g.getImageData(0, 0, W, H), a = new Float32Array(W * H);
    for (let i = 0; i < a.length; i++) a[i] = d.data[i * 4 + 3] / 255;
    const two = HAZE.map(([s]) => blur(a, W, H, s));
    for (let i = 0; i < a.length; i++) {
      const v = two[0][i] * HAZE[0][1] + two[1][i] * HAZE[1][1];
      for (let k = 0; k < 3; k++) d.data[i * 4 + k] = v * WARM[k];
      d.data[i * 4 + 3] = 255;
    }
    g.putImageData(d, 0, 0);
    halos.set(key, c);
    if (halos.size > 2) {
      const old = halos.keys().next().value!;
      halos.get(old)!.width = 0;
      halos.delete(old);
    }
    return c;
  };

  /** Halation on its way from one time to the next, mixed small so only one picture is ever drawn up to the full screen. */
  const between = (a: HTMLCanvasElement, b: HTMLCanvasElement, e: number) => {
    mix ||= sheet(a.width, a.height);
    const g = mix.getContext("2d")!;
    g.globalCompositeOperation = "source-over";
    g.globalAlpha = 1;
    g.fillStyle = "#000";
    g.fillRect(0, 0, a.width, a.height);
    g.globalCompositeOperation = "lighter";
    g.globalAlpha = 1 - e;
    g.drawImage(a, 0, 0);
    g.globalAlpha = e;
    g.drawImage(b, 0, 0);
    return mix;
  };

  /** One pass of grain, made once and never moved. */
  const grainOf = () => {
    if (grain) return grain;
    grain = sheet(512, 512);
    const c = grain.getContext("2d")!, d = c.createImageData(512, 512), n = new Float32Array(512 * 512);
    let s = 7;
    const r = () => {
      s = (s + 0x6d2b79f5) | 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    for (let k = 0; k < n.length; k++) n[k] = Math.sqrt(-2 * Math.log(r() + 1e-9)) * Math.cos(6.2832 * r());
    const at = (x: number, y: number) => n[(y & 511) * 512 + (x & 511)];
    for (let y = 0; y < 512; y++)
      for (let x = 0; x < 512; x++) {
        const v = at(x, y) * 0.5 + (at(x + 1, y) + at(x - 1, y) + at(x, y + 1) + at(x, y - 1)) * 0.25, k = (y * 512 + x) * 4, up = v > 0;
        d.data[k] = up ? 240 : 52;
        d.data[k + 1] = up ? 212 : 22;
        d.data[k + 2] = up ? 176 : 6;
        d.data[k + 3] = Math.min(70, Math.abs(v) * (up ? 23 : 30));
      }
    c.putImageData(d, 0, 0);
    return grain;
  };

  function draw(g: CanvasRenderingContext2D, S: LiveState, t = Infinity, P: LiveState | null = null) {
    // A photo that lands during a change waits for the sharp picture after it.
    if (t === Infinity) shown = city;
    const [x0, y0, x1, y1] = S.view, W = x1 - x0, { width, height } = g.canvas;
    const same = !!last && last.S === S && last.P === P && last.w === width && last.h === height && last.city === shown;
    const moving = !!P && t < GLOW && !S.calm && !S.night && !P.night, turning = turns(S, t, P), n = nightAmount(S, t, P);
    if (same && (moving || turning) && t > SWAP && t - last!.t < BEAT) return;
    // No window is on its way at night or while the light turns.
    const live = lamps(S), lamp = shown && !S.night && !moving && !turning ? live.now : -1;
    let only: number[] | null = null;
    if (same) {
      if (moving) only = changeBox(S, P!);
      else if (!P) {
        const i = lamp >= 0 ? lamp : last!.lamp;
        if (i < 0) return; // at rest with no window on its way, nothing has moved
        only = LAMPS[i];
      }
    }
    last = { S, P, w: width, h: height, city: shown, t, lamp };

    g.save();
    if (only) {
      // Out to whole device pixels, or the box leaves a seam.
      const k = width / W, x = Math.floor((only[0] - x0) * k) / k + x0, y = Math.floor(only[1] * k) / k;
      g.beginPath();
      g.rect(x, y, Math.ceil((only[0] + only[2] - x0) * k) / k + x0 - x, Math.ceil((only[1] + only[3]) * k) / k - y);
      g.clip();
    }
    // Without the photo the sky runs on into the ground, or a hard line would cross the digits.
    const top = SKY[0][0], drop = (shown ? SKY.at(-1)![0] : 700) - top, sky = g.createLinearGradient(0, top, 0, top + drop);
    for (const [y, r, gr, b] of SKY) sky.addColorStop((y - top) / drop, `rgb(${r},${gr},${b})`);
    if (!shown) sky.addColorStop(1, "#02060b");
    g.fillStyle = sky;
    g.fillRect(x0, y0, W, (shown ? 301 : y1) - y0);
    if (shown) {
      g.fillStyle = "#02060b";
      g.fillRect(x0, 301, W, y1 - 301);
      g.drawImage(shown, ...CITY);
      // Into the night the windows drift back to one fixed pattern, so none switches and none jumps.
      const base = n ? lamps({ ...S, calm: true }).off : null;
      live.off.forEach((q, i) => {
        const v = base ? (S.night && !turning ? base[i] : Math.round(q) * (1 - n) + base[i] * n) : q;
        if (v < 1 / 255) return;
        const [x, y, w, h] = LAMPS[i];
        g.globalAlpha = v;
        g.drawImage(patchOf(i), x, y, w, h);
      });
      g.globalAlpha = 1;
    }

    if (n) {
      g.globalCompositeOperation = "multiply";
      g.fillStyle = dim([156, 102, 92], n);
      g.fillRect(x0, y0, W, y1 - y0);
      if (shown) {
        g.fillStyle = dim([22, 36, 54], n);
        g.fill(path(ASLEEP), "evenodd");
      }
      g.globalCompositeOperation = "source-over";
    }
    if (n < 1) {
      const e = moving ? soft(t / GLOW) : 1;
      g.globalCompositeOperation = "lighter";
      g.globalAlpha = 1 - n;
      g.drawImage(e < 1 ? between(haloOf(P!.h, P!.m), haloOf(S.h, S.m), e) : haloOf(S.h, S.m), HALO[0], HALO[1], HALO[2], HALO[3]);
      g.globalAlpha = 1;
      g.globalCompositeOperation = "source-over";
    }

    if (!moving && mix) {
      mix.width = mix.height = 0;
      mix = null;
    }

    const is = plan(S.h, S.m), was = moving ? plan(P!.h, P!.m) : [], need = new Set<string>();
    if (!only || only[1] < FEET) {
      g.save();
      // Without the photo there are no roofs, so nothing cuts the time.
      if (shown) g.clip(path(OPEN));
      if (n) {
        // Behind the same roofs, smaller: place and size ease together.
        g.translate(NIGHT_AT[0] * n, NIGHT_AT[1] * n);
        g.scale(1 - (1 - SMALL) * n, 1 - (1 - SMALL) * n);
      }
      if (moving && t < AFTER) {
        g.globalCompositeOperation = "lighter";
        g.fillStyle = `rgba(${RED},${(1 - soft(t / AFTER)).toFixed(3)})`;
        for (const o of was)
          if (!has(is, o)) {
            g.save();
            g.translate(o.x, o.y);
            g.fill(path(DIGITS[o.ch].d));
            g.restore();
          }
        g.globalCompositeOperation = "source-over";
      }
      // The lamp strikes: at once bright enough to cover the old digit's shape, then full.
      const strike = 0.8 + 0.2 * clamp(t / SWAP);
      // Day lies whole under the night as it comes over.
      const lights: [Mode, number][] = [["day", n < 1 ? 1 : 0], ["night", n]];
      for (const d of is)
        for (const [mode, q] of lights) {
          if (!q) continue;
          const c = inkOf(d.ch, mode);
          need.add(d.ch + mode);
          g.globalAlpha = (moving && !has(was, d) ? strike : 1) * q;
          g.drawImage(c, d.x - 4, FEET - 430, c.width, c.height);
        }
      g.restore();
      for (const [key, c] of inks)
        if (!need.has(key)) {
          c.width = c.height = 0;
          inks.delete(key);
        }
    }

    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = g.createPattern(grainOf(), "repeat")!;
    g.globalAlpha = 1 - 0.45 * n;
    g.fillRect(0, 0, width, height);
    g.restore();

    const line = set(words(S));
    g.fillStyle = `rgb(${LINE.day.map((v, i) => Math.round(v + (LINE.night[i] - v) * n)).join(",")})`;
    for (const [d, x] of line.d) {
      g.save();
      g.translate(1133 - line.w + x, 716);
      g.fill(path(d));
      g.restore();
    }
    g.restore();
  }

  /** The next minute's haze, made in the quiet half of this one so the change has none to make. Never during a window,
   *  nor a second after one, which also keeps it out of the 420 ms after a return from the board. */
  const prep = (S: LiveState) => {
    if (S.night || S.sec < 30 || busy(S, 1)) return;
    const [h, m] = ahead(S);
    if (!halos.has(h + m)) haloOf(h, m);
  };

  /** ms until the next picture at rest: the next window or the haze still owed, or nothing until the minute. */
  const next = (S: LiveState) => {
    if (S.night) return Infinity;
    // From second 30, and a second after any paint.
    const owed = halos.has(ahead(S).join("")) ? Infinity : Math.max(1000, (30 - S.sec) * 1000);
    if (S.calm || !city) return owed;
    if (busy(S, 0.07)) return 1000 / 15;
    return Math.min(owed, ...AT.map((a) => (a - into(S)) * 1000).filter((d) => d > 0));
  };

  const free = () => {
    if (running) {
      clearTimeout(running.timer);
      running.img.src = "";
    }
    running = null;
    failed = NaN;
    for (const c of [city, mix, grain, ...inks.values(), ...halos.values(), ...patches]) if (c) c.width = c.height = 0;
    city = shown = mix = grain = null;
    inks.clear();
    halos.clear();
    patches = [];
    last = null;
  };

  return {
    draw, next, prep, span, digitBox, adminInk, load, free,
    /** For the loader list: the photo, if it comes within 3 s, is decoded before the scene first shows. */
    async preload() {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<void>((done) => (timer = setTimeout(done, 3000)));
      await Promise.race([load({ min: -1 } as LiveState)?.catch(() => {}), late]);
      clearTimeout(timer);
    },
  };
}

/** The whole face: the scene, and the flat numerals the board and the picker use. */
export function lastlightFace(doc: Document = document, open?: () => HTMLImageElement): LiveFace & { preload(): Promise<void> } {
  const wall = lastlightWall(doc, open);
  return { adminInk, apart: true, flat, digitBox, preload: wall.preload, mount: (io: SceneIo) => liveScene(io, wall) };
}

/** For the loader list: the photo is decoded, if it comes within 3 s, before the scene first shows. */
export async function loadLastlight(doc?: Document, open?: () => HTMLImageElement) {
  const face = lastlightFace(doc, open);
  await face.preload();
  return face;
}
