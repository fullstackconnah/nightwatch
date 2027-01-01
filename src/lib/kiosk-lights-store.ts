/** Saved kiosk light settings and moods (data/kiosk-lights.json) and the writes that use them. */
import fs from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { allowWrite, chained, dataDir, keepCorrupt, writeJsonAtomic, MAX_BODY_BYTES, type ListReply } from "./kiosk-list-store.ts";
import { getHaStates, lightRefusal, memberOf, performHaAction, readLight, writeLight } from "./ha.ts";
import { kioskActionRefusal } from "./ha-settings-entities.ts";
import {
  editDoc, emptyDoc, isLightsAction, parseLightsFile, parseRequest, tapSettings,
  DIM_MS, type LightsCommand, type LightsDoc, type LightValue, type MoodEntry,
} from "./kiosk-lights.ts";
import { engineOn } from "./kiosk-lights-plan.ts";
import type { HaActionResult, HaLight, HaStatesResponse } from "./types/ha.ts";

export interface LightsActionInput {
  body: string;
  contentLength: number;
  /** Ids the kiosk hides; null when the registry could not be read. */
  hidden: () => Promise<ReadonlySet<string> | null>;
  now: number;
}
type Hidden = ReadonlySet<string> | null;
export interface MoodResult { entityId: string; ok: boolean; reason?: "hidden" | "gone" | "unavailable" | "not_capable" | "member" | "failed" }

interface State { groups?: Record<string, string[]>; groupsRead?: boolean; groupsFailed?: boolean; doc: LightsDoc | null; chain: Promise<unknown>; writes: number[]; seq: number; recovered: boolean; held: Map<string, { pct: number; until: number }> }
const g = globalThis as unknown as { __kioskLights?: State };
const st = (): State => (g.__kioskLights ??= { doc: null, chain: Promise.resolve(), writes: [], seq: 0, recovered: false, held: new Map() });

/** Test hook: forget the memory copy and limiter. */
export function resetKioskLightsState(): void { g.__kioskLights = undefined; }

/** A mood of 32 lights with colours doesn't fit the list's cap. */
export const lightsBodyCap = (action: string): number => (action === "mood-put" ? 8192 : MAX_BODY_BYTES);

const lightsPath = (): string => path.join(dataDir(), "kiosk-lights.json");
const fail = (status: number, error: string): ListReply => ({ status, json: { error } });
/** Only what this build knows; keys a later build stored stay in the file. */
const view = ({ v, lights, order, moods, schedules, timers }: LightsDoc) =>
  ({ v, lights, order, moods, schedules, timers: Object.fromEntries(Object.entries(timers).map(([id, { offAt }]) => [id, { offAt }])), engine: engineOn(), ...(st().recovered && { recovered: true }) });

