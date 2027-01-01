/**
 * Runs light schedules, fades, sleep timers and auto-off on the server, with no kiosk tab open.
 * Off unless KIOSK_LIGHTS_ENGINE=1. Decisions live in kiosk-lights-plan.ts.
 */
import { displayTimeZone } from "../app/kiosk/api/list/tz.ts";
import { getHaStates, getHiddenSettingsIds, readLight, writeLight } from "./ha.ts";
import { kioskActionRefusal } from "./ha-settings-entities.ts";
import { getWeather } from "./weather.ts";
import { AUTO_OFF_MIN, DIM_MS, tapSettings, type LightsDoc, type Ramp, type Schedule, type SunDay } from "./kiosk-lights.ts";
import { engineOn, GRACE_MS, localTime, mergeSun, rampStep, scheduleDue, type Due } from "./kiosk-lights-plan.ts";
import { mutateLights, readKioskLights } from "./kiosk-lights-store.ts";

const TICK_MS = 15_000;
const RAMP_TICK_MS = 5_000;
/** How often pending timers and auto-off are looked at. */
const SLOW_MS = 30_000;
const TRANSITION_S = 2;

export interface EngineDeps {
  /** Ids the kiosk hides; null when the registry could not be read. */
  hidden: () => Promise<ReadonlySet<string> | null>;
  sun: () => Promise<SunDay[]>;
}
const live: EngineDeps = {
  hidden: () => getHiddenSettingsIds().catch(() => null),
  sun: async () => {
    const w = await getWeather();
    return w.status === "ok" ? w.days.flatMap((d) => (d.sunrise && d.sunset ? [{ date: d.date, sunrise: d.sunrise, sunset: d.sunset }] : [])) : [];
  },
};

interface State {
  started: boolean;
  slowAt: number;
  /** The level last sent on each running ramp; null until the first send works. */
  written: Map<string, { startAt: number; pct: number | null }>;
  /** Schedule occurrences that Home Assistant kept from running. */
  failed: Set<string>;
}
const g = globalThis as unknown as { __kioskLightsEngine?: State };
const st = (): State => (g.__kioskLightsEngine ??= { started: false, slowAt: 0, written: new Map(), failed: new Set() });

/** Test hook: forget what this process has sent, as a restart would. */
export function resetLightsEngine(): void { g.__kioskLightsEngine = undefined; }

const attempt = async (what: string, fn: () => Promise<void>) => {
  try { await fn(); } catch (err) { console.error(`[lights] ${what} failed`, err); }
};
const omit = <T,>(map: Record<string, T>, key: string): Record<string, T> => {
  const next = { ...map };
  delete next[key];
  return next;
};
const occurrence = (s: Schedule, date: string) => `${s.id}|${date}`;

/** The level to come back to: a fade taking over another keeps the one from before the first. */
const resumeFrom = (d: LightsDoc, id: string, level: number) => ({ ...d.resume, [id]: (d.ramps[id]?.thenOff && d.resume[id]) || level });

