/**
 * Runs light schedules, fades, sleep timers and auto-off on the server, with no kiosk tab open.
 * Off unless KIOSK_LIGHTS_ENGINE=1. Decisions live in kiosk-lights-plan.ts.
 */
import { displayTimeZone } from "../app/kiosk/api/list/tz.ts";
import { getHiddenSettingsIds, readLight, writeLight } from "./ha.ts";
import { kioskActionRefusal } from "./ha-settings-entities.ts";
import { getWeather } from "./weather.ts";
import { AUTO_OFF_MIN, DIM_MS, tapSettings, type LightsDoc, type Ramp, type Schedule, type SunDay } from "./kiosk-lights.ts";
import { engineOn, GRACE_MS, localTime, mergeSun, rampLevel, rampStep, scheduleDue, type Due } from "./kiosk-lights-plan.ts";
import { getKioskHaStates, mutateLights, readKioskLights } from "./kiosk-lights-store.ts";
import type { HaLight } from "./types/ha.ts";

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
  /** On a running group fade: the members seen on, those no longer taking part, each one's level at the start of a fade to off, and the level last sent to each. */
  crews: Map<string, { startAt: number; seen: Set<string>; out: Set<string>; base: Map<string, number>; sent: Map<string, number> }>;
  /** Schedule occurrences that Home Assistant kept from running. */
  failed: Set<string>;
}
const g = globalThis as unknown as { __kioskLightsEngine?: State };
const st = (): State => (g.__kioskLightsEngine ??= { started: false, slowAt: 0, written: new Map(), crews: new Map(), failed: new Set() });

/** Test hook: forget what this process has sent, as a restart would. */
export function resetLightsEngine(): void { g.__kioskLightsEngine = undefined; }

const attempt = async (what: string, fn: () => Promise<void>) => {
  try { await fn(); } catch (err) { console.error(`[lights] ${what} failed`, err); }
};
const omit = <T,>(map: Record<string, T>, ...keys: string[]): Record<string, T> => {
  const next = { ...map };
  for (const key of keys) delete next[key];
  return next;
};
const occurrence = (s: Schedule, date: string) => `${s.id}|${date}`;

/** The levels to come back to, the light's and its lit members': a fade taking over another keeps the ones from before the first. */
const resumeFrom = (d: LightsDoc, id: string, level: number, members: HaLight[], related: string[]) => {
  const covered = [id, ...related].some((k) => d.ramps[k]?.thenOff);
  const lit = members.flatMap((m) => (m.on && m.dimmable && m.brightnessPct ? [[m.entityId, m.brightnessPct] as const] : []));
  const resume = { ...d.resume };
  for (const [k, now] of [[id, level] as const, ...lit]) {
    const saved = d.resume[k];
    if (saved && (covered || d.ramps[k]?.thenOff)) continue;
    // An extended timer's light is still at its dimmed level.
    resume[k] = saved && d.timers[id]?.dimmed ? Math.max(saved, now) : now;
  }
  return resume;
};

/** The lights a group is made of, through groups inside it; empty for a single light. */
const leavesOf = (lights: HaLight[], id: string, seen = new Set([id])): HaLight[] =>
  (lights.find((l) => l.entityId === id)?.members ?? []).flatMap(({ entityId }) => {
    if (seen.has(entityId)) return [];
    seen.add(entityId);
    const inner = leavesOf(lights, entityId, seen);
    return inner.length ? inner : lights.filter((l) => l.entityId === entityId);
  });

const ownOf = (lights: HaLight[], id: string): string[] => lights.find((l) => l.entityId === id)?.members?.map((m) => m.entityId) ?? [];
const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / (values.length || 1);

