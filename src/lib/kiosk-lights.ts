/** Saved light settings and moods: types, limits, parsing and document edits. Pure, no Node imports (the browser imports it). */
import { UUID_RE } from "./kiosk-list.ts";

export const ICONS = ["bulb", "lamp", "shelf", "spot", "strip", "ceiling"] as const;
export const FADES = [0, 1, 2, 5] as const;
export const MAX_LIGHTS = 32;
export const MAX_LEVELS = 6;
export const MAX_MOODS = 8;
export const MAX_LIGHT_NAME = 24;
export const MAX_ITEM_NAME = 16;
export const MAX_SCHEDULES = 20;
export const AUTO_OFF_MIN = [60, 120, 240, 480] as const;
const TIMER_MIN = [15, 30, 60, 90] as const;
const FADE_MIN = [0, 5, 15, 30] as const;
/** The last minutes of a sleep timer, when the light dims. */
export const DIM_MS = 5 * 60_000;

export type LightIcon = (typeof ICONS)[number];
export type LightColour = { kelvin: number } | { hs: [number, number] };
export interface LightValue { pct?: number; kelvin?: number; hs?: [number, number]; members?: Record<string, LightColour> }
export interface LightLevel extends LightValue { id: string; name: string }
export interface LightSettings { name?: string; icon?: LightIcon; tapLevel?: number; fadeS?: (typeof FADES)[number]; autoOffMin?: (typeof AUTO_OFF_MIN)[number]; levels?: LightLevel[] }
export type MoodEntry = LightValue & { on?: boolean };
export interface Mood { id: string; name: string; set: Record<string, MoodEntry> }
/** The stored file may also hold keys a later build added; they are carried along untouched. */
export interface LightsDoc {
  v: 1; lights: Record<string, LightSettings>; order: string[]; moods: Mood[];
  schedules: Schedule[];
  /** dimmed: extended while dimming, so `resume` still holds the level from before. */
  timers: Record<string, { offAt: number; dimmed?: boolean }>;
  /** Internal, as are sun and resume: never sent to a client. */
  ramps: Record<string, Ramp>; sun: SunDay[];
  /** The level a light had before a fade took it off. */
  resume: Record<string, number>;
  /** Each light group's members as last seen; never sent to a client. */
  groups?: Record<string, string[]>;
}

export type ScheduleAt = { kind: "time"; hhmm: string } | { kind: "sunrise" | "sunset"; offsetMin: number };
export type ScheduleDo = { turn: "on"; pct?: number; kelvin?: number } | { turn: "off" };
export interface ScheduleInput {
  id: string; entityId: string; on: boolean;
  /** 0 = Sunday. The day of the time or sun event, even when the offset crosses midnight. */
  days: number[];
  at: ScheduleAt; do: ScheduleDo; fadeMin: (typeof FADE_MIN)[number];
}
export interface Schedule extends ScheduleInput {
  /** Epoch ms of the last save; only later times fire. */
  armedFrom: number;
  lastDate?: string;
  missed?: { date: string; reason: "home_assistant" | "server" | "sun" };
}
/** A schedule or timer under way. endAt = startAt is a single write. to 0 means on with no level. */
export interface Ramp {
  source: "schedule" | "timer"; from: number; to: number; startAt: number; endAt: number; thenOff: boolean;
  /** Its members and the groups holding it: a kiosk write to any of them drops this. */
  related: string[];
  /** Members a newer schedule or timer took out of this group's fade to off. */
  skip?: string[];
  kelvin?: number;
  schedule?: { id: string; date: string };
}
/** Local ISO times in the household zone, as the weather feed gives them. */
export interface SunDay { date: string; sunrise: string; sunset: string }

type Patch = { [K in "name" | "icon" | "tapLevel" | "fadeS" | "autoOffMin"]?: LightSettings[K] | null };
export type LightsCommand =
  | { action: "light"; entityId: string; patch: Patch }
  | { action: "level-put"; entityId: string; create: boolean; level: LightLevel }
  | { action: "level-remove"; entityId: string; id: string }
  | { action: "order"; order: string[] }
  | { action: "mood-put"; create: boolean; mood: Mood }
  | { action: "mood-remove"; id: string }
  | { action: "mood-apply"; id: string }
  | { action: "reset"; entityId: string }
  | { action: "schedule-put"; create: boolean; schedule: ScheduleInput }
  | { action: "schedule-remove"; id: string }
  | { action: "timer"; entityId: string; minutes: number | null };

