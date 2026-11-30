import { useEffect, useRef, useState } from "react";
import type { KioskWeatherOk } from "../kiosk-client.ts";
import { TICK_MS } from "./sunroom-sun.ts";

type Sun = NonNullable<KioskWeatherOk["sun"]>;

/** Minutes since the current anchor landed, re-evaluated every TICK_MS; the timer runs only while `enabled`. */
export function useSunAnchorMinutes(sun: Sun | null | undefined, enabled: boolean): number {
  const [state, setState] = useState({ key: null as string | null, min: 0 });
  const anchorAtRef = useRef<number | null>(null);
  const anchorKey = sun ? `${sun.elevationDeg}:${sun.progress01}:${sun.hourAngleDeg ?? "na"}` : null;
  const active = enabled && anchorKey !== null;

  useEffect(() => {
    if (!active) return;
    // A fresh reading resets the anchor and the extrapolation, so drift never accumulates across fetches.
    anchorAtRef.current = Date.now();
    setState({ key: anchorKey, min: 0 });
    const id = setInterval(() => setState({ key: anchorKey, min: Math.max(0, (Date.now() - (anchorAtRef.current ?? Date.now())) / 60_000) }), TICK_MS);
    return () => clearInterval(id);
  }, [active, anchorKey]);

  // A tick from another anchor, or from before a re-enable, never reaches a render.
  return active && state.key === anchorKey ? state.min : 0;
}
