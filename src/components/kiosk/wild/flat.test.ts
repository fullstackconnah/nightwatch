// W2: a face's own numerals as one flat line, on the board and at night.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { flipScale, flipTranslate, type Point } from "../../../lib/flip-scale.ts";
import { KIOSK_FADE_MS, KIOSK_MOVE_MS } from "../../../lib/kiosk-motion.ts";
import { fitStage } from "./engine.ts";
import { blindsFace } from "./faces/blinds.ts";
import { heronFace } from "./faces/heron.ts";
import { cursorFace } from "./faces/cursor.ts";
import { ripeFace } from "./faces/ripe.ts";
import { tailwindFace } from "./faces/tailwind.ts";
import { lastlightFace } from "./faces/lastlight.ts";
import { phaseFace } from "./faces/phase.ts";
import { track08Face } from "./faces/track08.ts";
import type { Box, FlatLayout } from "./engine.ts";
import { boardRow, boardSvg, nightSvg, restingRoot, restingRow, restingSvg } from "./flat-layout.ts";

const flat = blindsFace("Barlow").flat;
const heron = heronFace("Barlow").flat;
const cursor = cursorFace("Mono").flat;
const ripeLive = ripeFace({} as Document);
const ripe = (h: string, m: string) => ripeLive.flat(h, m);
const tailwind = tailwindFace.flat;
const lastlightLive = lastlightFace({} as Document);
const lastlight = (h: string, m: string) => lastlightLive.flat(h, m);
const phase = phaseFace.flat;
const track08 = track08Face.flat;
const numbers = (s: string) => (s.match(/-?(\d+\.?\d*|\.\d+)/g) ?? []).map(Number);
type P = [number, number];

