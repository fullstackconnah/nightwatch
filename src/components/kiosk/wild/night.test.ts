// The live clocks at night: the exact colours, the screen's light worked out from what each face draws, and the fade.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fitStage } from "./engine.ts";
import type { LiveState } from "./live.ts";
import { standInContext, standInDom, type Call } from "./stand-in.ts";
import { cursorFace, cursorSpec, draw as drawCursor, ground, NIGHT, scene } from "./faces/cursor.ts";
import { draw as drawHeron, heronFace, INK } from "./faces/heron.ts";
import { adminInk as tailwindAdmin, INK as TAILWIND, scene as tailwindScene, span as tailwindSpan, tailwindWall } from "./faces/tailwind.ts";
import { angle, colours, draw as drawRipe, FRUITS, ripeFace, ripeSpec, type Held } from "./faces/ripe.ts";

(globalThis as { Path2D?: unknown }).Path2D = class { d: string; constructor(d: string) { this.d = d; } };

const hex = (c: string) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
const lin = (v: number) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
const lum = (rgb: number[]) => 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
const contrast = (a: string, b: string) => {
  const [hi, lo] = [lum(hex(a)), lum(hex(b))].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

type Pt = [number, number];
/** The outlines of an absolute M L Q C Z path. */
function outlines(d: string): Pt[][] {
  const out: Pt[][] = [];
  let cur: Pt[] = [], cmd = "";
  const t = d.match(/[A-Za-z]|-?(?:\d+\.?\d*|\.\d+)/g) ?? []; // a space has no outline
  for (let i = 0; i < t.length; ) {
    if (/[A-Za-z]/.test(t[i])) cmd = t[i++];
    if (cmd === "Z") continue;
    const n = { M: 1, L: 1, Q: 2, C: 3 }[cmd];
    assert.ok(n, `path command ${cmd}`);
    const p: Pt[] = Array.from({ length: n }, () => [+t[i++], +t[i++]]);
    if (cmd === "M") (out.push((cur = [p[0]])), (cmd = "L"));
    else {
      const from = cur.at(-1)!, ctl = [from, ...p];
      for (let s = 1; s <= 12; s++) {
        let q = ctl;
        while (q.length > 1) q = q.slice(1).map((b, j) => [q[j][0] + (b[0] - q[j][0]) * (s / 12), q[j][1] + (b[1] - q[j][1]) * (s / 12)]);
        cur.push(q[0]);
      }
    }
  }
  return out;
}

/** Just enough of a canvas to paint linear light, pixel by pixel. Text counts as a quarter of its em squares. */
function raster(W: number, H: number) {
  const px = new Float64Array(W * H);
  let m = [1, 0, 0, 1, 0, 0], path: Pt[][] = [], text = 0;
  const stack: number[][] = [];
  const at = ([x, y]: Pt): Pt => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  const fill = (polys: Pt[][], v: number) => {
    const edges = polys.flatMap((p) => p.map((a, i) => [at(a), at(p[(i + 1) % p.length])]));
    const ys = edges.map((e) => e[0][1]);
    for (let y = Math.max(0, Math.floor(Math.min(...ys))); y < Math.min(H, Math.ceil(Math.max(...ys))); y++) {
      const cuts = edges.flatMap(([a, b]) => ((a[1] <= y + 0.5) !== (b[1] <= y + 0.5) ? [[a[0] + ((y + 0.5 - a[1]) / (b[1] - a[1])) * (b[0] - a[0]), b[1] > a[1] ? 1 : -1]] : [])).sort((a, b) => a[0] - b[0]);
      let wind = 0;
      for (let i = 0; i < cuts.length - 1; i++) {
        wind += cuts[i][1];
        if (wind) px.fill(v, y * W + Math.max(0, Math.round(cuts[i][0])), y * W + Math.max(0, Math.min(W, Math.round(cuts[i + 1][0]))));
      }
    }
  };
  const box = (x: number, y: number, w: number, h: number): Pt[] => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
  const g = {
    canvas: { width: W, height: H },
    fillStyle: "", font: "", textAlign: "", textBaseline: "", imageSmoothingEnabled: true,
    save: () => void stack.push([...m]),
    restore: () => void (m = stack.pop()!),
    setTransform: (...n: number[]) => void (m = n),
    translate: (x: number, y: number) => void (m = [m[0], m[1], m[2], m[3], ...at([x, y])]),
    rotate: (r: number) => {
      const c = Math.cos(r), s = Math.sin(r);
      m = [m[0] * c + m[2] * s, m[1] * c + m[3] * s, m[2] * c - m[0] * s, m[3] * c - m[1] * s, m[4], m[5]];
    },
    beginPath: () => void (path = []),
    rect: () => {},
    scale: (x: number, y: number) => void (m = [m[0] * x, m[1] * x, m[2] * y, m[3] * y, m[4], m[5]]),
    ellipse: (x: number, y: number, rx: number, ry: number) => void path.push(Array.from({ length: 24 }, (_, i) => [x + rx * Math.cos(i / 24 * 2 * Math.PI), y + ry * Math.sin(i / 24 * 2 * Math.PI)] as Pt)),
    clip: () => {},
    arc: (x: number, y: number, r: number) => void path.push(Array.from({ length: 24 }, (_, i) => [x + r * Math.cos(i / 24 * 2 * Math.PI), y + r * Math.sin(i / 24 * 2 * Math.PI)] as Pt)),
    fill: (p?: { d: string }) => fill(p ? outlines(p.d) : path, lum(hex(g.fillStyle))),
    fillRect: (x: number, y: number, w: number, h: number) => fill([box(x, y, w, h)], lum(hex(g.fillStyle))),
    drawImage: (img: { width: number; height: number; data: Uint8ClampedArray; mean?: number }, x: number, y: number, w: number) => {
      // A photograph stands as its circle at its mean light.
      if (img.mean !== undefined) return fill([Array.from({ length: 48 }, (_, i) => [x + w / 2 + (w / 2) * Math.cos(i / 48 * 2 * Math.PI), y + w / 2 + (w / 2) * Math.sin(i / 48 * 2 * Math.PI)] as Pt)], img.mean);
      const q = w / img.width;
      for (let j = 0; j < img.height; j++)
        for (let i = 0; i < img.width; i++) fill([box(x + i * q, y + j * q, q, q)], lum([...img.data.subarray((j * img.width + i) * 4).subarray(0, 3)]));
    },
    fillText: (str: string) => {
      const size = +/(\d+)px/.exec(g.font)![1] * Math.hypot(m[0], m[1]);
      text += str.replace(/\s/g, "").length * size * size * 0.25 * lum(hex(g.fillStyle));
    },
  };
  /** Mean over the whole screen, the host's Admin word (15 px, 5 letters, 2x) with it. */
  const light = (admin: string) => (px.reduce((a, v) => a + v, 0) + text + 5 * 30 * 30 * 0.25 * lum(hex(admin))) / (W * H);
  return { g: g as unknown as CanvasRenderingContext2D, light };
}

const soilDoc = {
  createElement: () => {
    const el = {
      width: 0, height: 0, data: new Uint8ClampedArray(0) as Uint8ClampedArray,
      getContext: () => ({ createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }), putImageData: (p: { data: Uint8ClampedArray }) => void (el.data = p.data) }),
    };
    return el;
  },
} as unknown as Document;

