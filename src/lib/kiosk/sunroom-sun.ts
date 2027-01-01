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

/** The feed's `next` sits this far after its reading. */
const NEXT_MINUTES = 15;

/** The sun N minutes after the anchor: elevation and azimuth run toward `next` and hold there; the hour angle is exact, so it keeps going. */
export function sunAt(sun: Sun, minutes: number): { elevationDeg: number; azimuthDeg: number | undefined; hourAngleDeg: number } {
  const k = Math.min(1, Math.max(0, minutes / NEXT_MINUTES));
  const { next } = sun;
  let { elevationDeg, azimuthDeg } = sun;
  if (next && Number.isFinite(next.elevationDeg)) elevationDeg += (next.elevationDeg - elevationDeg) * k;
  if (next && Number.isFinite(next.azimuthDeg) && typeof azimuthDeg === "number") {
    const short = ((next.azimuthDeg - azimuthDeg + 540) % 360) - 180;
    azimuthDeg = (azimuthDeg + short * k + 360) % 360;
  }
  return { elevationDeg, azimuthDeg, hourAngleDeg: extrapolatedHourAngle(sun, minutes) };
}

/** The most the cloud and rain colour moves per tick. */
const EASE_PER_TICK = 0.05;

/** One value eased toward its target by elapsed time. A missing target holds; a first value lands at once. */
export function easeToward(current: number | null, target: number | null, elapsedMs: number): number | null {
  if (target === null) return current;
  if (current === null) return target;
  const step = (EASE_PER_TICK * Math.max(0, elapsedMs)) / TICK_MS;
  return Math.abs(target - current) <= step ? target : current + Math.sign(target - current) * step;
}

/** The one clock both sunroom layers read: one interval, one eased cloud and rain, one anchor time per reading. */
export function createSunroomClock() {
  const subs = new Set<() => void>();
  const seen = new WeakMap<Sun, number>();
  let timer: ReturnType<typeof setInterval> | undefined;
  let at = 0;
  let easedAt = 0;
  let cloud: number | null = null;
  let rain: number | null = null;
  let cloudTarget: number | null = null;
  let rainTarget: number | null = null;

  const tick = () => {
    const now = Date.now();
    cloud = easeToward(cloud, cloudTarget, now - easedAt);
    rain = easeToward(rain, rainTarget, now - easedAt);
    at = easedAt = now;
    subs.forEach((f) => f());
  };
  // Quantised while stopped: a stable snapshot that is never far behind on theme entry.
  const now = () => (subs.size ? at : Math.floor(Date.now() / TICK_MS) * TICK_MS);

  return {
    now,
    cloud: () => cloud,
    rain: () => rain,
    setTargets(c: number | null, r: number | null) {
      cloudTarget = c;
      rainTarget = r;
      cloud ??= c;
      rain ??= r;
    },
    /** Minutes since this reading was first seen, as of the last tick. */
    minutes(sun: Sun): number {
      let first = seen.get(sun);
      if (first === undefined) seen.set(sun, (first = Date.now()));
      return Math.max(0, (now() - first) / 60_000);
    },
    subscribe(f: () => void): () => void {
      if (!subs.size) {
        at = easedAt = Date.now();
        timer = setInterval(tick, TICK_MS);
      }
      subs.add(f);
      return () => {
        subs.delete(f);
        if (subs.size) return;
        clearInterval(timer);
        cloud = rain = null;
      };
    },
  };
}
