// Pure Home Assistant rules shared by the server client (ha.ts, ha-doorbell.ts) and the client UI.
import type { HaLockState } from "./types/ha.ts";

/** One tap's size: the entity's own target_temp_step when it is a positive number, else 0.5 for °C and 1 for °F. */
export const tempStep = (step: number | null | undefined, unit: string | null | undefined): number =>
  step != null && step > 0 ? step : /f/i.test(unit ?? "") ? 1 : 0.5;

/** What nudgedTemp reads from a climate: its step, limits and unit (HaClimate fits). */
export interface TempLimits {
  minTemp?: number | null;
  maxTemp?: number | null;
  targetTempStep?: number | null;
  unit?: string | null;
}

/**
 * The target after a nudge, shared by the server write and the optimistic display: snapped to the entity's
 * step (a smaller delta counts as one step), then held inside min_temp/max_temp.
 */
export function nudgedTemp(target: number, delta: number, lim: TempLimits = {}): number {
  const step = tempStep(lim.targetTempStep, lim.unit);
  const move = Math.sign(delta) * Math.max(Math.abs(delta), step); // a half-degree tap on a whole-degree entity is one step, not a no-op
  return clampTemp(Math.round(Math.round((target + move) / step) * step * 1000) / 1000, lim);
}

/**
 * Whether a tap of `delta` fits. A range needs one full step (as nudgedTemp counts it) from its lowest to its highest end inside min/max;
 * a single setpoint (the same value twice) only needs room left, because its last tap clamps to the limit. Drives the disabled buttons, the kiosk and the range nudge.
 */
export function canNudge(low: number, high: number, delta: number, lim: TempLimits = {}): boolean {
  if (low === high) return delta > 0 ? low < (lim.maxTemp ?? Infinity) - 1e-9 : low > (lim.minTemp ?? -Infinity) + 1e-9; // single target: nudgedTemp clamps a short last tap to the limit
  const step = tempStep(lim.targetTempStep, lim.unit);
  const move = Math.sign(delta) * Math.max(Math.abs(delta), step);
  return low + move >= (lim.minTemp ?? -Infinity) - 1e-9 && high + move <= (lim.maxTemp ?? Infinity) + 1e-9;
}

/**
 * A range nudge: both ends move by the same step, or not at all when either would pass min/max (the band keeps its width).
 */
export function nudgedRange(low: number, high: number, delta: number, lim: TempLimits = {}): { low: number; high: number } {
  if (!canNudge(low, high, delta, lim)) return { low, high };
  const step = tempStep(lim.targetTempStep, lim.unit);
  const move = Math.sign(delta) * Math.max(Math.abs(delta), step);
  const snap = (n: number) => clampTemp(Math.round(Math.round((n + move) / step) * step * 1000) / 1000, lim);
  return { low: snap(low), high: snap(high) };
}

const clampTemp = (n: number, { minTemp, maxTemp }: TempLimits): number => Math.min(maxTemp ?? Infinity, Math.max(minTemp ?? -Infinity, n));

export const isUnavailable = (state: string): boolean => state === "unavailable" || state === "unknown";

const KNOWN_LOCK_STATES: readonly string[] = ["locked", "unlocked", "locking", "unlocking", "open", "opening", "jammed", "unavailable", "unknown"];

/** An unrecognised or unknown lock state is not available, so its buttons stay off. */
export function lockState(raw: string): { state: HaLockState; available: boolean } {
  const state = (KNOWN_LOCK_STATES.includes(raw) ? raw : "unknown") as HaLockState;
  return { state, available: !isUnavailable(state) };
}

/** A fired time further ahead of the server clock than this is clock skew or bad data, not an event. */
export const DOORBELL_MAX_FUTURE_SKEW_S = 60;

/** Seconds since the doorbell fired; small future skew reads as 0, a far-future time as no event (null). */
export function doorbellAgeSec(firedMs: number, serverNow: number): number | null {
  if (!Number.isFinite(firedMs)) return null;
  const age = Math.round((serverNow - firedMs) / 1000);
  return age < -DOORBELL_MAX_FUTURE_SKEW_S ? null : Math.max(0, age);
}
