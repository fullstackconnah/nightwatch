// CF1: the five still clock faces: the stored choice, the geometry, the font gate and the wiring.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { beforeEach, describe, it } from "node:test";
import {
  clearKioskClockFace,
  drawnFace,
  faceLayout,
  faceLoads,
  facePeriodStyle,
  faceRowStyle,
  faceSvgStyle,
  faceTailStyle,
  isWildFace,
  KIOSK_CLOCK_FACE_NAMES,
  KIOSK_CLOCK_FACES,
  readKioskClockFace,
  setKioskClockFace,
} from "./kiosk-clock-face.ts";

const DRAWN = ["lean", "almanac", "sunbeam", "arc", "stairs"] as const;

const data = new Map<string, string>();
const storage = { refuseRead: false, refuseWrite: false };
const refuse = (on: boolean) => {
  if (on) throw new Error("blocked");
};
(globalThis as { window?: unknown }).window = {
  localStorage: {
    getItem: (k: string) => (refuse(storage.refuseRead), data.get(k) ?? null),
    setItem: (k: string, v: string) => (refuse(storage.refuseWrite), void data.set(k, v)),
    removeItem: (k: string) => (refuse(storage.refuseWrite), void data.delete(k)),
  },
  dispatchEvent: () => true,
};

describe("the stored face (A)", () => {
  beforeEach(() => {
    storage.refuseRead = storage.refuseWrite = false;
    clearKioskClockFace();
  });
  it("nothing stored is upright", () => assert.equal(readKioskClockFace(), "upright"));
  it("a bare id round trips; choosing upright removes the key", () => {
    setKioskClockFace("lean");
    assert.equal(data.get("kiosk-clock-face"), "lean");
    assert.equal(readKioskClockFace(), "lean");
    setKioskClockFace("upright");
    assert.equal(data.has("kiosk-clock-face"), false);
  });
  it("a stored picture clock reads back", () => {
    setKioskClockFace("heron");
    assert.equal(readKioskClockFace(), "heron");
    assert.ok(isWildFace("heron"));
    setKioskClockFace("cursor");
    assert.equal(readKioskClockFace(), "cursor");
    assert.equal(KIOSK_CLOCK_FACE_NAMES.cursor, "Cursor");
  });
  it("unknown or corrupt values are upright", () => {
    for (const bad of ["", "LEAN", "comic", '"lean"', '{"face":"lean"}', "toString"]) {
      data.set("kiosk-clock-face", bad);
      assert.equal(readKioskClockFace(), "upright", bad);
    }
  });
  it("storage that throws on read is upright, never an exception", () => {
    data.set("kiosk-clock-face", "lean");
    storage.refuseRead = true;
    assert.equal(readKioskClockFace(), "upright");
  });
  it("a refused write holds the choice in memory, upright included", () => {
    storage.refuseWrite = true;
    setKioskClockFace("arc");
    assert.equal(readKioskClockFace(), "arc");
    storage.refuseWrite = false;
    setKioskClockFace("stairs");
    storage.refuseWrite = true;
    clearKioskClockFace();
    assert.equal(readKioskClockFace(), "upright");
  });
});

const cells = (face: (typeof DRAWN)[number], form: "glance" | "board", time: string) => {
  const { w, glyphs } = faceLayout(face, form, time);
  return { w, cells: glyphs.map(({ x, y, fs, transform }) => ({ x, y, fs, transform })) };
};

describe("fixed cells (B)", () => {
  it("equal length times share every cell position", () => {
    for (const face of DRAWN)
      for (const form of ["glance", "board"] as const) {
        for (const t of ["11:11", "12:44"]) assert.deepEqual(cells(face, form, t), cells(face, form, "10:08"), `${face} ${form} ${t}`);
        assert.deepEqual(cells(face, form, "9:59"), cells(face, form, "1:11"), `${face} ${form}`);
      }
  });
  it("the drawing holds the digits in order; only Almanac and Stairs drop the colon at glance", () => {
    for (const face of DRAWN) {
      const text = faceLayout(face, "glance", "12:58").glyphs.map((g) => g.ch).join("");
      assert.equal(text, face === "almanac" || face === "stairs" ? "1258" : "12:58", face);
    }
  });
  it("Almanac, Sunbeam and Arc are one straight 40 px line with the colon on the board", () => {
    const cap = { almanac: 0.62, sunbeam: 0.658, arc: 0.615 };
    for (const face of ["almanac", "sunbeam", "arc"] as const) {
      const l = faceLayout(face, "board", "10:08");
      assert.equal(l.glyphs.map((g) => g.ch).join(""), "10:08", face);
      assert.equal(l.cut, false);
      for (const g of l.glyphs) {
        assert.deepEqual([g.y, g.transform], [0, undefined]);
        assert.ok(Math.abs((g.fs * cap[face] * 56) / 212 - 40) < 1e-9, face);
      }
    }
  });
});

describe("the font gate (D)", () => {
  it("only a non-empty result counts", async () => {
    assert.equal(await faceLoads(async () => [1]), true);
    assert.equal(await faceLoads(async () => []), false);
    assert.equal(await faceLoads(async () => Promise.reject(new Error("offline"))), false);
    assert.equal(await faceLoads(() => { throw new Error("no fonts API"); }), false);
  });
  it("a face is drawn only on Sunroom, chosen and loaded", () => {
    assert.equal(drawnFace(true, "lean", true), "lean");
    assert.equal(drawnFace(true, "lean", false), null);
    assert.equal(drawnFace(false, "lean", true), null);
    assert.equal(drawnFace(true, "upright", true), null);
  });
});

