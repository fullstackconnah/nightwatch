// Track 08's rainbow, from the lab. A disc's track is a grating of 1,600 nm: at a point on it, the colour that reaches the
// eye is the one whose wavelength fits the path from the lamp (a tube) to the eye (EYE u in front of the hole). The first
// order is on the lamp's side; across the hole the path is longer and orders 2 and 3 overlap: the faint answer.
export const IN = 196, OUT = 484, END = 328, FIELD = 20; // u; FIELD: half the fan, degrees
/** The light is baked from here and the clear ring filled over it as an arc, so the canvas smooths the ring's edge. */
export const FROM = IN - 4;

const RAD = Math.PI / 180, EYE = 1100, BACK = 0.1;
const TUBE = (a: number) => 0.597 * (1 + 0.07 * a + 0.12 * a * a);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
export const smooth = (x: number) => {
  x = clamp(x);
  return x * x * (3 - 2 * x);
};

// CIE 1931, fit by Wyman 2013.
const bell = (x: number, a: number, b: number, c: number) => Math.exp(-0.5 * ((x - a) / (x < a ? b : c)) ** 2);
const wave = (l: number) => [
  1.056 * bell(l, 599.8, 37.9, 31) + 0.362 * bell(l, 442, 16, 26.7) - 0.065 * bell(l, 501.1, 20.4, 26.2),
  0.821 * bell(l, 568.8, 46.9, 40.5) + 0.286 * bell(l, 530.9, 16.3, 31.1),
  1.217 * bell(l, 437, 11.8, 36) + 0.681 * bell(l, 459, 26, 13.8),
];

// Each colour of 350..850 nm: spread a little (a real lamp), into sRGB, just enough white to bring it in range, and the dim
// ends lifted; a little white keeps pure blue from a dark line.
const hue: number[][] = [];
function* table() {
  while (hue.length < 501) {
    const i = hue.length;
    let X = 0, Y = 0, Z = 0, n = 0;
    for (let j = -60; j <= 60; j += 4) {
      const g = Math.exp(-0.5 * (j / 20) ** 2), c = wave(350 + i + j);
      X += g * c[0]; Y += g * c[1]; Z += g * c[2]; n += g;
    }
    const q = [3.2406 * X - 1.5372 * Y - 0.4986 * Z, -0.9689 * X + 1.8758 * Y + 0.0415 * Z, 0.0557 * X - 0.204 * Y + 1.057 * Z].map((v) => v / n);
    const lo = Math.min(0, ...q) * 0.6, p = q.map((v) => Math.max(0, v - lo)), m = Math.max(...p, 1e-9);
    const u = 0.015 + (0.05 * Math.max(0, p[2] - Math.max(p[0], p[1]))) / m;
    hue.push(p.map((v) => lerp(v / m, 1, u) * m ** 0.6));
    if (hue.length % 16 === 0) yield;
  }
}
const col = (nm: number, k: number) => {
  const i = Math.floor(nm) - 350;
  return i < 0 || i > 499 ? 0 : lerp(hue[i][k], hue[i + 1][k], nm % 1);
};
const NONE = [0, 0, 0];
/** Linear light 0..1 at r u and `a` radians from the lamp. `dark`: the night lamp, violet to blue at its night level. */
function light(r: number, a: number, dark: boolean) {
  const back = Math.cos(a) < 0;
  const d = back ? Math.atan2(-Math.sin(a), -Math.cos(a)) : Math.atan2(Math.sin(a), Math.cos(a));
  const e = smooth((FIELD * RAD - Math.abs(d)) / (0.05 + 0.26 * clamp((r - IN) / 240))) * (0.5 + 0.5 * Math.exp(-((d / 0.17) ** 2))) * (back ? BACK * smooth((END - r) / 145) : 1);
  if (r < FROM || e <= 0) return NONE;
  const nm = 1600 * (TUBE(d) + ((back ? 1 : -1) * r) / Math.hypot(r, EYE));
  const q = [0, 1, 2].map((k) =>
    dark ? 0.07 * e * smooth((nm - 370) / 50) * col(lerp(432, 478, clamp((nm - 400) / 300)), k)
      : e * (back ? col(nm / 2, k) / 2 ** 0.5 + col(nm / 3, k) / 3 ** 0.5 : col(nm, k)),
  );
  const m = Math.max(...q);
  return m > 0.75 ? q.map((v) => (v / m) * (1 - 0.25 * Math.exp(3 - 4 * m))) : q;
}
const enc = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);

export interface Fan { w: number; h: number; far: number; data: Uint8ClampedArray }

/** One fan at 1 px a unit, the lamp's side up, the hole `far` px below its top. Yields between rows: the caller slices it.
 *  One level of seeded grain stops bands. */
export function* bake(dark: boolean, back: boolean): Generator<undefined, Fan> {
  yield* table();
  const far = back ? END : OUT;
  const w = 2 * Math.ceil(far * Math.sin(FIELD * RAD)), h = Math.ceil(far - FROM * Math.cos(FIELD * RAD));
  const data = new Uint8ClampedArray(w * h * 4);
  let seed = (dark ? 2 : 0) + (back ? 1 : 0) + 1;
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i += 4) {
      const X = x + 0.5 - w / 2, Y = far - y - 0.5;
      const q = light(Math.hypot(X, Y), Math.atan2(X, Y) + (back ? Math.PI : 0), dark);
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const e = seed / 4294967296 - 0.5;
      for (let k = 0; k < 3; k++) data[i + k] = q[k] > 0.0004 ? 255 * enc(q[k]) + e : 0;
      data[i + 3] = 255;
    }
    yield;
  }
  return { w, h, far, data };
}