/** One pass. Returns the wait before the next. */
export async function tick(now: number, deps: EngineDeps = live): Promise<number> {
  const first = await readKioskLights();
  if (!first) return TICK_MS;
  let doc: LightsDoc = first;
  const s = st();
  const tz = displayTimeZone();
  const slow = now - s.slowAt >= SLOW_MS || now < s.slowAt;
  if (slow) s.slowAt = now;

  let hidden: Promise<ReadonlySet<string> | null> | undefined;
  /** The light's live state, or null when it must not be written now: hidden, gone, unavailable or Home Assistant away. */
  const read = async (id: string) => {
    if (kioskActionRefusal(id, await (hidden ??= deps.hidden()))) return null;
    const r = await readLight(id);
    return "failure" in r || !r.light.available ? null : r;
  };
  let all: ReturnType<typeof getHaStates> | undefined;
  /** The light's members and the groups holding it; null when Home Assistant can't say. */
  const relatedTo = async (id: string): Promise<string[] | null> => {
    const lights = (await (all ??= getHaStates())).entities?.lights;
    if (!lights) return null;
    const own = lights.find((l) => l.entityId === id)?.members?.map((m) => m.entityId) ?? [];
    return [...own, ...lights.filter((l) => l.members?.some((m) => m.entityId === id)).map((l) => l.entityId)];
  };

  /** A sleep timer: dim over its last minutes, then off; gone once the light is. */
  for (const [id, { offAt }] of Object.entries(doc.timers)) {
    await attempt(`timer ${id}`, async () => {
      const near = now >= offAt - DIM_MS;
      if (!near && !slow) return;
      const same = (d: LightsDoc) => d.timers[id]?.offAt === offAt;
      const end = (d: LightsDoc) => ({ ...d, timers: omit(d.timers, id), ramps: d.ramps[id]?.source === "timer" ? omit(d.ramps, id) : d.ramps });
      const r = await read(id);
      if (!r) {
        if (now > offAt + GRACE_MS) doc = await mutateLights((d) => (same(d) ? end(d) : null));
        return;
      }
      if (!r.light.on) {
        doc = await mutateLights((d) => (same(d) ? end(d) : null));
        return;
      }
      const ramp = doc.ramps[id];
      if (!near || (ramp?.source === "timer" && ramp.endAt >= offAt)) return;
      const { dimmable } = r.light;
      if (!dimmable && now < offAt) return;
      if (now > offAt + GRACE_MS) { doc = await mutateLights((d) => (same(d) ? end(d) : null)); return; }
      const related = await relatedTo(id);
      if (!related) return;
      const from = (dimmable && r.light.brightnessPct) || 1;
      const next: Ramp = { source: "timer", from, to: 1, startAt: now, endAt: Math.max(now, offAt), thenOff: true, related };
      doc = await mutateLights((d) => (same(d)
        ? { ...d, ramps: { ...d.ramps, [id]: next }, ...(dimmable && { resume: resumeFrom(d, id, from) }) }
        : null));
      if (doc.ramps[id] === next) s.written.set(id, { startAt: now, pct: null });
    });
  }

  const missed = (d: LightsDoc, sched: Schedule, date: string, reason: "home_assistant" | "server" | "sun", done: boolean) => {
    const now_ = d.schedules.find((x) => x.id === sched.id);
    if (!now_ || now_.armedFrom !== sched.armedFrom) return null;
    if (now_.missed?.date === date && now_.missed.reason === reason && (!done || now_.lastDate === date)) return null;
    return { ...d, schedules: d.schedules.map((x) => (x === now_ ? { ...x, missed: { date, reason }, ...(done && { lastDate: date }) } : x)) };
  };

  const runSchedule = async (sched: Schedule, { kind, date }: NonNullable<Due>) => {
    const key = occurrence(sched, date);
    if (kind === "missed") {
      const reason = s.failed.has(key) ? "home_assistant" : sched.missed?.date === date && sched.missed.reason === "sun" ? "sun" : "server";
      doc = await mutateLights((d) => missed(d, sched, date, reason, true));
      s.failed.delete(key);
      return;
    }
    const id = sched.entityId;
    const r = await read(id);
    const related = r && (await relatedTo(id));
    if (!r || !related) { s.failed.add(key); return; }
    const { light } = r;
    const dimmable = !!light.dimmable;
    const level = (light.on && light.brightnessPct) || 1;
    const fadeMs = sched.fadeMin * 60_000;
    let next: Ramp | null = null;
    let claimed = false;
    doc = await mutateLights((d) => {
      const fresh = d.schedules.find((x) => x.id === sched.id);
      if (!fresh?.on || fresh.armedFrom !== sched.armedFrom || fresh.lastDate !== sched.lastDate) return null;
      const base = { source: "schedule" as const, startAt: now, related, schedule: { id: sched.id, date } };
      let resume = d.resume;
      if (fresh.do.turn === "off") {
        if (light.on) {
          next = { ...base, from: dimmable && fadeMs ? level : 1, to: 1, endAt: now + fadeMs, thenOff: true };
          if (dimmable && fadeMs) resume = resumeFrom(d, id, level);
        }
      } else {
        const to = dimmable ? (fresh.do.pct ?? tapSettings(d.lights[id]).tapLevel ?? d.resume[id] ?? 0) : 0;
        const fades = !!(to && fadeMs);
        next = { ...base, from: fades ? level : to, to, endAt: fades ? now + fadeMs : now, thenOff: false, kelvin: fresh.do.kelvin };
        resume = omit(resume, id);
      }
      claimed = true;
      // A schedule that takes over a light while its sleep timer is dimming ends that timer.
      const timer = d.timers[id];
      return {
        ...d,
        schedules: d.schedules.map((x) => (x === fresh ? { ...x, lastDate: date, missed: undefined } : x)),
        ramps: next ? { ...d.ramps, [id]: next } : omit(d.ramps, id),
        timers: next && timer && timer.offAt - now <= DIM_MS ? omit(d.timers, id) : d.timers,
        resume,
      };
    });
    if (claimed && next) s.written.set(id, { startAt: now, pct: null });
    s.failed.delete(key);
  };

  const due = (sched: Schedule) => (sched.on ? scheduleDue(sched, now, tz, doc.sun) : null);
  for (const sched of doc.schedules) {
    await attempt(`schedule ${sched.id}`, async () => {
      const d = due(sched);
      if (d && d.kind !== "sun") await runSchedule(sched, d);
    });
  }

  /** One step of a running fade, or its end. */
  const step = async (id: string, ramp: Ramp) => {
    const same = (d: LightsDoc) => d.ramps[id]?.startAt === ramp.startAt;
    const sent = s.written.get(id);
    const written = sent?.startAt === ramp.startAt ? sent.pct : undefined;
    // A fade up that never got its first send is late; a fade to off may rightly send nothing until its end.
    const expired = now > ramp.endAt + GRACE_MS || (written === null && !ramp.thenOff && ramp.endAt > ramp.startAt && now > ramp.startAt + GRACE_MS);
    if (expired) {
      doc = await mutateLights((d) => {
        if (!same(d)) return null;
        const next = { ...d, ramps: omit(d.ramps, id), timers: ramp.source === "timer" ? omit(d.timers, id) : d.timers };
        const sched = written === null ? d.schedules.find((x) => x.id === ramp.schedule?.id) : undefined;
        return sched ? (missed(next, sched, ramp.schedule!.date, "home_assistant", true) ?? next) : next;
      });
      s.written.delete(id);
      return;
    }
    const r = await read(id);
    if (!r) return;
    const { light } = r;
    const dimmable = !!light.dimmable;
    const next = rampStep(ramp, { on: light.on, pct: light.brightnessPct, dimmable }, written, now);
    if (next.kind === "wait") return;
    if (next.kind === "drop") {
      // Turned off by hand keeps the saved level; a changed level replaces it.
      doc = await mutateLights((d) => (same(d)
        ? { ...d, ramps: omit(d.ramps, id), timers: ramp.source === "timer" ? omit(d.timers, id) : d.timers, resume: next.dimmed ? omit(d.resume, id) : d.resume }
        : null));
      s.written.delete(id);
      return;
    }
    // A kiosk write may have dropped the ramp while we were reading.
    const current = await readKioskLights();
    if (!current || !same(current)) return;
    const transition = light.transition ? TRANSITION_S : undefined;
    const kelvin = written === null && ramp.kelvin && light.kelvin ? Math.min(light.kelvin.max, Math.max(light.kelvin.min, ramp.kelvin)) : undefined;
    if (next.kind === "write") {
      const result = await writeLight(id, true, { brightness_pct: next.level, color_temp_kelvin: kelvin, transition });
      if (result.ok) s.written.set(id, { startAt: ramp.startAt, pct: next.level });
      return;
    }
    const result = ramp.thenOff
      ? await writeLight(id, false, { transition })
      : await writeLight(id, true, { brightness_pct: dimmable && ramp.to ? ramp.to : undefined, color_temp_kelvin: kelvin, transition });
    if (!result.ok) return;
    doc = await mutateLights((d) => (same(d)
      ? { ...d, ramps: omit(d.ramps, id), timers: ramp.source === "timer" ? omit(d.timers, id) : d.timers }
      : null));
    s.written.delete(id);
  };
  doc = (await readKioskLights()) ?? doc;
  for (const [id, ramp] of Object.entries(doc.ramps)) await attempt(`fade ${id}`, () => step(id, ramp));

  if (slow) {
    for (const [id, settings] of Object.entries(doc.lights)) {
      const min = settings.autoOffMin;
      if (!min || !AUTO_OFF_MIN.includes(min)) continue;
      await attempt(`auto-off ${id}`, async () => {
        const fading = (d: LightsDoc) => Object.entries(d.ramps).some(([k, r]) => k === id || r.related?.includes(id));
        if (fading(doc)) return;
        const r = await read(id);
        // last_changed moves with on and off only, so dimming does not restart the clock.
        if (!r || r.state !== "on" || !(now - Date.parse(r.lastChanged ?? "") >= min * 60_000)) return;
        const current = await readKioskLights();
        if (!current || fading(current) || current.lights[id]?.autoOffMin !== min) return;
        await writeLight(id, false, { transition: r.light.transition ? TRANSITION_S : undefined });
      });
    }
  }

  // Last, so a slow weather feed never holds up a fade; a schedule still without sun times is recorded after.
  if (doc.schedules.some((x) => x.on && x.at.kind !== "time")) {
    await attempt("sun times", async () => {
      const fresh = await deps.sun();
      const today = localTime(now, tz).slice(0, 10);
      doc = await mutateLights((d) => {
        const sun = mergeSun(d.sun, fresh, today);
        return sun && { ...d, sun };
      });
      for (const sched of doc.schedules) {
        const d = due(sched);
        if (d?.kind === "sun") doc = await mutateLights((x) => missed(x, sched, d.date, "sun", false));
        // The times have arrived and nothing is overdue, so it is no longer waiting.
        else if (!d && sched.missed?.reason === "sun") {
          doc = await mutateLights((x) => {
            const found = x.schedules.find((y) => y.id === sched.id);
            return found?.armedFrom === sched.armedFrom && found.missed?.reason === "sun"
              ? { ...x, schedules: x.schedules.map((y) => (y === found ? { ...y, missed: undefined } : y)) }
              : null;
          });
        }
      }
    });
  }

  return Object.keys(doc.ramps).length ? RAMP_TICK_MS : TICK_MS;
}

/** One loop per server, never overlapping. False when this server must not drive lights. */
export function startLightsEngine(): boolean {
  if (!engineOn()) return false;
  const s = st();
  if (s.started) return true;
  s.started = true;
  const loop = async () => {
    let wait = TICK_MS;
    try { wait = await tick(Date.now()); } catch (err) { console.error("[lights] tick failed", err); }
    setTimeout(loop, wait).unref();
  };
  void loop();
  return true;
}
