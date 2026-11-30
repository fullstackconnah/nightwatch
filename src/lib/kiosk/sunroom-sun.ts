import type { KioskWeatherOk } from "../kiosk-client.ts";

/* The sunroom's sun position: the feed reading is an ANCHOR and the hour angle
   is extrapolated from it, so the light and the weather layer agree on dusk
   even when the feed stalls and SWR keeps the old reading. */

type Sun = NonNullable<KioskWeatherOk["sun"]>;

/** How often the extrapolation re-evaluates. */
export const TICK_MS = 60_000;

/** The sun's hour angle advances 360 deg per 24h; exact, so it extrapolates with no accumulating error. */
export const DEG_PER_MINUTE = 360 / (24 * 60);

/** Falls back to reconstructing the hour angle from `progress01` when the feed
 *  predates `hourAngleDeg`: daylight spans roughly +-90 deg of hour angle. */
export function anchorHourAngle(sun: Sun): number {
  if (typeof sun.hourAngleDeg === "number" && Number.isFinite(sun.hourAngleDeg)) return sun.hourAngleDeg;
  const p = Math.min(1, Math.max(0, sun.progress01));
  return (p - 0.5) * 180;
}

/** The anchor's hour angle advanced by the minutes since it landed. */
export function extrapolatedHourAngle(sun: Sun, minutesSinceAnchor: number): number {
  return anchorHourAngle(sun) + minutesSinceAnchor * DEG_PER_MINUTE;
}
