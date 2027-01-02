/** Cursor: one line of pixel digits and a cursor that waits after them, ported from the lab. The picture is laid out in
 *  whole device pixels from the canvas' own size; the digits are Jersey 10 read into cells (../fonts/cursor.OFL.txt). */
import { fitStage, type Box, type FaceBase, type FlatLayout, type LiveFace, type SceneIo } from "../engine.ts";
import { canvasRatio, liveScene, type LiveSpec, type LiveState } from "../live.ts";

export const GLYPH: Record<string, string[]> = {
  "0":[" #### ","######","##  ##","##  ##","##  ##","##  ##","##  ##","##  ##","######"," #### "],
  "1":["###","###"," ##"," ##"," ##"," ##"," ##"," ##"," ##"," ##"],
  "2":[" ##### ","#######","##   ##","    ###","   ### ","  ###  "," ###   ","###    ","#######","#######"],
  "3":[" ##### ","#######","##   ##","     ##","  #### ","  #### ","     ##","##   ##","#######"," ##### "],
  "4":["    ##","   ###","  ####"," ## ##","##  ##","##  ##","######","######","    ##","    ##"],
  "5":["######","######","##    ","##    ","##### "," #####","    ##","##  ##","######"," #### "],
  "6":[" ##### ","#######","##   ##","##     ","###### ","#######","##   ##","##   ##","#######"," ##### "],
  "7":["######","######","    ##","    ##","   ###","  ### ","  ### ","  ##  ","  ##  ","  ##  "],
  "8":[" ##### ","#######","##   ##","##   ##"," ##### ","#######","##   ##","##   ##","#######"," ##### "],
  "9":[" ##### ","#######","##   ##","##   ##","#######"," ######","     ##","##   ##","#######"," ##### "],
  ":":["  ","  ","##","##","  ","  ","  ","  ","##","##"],
};

// One unit (u) is one font pixel: P device pixels, a multiple of 4, so a quarter unit (the ground's square) is whole too.
export const DAY = { lo: "#073b36", hi: "#0a403a", ink: "#f1ecd8", cur: "#ff5f3a", dark: "#04211e", line: "#f1ecd8" };
export const NIGHT = { lo: "#010303", hi: "#020706", ink: "#49402f", cur: "#36160d", dark: "#010303", line: "#695d45" };
type Ink = typeof DAY;
const HOLD = 400, ROW = 5000, FADE = 4000; // ms: the jump, one row of the cursor, day to night
// where each slot starts in u, and its width: hour tens, hour, colon, minute tens, minute; the cursor parks after them
const SLOT = [[0, 3], [4, 7], [12, 2], [15, 7], [23, 7]], PARK = 31, ROWWIDE = 35, CURSOR = 4, TALL = 12;

const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const mix = (a: string, b: string, k: number) => { const x = rgb(a), y = rgb(b); return "#" + x.map((v, i) => Math.round(v + (y[i] - v) * k).toString(16).padStart(2, "0")).join(""); };
const late = (S: LiveState) => S.night;
// 0 by day, 1 at night; a flip fades over the change
const dim = (S: LiveState, t: number, P: LiveState | null) => {
  const k = P && !S.calm && late(P) !== late(S) ? Math.min(1, Math.max(0, t / FADE)) : 1;
  return late(S) ? k : 1 - k;
};
const ink = (S: LiveState, t: number, P: LiveState | null): Ink => {
  const k = Math.round(dim(S, t, P) * 96) / 96;
  return Object.fromEntries((Object.keys(DAY) as (keyof Ink)[]).map((n) => [n, mix(DAY[n], NIGHT[n], k)])) as Ink;
};

const chars = (h: string, m: string) => [h.length > 1 ? h[0] : "", h.at(-1)!, ":", m[0], m[1]];
// one-digit hours leave the tens cell out and move 2 u left, which centres them; every digit changes at 9:59 and at 12:59, so no kept digit ever moves
const shift = (h: string) => (h.length > 1 ? 0 : -2);
// a narrow digit stands on whole units in its cell: a 1 in the middle, the hour's others against the colon
const inset = (ch: string, i: number) => { const spare = SLOT[i][1] - GLYPH[ch][0].length; return ch === "1" ? spare >> 1 : i === 1 ? spare : 0; };
const plays = (S: LiveState, P: LiveState | null) => !!P && !S.calm && !late(S) && !late(P); // the cursor only jumps by day

