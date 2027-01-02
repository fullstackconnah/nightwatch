/** What the picture clocks share, ported from the lab. Only what a shipped face uses. */

/** Slab numerals, 100 x 300, as stroked paths; indexed by digit. */
export const SLAB = ["M0 50Q0 0 50 0Q100 0 100 50L100 250Q100 300 50 300Q0 300 0 250Z", "M2 0L66 0L66 334", "M0 92L0 50Q0 0 50 0Q100 0 100 50L100 92Q100 128 62 162L34 188Q0 220 0 262L0 300L134 300", "M0 88L0 50Q0 0 50 0Q100 0 100 50L100 100Q100 146 54 146L28 146M54 146Q100 146 100 196L100 250Q100 300 50 300Q0 300 0 250L0 212", "M30 -34L0 212L134 212M88 104L88 334", "M134 0L0 0L0 128L50 128Q100 128 100 180L100 250Q100 300 50 300Q0 300 0 250L0 212", "M100 88L100 50Q100 0 50 0Q0 0 0 50L0 250Q0 300 50 300Q100 300 100 250L100 186Q100 136 50 136L0 136", "M-34 0L100 0L100 58Q100 92 84 130Q50 216 50 334", "M50 146Q4 146 4 100L4 48Q4 0 50 0Q96 0 96 48L96 100Q96 146 50 146Q0 146 0 196L0 250Q0 300 50 300Q100 300 100 250L100 196Q100 146 50 146Z", "M0 212L0 250Q0 300 50 300Q100 300 100 250L100 50Q100 0 50 0Q0 0 0 50L0 114Q0 164 50 164L100 164"];

/** Strokes a numeral centred on (x, y), scaled. `h` is the path's own height. */
export function pen(g: CanvasRenderingContext2D, d: string, x: number, y: number, sx: number, sy: number, h: number, width: number) {
  g.save();
  g.translate(x, y);
  g.scale(sx, sy);
  g.translate(-50, -h / 2);
  g.lineWidth = width;
  g.lineJoin = "miter";
  g.lineCap = "butt";
  g.miterLimit = 6;
  g.stroke(new Path2D(d));
  g.restore();
}

/** Cells of h:mm: fixed digit pitch, so a changing minute never moves its neighbours. */
export function row(h: string, m: string, pitch: number, colon: number, cx: number, y: number) {
  const n = h.length;
  const w = (n + 2) * pitch + colon;
  const x0 = cx - w / 2;
  const cells = [...h, ...m].map((ch, i) => ({ ch, x: x0 + i * pitch + (i >= n ? colon : 0) + pitch / 2, y }));
  return { x0, w, colon: x0 + n * pitch + colon / 2, cells };
}

/** True once the font is there. An empty list means its CSS is not registered yet: ask again for up to 4 s. */
export async function fontArrives(load: () => Promise<ArrayLike<unknown>>, wait = (ms: number) => new Promise<unknown>((done) => setTimeout(done, ms))) {
  try {
    for (let tries = 0; ; tries++) {
      if ((await load()).length) return true;
      if (tries === 40) return false;
      await wait(100);
    }
  } catch {
    return false;
  }
}

/** The same numbers every time for the same seed. */
export function rng(seed: number) {
  let s = Math.imul(seed + 1, 2654435761) >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