const state = (over: Partial<LiveState>): LiveState => ({
  h: "10", m: "09", min: 609, sec: 0, date: "Saturday 2 January", month: 1, temp: "24°", sky: "clear", calm: false, night: true, view: [0, 0, 1180, 820], ...over,
});
/** The two iPads and their caps: Upright's night light, ruled. */
const SCREENS = [[1180, 820, 0.0108], [1024, 768, 0.0117]] as const;
const ADMIN = { heron: "#b9644f", cursor: "#968564" };

describe("night colours", () => {
  it("are the ruled ones, and no day colour moved", () => {
    assert.deepEqual(INK.night, { ground: "#050202", pale: "#7c4132", black: "#050202", bird: "#331a14", line: "#8e4c3b" });
    assert.deepEqual(INK.day, { ground: "#bd2a17", pale: "#f5efe2", black: "#14100d", bird: "#f5efe2", line: "#f5efe2" });
    assert.deepEqual(NIGHT, { lo: "#010303", hi: "#020706", ink: "#49402f", cur: "#36160d", dark: "#010303", line: "#695d45" });
    const S = state({ night: false });
    assert.equal(scene(S, 2360, 1640).text.fill, "#f1ecd8");
    assert.equal(scene({ ...S, night: true }, 2360, 1640).text.fill, "#695d45");
    assert.equal(heronFace("f").adminInk, ADMIN.heron);
    assert.equal(cursorFace("f").adminInk, ADMIN.cursor);
  });
  it("read: digits, the line and Admin against the ground", () => {
    for (const g of [INK.night.ground]) {
      assert.ok(contrast(INK.night.pale, g) >= 2.6, `heron digits ${contrast(INK.night.pale, g)}`);
      assert.ok(contrast(INK.night.line, g) >= 3, `heron line ${contrast(INK.night.line, g)}`);
      assert.ok(contrast(ADMIN.heron, g) >= 4.5, `heron admin ${contrast(ADMIN.heron, g)}`);
    }
    // The digits' floor is against the declared ground; on the lighter dither squares (hi) they are 2.07.
    assert.ok(contrast(NIGHT.ink, NIGHT.lo) >= 2, `cursor digits ${contrast(NIGHT.ink, NIGHT.lo)}`);
    for (const g of [NIGHT.lo, NIGHT.hi]) {
      assert.ok(contrast(NIGHT.line, g) >= 3, `cursor line ${contrast(NIGHT.line, g)}`);
      assert.ok(contrast(ADMIN.cursor, g) >= 4.5, `cursor admin ${contrast(ADMIN.cursor, g)}`);
    }
  });
});

