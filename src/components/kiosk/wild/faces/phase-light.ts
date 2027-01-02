/** Phase's figure: one closed curve, swept through a short arc of phase, added up as light. A port of the lab's code, sums
 *  unchanged. Every hour is a sum of waves n = 0..5 in t, so one figure opens into the next by blending the sums. */
const TAU = Math.PI * 2, NMAX = 5;
export const clamp = (v: number) => Math.min(1, Math.max(0, v));
export const smooth = (v: number) => {
  v = clamp(v);
  return v * v * (3 - 2 * v);
};
export const hex = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

/** a, b: waves across and down; r: size; tall: height to width; sweep: arc of phase (rad); open, curl: how the sweep
 *  breathes in; k: lean of the waves; e, q: a slow second wave across; tilt (rad); x, y: centre; p: phase at :00; light:
 *  exposure; s: where t starts, chosen so no opening pinches. */
export interface Knot { a: number; b: number; r: number; tall: number; sweep: number; open: number; curl: number; k: number; e: number; q: number; tilt: number; x: number; y: number; p: number; light: number; s: number; v?: number }
/** By hour % 12. */
export const KNOTS: Knot[] = [
  { a:3, b:4, r:452, tall:0.61, sweep:0.55, open:0.19, curl:1.34, k:0.14, e:0, q:4.59, tilt:0.55, x:338.17, y:255, p:0.83, light:1, s:0 },
  { a:1, b:3, r:629.52, tall:0.67, sweep:1.01, open:0.27, curl:2.43, k:0.21, e:0.26, q:3.37, tilt:0.12, x:132, y:216, p:1.81, light:1, s:4.451 },
  { a:2, b:3, r:676.49, tall:0.73, sweep:0.56, open:0.4, curl:2.76, k:0.16, e:0, q:2.15, tilt:-0.18, x:185, y:292, p:2.29, light:1, s:0 },
  { a:1, b:2, r:496, tall:0.78, sweep:1.66, open:0.56, curl:1.29, k:0.4, e:0.11, q:0.41, tilt:0.58, x:335, y:223, p:2.84, light:1, s:5.76 },
  { a:3, b:4, r:522, tall:0.69, sweep:0.56, open:0.16, curl:2.88, k:0.36, e:0.18, q:1.66, tilt:0.41, x:296, y:218, p:1.64, light:1, s:0 },
  { a:1, b:3, r:558.89, tall:0.74, sweep:0.67, open:0.28, curl:2.08, k:0.45, e:0.21, q:3.04, tilt:-0.11, x:242, y:358, p:4.25, light:1, s:2.88 },
  { a:2, b:3, r:627.13, tall:-0.59, sweep:0.52, open:0.2, curl:2.89, k:0.3, e:0, q:4.15, tilt:-0.28, x:232, y:434, p:1.42, light:1, s:1.833 },
  { a:1, b:2, r:564.94, tall:0.62, sweep:2.25, open:0.39, curl:2.09, k:0.16, e:0, q:1.07, tilt:-0.6, x:277, y:490, p:0.91, light:1, s:2.88 },
  { a:2, b:3, r:547.59, tall:0.78, sweep:1.55, open:0.28, curl:2.76, k:0.39, e:0, q:0.02, tilt:-0.11, x:339, y:334, p:4.93, light:1, s:0 },
  { a:1, b:3, r:565.38, tall:0.65, sweep:0.79, open:0.42, curl:1.74, k:0.36, e:0.17, q:2.13, tilt:-0.5, x:254, y:481, p:2.2, light:1, s:0 },
  { a:2, b:3, r:540, tall:0.79, sweep:0.5, open:0.59, curl:1.62, k:0.28, e:0, q:2.49, tilt:0.17, x:323, y:221, p:3.03, light:1, s:4.189 },
  { a:1, b:2, r:598.43, tall:0.64, sweep:1.17, open:0.2, curl:2.77, k:0.17, e:0, q:4.2, tilt:-0.07, x:302, y:370, p:2.12, light:1, s:0 },
];
/** [figure, turn (rad), share]. */
export type Mix = [Knot, number, number][];

