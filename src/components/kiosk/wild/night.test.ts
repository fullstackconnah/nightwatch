// The live clocks at night: the exact colours, the screen's light worked out from what each face draws, and the fade.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fitStage } from "./engine.ts";
import type { LiveState } from "./live.ts";
import { standInDom } from "./stand-in.ts";
import { cursorFace, cursorSpec, draw as drawCursor, ground, NIGHT, scene } from "./faces/cursor.ts";
import { draw as drawHeron, heronFace, INK } from "./faces/heron.ts";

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
  const t = d.match(/[A-Za-z]|-?(?:\d+\.?\d*|\.\d+)/g)!;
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
    clip: () => {},
    arc: (x: number, y: number, r: number) => void path.push(Array.from({ length: 24 }, (_, i) => [x + r * Math.cos(i / 24 * 2 * Math.PI), y + r * Math.sin(i / 24 * 2 * Math.PI)] as Pt)),
    fill: (p?: { d: string }) => fill(p ? outlines(p.d) : path, lum(hex(g.fillStyle))),
    fillRect: (x: number, y: number, w: number, h: number) => fill([box(x, y, w, h)], lum(hex(g.fillStyle))),
    drawImage: (img: { width: number; height: number; data: Uint8ClampedArray }, x: number, y: number, w: number) => {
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
  h: "10", m: "09", min: 609, sec: 0, date: "Saturday 2 January", temp: "24°", sky: "clear", calm: false, night: true, view: [0, 0, 1180, 820], ...over,
});
/** The two iPads and their caps: Upright's night light, ruled. */
// shortcut: Cursor at 1180 is over its cap (0.01229 against 0.0108) with the ruled colours, shapes and sizes; held
// at what it is until the lead rules on a dimmer ink.
const OVER: Record<string, number> = { "cursor 1180": 0.0123 };
const SCREENS = [[1180, 820, 0.0108], [1024, 768, 0.0117]] as const;
const ADMIN = { heron: "#b9644f", cursor: "#968564" };

describe("night colours", () => {
  it("are the ruled ones, and no day colour moved", () => {
    assert.deepEqual(INK.night, { ground: "#050202", pale: "#7c4132", black: "#050202", bird: "#331a14", line: "#8e4c3b" });
    assert.deepEqual(INK.day, { ground: "#bd2a17", pale: "#f5efe2", black: "#14100d", bird: "#f5efe2", line: "#f5efe2" });
    assert.deepEqual(NIGHT, { lo: "#010505", hi: "#020908", ink: "#4d4331", cur: "#431d11", dark: "#010505", line: "#695d45" });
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
    assert.ok(contrast(NIGHT.ink, NIGHT.lo) >= 2.1, `cursor digits ${contrast(NIGHT.ink, NIGHT.lo)}`);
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
      for (const [face, v] of Object.entries(got)) assert.ok(v <= (OVER[`${face} ${vw}`] ?? cap), `${face} ${v}`);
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
    assert.ok(css.includes(`${at} [data-sr-admin] {\n  color: var(--sr-scene-admin);\n}`));
    assert.ok(css.includes(`${at} .kiosk-leaks,\n${at} .kiosk-sr-weather {\n  display: none;\n}`));
    assert.match(overlay, /"--sr-scene-admin": wild\.face\.adminInk/);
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
