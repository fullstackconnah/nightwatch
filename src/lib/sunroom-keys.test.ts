/* SUNROOM-S4: trays and keys. The pure choices, plus static checks for the wiring and the CSS that need a browser otherwise. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as C from "./sunroom-controls.ts";
import * as S from "./kiosk/sunroom-sun.ts";
import { SUNROOM_STOPS, sunroomCssVars, sunroomStateAt } from "./sunroom-light.ts";

const read = (p: string) => (existsSync(join(process.cwd(), p)) ? readFileSync(join(process.cwd(), p), "utf8").replace(/\r\n/g, "\n") : "");
const hub = read("src/components/kiosk/kiosk-hub.tsx");
const board = read("src/app/kiosk/sunroom/board.css").replace(/\/\*[\s\S]*?\*\//g, "");

describe("B: which cell is a tray and which a slab", () => {
  it("the side panel is a tray only when it has scenes", () => {
    assert.equal(C.sideMaterial(3), "tray");
    assert.equal(C.sideMaterial(0), "slab");
  });
  it("each section says its own material", () => {
    for (const label of ["Climate", "Lights", "Switches"]) assert.match(hub, new RegExp(`<Cell material="tray"[^>]*>[\\s\\S]{0,700}?<SectionHeader icon=\\{\\w+\\} label="${label}"`), label);
    assert.match(hub, /<Cell material=\{sideMaterial\(scenes\.length\)\}/);
    assert.equal(hub.match(/role="status" data-sr-cell=/g)?.length, 4, "the four status cells are slabs");
  });
});

describe("G: the count is a label, not text", () => {
  it("not drawn in Sunroom unless stale", () => {
    assert.equal(C.headNote(true, false, "2 of 3 on"), undefined);
    assert.equal(C.headNote(true, true, "last confirmed"), "last confirmed");
    assert.equal(C.headNote(false, false, "2 of 3 on"), "2 of 3 on");
  });
  it("the group label carries the count", () => {
    assert.equal(C.groupLabel("Lights", "2 of 3 on"), "Lights, 2 of 3 on");
  });
});

describe("H: a dot only when on", () => {
  it("off chips draw no pip unless busy; scene chips never", () => {
    assert.match(board, /button\.sr-chip:not\(\[aria-checked="true"\], \[aria-busy="true"\]\) \.sr-pip[^{]*\{\s*display: none/);
  });
});

describe("H: a busy scene key stays a key", () => {
  it("keeps its spinner when disabled", () => {
    assert.match(board, /button\.sr-chip:disabled:not\(\[aria-busy="true"\]\) \.sr-pip/);
  });
  it("keeps its key face and shadow when disabled", () => {
    assert.match(board, /button\.sr-chip\[aria-busy="true"\]:disabled[^{]*\{\s*background: var\(--sr-key\);\s*box-shadow: var\(--sr-shadow-bevel\)/);
    assert.match(board, /button\.sr-chip\[aria-busy="true"\]:disabled[^{]*::before\s*\{\s*opacity: 1/);
  });
});

describe("S: a pressed sheet button is still under reduced motion", () => {
  it("the reduced-motion selector is as specific as the press rule", () => {
    const reduced = board.slice(board.indexOf("prefers-reduced-motion"));
    assert.match(reduced, /\[data-sr-overlay="sheet"\] button\.kiosk-press:not\(\.sr-switch\):active:not\(:disabled\) \{\s*transform: none/);
  });
});

describe("J: when Today is one line", () => {
  const quiet = { nothingOn: true, playing: false, stale: false, loading: false };
  it("an agenda still loading", () => assert.equal(C.todayOneLine({ ...quiet, loading: true }), false));
  it("the display passes the agenda loading state through", () => assert.match(read("src/components/kiosk/kiosk-display.tsx"), /todayOneLine\(\{[^}]*loading: agenda\.loading/));
  it("nothing on, nothing playing, agenda fresh", () => assert.equal(C.todayOneLine(quiet), true));
  it("something on", () => assert.equal(C.todayOneLine({ ...quiet, nothingOn: false }), false));
  it("something playing", () => assert.equal(C.todayOneLine({ ...quiet, playing: true }), false));
  it("a stale agenda", () => assert.equal(C.todayOneLine({ ...quiet, stale: true }), false));
});

describe("L: the running count", () => {
  it("is hidden only in Sunroom's full view, or where the caller already hides it", () => {
    assert.equal(C.runningHidden(true, "full", false), true);
    assert.equal(C.runningHidden(true, "glance", false), false);
    assert.equal(C.runningHidden(false, "full", false), false);
    assert.equal(C.runningHidden(false, "glance", true), true);
  });
});

describe("M: the auto-off key's text", () => {
  it("lit says when; off and warn keep their words; other themes are untouched", () => {
    assert.equal(C.autoOffDrawn(true, true, { text: "23:00", tone: "accent" }), "Off at 23:00");
    assert.equal(C.autoOffDrawn(true, false, { text: "off", tone: "dim" }), "off");
    assert.equal(C.autoOffDrawn(true, true, { text: "unread", tone: "warn" }), "unread");
    assert.equal(C.autoOffDrawn(false, true, { text: "23:00", tone: "accent" }), "23:00");
  });
});

describe("Q: a clock that steps backwards", () => {
  it("does not push the value away from its target", () => assert.equal(S.easeToward(0.5, 0.6, -3_600_000), 0.5));
});

describe("C: tray and key colours come from the tick", () => {
  it("every stop emits them", () => {
    for (let i = 0; i < SUNROOM_STOPS.length; i++) {
      const st = sunroomStateAt(i, { elev01: 0.5 });
      const v = sunroomCssVars(st, st.light);
      assert.match(v["--sr-tray"] ?? "", /^#[0-9a-f]{6}$/);
      assert.match(v["--sr-key"] ?? "", /^#[0-9a-f]{6}$/);
    }
  });
});

describe("E: dialogs mounted inside a cell stay out", () => {
  it("every board rule for trays, keys and headings excludes them", () => {
    const selectors = [...board.matchAll(/(?:^|[{}])\s*([^{}@]+?)\s*\{/g)].map((m) => m[1]).filter((s) => s.includes(".grid-cols-12"));
    assert.ok(selectors.length > 5);
    for (const s of selectors.flatMap((x) => x.split(/,\n/))) assert.match(s, /:not\(\[role="dialog"\] \*\)/, s);
  });
});

describe("fix round 2: radius contract and stale note case", () => {
  const globals = read("src/app/globals.css");
  it("the Sunroom !important radius leaves the radar, dock and corner keys alone", () => {
    const sel = globals.match(/\[data-kiosk-theme="sunroom"\] button:not\(([^{]*)\{\s*border-radius: 0\.875rem !important/)?.[1] ?? "";
    for (const part of ["[data-sr-radar]", '[data-rain-zone="dock"] button', '[data-rain-zone="corner"] button:not([data-sr-face] *)']) assert.ok(sel.includes(part), part);
  });
  it("only the stale note is sentence-cased, not a sensor name", () => {
    assert.match(board, /:is\(\.microlabel\.truncate\.text-right, \.microlabel\[data-sr-tone="bad"\]\)[^{]*::first-letter/);
  });
});
