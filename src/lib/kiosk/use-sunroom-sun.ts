import { useLayoutEffect, useSyncExternalStore } from "react";
import type { KioskWeatherOk } from "../kiosk-client.ts";
import { createSunroomClock } from "./sunroom-sun.ts";

const clock = createSunroomClock();
const idle = () => () => {};

/** Rain intensity, 0..1. 4 mm/hr is the top of the scale and clamps. */
function rainIntensity01(mmPerHour: number | undefined): number | null {
  if (typeof mmPerHour !== "number" || !Number.isFinite(mmPerHour)) return null;
  return Math.min(1, Math.max(0, mmPerHour / 4));
}

/** Sun minutes and eased cloud and rain from the one shared clock. The clock runs only while `extrapolate` or `ease`. */
export function useSunroomClock(ok: KioskWeatherOk | null, { extrapolate, ease }: { extrapolate: boolean; ease: boolean }) {
  const pct = ok?.current?.cloudCoverPct;
  const cloudTarget = typeof pct === "number" ? pct / 100 : null;
  // The nowcast's first bucket is what falls in the next quarter hour; the ground should darken while it rains.
  const rainTarget = rainIntensity01(ok?.rain?.nowcast?.[0]?.precipMmHr ?? ok?.current?.precipMm);

  useSyncExternalStore(extrapolate || ease ? clock.subscribe : idle, clock.now, () => 0);
  useLayoutEffect(() => {
    if (ease) clock.setTargets(cloudTarget, rainTarget);
  }, [ease, cloudTarget, rainTarget]);

  // Stamped on every theme, so a reading's age counts from when it arrived.
  const age = ok?.sun ? clock.minutes(ok.sun) : 0;

  return {
    minutes: extrapolate ? age : 0,
    cloud01: (ease ? clock.cloud() : null) ?? cloudTarget ?? 0,
    rain01: (ease ? clock.rain() : null) ?? rainTarget ?? 0,
  };
}