/** Every point of the stroked path (offset edges and mitres, butt ends), in stage units. Absolute M, L, Q, Z only. */
function inked(g: FlatLayout["glyphs"][number], stroke: number): Box {
  const subs: P[][] = [];
  for (const [, cmd, rest] of g.d.matchAll(/([MLQZ])([^MLQZ]*)/g)) {
    const n = numbers(rest);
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

describe("Phase's numerals", () => {
  for (const time of ["1:11", "10:08", "12:59", "2:34", "4:48", "5:06", "7:00"])
    it(`${time}: filled outlines on one baseline, colon raised, one gap, ink-tight`, () => {
      const [h, m] = time.split(":");
      const l = phase(h, m);
      assert.deepEqual([l.filled, l.stroke, l.dots, l.glyphs.length], [true, 0, [], time.length]);
      const [x, y, w, ht] = l.box, u = l.cap / 300;
      assert.equal(ht, l.cap);
      const boxes = l.glyphs.map((g) => inked(g, 0));
      assert.ok(Math.abs(boxes[0][0] - x) <= 4 * u && Math.abs(Math.max(...boxes.map((b) => b[0] + b[2])) - x - w) <= 4 * u);
      boxes.slice(1).forEach((b, i) => assert.ok(Math.abs(b[0] - boxes[i][0] - boxes[i][2] - 40 * u) <= 4 * u, `${time} gap ${i}`));
      // The colon comes raised in the data: one baseline for every glyph, its ink about the digits' middle.
      assert.equal(new Set(l.glyphs.map((g) => g.y)).size, 1);
      const colon = boxes[h.length];
      assert.ok(Math.abs(colon[1] + colon[3] / 2 - y - ht / 2) <= 4 * u, `colon ${colon[1]}`);
    });
});

describe("Track 08's numerals", () => {
  for (const time of ["1:11", "10:08", "12:59", "2:34", "4:48", "5:06", "7:00"])
    it(`${time}: the scene's own row, its 9 u stroke, a round hole for the colon, ink-tight`, () => {
      const [h, m] = time.split(":");
      const l = track08(h, m);
      assert.deepEqual([l.filled, l.stroke, l.cap, l.dots, l.glyphs.length], [true, 9, 300, [], time.length]);
      // On the day digits, so the board's travel starts exactly there.
      assert.deepEqual(l.box, track08Face.digitBox({ h, m } as Parameters<typeof track08Face.digitBox>[0]));
      const [x, y, w, ht] = l.box;
      const boxes = l.glyphs.map((g) => inked(g, l.stroke));
      assert.ok(Math.abs(boxes[0][0] - x) <= 4 && Math.abs(Math.max(...boxes.map((b) => b[0] + b[2])) - x - w) <= 4);
      boxes.slice(1).forEach((b, i) => assert.ok(b[0] - boxes[i][0] - boxes[i][2] >= 20, `${time} gap ${i}`));
      // One round dot, 92 across, at mid height.
      const [dx, dy, dw, dh] = boxes[h.length];
      assert.ok(Math.abs(dw - 92) < 2 && Math.abs(dh - 92) < 2, String([dw, dh]));
      assert.ok(Math.abs(dx + dw / 2 - 530) < 1 && Math.abs(dy + dh / 2 - y - ht / 2) < 1);
    });
});

it("Track 08 brings its one Admin ink", () => assert.equal(track08Face.adminInk, "#8a80ac"));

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

describe("Heron's filled numerals", () => {
  for (const time of ["1:11", "10:08", "12:59"])
    it(`${time}: one glyph each, colon included, inside the box but for its overshoot`, () => {
      const [h, m] = time.split(":");
      const l = heron(h, m);
      assert.deepEqual([l.filled, l.stroke, l.cap, l.dots, l.glyphs.length], [true, 0, 304, [], time.length]);
      const [x, y, w, ht] = l.box;
      assert.deepEqual([y, ht], [396, 304]);
      for (const g of l.glyphs) {
        const [bx, by, bw, bh] = inked(g, 0);
        // Round digits overshoot the cap line: 4.8 u on the 0, 5.21 on the 8. The paths are the accepted ones.
        assert.ok(bx >= x - 5.25 && by >= y - 5.25 && bx + bw <= x + w + 5.25 && by + bh <= y + ht + 5.25, `${bx},${by},${bw},${bh} in ${l.box}`);
      }
    });
  it("fills, and leaves the stroked faces' markup as it was", () => {
    const src = readFileSync(new URL("./flat.tsx", import.meta.url), "utf8");
    assert.match(src, /fill=\{layout\.filled \? "currentColor" : "none"\}/);
    assert.match(src, /stroke=\{layout\.filled && !layout\.stroke \? "none" : "currentColor"\}/);
    assert.match(src, /strokeLinejoin=\{layout\.filled \? "round" : undefined\}/);
    assert.equal(flat("10", "08").filled, undefined);
  });
});

describe("Cursor's pixel numerals", () => {
  const TIMES = ["1:11", "10:08", "12:59", "2:34", "5:06", "7:00"];
  for (const time of TIMES)
    it(`${time}: filled outlines with the pixel widths, no cursor, no overlap, all in the box`, () => {
      const [h, m] = time.split(":");
      const l = cursor(h, m);
      assert.deepEqual([l.filled, l.stroke, l.dots, l.glyphs.length], [true, 0, [], time.length]);
      assert.equal(l.cap, l.box[3]);
      const boxes = l.glyphs.map((g) => inked(g, 0));
      const u = l.cap / 10;
      boxes.forEach((a, i) => boxes.slice(i + 1).forEach((b) => assert.ok(!overlaps(a, b), time)));
      const [x, y, w, ht] = l.box;
      assert.ok(Math.abs(boxes[0][0] - x) < 1e-6 && Math.abs(boxes.at(-1)![0] + boxes.at(-1)![2] - x - w) < 1e-6);
      for (const [bx, by, bw, bh] of boxes) assert.ok(by >= y - 1e-6 && by + bh <= y + ht + 1e-6 && bw / u >= 2 - 1e-6 && bx >= x - 1e-6 && bx + bw <= x + w + 1e-6, time);
    });
});

describe("Ripe's serif and grotesque numerals", () => {
  for (const time of ["1:11", "10:08", "12:59", "2:34", "5:06", "7:00"])
    it(`${time}: filled outlines on one baseline at one height, round colon, no overlap, ink-tight`, () => {
      const [h, m] = time.split(":");
      const l = ripe(h, m);
      assert.deepEqual([l.filled, l.stroke, l.dots, l.glyphs.length], [true, 0, [], time.length]);
      const [x, y, w, ht] = l.box, u = l.cap / 380;
      assert.equal(ht, l.cap);
      const boxes = l.glyphs.map((g) => inked(g, 0));
      boxes.forEach((a, i) => boxes.slice(i + 1).forEach((b) => assert.ok(!overlaps(a, b), time)));
      assert.ok(Math.abs(boxes[0][0] - x) < 0.5 && Math.abs(boxes.at(-1)![0] + boxes.at(-1)![2] - x - w) < 0.5);
      boxes.forEach(([, by, , bh], i) => {
        if (i === h.length) return;
        // Every digit stands on the baseline and reaches the cap line, give or take a round letter's overshoot.
        assert.ok(Math.abs(by - y) <= 12.5 * u && Math.abs(by + bh - y - ht) <= 12.5 * u, `${time} ${i}`);
      });
      const colon = l.glyphs[h.length];
      const dots = colon.d.split("Z").filter(Boolean).map((d) => inked({ ...colon, d: d + "Z" }, 0));
      assert.equal(dots.length, 2);
      for (const [, , dw, dh] of dots) assert.ok(Math.abs(dw - dh) < 1 && Math.abs(dw - 80 * colon.sx) < 2, String([dw, dh]));
    });
});

describe("Tailwind's italic numerals", () => {
  /** The italic's slope: Nunito's 9 degrees and the lab's 4 more. */
  const SLOPE = Math.tan((9 * Math.PI) / 180) + Math.tan((4 * Math.PI) / 180);
  /** The same outline stood upright, so boxes can say whether two italic glyphs touch. */
  const upright = (d: string) => d.replace(/(-?[\d.]+) (-?[\d.]+)/g, (_, x, y) => `${Number(x) + SLOPE * Number(y)} ${y}`);
  for (const time of ["1:11", "10:08", "12:59", "2:34", "4:48", "5:06", "7:00"])
    it(`${time}: filled outlines on one baseline, round colon on the slope, no overlap, ink-tight`, () => {
      const [h, m] = time.split(":");
      const l = tailwind(h, m);
      assert.deepEqual([l.filled, l.stroke, l.dots, l.glyphs.length], [true, 0, [], time.length]);
      const [x, y, w, ht] = l.box, u = l.cap / 292;
      assert.equal(ht, l.cap);
      const boxes = l.glyphs.map((g) => inked(g, 0));
      // Ink-tight, so AM stands as far from the last digit as on Cursor. The glyph bounds count control points: 4 units.
      assert.ok(Math.abs(boxes[0][0] - x) <= 4 * u && Math.abs(Math.max(...boxes.map((b) => b[0] + b[2])) - x - w) <= 4 * u);
      const stood = l.glyphs.map((g) => inked({ ...g, d: upright(g.d) }, 0));
      stood.forEach((a, i) => stood.slice(i + 1).forEach((b) => assert.ok(!overlaps(a, b), time)));
      assert.equal(new Set(l.glyphs.filter((_, i) => i !== h.length).map((g) => g.y)).size, 1);
      boxes.forEach(([, by, , bh], i) => {
        if (i !== h.length) assert.ok(Math.abs(by - y) <= 6 * u && Math.abs(by + bh - y - ht) <= 6 * u, `${time} ${i}`);
      });
      const colon = l.glyphs[h.length];
      const [low, high] = colon.d.split("Z").filter(Boolean).map((d) => inked({ ...colon, d: d + "Z" }, 0)).sort((a, b) => b[1] - a[1]);
      for (const [, , dw, dh] of [low, high]) assert.ok(Math.abs(dw - dh) < 1 && Math.abs(dw - 76 * colon.sx) < 2, String([dw, dh]));
      assert.ok(Math.abs(high[0] - low[0] - SLOPE * (low[1] - high[1])) < 1);
    });
});

describe("Last Light's condensed numerals", () => {
  for (const time of ["1:11", "10:08", "12:59", "2:34", "4:48", "5:06", "7:00"])
    it(`${time}: filled outlines on one baseline, colon raised, one gap, ink-tight`, () => {
      const [h, m] = time.split(":");
      const l = lastlight(h, m);
      assert.deepEqual([l.filled, l.stroke, l.dots, l.glyphs.length], [true, 0, [], time.length]);
      const [x, , w, ht] = l.box, u = l.cap / 425;
      assert.equal(ht, l.cap);
      const boxes = l.glyphs.map((g) => inked(g, 0));
      // Ink-tight, so AM stands as far from the last digit as on Cursor. The glyph bounds count control points: 4 units.
      assert.ok(Math.abs(boxes[0][0] - x) <= 4 * u && Math.abs(Math.max(...boxes.map((b) => b[0] + b[2])) - x - w) <= 4 * u);
      boxes.slice(1).forEach((b, i) => assert.ok(Math.abs(b[0] - boxes[i][0] - boxes[i][2] - 40 * u) <= 4 * u, `${time} gap ${i}`));
      const ys = l.glyphs.map((g) => g.y), colon = ys.splice(h.length, 1)[0];
      assert.equal(new Set(ys).size, 1);
      assert.ok(Math.abs(ys[0] - colon - 101 * u) < 1e-6);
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
        const n = numbers(rest);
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
  /** Filled glyphs: the area inside the outlines, the counters taken out, in cap heights squared. */
  const filledArea = (l: FlatLayout) => {
    const total = l.glyphs.reduce((sum, g) => {
      let area = 0, at: P = [0, 0], first: P = [0, 0];
      const line = (to: P) => {
        area += (at[0] * to[1] - to[0] * at[1]) / 2;
        at = to;
      };
      for (const [, cmd, rest] of g.d.matchAll(/([MLQZ])([^MLQZ]*)/g)) {
        const n = numbers(rest);
        if (cmd === "M") at = first = [n[0], n[1]];
        else if (cmd === "L") line([n[0], n[1]]);
        else if (cmd === "Z") line(first);
        else {
          const [x0, y0] = at;
          for (let i = 1; i <= 16; i++) {
            const t = i / 16, u = 1 - t;
            line([u * u * x0 + 2 * u * t * n[0] + t * t * n[2], u * u * y0 + 2 * u * t * n[1] + t * t * n[3]]);
          }
        }
      }
      return sum + Math.abs(area) * g.sx * g.sy;
    }, 0);
    return total / l.cap ** 2;
  };
  for (const [h, m] of [["10", "08"], ["00", "34"], ["12", "58"]])
    it(`${h}:${m}: Heron's filled numerals give no more light than Upright's`, () => {
      const a = filledArea(heron(h, m));
      console.log(`# heron flat ${h}:${m}: ${a.toFixed(3)} cap^2; ${(a / UPRIGHT).toFixed(2)} of Upright's assumed 1.5, ${(a / 1.9).toFixed(2)} of its measured 1.90`);
      assert.ok(a > 0.5 && a <= UPRIGHT, String(a));
    });
  it("Cursor: 12:58 is between 0.6 and 1.0 of Upright's measured light", () => {
    // Filled pixels run heavier than the assumed 1.5 floor, so the like-for-like figure is the measured 1.90.
    for (const [h, m] of [["10", "08"], ["00", "34"], ["12", "58"]]) {
      const a = filledArea(cursor(h, m));
      console.log(`# cursor flat ${h}:${m}: ${a.toFixed(3)} cap^2; ${(a / UPRIGHT).toFixed(2)} of assumed 1.5, ${(a / 1.9).toFixed(2)} of measured 1.90`);
    }
    const ratio = filledArea(cursor("12", "58")) / 1.9;
    assert.ok(ratio >= 0.6 && ratio <= 1, String(ratio));
  });
  it("12:58: light beside Upright's measured 1.90, as Cursor's", () => {
    const ratio = filledArea(ripe("12", "58")) / 1.9;
    console.log(`# ripe flat 12:58: ${ratio.toFixed(2)} of 1.90; board 12:59 ${boardSvg(ripe("12", "59")).width}, cursor ${boardSvg(cursor("12", "59")).width}, heron ${boardSvg(heron("12", "59")).width}`);
    assert.ok(ratio >= 0.6 && ratio <= 1, String(ratio));
  });
  // Nunito Black italic is the heaviest face: 6% over the measured figure. Thinner digits would be a restyle.
  it("Tailwind: 12:58 stays within 1.1 of Upright's measured 1.90", () => {
    const ratio = filledArea(tailwind("12", "58")) / 1.9;
    console.log(`# tailwind flat 12:58: ${ratio.toFixed(2)} of 1.90; board 12:59 ${boardSvg(tailwind("12", "59")).width}`);
    assert.ok(ratio >= 0.6 && ratio <= 1.1, String(ratio));
  });
  // The lab's condensed digits are narrow: a little under the others' 0.6 floor. Wider ones would be a restyle.
  it("Last Light: 12:58 is between 0.55 and 1.0 of Upright's measured light", () => {
    const ratio = filledArea(lastlight("12", "58")) / 1.9;
    console.log(`# lastlight flat 12:58: ${ratio.toFixed(2)} of 1.90; board 12:59 ${boardSvg(lastlight("12", "59")).width}`);
    assert.ok(ratio >= 0.55 && ratio <= 1, String(ratio));
  });
  it("Phase: 12:58 is between 0.6 and 1.0 of Upright's measured light", () => {
    const ratio = filledArea(phase("12", "58")) / 1.9;
    console.log(`# phase flat 12:58: ${ratio.toFixed(2)} of 1.90; board 12:59 ${boardSvg(phase("12", "59")).width}`);
    assert.ok(ratio >= 0.6 && ratio <= 1, String(ratio));
  });
  it("Track 08: 12:58, stroke and all, is between 0.6 and 1.0 of Upright's measured light", () => {
    // The outward half of the stroke adds to the fill.
    const l = track08("12", "58"), ratio = (filledArea(l) + area(l) / 2) / 1.9;
    console.log(`# track08 flat 12:58: ${ratio.toFixed(2)} of 1.90; board 12:59 ${boardSvg(track08("12", "59")).width}`);
    assert.ok(ratio >= 0.6 && ratio <= 1, String(ratio));
  });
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
  const px = (v: unknown) => parseFloat(String(v));
  for (const [name, face] of [["blinds", blindsFace("Barlow")], ["heron", heronFace("Barlow")], ["cursor", cursorFace("Mono")], ["ripe", ripeLive], ["tailwind", tailwindFace], ["lastlight", lastlightLive], ["phase", phaseFace], ["track08", track08Face]] as const)
  for (const [vw, vh] of [[1180, 820], [1024, 768], [1366, 1024]]) {
    it(`${name} ${vw}x${vh}: starts on the scene's digits, lands on the board row, by the house FLIP`, (ctx) => {
      (globalThis as { window?: unknown }).window = { innerWidth: vw, innerHeight: vh, devicePixelRatio: 2 };
      ctx.after(() => void delete (globalThis as { window?: unknown }).window);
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
    assert.match(clock, /full \|\| \(\("mount" in wild\.face \|\| !night\) && settled\)/);
    assert.match(read("./host.tsx"), /transitionDelay: on && beenAway\.current && !bare \?/);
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
  it("fades through on a return where the scene's digits are apart from the flat ones (Ripe, Tailwind, Last Light, Phase, Track 08)", () => {
    assert.deepEqual([ripeLive.apart, tailwindFace.apart, lastlightLive.apart, phaseFace.apart, track08Face.apart], [true, true, true, true, true]);
    for (const face of [blindsFace("Barlow"), heronFace("Barlow"), cursorFace("Mono")]) assert.ok(!("apart" in face));
    const css = read("../../../app/kiosk/sunroom/surface.css");
    const sel = '[data-kiosk-theme="sunroom"]:has([data-scene-return][data-scene-apart]) header[data-mode="glance"] > [data-wild-flat]';
    const moving = css.indexOf(`${sel} {\n  transition: opacity ${KIOSK_FADE_MS / 2}ms ${KIOSK_MOVE_MS - KIOSK_FADE_MS}ms;`);
    const still = css.indexOf(`${sel} {\n    transition: none;`);
    assert.ok(moving >= 0 && still > css.indexOf("@media (prefers-reduced-motion: reduce)", moving), `${moving} ${still}`);
    const host = read("./host.tsx");
    assert.match(host, /data-scene-apart=\{apart \? "" : undefined\}/);
    assert.match(host, /KIOSK_MOVE_MS - KIOSK_FADE_MS \/ \(apart \? 2 : 1\)/);
    assert.match(host, /transitionDuration: apart && on && beenAway\.current && !bare && !reduced \? `\$\{KIOSK_FADE_MS \/ 2\}ms` : undefined/);
  });
});