export const emptyDoc = (): LightsDoc => ({ v: 1, lights: {}, order: [], moods: [], schedules: [], timers: {}, ramps: {}, sun: [], resume: {} });

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isLightId = (v: unknown): v is string => typeof v === "string" && /^light\.[a-z0-9_]+$/.test(v);
const whole = (v: unknown, min: number, max: number): v is number => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;
const within = (v: unknown, max: number): v is number => typeof v === "number" && v >= 0 && v <= max;
const only = (v: Record<string, unknown>, keys: string[]) => Object.keys(v).every((k) => keys.includes(k));

function cleanName(v: unknown, max: number): string | null {
  if (typeof v !== "string" || /\p{Cc}/u.test(v)) return null;
  const name = v.trim();
  return name && [...name].length <= max ? name : null;
}

/** kelvin or hs (never both); null when neither is well formed. */
function colourOf(v: Record<string, unknown>): { kelvin?: number; hs?: [number, number] } | null {
  const { kelvin, hs } = v;
  if (kelvin !== undefined && hs !== undefined) return null;
  if (kelvin !== undefined) return whole(kelvin, 1000, 20000) ? { kelvin } : null;
  if (hs === undefined) return {};
  return Array.isArray(hs) && hs.length === 2 && within(hs[0], 360) && within(hs[1], 100) ? { hs: [hs[0], hs[1]] } : null;
}

function valueOf(v: Record<string, unknown>): LightValue | null {
  const colour = colourOf(v);
  if (!colour) return null;
  const out: LightValue = { ...colour };
  if (v.pct !== undefined) {
    if (!whole(v.pct, 1, 100)) return null;
    out.pct = v.pct;
  }
  if (v.members !== undefined) {
    if (colour.kelvin !== undefined || colour.hs || !isObj(v.members)) return null;
    const entries = Object.entries(v.members);
    if (!entries.length || entries.length > MAX_LIGHTS) return null;
    out.members = {};
    for (const [id, m] of entries) {
      if (!isLightId(id) || !isObj(m) || !only(m, ["kelvin", "hs"])) return null;
      const c = colourOf(m);
      if (!c || (c.kelvin === undefined && !c.hs)) return null;
      out.members[id] = c as LightColour;
    }
  }
  return out;
}

const VALUE_KEYS = ["pct", "kelvin", "hs", "members"];
const KEYS: Record<LightsCommand["action"], string[]> = {
  light: ["entityId", "name", "icon", "tapLevel", "fadeS", "autoOffMin"],
  "schedule-put": ["create", "id", "entityId", "on", "days", "at", "do", "fadeMin"],
  "schedule-remove": ["id"],
  timer: ["entityId", "minutes"],
  "level-put": ["entityId", "create", "id", "name", ...VALUE_KEYS],
  "level-remove": ["entityId", "id"],
  order: ["order"],
  "mood-put": ["create", "id", "name", "set"],
  "mood-remove": ["id"],
  "mood-apply": ["id"],
  reset: ["entityId"],
};
export const isLightsAction = (a: string): a is LightsCommand["action"] => Object.hasOwn(KEYS, a);

function atOf(v: unknown): ScheduleAt | null {
  if (!isObj(v)) return null;
  if (v.kind === "time") return only(v, ["kind", "hhmm"]) && typeof v.hhmm === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v.hhmm) ? { kind: "time", hhmm: v.hhmm } : null;
  if (v.kind !== "sunrise" && v.kind !== "sunset") return null;
  return only(v, ["kind", "offsetMin"]) && whole(v.offsetMin, -120, 120) && v.offsetMin % 15 === 0 ? { kind: v.kind, offsetMin: v.offsetMin } : null;
}

