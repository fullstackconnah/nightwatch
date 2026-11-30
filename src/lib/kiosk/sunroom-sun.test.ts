import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { extrapolatedHourAngle } from "./sunroom-sun.ts";
import { sunroomIsDark, sunroomStateAt, sunroomT } from "../sunroom-light.ts";
import { wxSunPinned } from "../kiosk-weather-fx.ts";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8").replace(/\r\n/g, "\n");
// Late afternoon feed reading: sun low and still up.
const sun = { elevationDeg: 2, progress01: 0.95, hourAngleDeg: 100 } as Parameters<typeof extrapolatedHourAngle>[0];

test("a fresh feed leaves the weather light state unchanged", () => {
  assert.equal(extrapolatedHourAngle(sun, 0), 100);
  assert.equal(sunroomIsDark({ elevationDeg: 2, hourAngleDeg: extrapolatedHourAngle(sun, 0) }), false);
});

test("a feed 2h old: the extrapolated hour angle is dark, as the light component sees it", () => {
  const ha = extrapolatedHourAngle(sun, 120);
  assert.equal(ha, 130);
  assert.equal(sunroomIsDark({ elevationDeg: 2, hourAngleDeg: ha }), true);
  assert.equal(sunroomIsDark({ elevationDeg: 2, hourAngleDeg: 100 }), false); // the old raw read
});

test("both components share the one extrapolation", () => {
  assert.match(read("src/components/kiosk/kiosk-sunroom-weather.tsx"), /extrapolatedHourAngle\(/);
  assert.match(read("src/components/kiosk/kiosk-sunroom.tsx"), /extrapolatedHourAngle\(/);
});

test("the idle timer only runs on the sunroom theme", () => {
  assert.match(read("src/components/kiosk/kiosk-sunroom.tsx"), /useSunAnchorMinutes\(sun, theme === "sunroom" && !wxSunPinned\(wx, wxsun\)\)/);
  assert.match(read("src/components/kiosk/kiosk-sunroom-weather.tsx"), /useSunAnchorMinutes\(sun, theme === "sunroom" && !wxSunPinned\(wx, wxsun\)\)/);
});

test("a ?wx= preview pins the sun; a real feed does not", () => {
  assert.equal(wxSunPinned("overcast", "dusk"), true);
  assert.equal(wxSunPinned("clear-night", null), true); // the preset's own sun
  assert.equal(wxSunPinned("overcast", null), false); // the real sun, which may extrapolate
  assert.equal(wxSunPinned(null, "day"), false);
  assert.equal(wxSunPinned("nope", "day"), false);
});

test("the hook never returns a tick from another anchor or an inactive spell", () => {
  assert.match(read("src/lib/kiosk/use-sunroom-sun.ts"), /return active && state\.key === anchorKey \? state\.min : 0;/);
});

test("the weather layer's dark call is the light's own decision", () => {
  for (const elevationDeg of [-12, -6, -3, 0, 3, 10]) {
    for (let hourAngleDeg = 0; hourAngleDeg <= 360; hourAngleDeg += 5) {
      const sunIn = { elevationDeg, hourAngleDeg };
      const t = sunroomT(sunIn);
      const light = sunroomStateAt(t, { cloud01: 0.6, rain01: 0.4, accent: null }).isDark;
      assert.equal(sunroomIsDark(sunIn), light, `el ${elevationDeg} ha ${hourAngleDeg}`);
    }
  }
});

test("rain key compares fields, not a built string", () => {
  assert.doesNotMatch(read("src/components/kiosk/kiosk-sunroom-particles.tsx"), /\$\{p\.band\}\|\$\{p\.windKmh\}/);
});
