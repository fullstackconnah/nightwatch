// W2: a face's own numerals as one flat line, on the board and at night.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { flipScale, flipTranslate, type Point } from "../../../lib/flip-scale.ts";
import { KIOSK_FADE_MS, KIOSK_MOVE_MS } from "../../../lib/kiosk-motion.ts";
import { fitStage } from "./engine.ts";
import { blindsFace } from "./faces/blinds.ts";
import type { Box, FlatLayout } from "./engine.ts";
import { boardRow, boardSvg, nightSvg, restingRoot, restingRow, restingSvg } from "./flat-layout.ts";

const flat = blindsFace("Barlow").flat;
type P = [number, number];

/** Every point of the stroked path (offset edges and mitres, butt ends), in stage units. Absolute M, L, Q, Z only. */
function inked(g: FlatLayout["glyphs"][number], stroke: number): Box {
  const subs: P[][] = [];
  for (const [, cmd, rest] of g.d.matchAll(/([MLQZ])([^MLQZ]*)/g)) {
    const n = rest.trim().split(/[\s,]+/).filter(Boolean).map(Number);
    const sub = subs[subs.length - 1];
    if (cmd === "M") subs.push([[n[0], n[1]]]);
    else if (cmd === "L") sub.push([n[0], n[1]]);
    else if (cmd === "Z") sub.push(sub[0]);
    else {
      const [x0, y0] = sub[sub.length - 1];
      for (let i = 1; i <= 16; i++) {
        const t = i / 16, u = 1 - t;
        sub.push([u * u * x0 + 2 * u * t * n[0] + t * t * n[2], u * u * y0 + 2 * u * t * n[1] + t * t * n[3]]);
      }
    }
  }
  const h = stroke / 2;
  const pts: P[] = [];
  for (const sub of subs) {
    const s = sub.filter((p, i) => !i || p[0] !== sub[i - 1][0] || p[1] !== sub[i - 1][1]);
    const closed = s[0][0] === s[s.length - 1][0] && s[0][1] === s[s.length - 1][1];
    const normals = s.slice(1).map(([x, y], i): P => {
      const dx = x - s[i][0], dy = y - s[i][1], l = Math.hypot(dx, dy);
      return [-dy / l, dx / l];
    });
    normals.forEach((n, i) => {
      for (const p of [s[i], s[i + 1]]) for (const k of [h, -h]) pts.push([p[0] + n[0] * k, p[1] + n[1] * k]);
      const next = normals[i + 1] ?? (closed ? normals[0] : undefined);
      if (!next) return;
      const dot = 1 + n[0] * next[0] + n[1] * next[1];
      // Canvas and SVG mitre up to a ratio of 6, and bevel past it.
      if (dot > 2 / 36) for (const k of [h, -h]) pts.push([s[i + 1][0] + ((n[0] + next[0]) / dot) * k, s[i + 1][1] + ((n[1] + next[1]) / dot) * k]);
    });
  }
  const xs = pts.map((p) => g.x + (p[0] - 50) * g.sx), ys = pts.map((p) => g.y + (p[1] - 150) * g.sy);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
}
const overlaps = (a: Box, b: Box) => a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3];

describe("flat numerals (1)", () => {
  const TIMES = ["1:11", "10:08", "12:59", "2:34", "5:06", "7:00"];
  it("between them the times use every digit", () => assert.equal(new Set(TIMES.join("").replace(/:/g, "")).size, 10));
  for (const time of TIMES)
    it(`${time}: nothing overlaps, nothing outside the box`, () => {
      const [h, m] = time.split(":");
      const l = flat(h, m);
      const boxes = [...l.glyphs.map((g) => inked(g, l.stroke)), ...l.dots];
      assert.equal(l.glyphs.length, h.length + m.length);
      assert.equal(l.dots.length, 2);
      boxes.forEach((a, i) => boxes.slice(i + 1).forEach((b) => assert.ok(!overlaps(a, b), `${time} ${a} ${b}`)));
      const [x, y, w, ht] = l.box;
      for (const [bx, by, bw, bh] of boxes) assert.ok(bx >= x && by >= y && bx + bw <= x + w && by + bh <= y + ht, `${bx},${by},${bw},${bh} in ${l.box}`);
    });
});