describe("board and night sizes (H, I)", () => {
  it("Lean and Stairs are the glance drawing at 0.30: a 63.6 px node in a 56 px row", () => {
    assert.ok(Math.abs(63.6 / 212 - 0.3) < 1e-9);
    for (const face of ["lean", "stairs"] as const) {
      assert.deepEqual(faceLayout(face, "board", "10:08"), faceLayout(face, "glance", "10:08"));
      assert.deepEqual([faceRowStyle(face, "board").fontSize, faceRowStyle(face, "board").height], ["63.6px", "56px"]);
      assert.equal(facePeriodStyle(face, "board", "10:08").fontSize, "39.2px");
    }
    for (const face of ["almanac", "sunbeam", "arc"] as const) assert.equal(faceRowStyle(face, "board").fontSize, undefined);
  });
  it("the resting view keeps Upright's row: 1.5 lines at the smaller steps, 1 at 212 px", () => {
    assert.equal(faceRowStyle("lean", "glance").paddingBlock, "var(--sr-face-pad)");
    assert.equal(faceRowStyle("lean", "glance").boxSizing, "content-box");
    assert.equal(faceRowStyle("lean", "night").paddingBlock, undefined);
    const css = src("../app/kiosk/sunroom/surface.css");
    assert.equal(css.split("--sr-face-pad: 0.25em;").length, 2);
    for (const rule of css.split("}").filter((r) => r.includes("font: var(--sr-type-clock);"))) assert.match(rule, /--sr-face-pad: 0em;/);
  });
  it("night draws Almanac at 1.21 and Arc at 0.97, the rest at 1", () => {
    assert.deepEqual(
      DRAWN.map((f) => faceSvgStyle(f, "night", "12:58").fontSize ?? "1em"),
      ["1em", "1.21em", "1em", "0.97em", "1em"],
    );
    for (const f of DRAWN) assert.equal(faceSvgStyle(f, "glance", "12:58").fontSize, undefined);
  });
  it("am and pm reserve one width on the centred forms", () => {
    for (const f of DRAWN) assert.equal(facePeriodStyle(f, "glance", "11:59").minWidth, "1.8em");
  });
  it("the board am/pm stays flat on the row; only glance follows Lean's slope", () => {
    assert.deepEqual(facePeriodStyle("lean", "board", "10:08"), { fontSize: "39.2px" });
    assert.equal(facePeriodStyle("lean", "glance", "10:08").transform, "skewY(-5deg)");
  });
  it("Almanac's period sits under the minutes and the width still equals the drawing's", () => {
    // 12:58: pm starts at 2 x 149 + 22 of a 466 unit drawing
    assert.equal(faceTailStyle("almanac", "glance", "12:58")?.width, `${(466 - 320) / 212}em`);
    assert.equal(faceTailStyle("almanac", "board", "12:58"), null);
    assert.equal(faceTailStyle("lean", "glance", "12:58"), null);
  });
});

const src = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");

describe("wiring (C, E, K)", () => {
  it("the drawing is hidden from screen readers and the time is said once", () => {
    const c = src("../components/kiosk/kiosk-clock-face.tsx");
    assert.equal(c.match(/className="sr-only">\{time\}/g)?.length, 1);
    assert.match(c, /<svg\s+aria-hidden/);
    assert.doesNotMatch(c, /role="img"|aria-label/);
  });
  it("local digit fonts, not preloaded, no fallback face", () => {
    const c = src("../components/kiosk/kiosk-clock-face.tsx");
    for (const f of DRAWN) assert.match(c, new RegExp(`src: "\\./fonts/${f}\\.woff2"`));
    assert.equal(c.match(/preload: false/g)?.length, 5);
    assert.equal(c.match(/adjustFontFallback: false/g)?.length, 5);
    assert.equal(c.match(/display: "block"/g)?.length, 5);
  });
  it("the time node and the night clock change only when a face is drawn", () => {
    const clock = src("../components/kiosk/kiosk-clock.tsx");
    assert.match(clock, /face \? faceRowStyle\(face, form\) : undefined\}/);
    assert.match(clock, /face && clock \?/);
    assert.match(clock, /<ClockDigits time=\{clock\.time\} \/>/);
    const night = src("../components/kiosk/kiosk-display.tsx");
    assert.match(night, /face && night \? \(/);
  });
});

describe("wild ids stay out of the drawn faces (W2)", () => {
  it("knows a picture clock from a drawn one", () => {
    assert.equal(isWildFace("blinds"), true);
    assert.equal(isWildFace("lean"), false);
    assert.equal(isWildFace("upright"), false);
  });
  it("never hands a picture clock to the font faces", () => {
    assert.equal(drawnFace(true, "blinds", true), null);
  });
});

describe("Blinds can be picked and is stored like the others (W2)", () => {
  beforeEach(() => {
    data.clear();
    storage.refuseRead = storage.refuseWrite = false;
  });
  it("joins the one list; Upright stays the default and reset clears it", () => {
    assert.deepEqual(KIOSK_CLOCK_FACES.slice(-8), ["blinds", "heron", "cursor", "ripe", "tailwind", "lastlight", "phase", "track08"]);
    assert.equal(KIOSK_CLOCK_FACE_NAMES.blinds, "Blinds");
    assert.equal(readKioskClockFace(), "upright");
    setKioskClockFace("blinds");
    assert.equal(readKioskClockFace(), "blinds");
    clearKioskClockFace();
    assert.equal(readKioskClockFace(), "upright");
    assert.equal(data.size, 0);
  });
  it("old values and unknown ids read as before", () => {
    for (const [stored, want] of [["lean", "lean"], ["glitter", "upright"], ["Blinds", "upright"], ["", "upright"]]) {
      data.set("kiosk-clock-face", stored);
      assert.equal(readKioskClockFace(), want, stored);
    }
  });
});