describe("night light", () => {
  for (const [vw, vh, cap] of SCREENS) {
    it(`stays at or under ${cap} at ${vw} x ${vh}, on each face's worst minute`, () => {
      const W = vw * 2, H = vh * 2, { s, view } = fitStage(vw, vh);
      const heron = raster(W, H);
      heron.g.setTransform(s * 2, 0, 0, s * 2, -view.x0 * s * 2, 0);
      drawHeron(heron.g, state({ view: [view.x0, view.y0, view.x1, view.y1] }), Infinity, null, "f");
      const cursor = raster(W, H);
      drawCursor(cursor.g, state({ h: "12", m: "28", min: 28, sec: 59 }), Infinity, null, "f", ground(soilDoc));
      const got = { heron: heron.light(ADMIN.heron), cursor: cursor.light(ADMIN.cursor) };
      console.log(`night light ${vw}x${vh}`, got);
      for (const [face, v] of Object.entries(got)) assert.ok(v <= cap, `${face} ${v}`);
    });
  }
});

describe("the night fade", () => {
  it("is 4 s for both, from the first millisecond", () => {
    const day = state({ night: false }), night = state({});
    for (const [a, b] of [[night, day], [day, night]]) assert.equal(cursorSpec.span(a, b), 4000);
    const ink = (t: number) => scene(night, 2360, 1640, t, day).A.ink;
    assert.equal(ink(0), "#f1ecd8");
    assert.ok(ink(1000) !== "#f1ecd8" && ink(1000) !== NIGHT.ink);
    assert.equal(ink(4000), NIGHT.ink);
    const dom = standInDom();
    let queue: ((t: number) => void)[] = [], time = 0;
    const heron = heronFace("f").mount({
      root: dom.root as unknown as HTMLElement, doc: dom.doc as unknown as Document,
      raf: (cb) => queue.push(cb), caf: () => void (queue = []), now: () => time, onFail: () => assert.fail("threw"),
    });
    const at = { h: "10", m: "09", per: "PM", date: new Date(2027, 0, 2, 22, 0), minute: 1320, dark: true, sun01: 0, elevation: -20, sky: "clear" as const, windy: false, temp: null, word: null };
    const env = { vw: 1180, vh: 820, dpr: 1, hidden: false, blocked: false, reduced: false };
    heron.update(at, env);
    heron.update(at, { ...env, night: true });
    const run = (to: number) => { while (queue.length && time < to) { time += 16; queue.splice(0).forEach((cb) => cb(time)); } };
    run(3900);
    assert.equal(dom.root.dataset.sceneState, "changing");
    run(4100);
    assert.equal(dom.root.dataset.sceneState, "still");
    heron.destroy();
  });
});

