// CF3: the clock face picker. The runner cannot load .tsx, so the cell maths is tested for real and the wiring by source.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { KIOSK_CLOCK_FACES, KIOSK_CLOCK_FACE_NAMES, uprightLayout } from "../../lib/kiosk-clock-face.ts";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const picker = () => read("./kiosk-clock-face-picker.tsx");
const appearance = () => read("./kiosk-appearance.tsx");

describe("Upright's sample cells (C)", () => {
  const nunito = [119, 90, 110, 111, 115, 112, 113, 105, 114, 113];
  it("every digit has a cell as wide as the widest, the colon keeps its own", () => {
    const l = uprightLayout("10:08", nunito, 62);
    assert.equal(l.w, 4 * 119 + 62);
    assert.deepEqual(l.glyphs.map((g) => g.x), [59.5, 178.5, 269, 359.5, 478.5]);
    assert.equal(l.glyphs.map((g) => g.ch).join(""), "10:08");
  });
  it("a wide font widens the cells, so no two digits overlap", () => {
    const wide = uprightLayout("10:08", nunito.map((w) => w * 1.5), 62);
    assert.equal(wide.w, 4 * 178.5 + 62);
    assert.equal(wide.glyphs[1].x - wide.glyphs[0].x, 178.5);
  });
  it("a one digit hour", () => assert.equal(uprightLayout("1:08", nunito, 62).w, 3 * 119 + 62));
});

describe("the picker (A, B, D, E)", () => {
  it("lists the fourteen faces from KIOSK_CLOCK_FACES, in order, by name", () => {
    assert.deepEqual(KIOSK_CLOCK_FACES.map((id) => KIOSK_CLOCK_FACE_NAMES[id]), ["Upright", "Lean", "Almanac", "Sunbeam", "Arc", "Stairs", "Blinds", "Heron", "Cursor", "Ripe", "Tailwind", "Last Light", "Phase", "Track 08"]);
    assert.match(picker(), /KIOSK_CLOCK_FACES\.filter/);
    assert.match(picker(), />\s*clock face\s*</);
    assert.ok(picker().includes("The resting clock shows the face in full. The small clock on the board can be a simpler version."));
  });
  it("a labelled group of pressed-state buttons, sample hidden from screen readers", () => {
    const p = picker();
    assert.match(p, /role="group" aria-labelledby=/);
    assert.match(p, /aria-pressed=\{active\}/);
    assert.match(p, /const active = id === stored/);
    assert.match(p, /aria-hidden className="sr-tile-sample"/);
    assert.match(p, /sr-chip sr-chip-sm sr-chip-tile/);
  });
  it("one save per tap, none on the selected tile", () => {
    assert.match(picker(), /onClick=\{\(\) => !active && setKioskClockFace\(id\)\}/);
    assert.equal(picker().match(/setKioskClockFace\(/g)?.length, 1);
  });
  it("loads every face, says when one failed, and never animates a sample", () => {
    const p = picker();
    assert.match(p, /loadFace\(id\)/);
    assert.ok(p.includes("Couldn't load"));
    assert.doesNotMatch(p, /animate|transition|data-digit|data-clock-face|<KioskClockFace /);
  });
});

describe("the Typeface tab (F, G)", () => {
  it("the picker is the first section, under Sunroom only", () => {
    const a = appearance();
    const at = a.indexOf('{theme === "sunroom" && <KioskClockFacePicker />}');
    assert.ok(at > 0 && at < a.indexOf('slotLabel="text"'));
  });
  it("the numerals sentence shows only for a Sunroom face other than Upright", () => {
    const a = appearance();
    assert.match(a, /theme === "sunroom" && face !== "upright"\s*\? "The clock uses its own face\. These change every other number\."\s*: undefined/);
    assert.match(a, /\{note && </);
  });
  it("Reset clears the face under Sunroom and leaves it alone under another theme", () => {
    assert.match(appearance(), /clearKioskThemeFonts\(theme\);\n(\s*\/\/.*\n)?\s*if \(theme === "sunroom"\) clearKioskClockFace\(\);/);
    assert.doesNotMatch(read("../../lib/kiosk-fonts.ts"), /clearKioskClockFace/);
  });
});

describe("the grid (H)", () => {
  it("2, 3 and 6 columns, and the tile out-ranks the small chip", () => {
    const css = read("../../app/kiosk/sunroom/controls.css");
    assert.match(css, /\.sr-tiles \{[^}]*repeat\(2, minmax\(0, 1fr\)\)/);
    assert.match(css, /@media \(min-width: 640px\) \{[^@]*repeat\(3,/);
    assert.match(css, /@media \(min-width: 1180px\) \{[^@]*repeat\(6,/);
    assert.match(css, /button\.sr-chip\.sr-chip-tile \{[^}]*flex-direction: column/);
  });
});

describe("digits and scenes (W2)", () => {
  it("two labelled groups, both derived from the one list", () => {
    const p = picker();
    assert.match(p, /KIOSK_CLOCK_FACES\.filter\(\(id\) => !isWildFace\(id\)\)/);
    assert.match(p, /KIOSK_CLOCK_FACES\.flatMap\(/);
    assert.equal(p.match(/role="group" aria-labelledby=\{/g)?.length, 2);
    assert.match(p, />\s*digits\s*</);
    assert.match(p, />\s*scenes\s*</);
  });
  it("a still for a sample, never the live scene", () => {
    const p = picker();
    assert.match(p, /\/kiosk-still-\$\{id\}\.webp/);
    assert.doesNotMatch(p, /faces\.load\(|KioskWildHost|createScene/);
  });
  it("says No picture, keeps the tile working", () => {
    assert.match(picker(), /onError=\{/);
    assert.ok(picker().includes("No picture"));
  });
  it("says Couldn't load when the face failed, and a tap tries again, chosen or not", () => {
    const p = picker();
    assert.match(p, /faces\.get\(id\)/);
    assert.match(p, /onClickCapture=\{[^}]*faces\.retry\(id\)/);
  });
  it("says a small screen shows Upright", () => {
    assert.ok(picker().includes("Scenes need a wide screen. This one shows Upright."));
    assert.match(picker(), /useSceneScreen\(true\)/);
  });
  it("the still has no percentage height: Safari up to 17 sizes the tile by the whole screen from it", () => {
    const still = read("../../app/kiosk/sunroom/controls.css").match(/\.sr-tile-still \{[^}]*\}/)?.[0] ?? "";
    assert.match(still, /height: auto;/);
    assert.doesNotMatch(still, /height: \d+%/);
  });
  it("2, 4 and 6 columns for scenes, the digits grid as before", () => {
    const css = read("../../app/kiosk/sunroom/controls.css");
    assert.match(css, /@media \(min-width: 640px\) \{[^@]*\.sr-tiles-scenes \{\s*grid-template-columns: repeat\(4,/);
    assert.match(css, /@media \(min-width: 1180px\) \{[^@]*\.sr-tiles-scenes \{\s*grid-template-columns: repeat\(6,/);
    assert.match(css, /aspect-ratio: 320 \/ 222/);
  });
});