const size = (W: number, H: number) => {
  const P = Math.max(4, Math.floor(Math.min(W / 2360, H / 1640) * 15) * 4);
  return { P, x: Math.round((W - ROWWIDE * P) / 2), y: Math.round(H / 2) - 6 * P, text: Math.round(H / 24) };
};
/** The date and the weather, in `max` letters: the date gives up its long words first. */
const words = (S: LiveState, max: number) => {
  const [week, day, month] = S.date.split(" ");
  const weather = [S.temp, S.sky].filter(Boolean).join(" ");
  const dates = [S.date, `${week.slice(0, 3)} ${day} ${month}`, `${week.slice(0, 3)} ${day} ${month.slice(0, 3)}`];
  const lines = dates.map((d) => [d, weather].filter(Boolean).join("  ").toLowerCase());
  return lines.find((l) => l.length <= max) ?? lines[2];
};

export interface Rect { x: number; y: number; w: number; h: number; fill: string; part: number | "jump" | "cursor" }
/** Everything on the wall: rectangles in device pixels and one line of text flush with the first digit. */
export const scene = (S: LiveState, W: number, H: number, t = Infinity, P: LiveState | null = null) => {
  const A = ink(S, t, P), G = size(W, H), u = G.P, rects: Rect[] = [];
  const put = (x: number, y: number, w: number, h: number, fill: string, part: Rect["part"]) => rects.push({ x: G.x + x * u, y: G.y + y * u, w: w * u, h: h * u, fill, part });
  const now = chars(S.h, S.m), dx = shift(S.h), jump = t < HOLD && plays(S, P);
  let from = 9;
  if (jump) {
    const old = chars(P!.h, P!.m);
    from = now.findIndex((c, i) => c !== old[i]);
    const whole = S.h.length !== P!.h.length, a = whole ? 0 : SLOT[from][0] + dx, b = 30 + (whole ? 0 : dx);
    put(a - 0.5, -1, b - a + 1, TALL, A.cur, "jump");
    if (whole) from = 0;
  }
  now.forEach((ch, i) => {
    if (ch) GLYPH[ch].forEach((row, y) => {
      for (let x = 0; x < row.length; x++)
        if (row[x] === "#") {
          let n = 1;
          while (row[x + n] === "#") n++;
          put(SLOT[i][0] + dx + inset(ch, i) + x, y, n, 1, i >= from ? A.dark : A.ink, i);
          x += n;
        }
    });
  });
  if (!jump) {
    const rows = S.calm ? TALL : Math.min(TALL, 1 + Math.floor((S.sec * 1000) / ROW));
    put(PARK + dx, TALL - 1 - rows, CURSOR, rows, A.cur, "cursor");
  }
  const x = G.x + (now[0] ? 0 : SLOT[1][0] + dx + inset(now[1], 1)) * u;
  // Geist Mono is 0.6 em a letter.
  return { A, G, rects, text: { str: words(S, Math.floor((W - x) / (0.6 * G.text))), x, y: G.y + 15 * u, size: G.text, fill: A.line } };
};

// The ground: the second green thins out upwards in squares of a quarter unit, and ends below the cursor's foot.
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const lit = (i: number, j: number, n: number) => { const d = Math.max(0, (j / n - 0.69) / 0.28); return d * 16 > BAYER[(j & 3) * 4 + (i & 3)] + 0.5; };

/** The ground is a small picture, made again only when its greens or the canvas change. */
export function ground(doc: Document) {
  let soil: HTMLCanvasElement | null = null;
  let was = "";
  return {
    draw(g: CanvasRenderingContext2D, A: Ink, W: number, H: number, P: number, gx: number, gy: number) {
      const q = P / 4, x = (gx % q) - q, y = (gy % q) - q, w = Math.ceil((W - x) / q), h = Math.ceil((H - y) / q), key = [A.lo, A.hi, W, H].join();
      if (key !== was) {
        soil ||= doc.createElement("canvas");
        soil.width = w;
        soil.height = h;
        const c = soil.getContext("2d")!, px = c.createImageData(w, h), lo = rgb(A.lo), hi = rgb(A.hi);
        for (let j = 0, i = 0; j < h; j++)
          for (let k = 0; k < w; k++, i += 4) {
            const v = lit(k, j, h) ? hi : lo;
            px.data[i] = v[0];
            px.data[i + 1] = v[1];
            px.data[i + 2] = v[2];
            px.data[i + 3] = 255;
          }
        c.putImageData(px, 0, 0);
        was = key;
      }
      g.drawImage(soil!, x, y, w * q, h * q);
    },
    free() {
      if (soil) soil.width = soil.height = 0;
      soil = null;
      was = "";
    },
  };
}