function doOf(v: unknown): ScheduleDo | null {
  if (!isObj(v)) return null;
  if (v.turn === "off") return only(v, ["turn"]) ? { turn: "off" } : null;
  if (v.turn !== "on" || !only(v, ["turn", "pct", "kelvin"])) return null;
  if ((v.pct !== undefined && !whole(v.pct, 1, 100)) || (v.kelvin !== undefined && !whole(v.kelvin, 1000, 20000))) return null;
  return { turn: "on", ...(v.pct !== undefined && { pct: v.pct as number }), ...(v.kelvin !== undefined && { kelvin: v.kelvin as number }) };
}

/** Strict: an unknown key anywhere refuses the whole request. */
export function parseRequest(action: string, body: unknown): LightsCommand | { error: string } {
  const no = (error: string) => ({ error });
  if (!isLightsAction(action)) return no("unknown_action");
  if (!isObj(body) || !only(body, KEYS[action])) return no("bad_fields");
  const b = body;
  if (KEYS[action].includes("entityId") && !isLightId(b.entityId)) return no("bad_entity");
  const entityId = b.entityId as string;
  if (KEYS[action].includes("id") && !(typeof b.id === "string" && UUID_RE.test(b.id))) return no("bad_id");
  const id = typeof b.id === "string" ? b.id.toLowerCase() : "";
  if (KEYS[action].includes("create") && typeof b.create !== "boolean") return no("bad_create");
  const create = b.create as boolean;

  switch (action) {
    case "light": {
      const patch: Patch = {};
      if (b.name !== undefined) {
        const name = b.name === null ? null : cleanName(b.name, MAX_LIGHT_NAME);
        if (b.name !== null && name === null) return no("bad_name");
        patch.name = name;
      }
      if (b.icon !== undefined) {
        if (b.icon !== null && !ICONS.includes(b.icon as LightIcon)) return no("bad_icon");
        patch.icon = b.icon as LightIcon | null;
      }
      if (b.tapLevel !== undefined) {
        if (b.tapLevel !== null && !whole(b.tapLevel, 1, 100)) return no("bad_level");
        patch.tapLevel = b.tapLevel as number | null;
      }
      if (b.fadeS !== undefined) {
        if (b.fadeS !== null && !(FADES as readonly unknown[]).includes(b.fadeS)) return no("bad_fade");
        patch.fadeS = b.fadeS as LightSettings["fadeS"] | null;
      }
      if (b.autoOffMin !== undefined) {
        if (b.autoOffMin !== null && !(AUTO_OFF_MIN as readonly unknown[]).includes(b.autoOffMin)) return no("bad_auto_off");
        patch.autoOffMin = b.autoOffMin as LightSettings["autoOffMin"] | null;
      }
      return { action, entityId, patch };
    }
    case "schedule-put": {
      const days = b.days;
      if (typeof b.on !== "boolean") return no("bad_on");
      if (!Array.isArray(days) || !days.length || !days.every((d) => whole(d, 0, 6)) || new Set(days).size !== days.length) return no("bad_days");
      const when = atOf(b.at);
      if (!when) return no("bad_at");
      const what = doOf(b.do);
      if (!what) return no("bad_do");
      if (!(FADE_MIN as readonly unknown[]).includes(b.fadeMin)) return no("bad_fade");
      return { action, create, schedule: { id, entityId, on: b.on, days, at: when, do: what, fadeMin: b.fadeMin as ScheduleInput["fadeMin"] } };
    }
    case "timer": {
      if (b.minutes !== null && !(TIMER_MIN as readonly unknown[]).includes(b.minutes)) return no("bad_minutes");
      return { action, entityId, minutes: b.minutes as number | null };
    }
    case "schedule-remove": return { action, id };
    case "level-put": {
      const name = cleanName(b.name, MAX_ITEM_NAME);
      if (!name) return no("bad_name");
      const value = valueOf(b);
      if (!value || !Object.keys(value).length) return no("bad_value");
      return { action, entityId, create, level: { id, name, ...value } };
    }
    case "order": {
      const o = b.order;
      if (!Array.isArray(o) || o.length > MAX_LIGHTS || !o.every(isLightId) || new Set(o).size !== o.length) return no("bad_order");
      return { action, order: o };
    }
    case "mood-put": {
      const name = cleanName(b.name, MAX_ITEM_NAME);
      if (!name) return no("bad_name");
      const entries = isObj(b.set) ? Object.entries(b.set) : [];
      if (!entries.length || entries.length > MAX_LIGHTS) return no("bad_set");
      const set: Mood["set"] = {};
      for (const [light, e] of entries) {
        if (!isLightId(light) || !isObj(e) || !only(e, ["on", ...VALUE_KEYS]) || !["undefined", "boolean"].includes(typeof e.on)) return no("bad_set");
        const value = valueOf(e);
        if (!value || (e.on === false && Object.keys(value).length)) return no("bad_value");
        set[light] = { ...(e.on !== undefined && { on: e.on as boolean }), ...value };
      }
      return { action, create, mood: { id, name, set } };
    }
    case "level-remove": return { action, entityId, id };
    case "reset": return { action, entityId };
    case "mood-remove": return { action, id };
    case "mood-apply": return { action, id };
  }
}

