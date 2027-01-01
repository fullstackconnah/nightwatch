export type TempHue = "cold" | "warm" | "hot" | null;

/** The outside temperature's hue (Sunroom): cold below 11, warm above 23, hot from 30, judged on the shown figure. A hue
 *  already held is left only 1 degree back past its limit, so a reading sitting on a limit does not flicker. */
export function tempHue(tempC: number | null, stale: boolean, held: TempHue): TempHue {
  if (tempC === null || stale || !Number.isFinite(tempC)) return null;
  const t = Math.round(tempC);
  const hot = held === "hot";
  if (t >= (hot ? 29 : 30)) return "hot";
  if (t >= (hot || held === "warm" ? 23 : 24)) return "warm";
  return t <= (held === "cold" ? 11 : 10) ? "cold" : null;
}