/** `t` = ms since the minute changed; `P` = the minute before, while `t` matters. */
export const draw = (c: CanvasRenderingContext2D, S: LiveState, t: number, P: LiveState | null, family: string, soil: ReturnType<typeof ground>) => {
  const W = c.canvas.width, H = c.canvas.height, s = scene(S, W, H, t, P);
  c.save();
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.imageSmoothingEnabled = false;
  soil.draw(c, s.A, W, H, s.G.P, s.G.x, s.G.y);
  for (const r of s.rects) {
    c.fillStyle = r.fill;
    c.fillRect(r.x, r.y, r.w, r.h);
  }
  c.fillStyle = s.text.fill;
  c.font = `500 ${s.text.size}px ${family}`;
  c.fillText(s.text.str, s.text.x, s.text.y);
  c.restore();
};

/** A glyph's cells as outlines: each cell's open edges, clockwise, chained into loops, so holes wind the other way. */
const outline = (rows: string[]) => {
  const on = (x: number, y: number) => rows[y]?.[x] === "#";
  const edges: string[][] = [];
  const add = (a: number, b: number, c: number, d: number) => edges.push([`${a} ${b}`, `${c} ${d}`]);
  rows.forEach((row, y) => [...row].forEach((_, x) => {
    if (!on(x, y)) return;
    if (!on(x, y - 1)) add(x, y, x + 1, y);
    if (!on(x + 1, y)) add(x + 1, y, x + 1, y + 1);
    if (!on(x, y + 1)) add(x + 1, y + 1, x, y + 1);
    if (!on(x - 1, y)) add(x, y + 1, x, y);
  }));
  let d = "";
  while (edges.length) {
    let [start, to] = edges.pop()!;
    d += `M${start}`;
    while (to !== start) {
      d += `L${to}`;
      to = edges.splice(edges.findIndex((e) => e[0] === to), 1)[0][1];
    }
    d += "Z";
  }
  return d;
};

/** The screen the host draws on; node has none, so the iPad. */
const screen = () => {
  const w = globalThis.window;
  return w ? { vw: w.innerWidth, vh: w.innerHeight, dpr: w.devicePixelRatio || 1 } : { vw: 1180, vh: 820, dpr: 2 };
};

/** The digits as one line for the board and 10 pm. The picture ignores the stage, so its place in stage units is worked
 *  back from the screen: the board's travel then starts and ends on the canvas' own digits. */
const flat: FaceBase["flat"] = (h, m): FlatLayout => {
  const { vw, vh, dpr } = screen();
  const ratio = canvasRatio(vw, vh, dpr), W = Math.floor(vw * ratio), H = Math.floor(vh * ratio), G = size(W, H), { s, ox } = fitStage(vw, vh);
  const u = (G.P * vw) / W / s, left = ((G.x * vw) / W - ox) / s, top = (G.y * vh) / H / s, dx = shift(h);
  const cells = chars(h, m).flatMap((ch, i) => (ch ? [{ ch, col: SLOT[i][0] + dx + inset(ch, i) }] : []));
  const first = cells[0].col, last = cells.at(-1)!;
  return {
    box: [left + first * u, top, (last.col + GLYPH[last.ch][0].length - first) * u, 10 * u], cap: 10 * u, stroke: 0, filled: true, dots: [],
    // FlatClock's translate(-50 -150) is cancelled here.
    glyphs: cells.map(({ ch, col }) => ({ d: outline(GLYPH[ch]), x: left + (col + 50) * u, y: top + 150 * u, sx: u, sy: u })),
  };
};
const digitBox = (day: { h: string; m: string }): Box => flat(day.h, day.m).box;

export const cursorSpec: Pick<LiveSpec, "span" | "next"> = {
  // A night flip fades; a new minute jumps by day; anything else swaps in one frame.
  span: (S, P) => (S.calm ? 0 : late(S) !== late(P) ? FADE : plays(S, P) ? HOLD : 0),
  next: (S) => (S.calm ? Infinity : Math.ceil(ROW - ((S.sec * 1000) % ROW))),
};

export function cursorFace(family: string): LiveFace {
  return {
    adminInk: "#968564",
    flat,
    digitBox,
    mount: (io: SceneIo) => {
      const soil = ground(io.doc);
      return liveScene(io, { draw: (g, S, t, P) => draw(g, S, t, P, family, soil), ...cursorSpec, digitBox, free: soil.free });
    },
  };
}
