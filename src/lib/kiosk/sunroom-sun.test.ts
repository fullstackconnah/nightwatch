import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as S from "./sunroom-sun.ts";
import { sunroomIsDark, sunroomStateAt, sunroomT } from "../sunroom-light.ts";
import { wxSunPinned } from "../kiosk-weather-fx.ts";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8").replace(/\r\n/g, "\n");
// Late afternoon feed reading: sun low and still up.
const sun = { elevationDeg: 2, progress01: 0.95, hourAngleDeg: 100, phase: "dusk" as const, azimuthDeg: 359, next: { elevationDeg: -1, azimuthDeg: 1 } };

test("sunAt interpolates at 0, 7.5, 15 and holds past 15 min; the hour angle keeps going", () => {
  const at = (m: number) => S.sunAt(sun, m);
  assert.equal(at(0).elevationDeg, 2);
  assert.equal(at(7.5).elevationDeg, 0.5);
  assert.equal(at(15).elevationDeg, -1);
  assert.equal(at(120).elevationDeg, -1);
  assert.equal(at(120).hourAngleDeg, 130);
});

test("azimuth goes the short way round 360, both directions", () => {
  assert.equal(S.sunAt(sun, 7.5).azimuthDeg, 0);
  assert.equal(S.sunAt(sun, 3.75).azimuthDeg, 359.5);
  assert.equal(S.sunAt({ ...sun, azimuthDeg: 1, next: { elevationDeg: 0, azimuthDeg: 359 } }, 3.75).azimuthDeg, 0.5);
});

test("a reply without next behaves as before", () => {
  const old = { ...sun, next: undefined };
  assert.deepEqual(S.sunAt(old, 10), { elevationDeg: 2, azimuthDeg: 359, hourAngleDeg: 102.5 });
});

test("easing: at most 0.05 per minute of elapsed time, holds a missing value", () => {
  assert.equal(S.easeToward(0.2, 1, 60_000), 0.25);
  assert.equal(S.easeToward(0.8, 0, 60_000), 0.75);
  assert.equal(S.easeToward(0.2, 0.22, 60_000), 0.22);
  assert.equal(S.easeToward(0.2, 1, 3_600_000), 1); // asleep for an hour: lands
  assert.equal(S.easeToward(0.4, null, 60_000), 0.4);
  assert.equal(S.easeToward(null, 0.7, 0), 0.7); // first value lands at once
  assert.equal(S.easeToward(null, null, 60_000), null);
});

test("the clock: a reply mid-ease neither restarts, skips nor speeds the ease, and re-entry lands", (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1_000_000 });
  const clock = S.createSunroomClock();
  clock.setTargets(0.2, null);
  let ticks = 0;
  const off = clock.subscribe(() => ticks++);
  assert.equal(clock.cloud(), 0.2);
  clock.setTargets(1, null);
  t.mock.timers.tick(30_000);
  clock.setTargets(0.9, null); // a second reply half way through the minute
  assert.equal(clock.cloud(), 0.2);
  t.mock.timers.tick(30_000);
  assert.equal(ticks, 1);
  assert.ok(Math.abs(clock.cloud()! - 0.25) < 1e-9);
  assert.equal(clock.rain(), null);
  // an anchor is timed from when its sun object was first seen
  const first = { ...sun };
  assert.equal(clock.minutes(first), 0);
  t.mock.timers.tick(120_000);
  assert.equal(clock.minutes(first), 2);
  assert.equal(clock.minutes({ ...sun }), 0);
  off();
  assert.equal(clock.cloud(), null); // leaving the theme forgets, so the next entry lands at once
});

test("C7: light and weather turn dark on the same minute, at -1.36 at hour angle 90", () => {
  for (const ha of [-90, 90]) {
    for (let el = -1.41; el <= -1.31; el += 0.005) {
      const t = sunroomT({ elevationDeg: el, hourAngleDeg: ha });
      assert.equal(sunroomIsDark({ elevationDeg: el, hourAngleDeg: ha }), sunroomStateAt(t, { cloud01: 0.6, rain01: 0.4 }).isDark);
    }
    assert.equal(sunroomIsDark({ elevationDeg: -1.31, hourAngleDeg: ha }), false);
    assert.equal(sunroomIsDark({ elevationDeg: -1.41, hourAngleDeg: ha }), true);
  }
});