// No DOM here, so the React wiring is pinned at its source; cap-night.mjs checks it in a browser.
describe("the wiring", () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const page = read("../../../app/kiosk/page.tsx"), host = read("./host.tsx"), surface = read("../kiosk-surface.tsx");
  const overlay = read("../kiosk-display.tsx"), css = read("../../../app/kiosk/sunroom/surface.css");
  it("holds one host on the page, outside the overlay and the board", () => {
    assert.equal(page.match(/<KioskWildHost/g)?.length, 1);
    assert.doesNotMatch(surface, /<KioskWildHost/);
    assert.ok(page.indexOf("<KioskWildHost") < page.indexOf("{showNightOverlay ? ("), "a fixed slot, so the canvas never remounts");
    assert.match(page, /resting=\{showNightOverlay \|\| view\.resting\}/);
    assert.match(page, /blocked=\{view\.blocked \|\| \(showNightOverlay && \(pinOpen \|\| doorbell\.open\)\)\}/);
    assert.match(page, /night=\{isNight\}/);
    assert.match(page, /bare=\{showNightOverlay\}/);
  });
  it("is told by the board before paint, and reset when the board goes", () => {
    assert.match(surface, /useLayoutEffect\(\(\) => \{\n\s+onView\?\.\(\{ resting: !full, blocked: suspended \}\);\n\s+return \(\) => onView\?\.\(AT_REST\);/);
  });
  it("takes night from the page, and keeps only a clock that draws itself", () => {
    assert.doesNotMatch(host, /useKioskNight/);
    assert.match(host, /\(!props\.night \|\| \(!!entry && "mount" in entry\.face\)\)/);
    assert.match(host, /blocked: blocked \|\| !resting, reduced, night/);
    assert.match(host, /data-scene-night=\{on && night \? "" : undefined\}/);
    assert.match(host, /on && beenAway\.current && !bare/);
    assert.match(read("../kiosk-clock.tsx"), /"mount" in wild\.face \|\| !night/);
  });
  it("hides today's overlay words, the wash and the weather only under a night picture", () => {
    const at = '[data-kiosk-theme="sunroom"]:has([data-scene-night])';
    assert.ok(css.includes(`${at} :has(> [data-sr-night-clock]) > :not([data-sr-admin]) {\n  opacity: 0;\n}`), "opacity keeps the time spoken");
    assert.ok(css.includes(`${at} [data-sr-night-clock] ~ [data-sr-admin] {\n  color: var(--scene-admin);\n}`));
    assert.ok(css.includes(`${at} .kiosk-leaks,\n${at} .kiosk-sr-weather {\n  display: none;\n}`));
    assert.match(overlay, /"--scene-admin": wild\.face\.adminInk/);
  });
});

describe("the edges", () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
  it("reads the period again on the way back from hidden", () => {
    assert.match(read("../kiosk-display.tsx"), /document\.addEventListener\("visibilitychange", tick\)/);
  });
  it("drops the night picture in the same commit as a failure", () => {
    const host = read("./host.tsx");
    assert.match(host, /if \(broken\) return null;/);
    assert.match(host, /const wanted = fits && \(!props\.night \|\| \(!!entry && "mount" in entry\.face\)\);/);
  });
});

// Ripe's darkened photographs, mean linear light, measured on the accepted pictures. The capture run is the real gate.
const MEAN = { plum: 0.00036, apple: 0.00057, lemon: 0.00029, peach: 0.00029 };
const RULED = {
  plum: ["#060103", "#603f4a", "#170d10", "#7f5663", 23],
  apple: ["#010302", "#514638", "#120f0a", "#6d5f4e", 41],
  lemon: ["#010207", "#3f485c", "#0c0f19", "#55617b", 19],
  peach: ["#010302", "#3c4d3a", "#0a1109", "#52674e", 17],
} as const;
const held = (F: (typeof FRUITS)[number]) => ({ F, img: { mean: MEAN[F.id] }, dark: { mean: MEAN[F.id] } }) as unknown as Held;
const calls = (S: LiveState, t = Infinity, P: LiveState | null = null) => {
  const out: Call[] = [];
  drawRipe(standInContext(out), S, t, P, held(FRUITS[0]));
  return out;
};
const size = (c: Call[]) => c.find((x) => x.name === "scale" && x.args[0] === x.args[1] && (x.args[0] as number) >= 0.8 && (x.args[0] as number) < 1)?.args[0] ?? 1;
const turned = (c: Call[]) => ((c.find((x, i) => x.name === "rotate" && c[i - 1].name === "translate" && c[i - 1].args[0] === 806)!.args[0] as number) * 180) / Math.PI;

