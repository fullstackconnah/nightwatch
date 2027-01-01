/* LIGHTS-5B1: the lamp sheet. The words and the write rules are pure; the shell is checked in the source (no DOM here). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LAMP_LEVELS, lampGesture, lampStatus, levelLit, type Gesture, type GestureEvent } from "./kiosk-lamp.ts";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8").replace(/\r\n/g, "\n");
const noComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "");
const light = (on: boolean, brightnessPct: number | null, dimmable = true) => ({ entityId: "light.a", name: "Lamp", available: true, on, brightnessPct, dimmable });
const writes = (events: GestureEvent[]) => {
  let g: Gesture | undefined;
  const out: number[] = [];
  for (const e of events) {
    const [next, effects] = lampGesture(g, e);
    g = next;
    for (const f of effects) if (f.type === "write") out.push(f.pct);
  }
  return out;
};

describe("I and J: words and levels", () => {
  it("the status line", () => {
    assert.equal(lampStatus(light(true, 60)), "On at 60%");
    assert.equal(lampStatus(light(true, null)), "On");
    assert.equal(lampStatus(light(true, 60, false)), "On");
    assert.equal(lampStatus(light(false, null)), "Off");
  });
  it("three levels, lit within 1 point", () => {
    assert.deepEqual(LAMP_LEVELS.map(([word, pct]) => `${word} ${pct}%`), ["Low 10%", "Half 50%", "Full 100%"]);
    assert.equal(levelLit(49, 50), true);
    assert.equal(levelLit(51, 50), true);
    assert.equal(levelLit(52, 50), false);
    assert.equal(levelLit(null, 10), false);
  });
  it("20 movements give one write; a close before the timer gives one, not two", () => {
    const moves: GestureEvent[] = Array.from({ length: 20 }, (_, i) => ({ type: "key", pct: i + 30 }));
    const rest: GestureEvent = { type: "rest" };
    assert.deepEqual(writes([...moves, rest]), [49]);
    // close: the flush is a rest; the timer it cleared finds nothing.
    assert.deepEqual(writes([...moves, rest, rest]), [49]);
  });
});

describe("G to L: the sheet in the source", () => {
  const sheet = () => noComments(read("src/components/kiosk/kiosk-light-sheet.tsx"));
  it("the house sheet shell: portal, grabber, slide out, Escape", () => {
    const s = sheet();
    for (const part of [/<KioskPortal>/, /data-sr-overlay="sheet"/, /<SunSheetGrabber /, /aria-modal="true"/, /data-sr-sheet-body/, /"Escape"/]) assert.match(s, part);
  });
  it("the backdrop closes only a press that also started on it", () => {
    const s = sheet();
    assert.match(s, /fromBackdrop\.current = e\.target === e\.currentTarget/);
    assert.match(s, /fromBackdrop\.current && e\.target === e\.currentTarget\) requestClose/);
  });
  it("closing sends a waiting level first", () => {
    const close = /function requestClose[\s\S]*?\n  }/.exec(sheet())![0];
    assert.ok(close.indexOf("flush.current()") > 0 && close.indexOf("flush.current()") < close.indexOf("slideSheetOut"));
  });
  it("chips mark the chosen lamp, and the picker hides with one", () => {
    assert.match(sheet(), /shown\.length > 1/);
    assert.match(sheet(), /aria-pressed=\{l\.entityId === id\}/);
  });
  it("the words for trouble", () => {
    assert.match(sheet(), /This light isn't answering\. Check it has power\./);
    assert.match(sheet(), /Home Assistant isn't answering\./);
  });
  it("L: a long name takes the ellipsis, 'Try again.' never does", () => {
    const tile = noComments(read("src/components/kiosk/kiosk-light-tile.tsx"));
    assert.match(tile, /Couldn't change&nbsp;<\/span>\s*<span className="truncate">\{name\}<\/span>/);
    assert.match(tile, /<span className="shrink-0 whitespace-nowrap">&nbsp;Try again\.<\/span>/);
    assert.match(tile, /const \[silent\] = useState\(quiet\);/);
    assert.match(tile, /role=\{silent \? undefined : "alert"\}/);
  });
  it("L: one failure is announced once, whether the sheet opens or closes during it", () => {
    // Board: the role is fixed when a lamp's line first appears; a different lamp's line is a new one.
    assert.match(noComments(read("src/components/kiosk/kiosk-light-tile.tsx")), /<LampFailed key=\{failed\.entityId\}/);
    // Sheet: quiet for a failure already showing when this lamp's view opened, until it clears.
    const sheet = noComments(read("src/components/kiosk/kiosk-light-sheet.tsx"));
    assert.match(sheet, /<SheetStatus key=\{id\}/);
    assert.match(sheet, /const \[old, setOld\] = useState\(failed\);\s*if \(old && !failed\) setOld\(false\);/);
    assert.match(sheet, /quiet=\{old\}/);
  });
  it("D: the key of an unavailable lamp stays a live button", () => {
    const tile = noComments(read("src/components/kiosk/kiosk-light-tile.tsx"));
    assert.match(tile, /aria-disabled=\{!available \|\| undefined\}/);
    assert.doesNotMatch(tile, /disabled=\{!available\}/);
  });
  it("E and F: one Adjust key, and the sheet is KioskHub's, outside the board", () => {
    const hub = noComments(read("src/components/kiosk/kiosk-hub.tsx"));
    assert.match(hub, /aria-label="Adjust lights"/);
    assert.match(hub, /<KioskBoard[\s\S]*?\/>\s*\{[\s\S]*?<KioskLightSheet/);
    assert.match(hub, /useLampHolds\(ha, known\.current\)/);
  });
});
