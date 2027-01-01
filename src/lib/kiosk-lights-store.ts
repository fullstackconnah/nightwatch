/** Saved kiosk light settings and moods (data/kiosk-lights.json) and the writes that use them. */
import fs from "node:fs/promises";
import path from "node:path";
import { allowWrite, chained, dataDir, keepCorrupt, writeJsonAtomic, MAX_BODY_BYTES, type ListReply } from "./kiosk-list-store.ts";
import { getHaStates, lightRefusal, performHaAction, readLight, writeLight } from "./ha.ts";
import { kioskActionRefusal } from "./ha-settings-entities.ts";
import {
  editDoc, emptyDoc, isLightsAction, parseLightsFile, parseRequest, tapSettings,
  type LightsCommand, type LightsDoc, type LightValue, type MoodEntry,
} from "./kiosk-lights.ts";
import type { HaActionResult, HaLight } from "./types/ha.ts";

export interface LightsActionInput {
  body: string;
  contentLength: number;
  /** Ids the kiosk hides; null when the registry could not be read. */
  hidden: () => Promise<ReadonlySet<string> | null>;
  now: number;
}
type Hidden = ReadonlySet<string> | null;
export interface MoodResult { entityId: string; ok: boolean; reason?: "hidden" | "gone" | "unavailable" | "not_capable" | "member" | "failed" }

interface State { doc: LightsDoc | null; chain: Promise<unknown>; writes: number[]; seq: number; recovered: boolean }
const g = globalThis as unknown as { __kioskLights?: State };
const st = (): State => (g.__kioskLights ??= { doc: null, chain: Promise.resolve(), writes: [], seq: 0, recovered: false });

/** Test hook: forget the memory copy and limiter. */
export function resetKioskLightsState(): void { g.__kioskLights = undefined; }

/** A mood of 32 lights with colours doesn't fit the list's cap. */
export const lightsBodyCap = (action: string): number => (action === "mood-put" ? 8192 : MAX_BODY_BYTES);

const lightsPath = (): string => path.join(dataDir(), "kiosk-lights.json");
const fail = (status: number, error: string): ListReply => ({ status, json: { error } });
/** Only what this build knows; keys a later build stored stay in the file. */
const view = ({ v, lights, order, moods }: LightsDoc) => ({ v, lights, order, moods, ...(st().recovered && { recovered: true }) });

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

export async function handleLightsGet(): Promise<ListReply> {
  const doc = await readKioskLights();
  return doc ? { status: 200, json: view(doc) } : fail(503, "store");
}

async function haLights(): Promise<Map<string, HaLight> | ListReply> {
  const r = await getHaStates();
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
  let named: string[];
  let values: [string, LightValue][] = [];
  switch (cmd.action) {
    case "mood-remove": return null;
    case "order": named = cmd.order; break;
    case "mood-put": values = Object.entries(cmd.mood.set); named = values.map(([id]) => id); break;
    case "level-put": values = [[cmd.entityId, cmd.level]]; named = [cmd.entityId]; break;
    default: named = [cmd.entityId];
  }
  named = [...named, ...values.flatMap(([, v]) => Object.keys(v.members ?? {}))];
  const lights = await haLights();
  if (!(lights instanceof Map)) return lights;
  // Removing or resetting is allowed for a light that has gone.
  if (cmd.action === "level-remove" || cmd.action === "reset") named = named.filter((id) => lights.has(id));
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
  return null;
}

async function applyEntry(entityId: string, entry: MoodEntry, lights: Map<string, HaLight>, hidden: Hidden): Promise<MoodResult> {
  const failed = (reason: MoodResult["reason"]): MoodResult => ({ entityId, ok: false, reason });
  const done = (r: HaActionResult): MoodResult => (r.ok ? { entityId, ok: true } : failed("failed"));
  if (kioskActionRefusal(entityId, hidden)) return failed("hidden");
  const light = lights.get(entityId);
  if (!light) return failed("gone");
  if (!light.available) return failed("unavailable");
  if (entry.on === false) return done(await writeLight(entityId, false));
  if (hasFields(entry) && lightRefusal(light, fields(entry))) return failed("not_capable");
  const first = await writeLight(entityId, true, { brightness_pct: entry.pct, color_temp_kelvin: entry.kelvin, hs_color: entry.hs });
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
      const r = editDoc(doc, cmd);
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
 * Anything unreadable or unsaved is Home Assistant's plain toggle.
 * shortcut: reads the live state, which still says "on" during a fade-out; remember the sent state if quick re-taps misfire.
 */
export async function kioskToggle(entityId: string): Promise<HaActionResult> {
  const plain = () => performHaAction({ entityId, action: "toggle" });
  if (!entityId.startsWith("light.")) return plain();
  const { tapLevel, fadeS } = tapSettings((await readKioskLights())?.lights[entityId.toLowerCase()]);
  if (tapLevel === undefined && fadeS === undefined) return plain();
  const read = await readLight(entityId);
  if ("failure" in read || (read.state !== "on" && read.state !== "off")) return plain();
  const { light } = read;
  const on = read.state === "off";
  return writeLight(entityId, on, {
    transition: light.transition ? fadeS : undefined,
    brightness_pct: on && light.dimmable ? tapLevel : undefined,
  });
}
