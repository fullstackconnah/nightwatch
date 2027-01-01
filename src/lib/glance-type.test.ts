// TYPE-T1: the sky-tinted kiosk inks, the outside temperature's hue and the clock's travel between views.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { SUNROOM_STOPS, sunroomCssVars, sunroomStateAt } from "./sunroom-light.ts";
import { tempHue, type TempHue } from "./temp-hue.ts";
import { flipScale } from "./flip-scale.ts";

const stop = (name: string) => sunroomStateAt(SUNROOM_STOPS.findIndex((s) => s.name === name));
const vars = (name: string, sky?: { elevationDeg: number; cloud01: number }) => {
  const state = stop(name);
  return sunroomCssVars(state, state.light, sky);
};

describe("sky-tinted ink (A)", () => {
  const ink = (elevationDeg: number, cloud01 = 0) => vars("midday", { elevationDeg, cloud01 })["--sr-clock-ink"];
  it("umber at elevation 3 and below, navy at 18 and above", () => {
    assert.deepEqual([ink(-1), ink(3), ink(18), ink(60)], ["#54230f", "#54230f", "#14315a", "#14315a"]);
  });
  it("mixes straight between the two", () => {
    assert.equal(ink(10.5), "#342a35");
  });
  it("full cloud is the slate, at any elevation", () => {
    assert.deepEqual([ink(2, 1), ink(40, 1)], ["#2c3542", "#2c3542"]);
  });
  it("without a sun (static tokens) the light ink is the slate", () => {
    assert.equal(vars("morning")["--sr-clock-ink"], "#2c3542");
  });
});

describe("which ink each part uses (B, F, G)", () => {
  const sky = { elevationDeg: 30, cloud01: 0 };
  const pick = (v: Record<string, string>) =>
    ["clock", "key", "board-clock", "period", "night-clock"].map((k) => v[`--sr-${k}-ink`]);
  it("light: one tint for clock, date and board; am/pm stays dim; the night clock keeps the ink", () => {
    const p = stop("midday").palette;
    assert.deepEqual(pick(vars("midday", sky)), ["#14315a", "#14315a", "#14315a", p.inkDim, p.ink]);
  });
  it("dark: dim glance clock, ink-dim date and numbers, the board keeps its ink, the night clock is dimmest", () => {
    const p = stop("night").palette;
    assert.deepEqual(pick(vars("night", { elevationDeg: -20, cloud01: 0 })), ["#7f8ca5", p.inkDim, p.ink, "#7f8ca5", "#717e97"]);
  });
  it("the temperature hues follow light and dark", () => {
    const hues = (v: Record<string, string>) => ["cold", "warm", "hot"].map((k) => v[`--sr-temp-${k}`]);
    assert.deepEqual(hues(vars("midday")), ["#0b6478", "#9c5300", "#bb3a08"]);
    assert.deepEqual(hues(vars("night")), ["#79bccd", "#dba260", "#ee8d66"]);
  });
  it("--sr-ink itself is untouched", () => {
    assert.equal(vars("midday", sky)["--sr-ink"], stop("midday").palette.ink);
  });
});

describe("outside temperature hue (E)", () => {
  const fresh = (t: number) => tempHue(t, false, null);
  it("cold below 11, warm above 23, hot from 30", () => {
    assert.deepEqual([10, 11, 12, 23, 24, 29, 30].map(fresh), ["cold", null, null, null, "warm", "warm", "hot"]);
  });
  it("judges the shown (rounded) figure", () => {
    assert.deepEqual([fresh(10.4), fresh(10.6), fresh(23.5)], ["cold", null, "warm"]);
  });
  it("leaves a hue only 1 degree back past the limit", () => {
    const after = (prev: TempHue, t: number) => tempHue(t, false, prev);
    assert.deepEqual([after("cold", 11), after("cold", 12)], ["cold", null]);
    assert.deepEqual([after("warm", 23), after("warm", 22)], ["warm", null]);
    assert.deepEqual([after("hot", 29), after("hot", 28)], ["hot", "warm"]);
    assert.deepEqual([after("warm", 30), after("hot", 10), after("cold", 24)], ["hot", "cold", "warm"]);
  });
  it("no reading or a stale one is mild", () => {
    assert.equal(tempHue(null, false, "hot"), null);
    assert.equal(tempHue(36, true, "hot"), null);
  });
});