/** Call inside the lock. Throws when the file can't be read or a corrupt one can't be kept. */
async function load(): Promise<LightsDoc> {
  const s = st();
  if (s.doc) return s.doc;
  let raw: string;
  try {
    raw = await fs.readFile(lightsPath(), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return (s.doc = emptyDoc());
    throw err;
  }
  const parsed = parseLightsFile(raw);
  if (parsed) return (s.doc = parsed);
  await keepCorrupt(lightsPath());
  s.recovered = true;
  console.warn("[kiosk-lights] unparsable settings file, kept as .corrupt.<time>, starting empty");
  return (s.doc = emptyDoc());
}

/** The saved settings, or null when they can't be read (callers then behave as if there were none). */
export async function readKioskLights(): Promise<LightsDoc | null> {
  try {
    return await chained(st(), load);
  } catch {
    return null;
  }
}

/**
 * The engine's and the kiosk writes' own saves: same lock and atomic write as the actions, no write limit.
 * `fn` gets the document as it is now and returns null to leave it. Throws when it can't be saved.
 */
export function mutateLights(fn: (doc: LightsDoc) => LightsDoc | null): Promise<LightsDoc> {
  return chained(st(), async () => {
    const doc = await load();
    const next = fn(doc);
    if (!next) return doc;
    await writeJsonAtomic(lightsPath(), next, st().seq++);
    return (st().doc = next);
  });
}

/** mutateLights for a light write that has its own result: a failed save is logged, never passed on. */
async function tidy(fn: (doc: LightsDoc) => LightsDoc | null): Promise<void> {
  await mutateLights(fn).catch((err: unknown) => console.warn("[kiosk-lights] could not save after a light write", err));
}

const without = <T,>(map: Record<string, T>, keys: string[]): Record<string, T> =>
  Object.fromEntries(Object.entries(map).filter(([k]) => !keys.includes(k)));

/**
 * Call before a kiosk write to these lights: drops their fades (a group's, a member's too), and a sleep
 * timer already dimming. Returns whether a fade was dropped.
 */
export async function beforeKioskWrite(ids: string[], now: number): Promise<boolean> {
  let dropped = false;
  await tidy((doc) => {
    const ramped = Object.entries(doc.ramps).filter(([k, r]) => ids.includes(k) || r.related?.some((id) => ids.includes(id))).map(([k]) => k);
    const dimming = [...ids, ...ramped].filter((k) => doc.timers[k] && doc.timers[k].offAt - now <= DIM_MS);
    dropped = ramped.length > 0;
    return ramped.length || dimming.length ? { ...doc, ramps: without(doc.ramps, ramped), timers: without(doc.timers, dimming) } : null;
  });
  return dropped;
}

/** After a kiosk write that worked: off ends the sleep timer; a chosen level replaces the ones saved for coming back on (a group's members' too). */
export async function afterKioskWrite(entityId: string, on: boolean, members: string[] = []): Promise<void> {
  for (const id of [entityId, ...members]) st().held.delete(id); // any write outdates the level a tap held
  await tidy((doc) => {
    const map: Record<string, unknown> = on ? doc.resume : doc.timers;
    const ids = on ? [entityId, ...members] : [entityId];
    if (!ids.some((id) => id in map)) return null;
    return on ? { ...doc, resume: without(doc.resume, ids) } : { ...doc, timers: without(doc.timers, ids) };
  });
}

/** The level to send with a turn-on that names none: a light a fade took off would otherwise return at the fade's last step. */
export const restoreLevel = (saved: number | undefined, light: HaLight) => (!light.on && light.dimmable ? saved : undefined);

export async function handleLightsGet(): Promise<ListReply> {
  const doc = await readKioskLights();
  return doc ? { status: 200, json: view(doc) } : fail(503, "store");
}

/**
 * getHaStates() for the kiosk's readers. Home Assistant drops an unavailable group's member list, so the last
 * one seen is kept in memory and saved, and stands in. The dashboard reads getHaStates().
 */
export async function getKioskHaStates(): Promise<HaStatesResponse> {
  const r = await getHaStates();
  const lights = r.entities?.lights;
  if (!lights) return r;
  const s = st();
  // A group missing from the list keeps its entry: Home Assistant may still be starting, and an absent group folds nothing.
  const update = (seen: Record<string, string[]> = {}) => {
    const next = { ...seen };
    for (const l of lights) {
      if (l.members) next[l.entityId] = l.members.map((m) => m.entityId);
      else if (l.available) delete next[l.entityId];
    }
    return (s.groups = next);
  };
  await mutateLights((doc) => {
    // The saved list counts until it has been read once; from then on memory is the newer one.
    const next = update(s.groupsRead ? s.groups : { ...doc.groups, ...s.groups });
    s.groupsRead = true;
    return isDeepStrictEqual(next, doc.groups ?? {}) ? null : { ...doc, groups: next };
  }).then(
    () => { s.groupsFailed = false; },
    (err: unknown) => {
      update(s.groups);
      if (!s.groupsFailed) console.warn("[kiosk-lights] could not save group members", err);
      s.groupsFailed = true;
    },
  );
  const groups = s.groups ?? {};
  const byId = new Map(lights.map((l) => [l.entityId, l]));
  const filled = lights.map((l) => {
    if (l.members) return l;
    const members = (groups[l.entityId] ?? []).flatMap((id) => {
      const m = byId.get(id);
      return m ? [memberOf(m)] : [];
    });
    return members.length ? { ...l, members } : l;
  });
  return { ...r, entities: { ...r.entities!, lights: filled } };
}

async function haLights(): Promise<Map<string, HaLight> | ListReply> {
  const r = await getKioskHaStates();
  if (!r.entities) return fail(r.status === "unconfigured" ? 409 : 502, "home_assistant");
  return new Map(r.entities.lights.map((l) => [l.entityId, l]));
}

const fields = (v: LightValue) => ({ brightnessPct: v.pct, kelvin: v.kelvin, hs: v.hs });
const hasFields = (v: LightValue) => v.pct !== undefined || v.kelvin !== undefined || v.hs !== undefined;
const isMember = (group: HaLight, id: string) => !!group.members?.some((m) => m.entityId === id);

/** Why a value can't be saved against these lights, or null. */
function valueRefusal(light: HaLight, value: LightValue, lights: Map<string, HaLight>): string | null {
  const own = hasFields(value) ? lightRefusal(light, fields(value)) : null;
  if (own) return own;
  for (const [id, colour] of Object.entries(value.members ?? {})) {
    if (!isMember(light, id)) return `${id} is not part of ${light.entityId}.`;
    const detail = lightRefusal(lights.get(id) as HaLight, colour);
    if (detail) return detail;
  }
  return null;
}

/** Every light a write names must exist, not be hidden, and take the values given. Null when it may go ahead. */
async function guard(cmd: Exclude<LightsCommand, { action: "mood-apply" }>, hidden: LightsActionInput["hidden"]): Promise<ListReply | null> {
  // Switching something off is allowed for a light that has gone.
  const ending = cmd.action === "level-remove" || cmd.action === "reset" || (cmd.action === "timer" && cmd.minutes === null) || (cmd.action === "schedule-put" && !cmd.schedule.on);
  let named: string[];
  let values: [string, LightValue][] = [];
  switch (cmd.action) {
    case "mood-remove":
    case "schedule-remove": return null;
    case "schedule-put": named = [cmd.schedule.entityId]; break;
    case "order": named = cmd.order; break;
    case "mood-put": values = Object.entries(cmd.mood.set); named = values.map(([id]) => id); break;
    case "level-put": values = [[cmd.entityId, cmd.level]]; named = [cmd.entityId]; break;
    default: named = [cmd.entityId];
  }
  named = [...named, ...values.flatMap(([, v]) => Object.keys(v.members ?? {}))];
  const lights = await haLights();
  if (!(lights instanceof Map)) return lights;
  if (ending) named = named.filter((id) => lights.has(id));
  if (!named.length) return null;
  const set = await hidden();
  for (const id of named) {
    const refusal = kioskActionRefusal(id, set);
    if (refusal === "unknown") return fail(503, "Home Assistant action failed");
    if (refusal === "hidden") return fail(400, "entityId is not exposed on the kiosk.");
    if (!lights.has(id)) return fail(400, "unknown_light");
  }
  // A group and its member set side by side would be written in no fixed order.
  if (cmd.action === "mood-put") {
    for (const [id] of values) {
      const member = values.find(([other]) => isMember(lights.get(id) as HaLight, other));
      if (member) return fail(400, `${member[0]} is already part of ${id}.`);
    }
  }
  for (const [id, value] of values) {
    const detail = valueRefusal(lights.get(id) as HaLight, value, lights);
    if (detail) return fail(400, detail);
  }
  if (cmd.action === "schedule-put" && cmd.schedule.do.turn === "on") {
    const light = lights.get(cmd.schedule.entityId);
    const { pct, kelvin } = cmd.schedule.do;
    const detail = light && (cmd.schedule.on || light.available) && (pct !== undefined || kelvin !== undefined)
      ? lightRefusal(light, { brightnessPct: pct, kelvin }) : null;
    if (detail) return fail(400, detail);
  }
  if (cmd.action === "timer" && cmd.minutes !== null && !lights.get(cmd.entityId)?.on) return fail(400, "light_off");
  return null;
}

async function applyEntry(entityId: string, entry: MoodEntry, lights: Map<string, HaLight>, hidden: Hidden): Promise<MoodResult> {
  const failed = (reason: MoodResult["reason"]): MoodResult => ({ entityId, ok: false, reason });
  const done = (r: HaActionResult): MoodResult => (r.ok ? { entityId, ok: true } : failed("failed"));
  if (kioskActionRefusal(entityId, hidden)) return failed("hidden");
  const light = lights.get(entityId);
  if (!light) return failed("gone");
  if (!light.available) return failed("unavailable");
  if (entry.on !== false && hasFields(entry) && lightRefusal(light, fields(entry))) return failed("not_capable");
  await beforeKioskWrite([entityId, ...Object.keys(entry.members ?? {})], Date.now());
  const write = async (on: boolean, data?: Record<string, unknown>) => {
    const r = await writeLight(entityId, on, data);
    if (r.ok) await afterKioskWrite(entityId, on, light.members?.map((m) => m.entityId));
    return r;
  };
  if (entry.on === false) return done(await write(false));
  const pct = entry.pct ?? restoreLevel((await readKioskLights())?.resume[entityId], light);
  const first = await write(true, { brightness_pct: pct, color_temp_kelvin: entry.kelvin, hs_color: entry.hs });
  if (!first.ok || !entry.members) return done(first);
  const members = await Promise.all(Object.entries(entry.members).map(async ([id, colour]) => {
    const member = lights.get(id);
    if (!member || kioskActionRefusal(id, hidden) || !isMember(light, id) || lightRefusal(member, colour)) return false;
    return (await writeLight(id, true, "kelvin" in colour ? { color_temp_kelvin: colour.kelvin } : { hs_color: colour.hs })).ok;
  }));
  return members.every(Boolean) ? done(first) : failed("member");
}

/** Saves nothing. One Home Assistant read, then all lights at once; one that can't be set doesn't stop the rest. */
async function applyMood(id: string, hiddenIds: LightsActionInput["hidden"]): Promise<ListReply> {
  const doc = await readKioskLights();
  if (!doc) return fail(503, "store");
  const mood = doc.moods.find((m) => m.id === id);
  if (!mood) return fail(404, "missing");
  const [lights, hidden] = await Promise.all([haLights(), hiddenIds()]);
  if (!(lights instanceof Map)) return lights;
  if (!hidden) return fail(503, "Home Assistant action failed");
  const results = await Promise.all(Object.entries(mood.set).map(([entityId, e]) => applyEntry(entityId, e, lights, hidden)));
  return { status: 200, json: { ...view(doc), results } };
}

export async function handleLightsAction(action: string, input: LightsActionInput): Promise<ListReply> {
  if (!isLightsAction(action)) return fail(404, "unknown_action");
  const cap = lightsBodyCap(action);
  if (input.contentLength > cap || Buffer.byteLength(input.body, "utf8") > cap) return fail(400, "too_large");
  let body: unknown;
  try { body = JSON.parse(input.body); } catch { return fail(400, "bad_json"); }
  const cmd = parseRequest(action, body);
  if ("error" in cmd) return fail(400, cmd.error);
  if (!allowWrite(st(), input.now)) return fail(429, "rate");
  if (cmd.action === "mood-apply") return applyMood(cmd.id, input.hidden);

  const refused = await guard(cmd, input.hidden); // before the lock, so a slow Home Assistant never holds it
  if (refused) return refused;
  try {
    return await chained(st(), async () => {
      const doc = await load();
      const r = editDoc(doc, cmd, input.now);
      if (!("doc" in r)) return fail(r.status, r.error);
      await writeJsonAtomic(lightsPath(), r.doc, st().seq++);
      st().doc = r.doc; // swapped only after the rename, so memory and file always agree
      st().recovered = false;
      return { status: 200, json: view(r.doc) };
    });
  } catch {
    return fail(503, "store");
  }
}

/**
 * The kiosk's tap on a light (panel and voice): turn on at the saved level and fade, or off with the fade.
 * Anything unreadable or unsaved is Home Assistant's plain toggle, or the plain write of `want`.
 * The board names what it wants (`want`), because the live state still says "on" during a fade-out.
 * shortcut: without it (voice, Glance) a quick re-tap in a fade can misfire; remember the sent state if that shows up.
 */
export async function kioskToggle(entityId: string, want?: boolean): Promise<HaActionResult> {
  const plain = () => (want === undefined ? performHaAction({ entityId, action: "toggle" }) : writeLight(entityId, want));
  if (!entityId.startsWith("light.")) return plain();
  const key = entityId.toLowerCase();
  const doc = await readKioskLights();
  const { tapLevel, fadeS } = tapSettings(doc?.lights[key]);
  const resume = doc?.resume[key];
  const faded = await beforeKioskWrite([key], Date.now());
  const entry = st().held.get(key);
  const live = entry && Date.now() < entry.until ? entry : undefined;
  // A sleep timer is only ever on a lit light, so a plain toggle of one turns it off.
  const plainTap = async () => {
    const r = await plain();
    if (r.ok && want !== true && doc?.timers[key]) await afterKioskWrite(key, false);
    return r;
  };
  if (tapLevel === undefined && fadeS === undefined && resume === undefined) return plainTap();
  const read = await readLight(entityId);
  if ("failure" in read || (read.state !== "on" && read.state !== "off")) return plainTap();
  const { light } = read;
  const on = want ?? read.state === "off";
  // Off by tap from a lit light: an older saved level is stale, unless this cuts a fade short, or a member
  // it was saved for is still off. Read before the write, which turns every member off.
  let stale = !on && read.state === "on" && !faded;
  if (stale) {
    const saved = read.members.filter((m) => doc?.resume[m]);
    const reads = await Promise.all(saved.map(readLight));
    stale = reads.every((m) => !("failure" in m) && m.state !== "off"); // unplugged is not "still off"
  }
  const transition = light.transition ? fadeS : undefined;
  const result = await writeLight(entityId, on, {
    transition,
    brightness_pct: on && light.dimmable ? (tapLevel ?? resume ?? (want === true ? live?.pct : undefined)) : undefined,
  });
  if (result.ok) {
    await afterKioskWrite(key, on, read.members);
    if (stale) await afterKioskWrite(key, true, read.members);
    // Hold the level for a tap that lands mid-fade: the first one read, never a mid-fade reading. The rise is a fade too.
    // shortcut: single lights only, one level would flatten a group's unequal members; hold one per member if that shows up.
    const off = want === false && read.state === "on" && !faded && !read.members.length ? light.brightnessPct : undefined;
    const pct = want === undefined ? undefined : (live?.pct ?? off);
    if (transition && pct) st().held.set(key, { pct, until: Date.now() + transition * 1000 + 2000 });
  }
  return result;
}