/** Applies a write to the document without touching the original. */
export function editDoc(doc: LightsDoc, cmd: Exclude<LightsCommand, { action: "mood-apply" }>, now: number): { doc: LightsDoc } | { status: number; error: string } {
  const full = { status: 409, error: "full" };
  const exists = { status: 409, error: "exists" };
  const missing = { status: 404, error: "missing" };
  const withLight = (id: string, next: LightSettings) => {
    const lights = { ...doc.lights, [id]: next };
    if (!Object.keys(next).length) delete lights[id];
    return { doc: { ...doc, lights } };
  };
  const roomFor = (id: string) => Object.hasOwn(doc.lights, id) || Object.keys(doc.lights).length < MAX_LIGHTS;

  switch (cmd.action) {
    case "light": {
      const next: Record<string, unknown> = { ...doc.lights[cmd.entityId] };
      for (const [k, v] of Object.entries(cmd.patch)) {
        if (v === null) delete next[k];
        else next[k] = v;
      }
      if (Object.keys(next).length && !roomFor(cmd.entityId)) return full;
      return withLight(cmd.entityId, next as LightSettings);
    }
    case "level-put": {
      const entry = doc.lights[cmd.entityId] ?? {};
      const levels = entry.levels ?? [];
      const found = levels.some((l) => l.id === cmd.level.id);
      if (cmd.create && found) return exists;
      if (!cmd.create && !found) return missing;
      if (cmd.create && (levels.length >= MAX_LEVELS || !roomFor(cmd.entityId))) return full;
      const next = cmd.create ? [...levels, cmd.level] : levels.map((l) => (l.id === cmd.level.id ? cmd.level : l));
      return withLight(cmd.entityId, { ...entry, levels: next });
    }
    case "level-remove": {
      const entry = doc.lights[cmd.entityId];
      if (!entry?.levels?.some((l) => l.id === cmd.id)) return missing;
      const { levels, ...rest } = entry;
      const left = levels.filter((l) => l.id !== cmd.id);
      return withLight(cmd.entityId, left.length ? { ...rest, levels: left } : rest);
    }
    case "order":
      return { doc: { ...doc, order: cmd.order } };
    case "mood-put": {
      const found = doc.moods.some((m) => m.id === cmd.mood.id);
      if (cmd.create && found) return exists;
      if (!cmd.create && !found) return missing;
      if (cmd.create && doc.moods.length >= MAX_MOODS) return full;
      const moods = cmd.create ? [...doc.moods, cmd.mood] : doc.moods.map((m) => (m.id === cmd.mood.id ? { ...m, ...cmd.mood } : m));
      return { doc: { ...doc, moods } };
    }
    case "mood-remove": {
      if (!doc.moods.some((m) => m.id === cmd.id)) return missing;
      return { doc: { ...doc, moods: doc.moods.filter((m) => m.id !== cmd.id) } };
    }
    case "reset":
      return withLight(cmd.entityId, {});
    case "schedule-put": {
      const old = doc.schedules.find((s) => s.id === cmd.schedule.id);
      if (cmd.create && old) return exists;
      if (!cmd.create && !old) return missing;
      if (cmd.create && doc.schedules.length >= MAX_SCHEDULES) return full;
      const next: Schedule = { ...old, ...cmd.schedule, armedFrom: now };
      delete next.lastDate;
      delete next.missed;
      return { doc: { ...doc, schedules: old ? doc.schedules.map((s) => (s === old ? next : s)) : [...doc.schedules, next] } };
    }
    case "schedule-remove":
      if (!doc.schedules.some((s) => s.id === cmd.id)) return missing;
      return { doc: { ...doc, schedules: doc.schedules.filter((s) => s.id !== cmd.id) } };
    case "timer": {
      const timers = { ...doc.timers };
      const ramps = { ...doc.ramps };
      const dimmed = ramps[cmd.entityId]?.source === "timer" || timers[cmd.entityId]?.dimmed;
      // A new or cleared timer ends its own dimming, never a schedule's fade.
      if (ramps[cmd.entityId]?.source === "timer") delete ramps[cmd.entityId];
      if (cmd.minutes === null) delete timers[cmd.entityId];
      else timers[cmd.entityId] = { offAt: now + cmd.minutes * 60_000, ...(dimmed && { dimmed }) };
      return { doc: { ...doc, timers, ramps } };
    }
  }
}

