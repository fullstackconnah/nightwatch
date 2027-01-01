/** The light engine's decisions: household time, what is due, where a fade should be. Pure. */
import type { Ramp, Schedule, SunDay } from "./kiosk-lights.ts";

/** How late a schedule or timer may still run. */
export const GRACE_MS = 10 * 60_000;
const DAY_MS = 86_400_000;

/** Only KIOSK_LIGHTS_ENGINE=1 lets this server drive lights by itself; a test copy must not. */
export const engineOn = (): boolean => process.env.KIOSK_LIGHTS_ENGINE === "1";

const formats = new Map<string, Intl.DateTimeFormat>();
/** The instant's wall clock in `tz`, as "YYYY-MM-DDTHH:MM". */
export function localTime(ms: number, tz: string): string {
  let f = formats.get(tz);
  if (!f) formats.set(tz, (f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })));
  const p = Object.fromEntries(f.formatToParts(ms).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

export const addDays = (date: string, n: number): string => new Date(Date.parse(date) + n * DAY_MS).toISOString().slice(0, 10);
const weekday = (date: string) => new Date(date).getUTCDay();

/** A repeated time gives its first instant; a skipped one the first minute after the gap. */
export function zonedTime(date: string, hhmm: string, tz: string): number {
  const wanted = `${date}T${hhmm}`;
  const naive = Date.parse(`${wanted}Z`);
  const offset = (ms: number) => Date.parse(`${localTime(ms, tz)}Z`) - ms;
  const tries = [naive - offset(naive - DAY_MS), naive - offset(naive + DAY_MS)].sort((a, b) => a - b);
  const exact = tries.find((t) => localTime(t, tz) === wanted);
  if (exact !== undefined) return exact;
  let t = tries[0];
  while (localTime(t, tz) < wanted) t += 60_000;
  return t;
}

/** When the schedule's event on `date` falls, or null without usable sun times (the newest of the 7 days up to it). */
function fireAt(s: Schedule, date: string, tz: string, sun: SunDay[]): number | null {
  if (s.at.kind === "time") return zonedTime(date, s.at.hhmm, tz);
  const oldest = addDays(date, -7);
  const day = sun.filter((d) => d.date <= date && d.date >= oldest).sort((a, b) => a.date.localeCompare(b.date)).at(-1);
  const hhmm = day?.[s.at.kind].slice(11, 16);
  return hhmm ? zonedTime(date, hhmm, tz) + s.at.offsetMin * 60_000 : null;
}

export type Due = { kind: "run" | "missed" | "sun"; date: string } | null;

export function scheduleDue(s: Schedule, now: number, tz: string, sun: SunDay[]): Due {
  const today = localTime(now, tz).slice(0, 10);
  let found: { at: number; date: string } | null = null;
  let noSun = false;
  for (const date of [addDays(today, -1), today, addDays(today, 1)]) {
    if (!s.days.includes(weekday(date))) continue;
    const at = fireAt(s, date, tz, sun);
    if (at === null) { noSun ||= date === today; continue; }
    if (at <= now && at > s.armedFrom && (!s.lastDate || date > s.lastDate) && (!found || at > found.at)) found = { at, date };
  }
  if (found) return { kind: now - found.at <= GRACE_MS ? "run" : "missed", date: found.date };
  return noSun ? { kind: "sun", date: today } : null;
}

/** The saved days with the feed's added, a week back kept; null when nothing changed. */
export function mergeSun(old: SunDay[], fresh: SunDay[], today: string): SunDay[] | null {
  const days = new Map([...old, ...fresh].map((d) => [d.date, d]));
  const oldest = addDays(today, -8);
  const next = [...days.values()].filter((d) => d.date >= oldest).sort((a, b) => a.date.localeCompare(b.date));
  return JSON.stringify(next) === JSON.stringify(old) ? null : next;
}

export function rampLevel(r: Ramp, now: number): number {
  const done = r.endAt > r.startAt ? Math.min(1, Math.max(0, (now - r.startAt) / (r.endAt - r.startAt))) : 1;
  return Math.round(r.from + (r.to - r.from) * done);
}

export type Step = { kind: "wait" } | { kind: "finish" } | { kind: "write"; level: number } | { kind: "drop"; dimmed: boolean };

/** `written`: the level this process last sent; null = claimed here, nothing sent yet; undefined = from before a restart. */
export function rampStep(r: Ramp, light: { on: boolean; pct: number | null; dimmable: boolean }, written: number | null | undefined, now: number): Step {
  const instant = r.endAt <= r.startAt;
  const level = rampLevel(r, now);
  const pct = light.dimmable ? light.pct : null;
  const drop = { kind: "drop", dimmed: light.on } as const;
  // People win. A fade towards off means nothing on a light that is off, written or not.
  if (!light.on && !instant && (r.thenOff || written !== null)) return drop;
  if (typeof written === "number") {
    // A bulb with a brightness floor reads higher than the last low level of a fade to off.
    const floor = r.thenOff && written <= 10 && pct !== null && pct <= 10;
    if (pct !== null && !floor && Math.abs(pct - written) > 2) return drop;
  } else if (written === undefined && !instant && pct !== null && (pct < Math.min(r.from, level) - 2 || pct > Math.max(r.from, level) + 2)) {
    return drop;
  }
  if (now >= r.endAt) return { kind: "finish" };
  return !light.dimmable || level === written ? { kind: "wait" } : { kind: "write", level };
}