describe("the board form (2)", () => {
  it("40 px cap in the 56 px row, and 12:59 fits the row at 1024", () => {
    const l = flat("12", "59");
    assert.equal(boardRow().height, "56px");
    assert.equal(boardRow().lineHeight, "56px");
    const svg = boardSvg(l);
    assert.ok(Math.abs(parseFloat(String(svg.height)) * (l.cap / l.box[3]) - 40) < 0.01);
    assert.ok(parseFloat(String(svg.width)) < 100, String(svg.width));
    // No height of its own above the baseline: the row stays the row.
    assert.equal(svg.marginTop, `-${svg.height}`);
  });
});

describe("the night form (3)", () => {
  /** Upright's night digits in cap heights squared: measured 1.90 for 12:58 only, on the CF1 night capture (97 px cap,
   *  17,927 px of ink). 1.5 is an assumed lower bound for 10:08 and 00:34; check 17 on captures is the proof. Same ink token,
   *  so area is light. */
  const UPRIGHT = 1.5;
  const area = (l: FlatLayout) => {
    const strokes = l.glyphs.reduce((sum, g) => {
      let len = 0, at: P = [0, 0], first: P = [0, 0];
      for (const [, cmd, rest] of g.d.matchAll(/([MLQZ])([^MLQZ]*)/g)) {
        const n = rest.trim().split(/[\s,]+/).filter(Boolean).map(Number);
        const to: P = cmd === "Z" ? first : [n[n.length - 2], n[n.length - 1]];
        // A curve's control polygon is longer than the curve: an upper bound.
        if (cmd === "Q") len += Math.hypot(n[0] - at[0], n[1] - at[1]) + Math.hypot(n[2] - n[0], n[3] - n[1]);
        else if (cmd !== "M") len += Math.hypot(to[0] - at[0], to[1] - at[1]);
        else first = to;
        at = to;
      }
      // A stroke scaled by (sx, sy) covers sx * sy times its own area.
      return sum + len * l.stroke * g.sx * g.sy;
    }, 0);
    return (strokes + l.dots.reduce((s, [, , w, h]) => s + w * h, 0)) / l.cap ** 2;
  };
  for (const [h, m] of [["10", "08"], ["00", "34"]])
    it(`${h}:${m}: no more light than Upright's`, () => assert.ok(area(flat(h, m)) <= UPRIGHT, String(area(flat(h, m)))));
  it("cap height as Upright's night clock, 0.705 em", () => {
    const l = flat("10", "08");
    assert.ok(Math.abs(parseFloat(String(nightSvg(l).height)) * (l.cap / l.box[3]) - 0.705) < 1e-6);
  });
});

describe("the flat form is drawn on the board and at night", () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
  it("the board clock draws it in the row, and the font clocks are untouched", () => {
    const clock = read("../kiosk-clock.tsx");
    assert.match(clock, /useWild\(sr\)/);
    assert.match(clock, /boardSvg\(flat\)/);
    assert.match(clock, /boardRow\(\)/);
    // Renderer and sizes come with the face, not in the first load.
    for (const f of [clock, read("../kiosk-display.tsx")]) assert.doesNotMatch(f, /wild\/flat/);
  });
  it("the 10 pm clock draws it inside the same night node", () => {
    const night = read("../kiosk-display.tsx");
    assert.match(night, /<span data-sr-night-clock[^>]*style=\{wild\.size\.nightRow\(\)\}/);
    assert.match(night, /nightSvg\(flat\)/);
  });
});