describe("ripe at night", () => {
  it("wears the ruled colours, darkens each fruit by its own grey, and reads", () => {
    const admin = ripeFace({} as Document).adminInk;
    for (const F of FRUITS) {
      const [ground, ink, paper, words, grey] = RULED[F.id];
      assert.deepEqual(F.night, { ground, ink, paper, words, grey });
      assert.deepEqual(colours(F, 1), { ground, ink, paper, words });
      assert.deepEqual([colours(F, 0).ground, colours(F, 0).ink, colours(F, 0).paper], [F.day.ground, F.day.ink, F.day.paper]);
      assert.ok(contrast(ink, ground) >= 2, `${F.id} digits ${contrast(ink, ground)}`);
      const onFruit = (lum(hex(ink)) + 0.05) / (MEAN[F.id] + 0.05);
      assert.ok(onFruit >= 2, `${F.id} digits on the fruit ${onFruit}`);
      assert.ok(contrast(words, paper) >= 3, `${F.id} words ${contrast(words, paper)}`);
      assert.ok(contrast(admin, ground) >= 4.5, `${F.id} admin ${contrast(admin, ground)}`);
    }
  });
  it("keeps the time and the words apart from what is under them all through the flip", () => {
    let ink = 99, words = 99;
    for (const F of FRUITS)
      for (let i = 0; i <= 200; i++) {
        const c = colours(F, i / 200);
        ink = Math.min(ink, contrast(c.ink, c.ground));
        words = Math.min(words, contrast(c.words, c.paper));
      }
    console.log("ripe flip floors", { ink, words });
    assert.ok(ink >= 2 && words >= 1.8, `${ink} ${words}`);
  });
  for (const [vw, vh, cap] of SCREENS) {
    it(`stays at or under ${cap} at ${vw} x ${vh} at 10:08, with every fruit`, () => {
      const { s: k, view } = fitStage(vw, vh), got: Record<string, number> = {};
      for (const F of FRUITS) {
        const r = raster(vw * 2, vh * 2);
        r.g.setTransform(k * 2, 0, 0, k * 2, -view.x0 * k * 2, 0);
        drawRipe(r.g, state({ m: "08", min: 1328, month: F.months[0], view: [view.x0, view.y0, view.x1, view.y1] }), Infinity, null, held(F));
        got[F.id] = r.light(ripeFace({} as Document).adminInk);
      }
      console.log(`ripe night light ${vw}x${vh}`, got);
      for (const [id, v] of Object.entries(got)) assert.ok(v <= cap, `${id} ${v}`);
    });
  }
  it("flips over 4 s both ways, shrinking to 0.8 and easing the fruit round; the night minute swaps in one frame", () => {
    const d = state({ night: false, h: "10", m: "09", min: 609 }), night = { ...d, night: true };
    assert.deepEqual([ripeSpec.span(night, d), ripeSpec.span(d, night), ripeSpec.span(night, night)], [4000, 4000, 0]);
    assert.deepEqual([size(calls(night, 0, d)), size(calls(night)), size(calls(d))], [1, 0.8, 1]);
    assert.ok(Math.abs((size(calls(night, 2000, d)) as number) - 0.9) < 1e-9);
    const from = angle(FRUITS[0], d, Infinity, null), to = angle(FRUITS[0], night, Infinity, null);
    assert.equal(to, -7);
    assert.ok(Math.abs(angle(FRUITS[0], night, 2000, d) - (from + to) / 2) < 1e-9);
    assert.equal(calls(night).filter((c) => c.name === "drawImage").length, 1, "only the dark copy");
  });
  it("is calm in one frame, set small and at its night angle from the first", () => {
    const d = state({ night: false, calm: true }), night = { ...d, night: true };
    assert.equal(ripeSpec.span(night, d), 0);
    const first = calls(night, 0, d);
    assert.deepEqual([size(first), Math.round(turned(first))], [0.8, -7]);
  });
  it("rolls nothing at 10 pm, whether the night form comes with the minute or after it", () => {
    const before = state({ night: false, h: "9", m: "59", min: 1319, sec: 59 }), ten = state({ night: false, h: "10", m: "00", min: 1320 });
    const night = { ...ten, night: true };
    for (const [S, P] of [[night, before], [ten, before], [night, ten]] as const)
      for (const t of [0, 300, 600, 2000, Infinity]) assert.ok(Math.abs(angle(FRUITS[0], S, t, P) + 7) < 0.1, `${S.night} ${P.min} ${t} ${angle(FRUITS[0], S, t, P)}`);
  });
});

