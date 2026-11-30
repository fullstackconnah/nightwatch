import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { extrapolatedHourAngle } from "./sunroom-sun.ts";
import { sunroomIsDark } from "../sunroom-light.ts";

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
  assert.match(read("src/components/kiosk/kiosk-sunroom.tsx"), /useSunAnchorMinutes\(sun, theme === "sunroom"\)/);
});

test("rain key compares fields, not a built string", () => {
  assert.doesNotMatch(read("src/components/kiosk/kiosk-sunroom-particles.tsx"), /\$\{p\.band\}\|\$\{p\.windKmh\}/);
});