describe("clock travel between glance and board (J)", () => {
  it("scales by the type size when the node names one, so the box's other text cannot skew it", () => {
    assert.equal(flipScale({ oldWidth: 480, newWidth: 165, oldFont: 212, newFont: 53, inFlight: false }), 4);
  });
  it("keeps the width ratio for every other node", () => {
    assert.equal(flipScale({ oldWidth: 300, newWidth: 100, inFlight: false }), 3);
    assert.equal(flipScale({ oldWidth: 300, newWidth: 0, inFlight: false }), 1);
  });
  it("a reversal mid-flight starts from where the node is on screen", () => {
    // halfway: the on-screen box is 2x its layout box, which is now the glance one (212 px against the 53 px before)
    assert.equal(flipScale({ oldWidth: 960, newWidth: 480, oldFont: 53, newFont: 212, inFlight: true }), 0.5);
  });
});

const src = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const section = () => src("../app/kiosk/sunroom/surface.css").split("/* T1 glance type")[1];

describe("glance type is Sunroom only (C, D, H)", () => {
  it("every T1 selector is scoped to the Sunroom theme", () => {
    const rules = section().replace(/^[\s\S]*?\*\//, "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/@media[^{]*\{/g, "");
    const selectors = [...rules.matchAll(/([^{}]+)\{/g)].flatMap((m) => m[1].split(/,\n/)).map((s) => s.trim());
    assert.ok(selectors.length > 10);
    for (const s of selectors) assert.ok(s.startsWith('[data-kiosk-theme="sunroom"] '), s);
  });
  it("the new sizes apply only on a wide, tall landscape screen with no now-playing", () => {
    const sized = section().split("@media (orientation: landscape) and (min-width: 900px) and (min-height: 740px) {")[1];
    assert.match(sized, /:not\(\[data-np\]\) > header\[data-mode="glance"\] \[data-hero="time"\] \{[^}]*font: var\(--sr-type-clock\);[^}]*font-synthesis-weight: none;/);
    for (const t of ["date", "temp", "condition", "high"]) assert.match(sized, new RegExp(`var\\(--sr-type-${t}\\)`), t);
  });
  it("the added attributes exist only on Sunroom, so other themes' markup is unchanged", () => {
    assert.match(src("../components/kiosk/kiosk-clock.tsx"), /data-flip-font=\{sr \|\| undefined\}/);
    assert.match(src("../components/kiosk/kiosk-surface.tsx"), /data-temp-hue=\{\(sr && hue\) \|\| undefined\}/);
  });
});

describe("board and night clocks (F, G)", () => {
  it("the 10 pm clock wears fixed digit cells on Sunroom only; other themes keep their markup", () => {
    const d = src("../components/kiosk/kiosk-display.tsx");
    assert.match(d, /sr \? \(\s*<span data-sr-night-clock[^>]*>\s*\{night \? <ClockDigits time=\{night\.time\} \/>/);
    assert.match(d, /<span className="font-mono tabular-nums leading-none text-ink text-6xl md:text-8xl">/);
  });
  it("132 px 900 on a large screen, in the night ink", () => {
    assert.match(section(), /\[data-sr-night-clock\] \{[^}]*color: var\(--sr-night-clock-ink\);[^}]*font-weight: 900;[^}]*font-synthesis-weight: none;/);
    assert.match(section(), /\[data-sr-night-clock\] \{[^}]*font: var\(--sr-type-clock-night\);/);
  });
});
