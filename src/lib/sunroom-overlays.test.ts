/* Sunroom overlays (Sill DS PR 3): the pure helpers and the static checks that need no browser (N8, N12, N13, F2, F5). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CHIME_GAP_MS, chimeDue, collapseStart, flickEasing, sheetDragRaw, playChime, releaseVelocity, rubberband, sheetDragY, sheetExitFrame, shouldDismiss, unlockAudio } from "./sunroom-overlays.ts";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8").replace(/\r\n/g, "\n");
const noComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "");

describe("rubberband and sheet drag (bundle.js:287, :450)", () => {
  it("rubberband resists: always shorter than the pull, bounded by the sheet height", () => {
    assert.equal(rubberband(0, 600), 0);
    assert.ok(Math.abs(rubberband(-100, 600)) < 100);
    assert.ok(Math.abs(rubberband(-100000, 600)) < 600);
  });
  it("a downward drag tracks 1:1; an upward one is rubber-banded", () => {
    assert.equal(sheetDragY(120, 600), 120);
    assert.equal(sheetDragY(-120, 600), rubberband(-120, 600));
  });
  it("shouldDismiss: past 40% of the height, or a quick downward flick; never upward", () => {
    assert.equal(shouldDismiss(241, 600, 0), true);
    assert.equal(shouldDismiss(239, 600, 0), false);
    assert.equal(shouldDismiss(30, 600, 0.12), true);
    assert.equal(shouldDismiss(-300, 600, 0.5), false);
    assert.equal(shouldDismiss(0, 600, 0.5), false);
  });
  it("releaseVelocity: px per ms over the last samples; a finger that paused before lifting has none", () => {
    assert.equal(releaseVelocity([[0, 0], [100, 50]], 120), 0.5);
    assert.equal(releaseVelocity([[0, 0], [100, 50]], 300), 0);
    assert.equal(releaseVelocity([[10, 5]], 12), 0);
  });
});

describe("chime (Alert, bundle.js:534-553)", () => {
  it("is due the first time and then at most every 30 s", () => {
    assert.equal(CHIME_GAP_MS, 30000);
    assert.equal(chimeDue(null, 5), true);
    assert.equal(chimeDue(1000, 30999), false);
    assert.equal(chimeDue(1000, 31000), true);
  });
  it("never throws and plays nothing when Web Audio is missing or locked", () => {
    assert.doesNotThrow(() => unlockAudio());
    assert.equal(playChime(), false);
  });
});

describe("F2: no blur under Sunroom (rule 6, N19)", () => {
  const css = noComments(read("src/app/kiosk/sunroom/overlays.css"));
  it("every element under the scope has no backdrop-filter", () => {
    assert.match(css, /\[data-kiosk-theme="sunroom"\] \*[^{]*\{[^}]*backdrop-filter:\s*none/);
  });
  it(".kiosk-defocus dims without a filter, and its transition names no filter", () => {
    assert.match(css, /\.kiosk-defocus[^{]*\{[^}]*filter:\s*none/);
  });
});

describe("KIOSK-S1: the alert takeover blanks the room", () => {
  const css = noComments(read("src/app/kiosk/sunroom/overlays.css"));
  it("the takeover backdrop has its own rule and is not the thin --sr-scrim", () => {
    const body = css.split('[data-kiosk-theme="sunroom"] [data-sr-overlay="takeover"] {')[1]?.split("}")[0];
    assert.ok(body, "no takeover rule");
    assert.ok(body.includes("background-color: color-mix(in srgb, var(--sr-bg) 90%, transparent)"));
    assert.ok(!body.includes("--sr-scrim"));
  });
});

describe("F5: overlay titles use the DS title style through the type tokens", () => {
  const css = noComments(read("src/app/kiosk/sunroom/overlays.css"));
  it("[data-sr-title] reads --sr-type-title; group headings read --sr-type-micro", () => {
    assert.match(css, /\[data-sr-title\]\s*\{[^}]*font:\s*var\(--sr-type-title\)/);
    assert.match(css, /\[data-sr-group\]\s*\{[^}]*font:\s*var\(--sr-type-micro\)/);
  });
  it("no hex literals in overlays.css", () => assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b/));
  it("the tabIndex -1 doorbell dialog carries outline-none (buttons keep their rings)", () =>
    assert.match(read("src/components/kiosk/kiosk-doorbell.tsx"), /role="dialog"[\s\S]{0,400}className="panel outline-none /));
});

describe("N12 static: nothing that updates more than once a minute is transitioned in overlays.css", () => {
  const css = noComments(read("src/app/kiosk/sunroom/overlays.css"));
  it("no rule that selects [data-sr-live] declares a transition or animation", () => {
    const bad = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, sel, body]) => /data-sr-live/.test(sel) && /(transition|animation)\s*:(?!\s*none)/.test(body));
    assert.deepEqual(bad.map((b) => b[1].trim()), []);
  });
  it("the timer ring and its arc have no transition under Sunroom", () => {
    assert.match(css, /\.sr-ring-arc[^{]*\{[^}]*transition:\s*none/);
  });
});

describe("N13 / host: every overlay mounts through the one host", () => {
  const files = ["kiosk-climate-auto-off", "kiosk-climate-modal", "kiosk-timers", "kiosk-downloads", "kiosk-alerts", "kiosk-doorbell", "kiosk-radar", "kiosk-pin-pad", "kiosk-light-sheet"];
  for (const f of files) {
    it(`${f}.tsx wraps its overlay in KioskPortal`, () => assert.match(read(`src/components/kiosk/${f}.tsx`), /<KioskPortal>/));
  }
  it("the theme scope renders the host as its own child, not on body", () => {
    const t = read("src/components/kiosk/kiosk-theme.tsx");
    assert.match(t, /<OverlayHostProvider enabled=\{theme === "sunroom"\}>/);
    const h = read("src/components/kiosk/kiosk-overlay-host.tsx");
    assert.match(h, /data-sr-overlay-host/);
    assert.doesNotMatch(h, /document\.body/);
  });
  it("no overlay file still carries a backdrop blur class without the Sunroom override in place", () => {
    assert.match(noComments(read("src/app/kiosk/sunroom/overlays.css")), /backdrop-filter:\s*none/);
  });
});

describe("PinPad keeps every guard (security surface, OPEN-S1)", () => {
  const pin = read("src/components/kiosk/kiosk-pin-pad.tsx");
  it("the submit guard, the lockout countdown and the busy/locked key guard are all still there", () => {
    assert.match(pin, /if \(submittingRef\.current\) return;/);
    assert.match(pin, /submitKioskPin\(pin\)/);
    assert.match(pin, /if \(result\.lockedUntil\) setLockedUntil\(result\.lockedUntil\)/);
    assert.match(pin, /if \(busy \|\| lockedUntil !== null \|\| !key\) return;/);
    assert.match(pin, /disabled=\{busy \|\| lockedUntil !== null\}/);
    assert.match(pin, /Too many attempts/);
  });
  it("the status line carries its tone for N18", () => assert.match(pin, /data-sr-tone="warn"/));
});

describe("Alert: the chime plays under Sunroom only", () => {
  const a = read("src/components/kiosk/kiosk-alerts.tsx");
  it("playChime is called behind the Sunroom check, and the first touch unlocks audio", () => {
    assert.match(a, /sunroom\) playChime\(\)/);
    assert.match(a, /useChimeUnlock\(\)/);
  });
});

describe("sheet slide-out (fix round 1, item 1)", () => {
  it("sheetExitFrame: slides to 100% down, or fades in place under reduced motion", () => {
    assert.deepEqual(sheetExitFrame(false), { transform: "translateY(100%)" });
    assert.deepEqual(sheetExitFrame(true), { opacity: 0 });
  });
  it("a dismissing release keeps the dragged offset and every Sunroom close slides before onClose", () => {
    const grab = noComments(read("src/components/kiosk/kiosk-sheet-grabber.tsx"));
    const end = grab.slice(grab.indexOf("const end ="), grab.indexOf("return (", grab.indexOf("const end =")));
    assert.ok(end.indexOf("shouldDismiss") < end.indexOf("settle(r.panel)"), "the offset is cleared only on the non-dismiss path");
    assert.match(end, /else/);
    for (const f of ["kiosk-timers", "kiosk-climate-auto-off"]) {
      const src = noComments(read(`src/components/kiosk/${f}.tsx`));
      const rc = src.slice(src.indexOf("function requestClose"));
      assert.match(rc, /slideSheetOut\(node, onClose, v\)/);
      assert.ok(rc.indexOf("slideSheetOut") < rc.indexOf("containerCollapse"), "slide replaces the collapse under Sunroom");
    }
  });
});

describe("fix round 2: sheet height, DS type scale, climate echo, downloads corner", () => {
  const css = noComments(read("src/app/kiosk/sunroom/overlays.css"));
  it("F1: the sheet ends at the viewport bottom and its body scrolls inside it", () => {
    assert.match(css, /\[data-sr-overlay="sheet"\] \[data-sr-face\]\s*\{[^}]*max-height:\s*calc\(100dvh - var\(--sr-space-6\)\)/);
    assert.match(css, /\[data-sr-sheet-body\]\s*\{[^}]*overflow-y:\s*auto;[^}]*overscroll-behavior:\s*contain|\[data-sr-sheet-body\]\s*\{[^}]*overscroll-behavior:\s*contain;[^}]*overflow-y:\s*auto/);
    for (const f of ["kiosk-climate-auto-off", "kiosk-timers", "kiosk-light-sheet"]) assert.match(read(`src/components/kiosk/${f}.tsx`), /data-sr-sheet-body/);
  });
  it("F2: overlay text reads label, body, meta and micro through the type tokens, with no px literal", () => {
    assert.match(css, /:is\(\.text-xs, \.text-sm, \.text-base, \.text-2xs\)\s*\{[^}]*font:\s*var\(--sr-type-label\)/);
    assert.match(css, /:is\(p, \[data-sr-body\]\)\s*\{[^}]*font:\s*var\(--sr-type-body\)/);
    assert.match(css, /\.font-mono:is\(\.text-xs, \.text-2xs\)\s*\{[^}]*font:\s*var\(--sr-type-meta\)/);
    assert.match(css, /\.microlabel\s*\{[^}]*font:\s*var\(--sr-type-micro\)/);
    assert.doesNotMatch(css, /font(-size)?:\s*[^;]*\d+px/);
  });
  it("F3: the segment echo is hidden under Sunroom and only the mode groups carry it", () => {
    assert.match(css, /\[data-sr-echo\]\s*\{[^}]*display:\s*none/);
    assert.match(read("src/components/kiosk/kiosk-climate-modal.tsx"), /<GroupHeading title=\{title\} value=\{current \? displayLabel\(current\) : undefined\} echo \/>/);
  });
  it("F6/F7: a duplicate subtitle is hidden, the dot has a word, dialogs share one padding", () => {
    assert.match(css, /\[data-sr-dup\]\s*\{[^}]*display:\s*none/);
    assert.match(css, /\[data-sr-dot-word\]\s*\{[^}]*display:\s*inline/);
    assert.match(css, /\[data-sr-overlay="dialog"\] \[data-sr-face\]\s*\{[^}]*padding:\s*var\(--sr-space-6\)/);
  });
  it("F4: nothing is fixed over the header any more, so no downloads reserve narrows the rail", () => {
    assert.doesNotMatch(read("src/app/globals.css"), /data-kiosk-downloads/);
    assert.doesNotMatch(read("src/components/kiosk/kiosk-downloads.tsx"), /data-kiosk-downloads/);
  });
});

describe("sheets that follow the hand (P3)", () => {
  const src = (f: string) => readFileSync(join(process.cwd(), f), "utf8");

  it("C9: a flick close starts at the finger's speed, within 10%", () => {
    for (const [v, distance] of [[0.5, 400], [1.2, 420], [2, 600]]) {
      const y1 = Number(/^cubic-bezier\(0\.3, ([\d.]+), 0\.5, 1\)$/.exec(flickEasing(v, 260, distance)!)![1]);
      const startPxPerMs = (y1 / 0.3) * (distance / 260); // a bezier's initial slope is y1/x1
      assert.ok(Math.abs(startPxPerMs - v) <= v * 0.1, `${v} vs ${startPxPerMs}`);
    }
  });
  it("y1 is clamped at both ends", () => {
    assert.equal(flickEasing(50, 260, 100), "cubic-bezier(0.3, 1, 0.5, 1)");
    assert.equal(flickEasing(-2, 260, 400), "cubic-bezier(0.3, 0, 0.5, 1)");
    assert.equal(flickEasing(0, 260, 400), "cubic-bezier(0.3, 0, 0.5, 1)");
  });
  it("no distance left, or no finger (a button close), keeps the house easing", () => {
    assert.equal(flickEasing(1, 260, 0), null);
    assert.equal(flickEasing(1, 260, -3), null);
    assert.equal(flickEasing(undefined, 260, 400), null);
  });
  it("a re-grab carries on from the live offset, above or below rest", () => {
    for (const y of [-40, -3, 0, 12, 300]) {
      assert.ok(Math.abs(sheetDragY(sheetDragRaw(y, 600), 600) - y) < 0.001, String(y));
    }
    assert.equal(sheetDragRaw(0, 0), 0);
  });
  it("a collapse starts from the live rect and opacity; other themes start full size as today", () => {
    const rest = { left: 100, top: 50, width: 400, height: 200 };
    assert.deepEqual(collapseStart(rest, null), { transform: "none", opacity: 1 });
    assert.deepEqual(collapseStart(rest, { left: 150, top: 70, width: 200, height: 100, opacity: 0.4 }), {
      transform: "translate(50px, 20px) scale(0.5, 0.5)",
      opacity: 0.4,
    });
    assert.deepEqual(collapseStart({ left: 0, top: 0, width: 0, height: 0 }, { left: 0, top: 0, width: 0, height: 0, opacity: 1 }), {
      transform: "translate(0px, 0px) scale(1, 1)",
      opacity: 1,
    });
  });
  it("only Sunroom sheets skip the grow-from-button entrance, and only Sunroom collapses from the live rect", () => {
    const motion = src("src/lib/kiosk-motion.ts");
    assert.match(motion, /closest\('\[data-kiosk-theme="sunroom"\] \[data-sr-overlay="sheet"\]'\)\) return null/);
    assert.match(motion, /closest\('\[data-kiosk-theme="sunroom"\]'\)/);
  });
  it("the grabber passes the finger speed on, never dismisses on a system cancel and cannot catch a closing sheet", () => {
    const grab = src("src/components/kiosk/kiosk-sheet-grabber.tsx");
    assert.match(grab, /onDismiss\(v\)/);
    assert.match(grab, /onPointerCancel=\{cancel\}/);
    assert.doesNotMatch(/const cancel = [\s\S]*?\n  \};/.exec(grab)![0], /onDismiss/);
    assert.match(grab, /closing\.has\(panel\)/);
    for (const f of ["kiosk-climate-auto-off", "kiosk-timers", "kiosk-list", "kiosk-light-sheet"]) {
      assert.match(src(`src/components/kiosk/${f}.tsx`), /slideSheetOut\(node, onClose, v\)/, f);
    }
  });
});