test("both layers take sun minutes and eased cloud from the one clock", () => {
  for (const f of ["kiosk-sunroom.tsx", "kiosk-sunroom-weather.tsx"]) {
    const src = read(`src/components/kiosk/${f}`);
    assert.match(src, /useSunroomClock\(/, f);
    assert.match(src, /sunAt\(/, f);
    assert.doesNotMatch(src, /useSunAnchorMinutes|extrapolatedHourAngle/, f);
  }
  assert.match(read("src/lib/kiosk/use-sunroom-sun.ts"), /createSunroomClock\(\)/);
});

test("the ground is 0 or 1 at the switch, never between", () => {
  const ends = new Map<string, Set<string>>();
  for (let el = 7; el >= -7; el -= 0.01) {
    for (const ha of [-90, 90]) {
      const st = sunroomStateAt(sunroomT({ elevationDeg: el, hourAngleDeg: ha }));
      const half = `${ha}:${st.isDark}`;
      ends.set(half, (ends.get(half) ?? new Set()).add(st.palette.ink));
      assert.equal(st.light.washA > 0, true, `wash never dips at ${el}`);
    }
  }
  assert.equal("crossing" in sunroomStateAt(0.5), false);
  // between night and dawn the ground is one end or the other
  const night = sunroomStateAt(0).palette.bg;
  const dawn = sunroomStateAt(1).palette.bg;
  for (let k = 0.01; k < 1; k += 0.01) assert.ok([night, dawn].includes(sunroomStateAt(k).palette.bg), `bg mid-grey at ${k.toFixed(2)}`);
});

test("changeover: 4 s steep fade, removed at 4.4 s, clouds and stars keep their frame", () => {
  const css = read("src/app/kiosk/sunroom/tokens.css");
  assert.match(css, /--sr-m-ease-cross: cubic-bezier\(0\.8, 0, 0\.2, 1\);/);
  assert.match(css, /--sr-m-stop: 4s;/);
  assert.match(read("src/components/kiosk/kiosk-sunroom.tsx"), /FADE_REMOVE_MS = 4400/);
  const surface = read("src/app/kiosk/sunroom/surface.css");
  assert.match(surface, /transition: opacity var\(--sr-m-stop\) var\(--sr-m-ease-cross\)/);
  assert.match(surface, /\.sr-stopfade \*:not\(\.kiosk-sr-cloud\):not\(\.kiosk-sr-star\)/);
});

test("the lit auto-off pill takes Sunroom ink; other themes keep the accent", () => {
  assert.match(read("src/app/kiosk/sunroom/controls.css"), /\[data-kiosk-theme="sunroom"\] button\.sr-autooff\[data-lit="true"\] > \.text-accent \{\n  color: var\(--sr-ink\);/);
  const tsx = read("src/components/kiosk/kiosk-climate-auto-off.tsx");
  assert.match(tsx, /sr-autooff/);
  assert.match(tsx, /accent: "text-accent", dim: "text-ink-dim", warn: "text-warn"/);
});

test("the clock only runs on the sunroom theme, and ?wx= never eases", () => {
  for (const f of ["kiosk-sunroom.tsx", "kiosk-sunroom-weather.tsx"]) {
    assert.match(read(`src/components/kiosk/${f}`), /extrapolate: theme === "sunroom" && !wxSunPinned\(wx, wxsun\), ease: theme === "sunroom" && !wx/);
  }
});

test("a ?wx= preview pins the sun; a real feed does not", () => {
  assert.equal(wxSunPinned("overcast", "dusk"), true);
  assert.equal(wxSunPinned("clear-night", null), true); // the preset's own sun
  assert.equal(wxSunPinned("overcast", null), false); // the real sun, which may extrapolate
  assert.equal(wxSunPinned(null, "day"), false);
  assert.equal(wxSunPinned("nope", "day"), false);
});

test("rain key compares fields, not a built string", () => {
  assert.doesNotMatch(read("src/components/kiosk/kiosk-sunroom-particles.tsx"), /\$\{p\.band\}\|\$\{p\.windKmh\}/);
});

test("C: a reading that arrived on another theme is aged from arrival, not from theme entry", (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1_000_000 });
  const clock = S.createSunroomClock();
  const reading = { ...sun };
  clock.minutes(reading); // seen with no subscriber
  t.mock.timers.tick(600_000);
  clock.subscribe(() => {});
  assert.equal(clock.minutes(reading), 10);
  assert.match(read("src/lib/kiosk/use-sunroom-sun.ts"), /const age = ok\?\.sun \? clock\.minutes\(ok\.sun\) : 0;/);
});
