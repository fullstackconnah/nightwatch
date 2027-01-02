// CF2: the Sunroom clock's travel, cross-fade and minute change. Pure maths plus wiring; the browser checks are cap-cf2.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { flipTranslate, liveAnchor, type Point } from "./flip-scale.ts";
import { changedGlyphs, digitTravel, faceChange, faceCopyStyle, faceLayout, type FaceForm } from "./kiosk-clock-face.ts";

const src = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

/** Where `p` of the new layout is drawn under translate(t) scale(s) about the new corner. */
const drawn = (p: Point, corner: Point, t: Point, s: number): Point => ({
  x: corner.x + t.x + s * (p.x - corner.x),
  y: corner.y + t.y + s * (p.y - corner.y),
});
const near = (a: Point, b: Point) => {
  assert.ok(Math.abs(a.x - b.x) < 1e-9 && Math.abs(a.y - b.y) < 1e-9, `${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
};

// The glance root is wider than the clock (1:11 under a long date), so the digits do not start at its corner.
const views = [
  { glance: 212, root: { x: 40, y: 60 }, anchor: { x: 330, y: 166 } }, // 10:08
  { glance: 212, root: { x: 40, y: 60 }, anchor: { x: 470, y: 166 } }, // 1:11
  { glance: 112, root: { x: 16, y: 40 }, anchor: { x: 92, y: 96 } },
  { glance: 72, root: { x: 12, y: 24 }, anchor: { x: 131, y: 60 } },
];
const board = { font: 56, root: { x: 24, y: 20 }, anchor: { x: 24, y: 48 } };

describe("travel (A, B)", () => {
  for (const v of views) {
    it(`${v.glance} px: the first frame puts the anchor where it was, both directions`, () => {
      const down = v.glance / board.font;
      near(drawn(board.anchor, board.root, flipTranslate(v.anchor, board.anchor, board.root, down), down), v.anchor);
      const up = board.font / v.glance;
      near(drawn(v.anchor, v.root, flipTranslate(board.anchor, v.anchor, v.root, up), up), board.anchor);
    });
  }
  it("with no anchor element both anchors are the corners: today's offset", () => {
    assert.deepEqual(flipTranslate({ x: 10, y: 20 }, board.root, board.root, 3), { x: 10 - board.root.x, y: 20 - board.root.y });
  });
});

describe("reversed half-way (C)", () => {
  const v = views[1];
  it("starts from where the anchor is drawn, and again when reversed twice", () => {
    // glance -> board, stopped part way: the live matrix over the board layout.
    const first = { k: 2.4, x: 250, y: 70 };
    const at = liveAnchor(board.root, board.anchor, first);
    near(at, drawn(board.anchor, board.root, first, first.k));
    // back to glance: s = k * 56 / 212
    const s = (first.k * board.font) / v.glance;
    const t = flipTranslate(at, v.anchor, v.root, s);
    near(drawn(v.anchor, v.root, t, s), at);
    // and reversed again part way through that one
    const second = { k: s + (1 - s) * 0.5, x: t.x / 2, y: t.y / 2 };
    const again = liveAnchor(v.root, v.anchor, second);
    const s2 = (second.k * v.glance) / board.font;
    near(drawn(board.anchor, board.root, flipTranslate(again, board.anchor, board.root, s2), s2), again);
  });
});

describe("wiring of the travel", () => {
  const motion = src("./kiosk-motion.ts");
  it("anchors only on a font-named node, by the face svg or Upright's first digit cell", () => {
    assert.match(motion, /\[data-flip-font\] > svg\[data-clock-face\], \[data-flip-font\] > \[aria-hidden\] > \.inline-grid/);
    assert.match(motion, /new DOMMatrix\(getComputedStyle\(node\)\.transform\)/);
    assert.match(motion, /flipTranslate\(/);
  });
  it("the clock has its stored rect refreshed when it redraws on its own tick", () => {
    assert.match(motion, /remeasure/);
    assert.match(src("../components/kiosk/kiosk-surface.tsx"), /onRedraw=\{\(\) => flip\.remeasure\("clock"\)\}/);
    const clock = src("../components/kiosk/kiosk-clock.tsx");
    assert.match(clock, /if \(lastSize\.current === size\) onRedraw\?\.\(\);/);
  });
});

const DRAWN = ["lean", "almanac", "sunbeam", "arc", "stairs"] as const;
const at = (form: FaceForm, time: string) => ({ form, time });

describe("what a redraw does (D, G, H, J)", () => {
  it("only Almanac, Sunbeam and Arc cross-fade between forms", () => {
    for (const face of DRAWN) {
      const got = faceChange(face, at("glance", "10:08"), at("board", "10:08"), false);
      if (face === "lean" || face === "stairs") assert.equal(got, null, face);
      else assert.deepEqual(got, { kind: "forms", old: at("glance", "10:08") }, face);
    }
  });
  it("the same drawing again copies nothing: the 1 s tick, and the first draw", () => {
    assert.equal(faceChange("arc", at("glance", "10:08"), at("glance", "10:08"), false), null);
  });
  it("a minute moves digits on the resting view only, and never during a cross-fade or a travel", () => {
    const prev = at("glance", "10:08");
    assert.deepEqual(faceChange("lean", prev, at("glance", "10:09"), false), { kind: "digits", old: prev });
    assert.equal(faceChange("lean", prev, at("glance", "10:09"), true), null);
    for (const form of ["board", "night"] as const) assert.equal(faceChange("arc", at(form, "10:08"), at(form, "10:09"), false), null, form);
  });
  it("a new digit count cross-fades the whole face", () => {
    for (const [a, b] of [["9:59", "10:00"], ["12:59", "1:00"]]) {
      assert.deepEqual(faceChange("stairs", at("glance", a), at("glance", b), false), { kind: "count", old: at("glance", a) });
    }
  });
  it("only the changed digits move, with or without a colon glyph", () => {
    for (const face of DRAWN) {
      assert.equal(changedGlyphs(face, "10:08", "10:09").length, 1, face);
      assert.equal(changedGlyphs(face, "10:59", "11:00").length, 3, face);
    }
    assert.deepEqual(changedGlyphs("almanac", "10:08", "10:09"), [3]); // h h m m
    assert.deepEqual(changedGlyphs("arc", "10:08", "10:09"), [4]); // h h : m m
  });
});

describe("how the digits move (H, L)", () => {
  it("24 units: Lean up, Stairs down, Arc along its tangent; Almanac and Sunbeam fade", () => {
    assert.deepEqual(digitTravel("lean", false), { enter: "translate(0px, 24px)", exit: "translate(0px, -24px)" });
    assert.deepEqual(digitTravel("stairs", false), { enter: "translate(0px, -24px)", exit: "translate(0px, 24px)" });
    assert.deepEqual(digitTravel("arc", false), { enter: "translate(-24px, 0px)", exit: "translate(24px, 0px)" });
    assert.equal(digitTravel("almanac", false), null);
    assert.equal(digitTravel("sunbeam", false), null);
  });
  it("reduced motion never moves a digit", () => {
    for (const face of DRAWN) assert.equal(digitTravel(face, true), null, face);
  });
});

describe("where the old drawing sits (E, J)", () => {
  const em = (v: unknown) => parseFloat(String(v)) * 212;
  it("between forms: the new drawing's left and baseline, the old drawing's size", () => {
    for (const face of ["almanac", "sunbeam", "arc"] as const) {
      const toBoard = faceCopyStyle(face, "forms", at("glance", "10:08"), at("board", "10:08"));
      near({ x: em(toBoard.left), y: em(toBoard.bottom) }, { x: -faceLayout(face, "board", "10:08").w, y: -10 });
      assert.ok(Math.abs(em(toBoard.width) - faceLayout(face, "glance", "10:08").w) < 1e-9);
      const toGlance = faceCopyStyle(face, "forms", at("board", "10:08"), at("glance", "10:08"));
      assert.ok(Math.abs(em(toGlance.left) + faceLayout(face, "glance", "10:08").pmX) < 1e-9, face);
      assert.equal(toGlance.position, "absolute");
    }
  });
  it("a new digit count: centred on the new drawing", () => {
    for (const face of DRAWN) {
      const now = faceLayout(face, "glance", "10:00");
      const was = faceLayout(face, "glance", "9:59");
      const s = faceCopyStyle(face, "count", at("glance", "9:59"), at("glance", "10:00"));
      assert.ok(Math.abs(em(s.left) + em(s.width) / 2 - (now.w / 2 - now.pmX)) < 1e-9, face);
    }
  });
});

describe("wiring of the drawing", () => {
  const draw = src("../components/kiosk/kiosk-clock-face.tsx");
  it("the copy comes after the real svg, says nothing, and carries no hook", () => {
    const copy = draw.slice(draw.indexOf("{ghost && ghost.kind !== \"digits\""), draw.indexOf("export function KioskClockFaceTail"));
    assert.match(copy, /aria-hidden/);
    assert.doesNotMatch(copy, /data-clock-face|data-flip|sr-only/);
  });
  it("a new digit count fades the am/pm in with the new drawing; digits and forms leave it", () => {
    const branch = draw.slice(draw.indexOf("} else if (copyRef.current) {"), draw.indexOf("// The last one started"));
    // Only under "count", and before the drawings: a view change may cancel this fade, so it must not be the one with onfinish.
    assert.match(branch, /ghost\.kind === "count" && svg\.parentElement\?\.querySelector\("\[data-flip-marker\]"\);\s*if \(marker\) fade\(marker, 0, 1\);\s*fade\(svg,/);
    assert.equal(draw.match(/data-flip-marker/g)?.length, 1);
  });
  it("digits move in a wrapping g, 180 ms fades, 320 ms moves, 120 ms reduced; a new face is a new mount", () => {
    assert.match(draw, /data-digit=/);
    assert.match(draw, /KIOSK_REEL_MS/);
    assert.match(draw, /reduced \? KIOSK_REDUCED_MS : KIOSK_FADE_MS/);
    assert.match(src("../components/kiosk/kiosk-clock.tsx"), /<KioskClockFace key=\{face\}/);
    assert.match(src("./kiosk-motion.ts"), /KIOSK_REEL_MS = 320/);
    assert.match(draw, /position: "relative"/);
  });
});