/** The stored file, tolerant of unknown keys; null when its shape is wrong. mood-apply rechecks each light is still there, shown,
 *  answering and able to take its values (kelvin range and group membership too), but not the pct or hs ranges. */
export function parseLightsFile(raw: string): LightsDoc | null {
  let f: unknown;
  try { f = JSON.parse(raw); } catch { return null; }
  if (!isObj(f) || f.v !== 1) return null;
  const { lights = {}, order = [], moods = [], schedules = [], timers = {}, ramps = {}, sun = [], resume = {}, groups = {} } = f;
  const objects = (v: unknown) => Array.isArray(v) && v.every(isObj);
  if (!isObj(lights) || !Object.values(lights).every((l) => isObj(l) && (l.levels === undefined || objects(l.levels)))) return null;
  if (!Array.isArray(order) || !order.every((id) => typeof id === "string")) return null;
  if (!Array.isArray(moods) || !moods.every((m) => isObj(m) && typeof m.id === "string" && isObj(m.set) && Object.values(m.set).every(isObj))) return null;
  const byId = (v: unknown) => isObj(v) && Object.values(v).every(isObj);
  if (!objects(schedules) || !objects(sun) || !byId(timers) || !byId(ramps) || !isObj(resume)) return null;
  // `groups` is only a cache of what Home Assistant said: a bad one is dropped, never the file.
  const lists = isObj(groups) && Object.values(groups).every((v) => Array.isArray(v) && v.every((id) => typeof id === "string"));
  return { ...f, v: 1, lights, order, moods, schedules, timers, ramps, sun, resume, ...(!lists && { groups: undefined }) } as unknown as LightsDoc;
}

/** What a tap on this light should send; values the file should not hold are ignored. */
export function tapSettings(entry: LightSettings | undefined): { tapLevel?: number; fadeS?: number } {
  return {
    ...(whole(entry?.tapLevel, 1, 100) && { tapLevel: entry?.tapLevel }),
    ...((FADES as readonly unknown[]).includes(entry?.fadeS) && { fadeS: entry?.fadeS }),
  };
}

interface Named { entityId: string; name: string; haName?: string; icon?: string; members?: Named[] }

/** Copies of the lights with saved names and icons, in the saved order (unlisted ones follow as they were). */
export function applyLightSettings<T extends { lights?: Named[] }>(entities: T, doc: LightsDoc | null): T {
  if (!doc || !entities.lights) return entities;
  const dress = (l: Named): Named => {
    const s = doc.lights[l.entityId];
    const name = cleanName(s?.name, MAX_LIGHT_NAME);
    return {
      ...l,
      ...(name && { name, haName: l.name }),
      ...(s?.icon && ICONS.includes(s.icon) && { icon: s.icon }),
      ...(l.members && { members: l.members.map(dress) }),
    };
  };
  const rank = (l: Named) => (doc.order.includes(l.entityId) ? doc.order.indexOf(l.entityId) : doc.order.length);
  return { ...entities, lights: entities.lights.map(dress).sort((a, b) => rank(a) - rank(b)) };
}