describe("tailwind at night", () => {
  const base: LiveState = { h: "10", m: "08", min: 608, sec: 0, date: "Saturday 2 January", month: 1, temp: "24°", sky: "clear", calm: false, night: false, view: [0, 0, 1180, 820] };
  const day = base, night = { ...base, night: true };
  const drawn = (S: LiveState, t = Infinity, P: LiveState | null = null) => {
    const calls: Call[] = [];
    tailwindWall(standInDom().doc as unknown as Document).draw(standInContext(calls, { width: 2360, height: 1640 }), S, t, P);
    return calls;
  };
  const ground = (c: Call[]) => c.find((x) => x.name === "set fillStyle")!.args[0];
  const scales = (c: Call[]) => c.filter((x) => x.name === "scale").map((x) => x.args[0]);
  const against = (a: string, b: string) => { const l = (c: string) => lum(hex(c)) + 0.05; return Math.max(l(a), l(b)) / Math.min(l(a), l(b)); };

  it("has the ruled colours, readable on the ground and on the strongest streak", () => {
    const N = TAILWIND.night;
    assert.deepEqual(N, { ground: "#050104", far: "#12030a", near: "#260509", digit: "#6b4435", text: "#8c5f4e" });
    for (const under of [N.ground, N.near]) {
      assert.ok(against(N.digit, under) >= 2, `digit ${against(N.digit, under)}`);
      assert.ok(against(tailwindAdmin, under) >= 4.5, `admin ${against(tailwindAdmin, under)}`);
    }
    assert.ok(against(N.text, N.ground) >= 3);
    console.log("tailwind night", { digitGround: against(N.digit, N.ground), digitNear: against(N.digit, N.near), text: against(N.text, N.ground) });
  });
  it("takes night from the state, never the hour", () => {
    assert.equal(ground(drawn({ ...night, h: "12", min: 720 })), TAILWIND.night.ground);
    assert.equal(ground(drawn({ ...day, h: "11", min: 1380 })), TAILWIND.day.ground);
  });
  it("flips over 4 s both ways through deep red; a night minute and a calm flip take one frame", () => {
    assert.deepEqual([tailwindSpan(night, day), tailwindSpan(day, night), tailwindSpan({ ...night, m: "09" }, night), tailwindSpan({ ...night, calm: true }, { ...day, calm: true })], [4000, 4000, 0, 0]);
    assert.equal(ground(drawn(night, 2000, day)), "#74101c");
    assert.equal(ground(drawn(day, 2000, night)), "#74101c");
    assert.equal(ground(drawn(night, 0, day)), TAILWIND.day.ground);
  });
  it("swaps the night minute with no lean or travel, also during the flip", () => {
    const next = { ...night, m: "09", min: 609 };
    for (const P of [night, day]) assert.deepEqual(tailwindScene(next, 100, P).rows.map((r) => [r.s, r.shift, r.lean]), [["10", 0, 0], ["09", 0, 0]]);
  });
  it("sets the night wall at 0.80 about (1150, 410), eased over the flip, from the first frame when calm", () => {
    assert.deepEqual(scales(drawn(day)), []);
    assert.deepEqual(scales(drawn(night, 0, day)), []);
    assert.deepEqual(scales(drawn(night, 2000, day)), [0.9]);
    assert.deepEqual(scales(drawn(night, 4000, day)), [0.8]);
    const calm = drawn({ ...night, calm: true }, 0, { ...day, calm: true });
    assert.deepEqual(scales(calm), [0.8]);
    const i = calm.findIndex((c) => c.name === "scale");
    // The sheet is tipped by now: the pivot is where the stage point lies on it.
    const [x, y] = calm[i - 1].args as number[];
    assert.deepEqual([x, Math.round((y - Math.tan((5 * Math.PI) / 180) * x) * 1e6) / 1e6], [1150, 410]);
    assert.ok(calm.findIndex((c) => c.name === "fillRect") < i, "the ground fills the screen");
  });
});