// Coefficients of cos(nt), sin(nt) for x and y at place u of the sweep.
const rowOf = (K: Knot, turn: number, u: number, out: Float64Array, m: number) => {
  const p = turn + K.p + u * K.sweep, r = m * K.r * (1 - K.open + K.open * Math.cos(u * K.curl));
  const add = (o: number, n: number, A: number, ph: number) => {
    if (n < 0) { n = -n; ph = -ph; A = -A; }
    out[o + n * 2] += A * Math.sin(ph);
    out[o + n * 2 + 1] += A * Math.cos(ph);
  };
  const ct = Math.cos(K.tilt || 0), st = Math.sin(K.tilt || 0), S = K.s || 0;
  const put = (ax: number, ay: number, n: number, A: number, ph: number) => {
    add(0, n, A * ax, ph + n * S);
    add(12, n, A * ay, ph + n * S);
  };
  put(ct, st, K.a, r, p);
  if (K.e) put(ct, st, 1, r * K.e, p * 0.5 + K.q);
  const Y = r * K.tall;
  put(-st, ct, K.b, Y * (1 - K.k), K.v || 0);
  put(-st, ct, K.b + 1, (Y * K.k) / 2, u + (K.v || 0));
  put(-st, ct, K.b - 1, (Y * K.k) / 2, -u + (K.v || 0));
  out[0] += m * K.x;
  out[12] += m * K.y;
};

const tables: Record<number, Float32Array> = {};
const tableOf = (N: number) =>
  (tables[N] ||= (() => {
    const T = new Float32Array(N * 10);
    for (let i = 0; i < N; i++)
      for (let n = 1; n <= NMAX; n++) {
        T[i * 10 + n * 2 - 2] = Math.cos(((n * i) / N) * TAU);
        T[i * 10 + n * 2 - 1] = Math.sin(((n * i) / N) * TAU);
      }
    return T;
  })());

/** [x, y, w, h] in u. */
export type Rect = [number, number, number, number];

/** `den` covers `view` at `s` pixels a unit. Returns rows(from, to), so the caller slices. */
export function beam(mix: Mix, den: Float32Array, W: number, H: number, view: Rect, s: number, rows: number, N: number) {
  // The same light whatever the sample count.
  const T = tableOf(N), C = new Float64Array(24), D = new Float64Array(24), light = (mix.reduce((a, [K, , m]) => a + m * K.light, 0) * 9e5 * s * s) / (rows * N);
  return (from: number, to: number) => {
    for (let j = from; j < to; j++) {
      const u = (j + 0.5) / rows, o = (((j * 0.6180339887498949) % 1) / N) * TAU;
      C.fill(0);
      for (const [K, turn, m] of mix) rowOf(K, turn, u, C, m);
      for (const q of [0, 12])
        for (let n = 0; n <= NMAX; n++) {
          const c = C[q + n * 2], d = C[q + n * 2 + 1], x = Math.cos(n * o), y = Math.sin(n * o);
          D[q + n * 2] = (c * x + d * y) * s;
          D[q + n * 2 + 1] = (d * x - c * y) * s;
        }
      const x0 = D[0] - view[0] * s, y0 = D[12] - view[1] * s, w = light * (0.3 + 0.7 * u * u) * Math.min(1, u * 14, (1 - u) * 400);
      const a1 = D[2], b1 = D[3], a2 = D[4], b2 = D[5], a3 = D[6], b3 = D[7], a4 = D[8], b4 = D[9], a5 = D[10], b5 = D[11], e1 = D[14], f1 = D[15], e2 = D[16], f2 = D[17], e3 = D[18], f3 = D[19], e4 = D[20], f4 = D[21], e5 = D[22], f5 = D[23];
      for (let i = 0, k = 0; i < N; i++, k += 10) {
        const c1 = T[k], s1 = T[k + 1], c2 = T[k + 2], s2 = T[k + 3], c3 = T[k + 4], s3 = T[k + 5], c4 = T[k + 6], s4 = T[k + 7], c5 = T[k + 8], s5 = T[k + 9];
        const x = x0 + a1 * c1 + b1 * s1 + a2 * c2 + b2 * s2 + a3 * c3 + b3 * s3 + a4 * c4 + b4 * s4 + a5 * c5 + b5 * s5, y = y0 + e1 * c1 + f1 * s1 + e2 * c2 + f2 * s2 + e3 * c3 + f3 * s3 + e4 * c4 + f4 * s4 + e5 * c5 + f5 * s5;
        if (x < 0 || y < 0 || x >= W - 1 || y >= H - 1) continue;
        const X = x | 0, Y = y | 0, fx = x - X, fy = y - Y, q = Y * W + X, lo = w * (1 - fy), hi = w * fy;
        den[q] += lo * (1 - fx);
        den[q + 1] += lo * fx;
        den[q + W] += hi * (1 - fx);
        den[q + W + 1] += hi * fx;
      }
    }
  };
}

