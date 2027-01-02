// TYPE-T1: the sky-tinted kiosk inks, the outside temperature's hue and the clock's travel between views.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { SUNROOM_STOPS, sunroomCssVars, sunroomStateAt } from "./sunroom-light.ts";
import { tempHue, type TempHue } from "./temp-hue.ts";
import { fadeFlipMarker, flipScale } from "./flip-scale.ts";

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
    ["clock", "key", "board-clock", "night-clock"].map((k) => v[`--sr-${k}-ink`]);
  it("light: one tint for clock, date and board; the night clock keeps the ink", () => {
    const p = stop("midday").palette;
    assert.deepEqual(pick(vars("midday", sky)), ["#14315a", "#14315a", "#14315a", p.ink]);
  });
  it("dark: dim glance clock, ink-dim date and numbers, the board keeps its ink, the night clock is dimmest", () => {
    const p = stop("night").palette;
    assert.deepEqual(pick(vars("night", { elevationDeg: -20, cloud01: 0 })), ["#828fa7", p.inkDim, p.ink, "#717e97"]);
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
  it("the large sizes apply on a wide, tall landscape screen with nothing playing", () => {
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

describe("T1 fix round 1", () => {
  const fake = () => {
    const running: { keys: Keyframe[]; timing: KeyframeAnimationOptions; live: boolean; cancel(): void }[] = [];
    const mk = () => {
      const own: typeof running = [];
      return {
        animate(keys: Keyframe[], timing: KeyframeAnimationOptions) {
          const a = { keys, timing, live: true, cancel() { this.live = false; } };
          own.push(a);
          running.push(a);
          return a;
        },
        getAnimations: () => own.filter((a) => a.live),
      };
    };
    const [marker, date] = [mk(), mk()]; // am/pm and the date
    const node = { querySelectorAll: (s: string) => (s === "[data-flip-marker]" ? [marker, date] : []) };
    return { node: node as unknown as HTMLElement, running, marker, date };
  };
  const timing = { duration: 600 };
  it("the am/pm marker is hidden until 60% of the travel, then fades in, opacity only", () => {
    const { node, running } = fake();
    fadeFlipMarker(node, timing);
    assert.equal(running.length, 2); // the am/pm and the date
    for (const a of running) {
      assert.deepEqual(a.keys, [{ opacity: 0 }, { opacity: 0, offset: 0.6 }, { opacity: 1 }]);
      assert.deepEqual(a.timing, timing); // no fill: it rests at its own opacity, 1
    }
  });
  it("a reversal leaves no stale fade, with or without a second travel", () => {
    const { node, marker, date } = fake();
    fadeFlipMarker(node, timing);
    fadeFlipMarker(node, timing);
    for (const m of [marker, date]) assert.equal(m.getAnimations().length, 1);
    fadeFlipMarker(node);
    for (const m of [marker, date]) assert.equal(m.getAnimations().length, 0);
  });
  it("a node with no marker is left alone, and the clock and the FLIP are wired to it", () => {
    fadeFlipMarker({ querySelectorAll: () => [] } as unknown as HTMLElement, timing);
    assert.match(src("../components/kiosk/kiosk-clock.tsx"), /<span data-flip-marker=\{sr \|\| undefined\}/);
    assert.match(src("../components/kiosk/kiosk-clock.tsx"), /data-hero="date"\s+data-flip-marker=\{sr \|\| undefined\}/);
    const m = src("./kiosk-motion.ts");
    assert.match(m, /inFlight\?\.cancel\(\);\s*fadeFlipMarker\(node\);/);
    assert.match(m, /fadeFlipMarker\(node, \{ duration: KIOSK_MOVE_MS \}\);/);
  });
  it("the 10 pm am/pm wears the night ink at every size after dark, and keeps ink-dim small on a light sky", () => {
    const p = stop("night").palette;
    assert.equal(vars("night")["--sr-night-period-ink"], "#717e97");
    assert.equal(vars("morning")["--sr-night-period-ink"], stop("morning").palette.inkDim);
    assert.notEqual(p.inkDim, "#717e97");
    const outsideMedia = section().split("/* The 10 pm to 5 am clock.")[1].split("@media")[0];
    assert.match(outsideMedia, /\[data-sr-night-clock\] \[data-sr-period\] \{\s*color: var\(--sr-night-period-ink\);\s*\}/);
  });
});

describe("T1 fix round 2", () => {
  const BIG = "@media (orientation: landscape) and (min-width: 900px) and (min-height: 740px) {\n";
  const PLAYING = "@media (orientation: landscape) and (min-width: 1180px) and (min-height: 800px) {\n";
  const media = (head: string) => section().split(head)[1]?.split("\n}\n")[0].replace(/\/\*[\s\S]*?\*\//g, "") ?? "";
  const rule = (body: string, selectorEnd: string) => body.split("}").find((r) => r.split("{")[0].trim().endsWith(selectorEnd))?.split("{")[1] ?? "";

  it("rows sit at the picked picture's tops: margins, root gap and spacer", () => {
    const big = media(BIG);
    assert.match(rule(big, ':not([data-np])'), /gap: var\(--sr-space-1\);/);
    assert.match(rule(big, "::before"), /flex: 0 1 76px;/);
    assert.match(rule(big, '[data-testid="kiosk-forecast-slot"]'), /margin-top: -8px;/);
    assert.match(rule(big, ".sr-dots"), /margin-top: -25px;/);
    assert.match(rule(big, "> :nth-child(4)"), /margin-top: -5px;/);
    assert.match(rule(big, '[data-glance-widget="scenes"]'), /margin-top: 6px;/);
  });
  it("the round 1 bin night rule is gone: the spacer absorbs the line", () => {
    assert.doesNotMatch(section(), /max-height: 800px\) \{[^{}]*:has\(\[data-bin-night="line"\]\)/);
  });
  it("with audio on a large screen with no bin line the layout is the same, and the bottom padding goes", () => {
    const playing = media(PLAYING);
    assert.match(playing, /padding-bottom: 0;/);
    const same = playing.replaceAll('[data-np]:not(:has([data-bin-night="line"]))', ":not([data-np])").replace(/\n +padding-bottom: 0;/, "");
    assert.equal(same, media(BIG));
  });
  it("with audio anywhere else in landscape only the weights change", () => {
    const body = media("@media (orientation: landscape) {\n");
    const np = body.split("}").filter((r) => r.includes("[data-np]"));
    for (const r of np) assert.doesNotMatch(r.split("{")[1], /font:|font-size|margin|padding/);
    const heavy = np.find((r) => r.includes("font-weight: 900;")) ?? "";
    for (const s of ['[data-hero="time"]', '[data-hero="temp"]', ".sr-fc-hi"]) assert.ok(heavy.includes(s), s);
    const bold = np.find((r) => r.includes("font-weight: 700;")) ?? "";
    for (const s of ['[data-hero="date"]', '[data-hero="cond"]', ".sr-fc-day", ":nth-child(4)", '[data-glance-widget="weather-outlook"] p']) assert.ok(bold.includes(s), s);
  });
  it("lows 600; scene key, corner keys and bin line 700", () => {
    const body = media("@media (orientation: landscape) {\n");
    assert.match(rule(body, ".sr-fc-lo"), /font-weight: 600;/);
    const keys = body.split("}").find((r) => r.includes('[data-rain-zone="tiles"] button')) ?? "";
    for (const s of ['[data-glance-widget="scenes"] button', '[data-bin-night="line"]', '[data-bin-night="line"] span', "font-weight: 700;"]) assert.ok(keys.includes(s), s);
  });
  it("Sunroom's playing clock is not shrunk by the shared !important class at 800 px high", () => {
    assert.match(src("../components/kiosk/kiosk-clock.tsx"), /!full && !sr && "group-data-\[np\]\/col:\[@media\(max-height:800px\)\]:!text-\[4\.5rem\]"/);
    assert.match(section(), /@media \(max-height: 800px\) \{\s*\[data-kiosk-theme="sunroom"\] \[data-np\] > header\[data-mode="glance"\] \[data-hero="time"\] \{\s*font-size: 4\.5rem;/);
  });
});