describe("the travel, both ways (4)", () => {
  const face = blindsFace("Barlow");
  const px = (v: unknown) => parseFloat(String(v));
  for (const [vw, vh] of [[1180, 820], [1024, 768], [1366, 1024]]) {
    it(`${vw}x${vh}: starts on the scene's digits, lands on the board row, by the house FLIP`, () => {
      const l = face.flat("10", "08");
      const fit = fitStage(vw, vh);
      const day = { h: "10", m: "08" } as Parameters<typeof face.digitBox>[0];
      const [x, y, w, h] = face.digitBox(day);
      const want: Point = { x: fit.ox + (x + w / 2) * fit.s, y: (y + h / 2) * fit.s };
      const root = restingRoot(l, fit);
      const svg = restingSvg(l, fit.s);
      assert.equal(root.position, "fixed");
      const centre = (left: number, top: number, wd: number, ht: number): Point => ({ x: left + wd / 2, y: top + ht / 2 });
      const rest = centre(px(root.left), px(root.top), px(svg.width), px(svg.height));
      assert.ok(Math.hypot(rest.x - want.x, rest.y - want.y) < 4, JSON.stringify([rest, want]));
      // The board row: wherever the flex row puts the numerals.
      const row = { left: 40, top: 30, width: px(boardSvg(l).width), height: px(boardSvg(l).height) };
      const s = flipScale({ oldWidth: px(root.width), newWidth: row.width + 40, oldFont: px(restingRow(l, fit.s).fontSize), newFont: px(boardRow().height), inFlight: false });
      // First frame: the board node under the FLIP's start transform.
      const corner = { x: row.left, y: row.top };
      const anchor = (left: number, top: number, ht: number): Point => ({ x: left, y: top + ht / 2 });
      const d = flipTranslate(anchor(px(root.left), px(root.top), px(svg.height)), anchor(row.left, row.top, row.height), corner, s);
      const first = centre(corner.x + d.x, corner.y + d.y, row.width * s, row.height * s);
      assert.ok(Math.hypot(first.x - want.x, first.y - want.y) < 4, JSON.stringify([first, want]));
    });
  }
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
  it("the resting numerals keep am/pm and the date for a screen reader only", () => {
    const clock = read("../kiosk-clock.tsx");
    assert.match(clock, /useKioskNight\(\)/);
    assert.match(clock, /restingRoot\(flat, fit\)/);
    assert.equal(clock.match(/onScene && "sr-only"/g)?.length, 2);
  });
  it("measures the board as a column from the first frame, and turns flat at rest only once the scene is in", () => {
    const clock = read("../kiosk-clock.tsx");
    assert.match(clock, /data-rain-zone=\{!full && sceneUp \? undefined : "clock"\}/);
    assert.match(clock, /useState\(full \|\| !!wild\)/);
    assert.match(clock, /setTimeout\(\(\) => setSettled\(true\), KIOSK_MOVE_MS\)/);
    assert.match(clock, /full \|\| \(!night && settled\)/);
    assert.match(read("./host.tsx"), /transitionDelay: on && beenAway\.current \?/);
  });
  it("fades out at once, and comes back after the travel", () => {
    const css = read("../../../app/kiosk/sunroom/surface.css");
    const wait = `${KIOSK_MOVE_MS - KIOSK_FADE_MS}ms`;
    assert.match(css, new RegExp(`header\\[data-mode\\] > \\[data-wild-flat\\] \\{\\s*transition: opacity ${KIOSK_FADE_MS}ms;`));
    assert.match(css, new RegExp(`\\.kiosk-sky-layer \\{\\s*transition: opacity ${KIOSK_FADE_MS}ms;`));
    assert.match(css, new RegExp(`:has\\(\\[data-scene-return\\]\\) \\.kiosk-sky-layer \\{\\s*transition-delay: ${wait};`));
    assert.match(read("./host.tsx"), /data-scene-return=\{on && beenAway\.current \?/);
    assert.match(css, /\[data-wild-flat\] \[data-hero="time"\] \{\s*color: var\(--sr-board-clock-ink\);/);
    const host = read("./host.tsx");
    assert.match(host, /visibility: on \? "visible" : "hidden"/);
    assert.match(host, /KIOSK_MOVE_MS - KIOSK_FADE_MS/);
    assert.match(host, /motion-reduce:!delay-0/);
  });
});