/** How light becomes colour, and how far the figure stands back where the time is. */
export interface Tones { ramp: string[]; calm: number; g: number; e: number }

const SHADES = 2048, FULL = 7;
const tints: Record<string, Uint32Array> = {}; // light 0..FULL -> colour, little-endian RGBA, shared by every picture of one look
const tintOf = (L: Tones) =>
  (tints[L.ramp.join()] ||= (() => {
    const R = L.ramp.map(hex), T = new Uint32Array(SHADES + 8);
    for (let i = 0; i < T.length; i++) {
      const t = Math.pow(1 - Math.exp((-Math.min(i, SHADES) / SHADES) * FULL * L.e), L.g) * (R.length - 1), j = Math.min(R.length - 2, t | 0);
      const c = R[j].map((v, q) => Math.round(v + (R[j + 1][q] - v) * (t - j)));
      T[i] = 0xff000000 | (c[2] << 16) | (c[1] << 8) | c[0];
    }
    return T;
  })());
// Still, seeded grain of a few shades, to hide the steps in the dark.
const grain = (() => {
  let s = 20270102;
  const G = new Float32Array(4096);
  for (let i = 0; i < 4096; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) | 0;
    G[i] = (s >>> 0) / 4294967296;
  }
  return G;
})();
// One wide, soft field that never depends on the digits, so it cannot show as a box or change with a minute.
const calmX = (x: number) => smooth((x - 150) / 330), calmY = (y: number) => smooth((y - 60) / 230) * smooth((790 - y) / 210);

/** Rows y0..y1 of the picture: the light, held back behind the time (folds more than veils), to colour. The outermost pixels
 *  only catch half their light, so they copy their neighbours. */
export function tint(den: Float32Array, px: Uint32Array, W: number, y0: number, y1: number, view: Rect, s: number, L: Tones) {
  const T = tintOf(L), H = den.length / W, cx = new Float32Array(W), k = SHADES / FULL;
  for (let x = 0; x < W; x++) cx[x] = L.calm * calmX(view[0] + x / s);
  for (let y = y0, o = 0; y < y1; y++) {
    const cy = calmY(view[1] + y / s), g = (y * 1597) & 4095, row = Math.min(H - 2, Math.max(1, y)) * W;
    for (let x = 0; x < W; x++, o++) {
      const v = den[row + Math.min(W - 2, Math.max(1, x))], h = cx[x] * cy;
      px[o] = T[v === 0 ? 0 : Math.min(SHADES, ((v * (1 - h)) / (1 + 0.4 * h * v)) * k * (0.97 + 0.06 * grain[(g + x * 7) & 4095])) | 0];
    }
  }
}

const BAND = 12;
/** Paints one picture into a canvas, in pieces small enough to stop between. `den` is at least W x H. */
export function* paint(cv: HTMLCanvasElement, den: Float32Array, mix: Mix, L: Tones, view: Rect, s: number, [rows, N]: readonly number[]) {
  const W = Math.round(view[2] * s), H = Math.round(view[3] * s), D = den.subarray(0, W * H), add = beam(mix, D, W, H, view, s, rows, N);
  D.fill(0);
  yield;
  for (let j = 0; j < rows; j += 10) {
    add(j, Math.min(rows, j + 10));
    yield;
  }
  if (cv.width !== W || cv.height !== H) {
    cv.width = W;
    cv.height = H;
  }
  const c = cv.getContext("2d")!, im = c.createImageData(W, BAND), px = new Uint32Array(im.data.buffer);
  for (let y = 0; y < H; y += BAND) {
    const e = Math.min(H, y + BAND);
    tint(D, px, W, y, e, view, s, L);
    c.putImageData(im, 0, y, 0, 0, W, e - y);
    yield;
  }
}