/** Newest wins: a new fade ends those on its members and groups, and their timers already dimming. A group's fade to off only loses that member. */
const claim = (d: LightsDoc, id: string, ramp: Ramp, now: number, own: string[]) => {
  // A single write still to be sent is not a fade: dropping it would lose its schedule with no record.
  const running = ramp.related.filter((k) => d.ramps[k] && d.ramps[k].endAt > d.ramps[k].startAt);
  const held = running.filter((k) => d.ramps[k].thenOff && !own.includes(k));
  const lost = running.filter((k) => !held.includes(k));
  const ramps: LightsDoc["ramps"] = { ...omit(d.ramps, ...lost), [id]: ramp };
  for (const k of held) ramps[k] = { ...ramps[k], skip: [...new Set([...(ramps[k].skip ?? []), id, ...own])] };
  return {
    ramps,
    timers: omit(d.timers, ...lost.filter((k) => d.timers[k] && d.timers[k].offAt - now <= DIM_MS)),
  };
};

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
  let all: ReturnType<typeof getKioskHaStates> | undefined;
  /** Every light, read at most once a pass. */
  const lightsNow = async () => (await (all ??= getKioskHaStates())).entities?.lights;
  /** The light's members and the groups holding it; null when Home Assistant can't say. */
  const relatedTo = async (id: string): Promise<string[] | null> => {
    const lights = await lightsNow();
    if (!lights) return null;
    return [...ownOf(lights, id), ...lights.filter((l) => l.members?.some((m) => m.entityId === id)).map((l) => l.entityId)];
  };

  const expiredTimer = (id: string) => console.warn(`[lights] sleep timer for ${id} expired before it could turn the light off`);

  /** A sleep timer: dim over its last minutes, then off; gone once the light is. */
  for (const [id, { offAt }] of Object.entries(doc.timers)) {
    await attempt(`timer ${id}`, async () => {
      const near = now >= offAt - DIM_MS;
      if (!near && !slow) return;
      const same = (d: LightsDoc) => d.timers[id]?.offAt === offAt;
      const end = (d: LightsDoc) => ({ ...d, timers: omit(d.timers, id), ramps: d.ramps[id]?.source === "timer" ? omit(d.ramps, id) : d.ramps });
      const r = await read(id);
      const expire = async () => {
        doc = await mutateLights((d) => (same(d) ? end(d) : null));
        expiredTimer(id);
      };
      if (!r) {
        if (now > offAt + GRACE_MS) await expire();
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
      if (now > offAt + GRACE_MS) { await expire(); return; }
      const related = await relatedTo(id);
      if (!related) return;
      const lights = (await lightsNow()) ?? [];
      const members = leavesOf(lights, id);
      const from = (dimmable && r.light.brightnessPct) || 1;
      const next: Ramp = { source: "timer", from, to: 1, startAt: now, endAt: Math.max(now, offAt), thenOff: true, related };
      doc = await mutateLights((d) => (same(d)
        ? { ...d, ...claim(d, id, next, now, ownOf(lights, id)), ...(dimmable && { resume: resumeFrom(d, id, from, members, related) }) }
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
    const lights = (await lightsNow()) ?? [];
    const members = leavesOf(lights, id);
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
          if (dimmable && fadeMs) resume = resumeFrom(d, id, level, members, related);
        }
      } else {
        const to = dimmable ? (fresh.do.pct ?? tapSettings(d.lights[id]).tapLevel ?? d.resume[id] ?? 0) : 0;
        const fades = !!(to && fadeMs);
        next = { ...base, from: fades ? level : to, to, endAt: fades ? now + fadeMs : now, thenOff: false, kelvin: fresh.do.kelvin };
        resume = omit(resume, id, ...members.map((m) => m.entityId));
      }
      claimed = true;
      // A schedule that takes over a light while its sleep timer is dimming ends that timer.
      const claimedDoc = next ? claim(d, id, next, now, ownOf(lights, id)) : { ramps: omit(d.ramps, id), timers: d.timers };
      const timer = d.timers[id];
      return {
        ...d,
        schedules: d.schedules.map((x) => (x === fresh ? { ...x, lastDate: date, missed: undefined } : x)),
        ramps: claimedDoc.ramps,
        timers: next && timer && timer.offAt - now <= DIM_MS ? omit(claimedDoc.timers, id) : claimedDoc.timers,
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
    const forget = () => { s.written.delete(id); s.crews.delete(id); };
    // A fade up that never got its first send is late; a fade to off may rightly send nothing until its end.
    const expired = now > ramp.endAt + GRACE_MS || (written === null && !ramp.thenOff && ramp.endAt > ramp.startAt && now > ramp.startAt + GRACE_MS);
    if (expired) {
      doc = await mutateLights((d) => {
        if (!same(d)) return null;
        const next = { ...d, ramps: omit(d.ramps, id), timers: ramp.source === "timer" ? omit(d.timers, id) : d.timers };
        // A fade to off that ran out may have left the light on, however far it got.
        const sched = ramp.thenOff || written === null ? d.schedules.find((x) => x.id === ramp.schedule?.id) : undefined;
        return sched ? (missed(next, sched, ramp.schedule!.date, "home_assistant", true) ?? next) : next;
      });
      forget();
      if (ramp.source === "timer") expiredTimer(id);
      return;
    }
    const r = await read(id);
    if (!r) return;
    const { light } = r;
    const dimmable = !!light.dimmable;
    // A write to a group's id lights every member, so only a fade up's first one goes there.
    const toGroup = !ramp.thenOff && (written === null || ramp.endAt <= ramp.startAt);
    let left: HaLight[] | null = null;
    let memberIds: string[] = [];
    let crew: ReturnType<State["crews"]["get"]>;
    if (!toGroup && ramp.related.length) {
      const lights = await lightsNow();
      if (!lights) return;
      const members = leavesOf(lights, id);
      if (members.length) {
        memberIds = members.map((m) => m.entityId);
        crew = s.crews.get(id);
        const made = crew?.startAt !== ramp.startAt;
        if (!crew || made) {
          // A fade to off, or one from before a restart, takes only those on now.
          const out = ramp.thenOff || written === undefined ? members.filter((m) => !m.on).map((m) => m.entityId) : [];
          // A fade up's first send went to the group, so every lit member was sent that level.
          const first = !ramp.thenOff && typeof written === "number" ? members.flatMap((m) => (m.on ? [[m.entityId, written] as const] : [])) : [];
          s.crews.set(id, (crew = { startAt: ramp.startAt, seen: new Set(), out: new Set(out), base: new Map(), sent: new Map(first) }));
        }
        for (const k of ramp.skip ?? []) crew.out.add(k);
        for (const m of members) {
          if (m.on) crew.seen.add(m.entityId);
          else if (m.available && crew.seen.has(m.entityId)) crew.out.add(m.entityId);
        }
        const { out, base } = crew;
        left = members.filter((m) => !out.has(m.entityId));
        if (made && ramp.thenOff) for (const m of left) if (m.on && m.dimmable && m.brightnessPct) base.set(m.entityId, m.brightnessPct);
      }
    }
    // A group reads the mean of its lit members, which moves when one drops out or they are sent different levels.
    let pct = light.brightnessPct;
    if (crew && left) {
      const lit = left.flatMap((m) => (m.on && m.dimmable && m.brightnessPct ? [{ pct: m.brightnessPct, sent: crew.sent.get(m.entityId) }] : []));
      if (typeof written === "number") {
        // Both at 10 or lower is a bulb's brightness floor, not a person.
        pct = written + mean(lit.flatMap((m) => (m.sent === undefined ? [] : [ramp.thenOff && m.sent <= 10 && m.pct <= 10 ? 0 : m.pct - m.sent])));
      } else if (written === undefined && lit.length) {
        pct = mean(lit.map((m) => m.pct));
        // With a member gone, the dimmer ones rightly sit under the clock's level.
        if (ramp.thenOff && crew.out.size) pct = Math.max(pct, Math.min(ramp.from, rampLevel(ramp, now)));
      }
    }
    let next = rampStep(ramp, { on: light.on, pct, dimmable }, written, now);
    // Every member switched off is the light switched off by a person.
    if (left && !left.length) next = { kind: "drop", dimmed: false };
    if (next.kind === "wait") return;
    if (next.kind === "drop") {
      // Turned off by hand keeps the saved level; a changed level replaces it.
      doc = await mutateLights((d) => (same(d)
        ? { ...d, ramps: omit(d.ramps, id), timers: ramp.source === "timer" ? omit(d.timers, id) : d.timers, resume: next.dimmed ? omit(d.resume, id, ...memberIds.filter((k) => !ramp.skip?.includes(k))) : d.resume }
        : null));
      forget();
      return;
    }
    // A kiosk write may have dropped the ramp while we were reading.
    const current = await readKioskLights();
    if (!current || !same(current)) return;
    const transition = light.transition ? TRANSITION_S : undefined;
    const kelvin = written === null && ramp.kelvin && light.kelvin ? Math.min(light.kelvin.max, Math.max(light.kelvin.min, ramp.kelvin)) : undefined;
    /** Turns on the light, or the members still taking part; the answers, one per call. */
    const turnOn = (pct: number | undefined, targets: HaLight[] | null, each?: number[]) => Promise.all(targets
      ? targets.filter((m) => m.available).map((m, i) => writeLight(m.entityId, true, { brightness_pct: m.dimmable ? (each?.[i] ?? pct) : undefined, transition: m.transition ? TRANSITION_S : undefined }))
      : [writeLight(id, true, { brightness_pct: pct, color_temp_kelvin: kelvin, transition })]);
    if (next.kind === "write") {
      const targets = left && left.filter((m) => m.dimmable && m.available);
      // A fade to off scales each member from where it started, and never raises one.
      const start = mean([...(crew?.base.values() ?? [])]);
      const levels = targets?.map(({ entityId, brightnessPct }) => {
        if (!ramp.thenOff) return next.level;
        const base = crew?.base.get(entityId);
        const share = base ? Math.round((base * next.level) / start) : next.level;
        return Math.max(1, Math.min(brightnessPct ?? share, share));
      });
      const results = await turnOn(next.level, targets, levels);
      // One that worked is enough: an unrecorded write would read as a person next pass.
      if (results.some((x) => x.ok)) {
        s.written.set(id, { startAt: ramp.startAt, pct: next.level });
        if (crew && targets && levels) crew.sent = new Map(targets.flatMap((m, i) => (results[i].ok ? [[m.entityId, levels[i]] as const] : [])));
      }
      return;
    }
    // With a member taken out, a write to the group's id would switch it off too.
    const results = ramp.thenOff
      ? await Promise.all(ramp.skip?.length && left
        ? left.map((m) => writeLight(m.entityId, false, { transition: m.transition ? TRANSITION_S : undefined }))
        : [writeLight(id, false, { transition })])
      : await turnOn(dimmable && ramp.to ? ramp.to : undefined, left);
    if (!results.every((x) => x.ok)) return;
    doc = await mutateLights((d) => (same(d)
      ? { ...d, ramps: omit(d.ramps, id), timers: ramp.source === "timer" ? omit(d.timers, id) : d.timers }
      : null));
    forget();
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
