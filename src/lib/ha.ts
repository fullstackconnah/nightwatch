import { loadConfig, unconfiguredDetail } from "@/lib/config";
import { brightnessPercent } from "@/lib/ha-brightness";
import { isUnavailable, lockState, nudgedRange, nudgedTemp } from "@/lib/ha-facts";
import { createHiddenIdsCache, fetchRegistryHiddenIds } from "@/lib/ha-settings-entities";
import { IntegrationClient, type Probe } from "@/lib/integration-client";
import type {
  HaActionRequest,
  HaActionResult,
  HaClimate,
  HaEntities,
  HaLight,
  HaLock,
  HaMediaPlayer,
  HaScene,
  HaSensor,
  HaSensorKind,
  HaStatesResponse,
  HaSwitch,
} from "@/lib/types/ha";

/**
 * Server-only Home Assistant client. Credentials come from the top-level
 * `homeassistant` config block (see src/lib/config.ts) — same
 * not-a-widgets[]-entry reasoning as jellyfin.ts and the same shape of
 * distinguishable failure ("not configured" / "unreachable" / "unauthorized")
 * that widget already established.
 *
 * `GET /api/states` returns EVERY entity HA knows about — helpers, automations,
 * zones, `person.*`, integration diagnostics, all of it. This module strips
 * that down to the five domains the /smarthome panel renders and maps each one
 * into its own small typed shape; nothing outside those domains, and no raw HA
 * attribute blob, ever leaves getHaStates().
 */

const TIMEOUT_MS = 4000;

export interface HaCredentials {
  url: string;
  token: string;
}

/** Exported for src/lib/ha-doorbell.ts, which talks to HA endpoints this
 *  module has no business knowing about (`/api/camera_proxy*`) but must read
 *  the same single credential source — two copies of this drift the moment
 *  the config block gains a field. */
export function haCredentials(): HaCredentials | null {
  const cfg = loadConfig();
  const url = cfg.homeassistant?.url?.trim();
  const token = cfg.homeassistant?.token?.trim();
  if (!url || !token) return null;
  return { url: url.replace(/\/+$/, ""), token };
}

export const UNCONFIGURED_DETAIL =
  'No Home Assistant connection configured. In HA: Profile (bottom-left) → Security → ' +
  'Long-Lived Access Tokens → Create Token. Then add a "homeassistant" block to ' +
  "data/config.json on the server: " +
  '{ "homeassistant": { "url": "http://<ha-host>:8123", "token": "<the token>" } }';

/**
 * The HTTP half of this module. Everything below it (entity shaping, action
 * validation, temperature nudging) is HA domain logic; everything the base
 * class owns — timeout, credential lookup, status classification, detail
 * prose — used to be written out three separate times in this file with
 * byte-identical strings.
 *
 * Exported for ha-doorbell.ts, which hits HA endpoints this module has no
 * business knowing about (`/api/camera_proxy*`) but must share one credential
 * source and one classification of what "unauthorized" means.
 */
export class HaClient extends IntegrationClient<HaCredentials> {
  protected readonly displayName = "Home Assistant";
  protected readonly timeoutMs = TIMEOUT_MS;
  protected readonly unconfiguredDetail = UNCONFIGURED_DETAIL;

  protected credentials(): HaCredentials | null {
    return haCredentials();
  }
  protected baseUrl(creds: HaCredentials): string {
    return creds.url;
  }
  protected authHeaders(creds: HaCredentials): Record<string, string> {
    return { Authorization: `Bearer ${creds.token}` };
  }

  /** HA's is worth overriding: naming the exact settings path is the most
   *  useful thing to say when a long-lived token has aged out. */
  protected unauthorizedDetail(httpStatus: number): string {
    return (
      `Home Assistant rejected the access token (HTTP ${httpStatus}). ` +
      "Mint a fresh long-lived token in HA → Profile → Security and update data/config.json."
    );
  }

  getJson<T>(path: string): Promise<Probe<T>> {
    return this.request<T>(path);
  }

  postJson<T>(path: string, body: unknown): Promise<Probe<T>> {
    return this.request<T>(path, { body, includeErrorBody: true });
  }
}

export const ha = new HaClient();

/**
 * Translates a base-class failure into HA's richer action vocabulary, which
 * adds "invalid" (the entity does not exist / the verb does not apply) and
 * "error" (HA understood and refused). The base deliberately does not know
 * about those: it classifies transport and auth, and hands back `httpStatus`
 * so this function can do the domain part.
 */
function toActionFailure(fail: Exclude<Probe<unknown>, { status: "ok" }>, entityId: string): HaActionResult {
  if (fail.httpStatus === 404) {
    return { ok: false, status: "invalid", detail: `Entity ${entityId} does not exist in Home Assistant.` };
  }
  if (fail.status === "unreachable" && fail.httpStatus !== undefined) {
    // HA answered, it just refused — that is "error", not "unreachable".
    return { ok: false, status: "error", detail: fail.detail };
  }
  return { ok: false, status: fail.status, detail: fail.detail };
}

// --- raw HA /api/states shape (only the fields this module reads) -----------

interface HaRawEntity {
  entity_id: string;
  state: string;
  attributes: Record<string, unknown>;
}

// --- mapping helpers ----------------------------------------------------------

/** Returns null (never NaN) for anything that isn't a finite number — same
 *  contract as jellyfin.ts's numberOrNull, reused here for both numeric
 *  attributes and numeric-looking state strings (sensor states arrive as text). */
function numberOrNull(value: unknown): number | null {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** True when both arrays have equal length and equal elements pairwise
 *  (callers pass lower-cased word arrays, so this is effectively the
 *  case-insensitive comparison). */
function wordsEqual(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((w, i) => w === b[i]);
}

/**
 * HA auto-generates `friendly_name` as "{area} {device}", and when a device's
 * own name already matches the area it lives in (e.g. an area named "Kitchen"
 * holding a climate device also named "Kitchen"), that concatenation doubles
 * the words: "Kitchen Kitchen", "Living Room Living Room", "Office AC Office
 * AC". This collapses that specific pattern before it ever reaches a
 * consumer, rather than leaving every card in the UI to render a doubled
 * label.
 *
 * Two shapes are collapsed:
 *  1. The whole name is two equal halves ("Kitchen Kitchen" -> "Kitchen"),
 *     including a repeated multi-word area like "Living Room Living Room".
 *  2. A repeated leading run followed by a distinct suffix ("Kitchen Kitchen
 *     Light" -> "Kitchen Light") — same doubling bug, with HA (or a device
 *     type) appending more text after the duplicated area+device pair.
 *
 * Comparison is case-insensitive; the returned string always keeps the
 * original casing of whichever words survive.
 *
 * Deliberately NOT collapsed: an odd-length name that is nothing but one
 * word repeated (e.g. "Bar Bar Bar") is ambiguous — HA's doubling bug always
 * produces exactly one duplicate, so a triple repeat isn't explained by it,
 * and guessing which copy to drop risks eating a real name. Left alone.
 *
 * Known limitation, accepted for a private homelab tool: a genuinely
 * doubled *real* name ("New York New York") collapses the same way a bug
 * artifact would. There's no way to tell them apart from the string alone.
 */
function collapseRepeatedName(rawName: string): string {
  // HA names can carry stray double spaces; collapse those defensively
  // without touching the actual words.
  const normalized = rawName.replace(/\s+/g, " ").trim();
  if (!normalized) return normalized;

  const words = normalized.split(" ");
  const n = words.length;
  if (n < 2) return normalized;

  const lower = words.map((w) => w.toLowerCase());

  // Shape 1: even word count, first half === second half.
  if (n % 2 === 0) {
    const half = n / 2;
    if (wordsEqual(lower.slice(0, half), lower.slice(half))) {
      return words.slice(0, half).join(" ");
    }
  }

  // A name that is only one word repeated end to end an odd number of
  // times (e.g. "Bar Bar Bar") is ambiguous — bail out rather than guess.
  if (n % 2 === 1 && lower.every((w) => w === lower[0])) {
    return normalized;
  }

  // Shape 2: repeated leading run + distinct suffix. Try the longest
  // possible run first so "Kitchen Kitchen Extra Words" still collapses to
  // the minimal duplicate.
  for (let k = Math.floor(n / 2); k >= 1; k--) {
    if (wordsEqual(lower.slice(0, k), lower.slice(k, 2 * k))) {
      return [...words.slice(0, k), ...words.slice(2 * k)].join(" ");
    }
  }

  return normalized;
}

function friendlyName(e: HaRawEntity): string {
  const name = e.attributes.friendly_name;
  if (typeof name !== "string" || !name) return e.entity_id;
  return collapseRepeatedName(name);
}

function stringAttr(attrs: Record<string, unknown>, key: string): string | null {
  const v = attrs[key];
  return typeof v === "string" && v ? v : null;
}

function mapLight(e: HaRawEntity): HaLight {
  const on = e.state === "on";
  const brightnessRaw = numberOrNull(e.attributes.brightness);
  const light: HaLight = {
    entityId: e.entity_id,
    name: friendlyName(e),
    on,
    // 0-255 -> 0-100. Only meaningful while on and dimmable; off or non-dimmable
    // fixtures render "—" rather than a fabricated 0%.
    brightnessPct: brightnessPercent(on, brightnessRaw),
    available: !isUnavailable(e.state),
  };

  const modes = stringArrayAttr(e.attributes, "supported_color_modes");
  if ((numberOrNull(e.attributes.supported_features) ?? 0) & 32) light.transition = true;
  if (!modes.some((m) => m !== "onoff")) return light;
  light.dimmable = true;
  const colourMode = stringAttr(e.attributes, "color_mode");
  if (colourMode) light.colourMode = colourMode;
  const min = numberOrNull(e.attributes.min_color_temp_kelvin);
  const max = numberOrNull(e.attributes.max_color_temp_kelvin);
  if (modes.includes("color_temp") && min != null && max != null) {
    light.kelvin = { min, max, now: numberOrNull(e.attributes.color_temp_kelvin) };
  }
  if (modes.some((m) => ["hs", "rgb", "rgbw", "rgbww", "xy"].includes(m))) {
    const hs: unknown[] = Array.isArray(e.attributes.hs_color) ? e.attributes.hs_color : [];
    light.colour = { h: numberOrNull(hs[0]), s: numberOrNull(hs[1]) };
  }
  return light;
}

/** What a group says about one of its members. */
export function memberOf({ entityId, name, available, kelvin, colour, colourMode }: HaLight) {
  return { entityId, name, available, ...(kelvin && { kelvin }), ...(colour && { colour }), ...(colourMode && { colourMode }) };
}

/** Second pass: a light group names its members in `entity_id`, and mapLight only sees one entity. */
function addMembers(lights: HaLight[], raw: HaRawEntity[]): void {
  const byId = new Map(lights.map((l) => [l.entityId, l]));
  for (const e of raw) {
    const group = byId.get(e?.entity_id);
    if (!group) continue;
    const members = stringArrayAttr(e.attributes, "entity_id").flatMap((id) => {
      const m = id === group.entityId ? undefined : byId.get(id);
      return m ? [memberOf(m)] : [];
    });
    if (members.length) group.members = members;
  }
}

function mapSwitch(e: HaRawEntity): HaSwitch {
  return {
    entityId: e.entity_id,
    name: friendlyName(e),
    on: e.state === "on",
    available: !isUnavailable(e.state),
  };
}

/** Filters an attribute HA documents as a string array down to actual
 *  strings, same defensive shape as hvac_modes below — an integration that
 *  reports a malformed list degrades to "no modes offered" rather than a
 *  crash or a mixed-type array reaching the client. */
function stringArrayAttr(attrs: Record<string, unknown>, key: string): string[] {
  const raw = attrs[key];
  return Array.isArray(raw) ? raw.filter((m): m is string => typeof m === "string") : [];
}

function mapClimate(e: HaRawEntity): HaClimate {
  const attrs = e.attributes;
  const hvacModes = stringArrayAttr(attrs, "hvac_modes");

  // Optional extras: only set the key at all when HA actually reported the
  // attribute, so a unit that doesn't support (say) swing never carries a
  // fabricated swingMode/swingModes pair — the field is simply absent,
  // matching HaClimate's "optional, never null" contract for this group.
  const fanMode = stringAttr(attrs, "fan_mode");
  const fanModes = stringArrayAttr(attrs, "fan_modes");
  const presetMode = stringAttr(attrs, "preset_mode");
  const presetModes = stringArrayAttr(attrs, "preset_modes");
  const swingMode = stringAttr(attrs, "swing_mode");
  const swingModes = stringArrayAttr(attrs, "swing_modes");
  const minTemp = numberOrNull(attrs.min_temp);
  const maxTemp = numberOrNull(attrs.max_temp);
  const targetTempStep = numberOrNull(attrs.target_temp_step);

  return {
    entityId: e.entity_id,
    name: friendlyName(e),
    // Climate's own `state` IS its hvac mode (off/heat/cool/heat_cool/auto/dry/fan_only) —
    // there is no separate field for it.
    hvacMode: e.state,
    hvacModes,
    currentTemp: numberOrNull(attrs.current_temperature),
    targetTemp: numberOrNull(attrs.temperature),
    targetTempLow: numberOrNull(attrs.target_temp_low),
    targetTempHigh: numberOrNull(attrs.target_temp_high),
    unit: stringAttr(attrs, "unit_of_measurement"),
    available: !isUnavailable(e.state),
    ...(fanMode != null ? { fanMode } : {}),
    ...(fanModes.length > 0 ? { fanModes } : {}),
    ...(presetMode != null ? { presetMode } : {}),
    ...(presetModes.length > 0 ? { presetModes } : {}),
    ...(swingMode != null ? { swingMode } : {}),
    ...(swingModes.length > 0 ? { swingModes } : {}),
    ...(minTemp != null ? { minTemp } : {}),
    ...(maxTemp != null ? { maxTemp } : {}),
    ...(targetTempStep != null ? { targetTempStep } : {}),
  };
}

function mapLock(e: HaRawEntity): HaLock {
  return { entityId: e.entity_id, name: friendlyName(e), ...lockState(e.state) };
}

/** Compact read-only sensor set: only these three device classes are surfaced —
 *  everything else `sensor.*` reports (uptime counters, signal strength, raw
 *  diagnostics) is stripped rather than dumped onto the panel. */
const SENSOR_KIND_BY_DEVICE_CLASS: Record<string, HaSensorKind> = {
  temperature: "temperature",
  humidity: "humidity",
  battery: "battery",
};

function sensorKindOf(e: HaRawEntity): HaSensorKind | null {
  const dc = e.attributes.device_class;
  return typeof dc === "string" ? (SENSOR_KIND_BY_DEVICE_CLASS[dc] ?? null) : null;
}

function mapSensor(e: HaRawEntity, kind: HaSensorKind): HaSensor {
  const available = !isUnavailable(e.state);
  return {
    entityId: e.entity_id,
    name: friendlyName(e),
    kind,
    value: available ? numberOrNull(e.state) : null,
    unit: stringAttr(e.attributes, "unit_of_measurement"),
    available,
  };
}

function mapScene(e: HaRawEntity): HaScene {
  return {
    entityId: e.entity_id,
    name: friendlyName(e),
    // Scene's `state` is the ISO timestamp it last fired, never "unavailable"/
    // "unknown" in the on/off sense used elsewhere — isUnavailable still
    // applies, it just means the entity itself dropped off rather than "off".
    available: !isUnavailable(e.state),
  };
}

/** See HaMediaPlayer's own comment for why `entity_picture` is never read
 *  here, and why mediaDurationS/mediaPositionS are an all-or-nothing pair. */
function mapMediaPlayer(e: HaRawEntity): HaMediaPlayer {
  const attrs = e.attributes;
  const mediaTitle = stringAttr(attrs, "media_title");
  const mediaSeries = stringAttr(attrs, "media_series_title");
  const appName = stringAttr(attrs, "app_name");
  const durationS = numberOrNull(attrs.media_duration);
  const positionS = numberOrNull(attrs.media_position);
  const hasProgress = durationS != null && positionS != null;

  return {
    entityId: e.entity_id,
    name: friendlyName(e),
    state: e.state,
    ...(mediaTitle != null ? { mediaTitle } : {}),
    ...(mediaSeries != null ? { mediaSeries } : {}),
    ...(appName != null ? { appName } : {}),
    ...(hasProgress ? { mediaDurationS: durationS, mediaPositionS: positionS } : {}),
  };
}

function byName<T extends { name: string }>(a: T, b: T): number {
  return a.name.localeCompare(b.name);
}

function buildEntities(raw: HaRawEntity[]): HaEntities {
  const lights: HaLight[] = [];
  const switches: HaSwitch[] = [];
  const climates: HaClimate[] = [];
  const locks: HaLock[] = [];
  const sensors: HaSensor[] = [];
  const scenes: HaScene[] = [];
  const mediaPlayers: HaMediaPlayer[] = [];

  for (const e of raw) {
    if (typeof e?.entity_id !== "string") continue;
    const domain = e.entity_id.slice(0, e.entity_id.indexOf("."));
    switch (domain) {
      case "light":
        lights.push(mapLight(e));
        break;
      case "switch":
        switches.push(mapSwitch(e));
        break;
      case "climate":
        climates.push(mapClimate(e));
        break;
      case "lock":
        locks.push(mapLock(e));
        break;
      case "sensor": {
        const kind = sensorKindOf(e);
        if (kind) sensors.push(mapSensor(e, kind));
        break;
      }
      case "scene":
        scenes.push(mapScene(e));
        break;
      case "media_player":
        mediaPlayers.push(mapMediaPlayer(e));
        break;
      default:
        // Every other domain (automation, person, zone, update, ...) is dropped
        // here — deliberately never proxied to the client, wholesale or otherwise.
        break;
    }
  }

  addMembers(lights, raw);

  return {
    lights: lights.sort(byName),
    switches: switches.sort(byName),
    climates: climates.sort(byName),
    locks: locks.sort(byName),
    sensors: sensors.sort(byName),
    scenes: scenes.sort(byName),
    mediaPlayers: mediaPlayers.sort(byName),
  };
}

// --- GET /api/states ------------------------------------------------------

export async function getHaStates(): Promise<HaStatesResponse> {
  const probe = await ha.getJson<unknown>("/api/states");
  if (probe.status !== "ok") return { status: probe.status, detail: probe.detail };

  // The one check the base class can't make for us: HA's /api/states contract
  // is "an array", and a 200 carrying anything else is a broken upstream, not
  // a transport failure — but it reads the same to a caller, so it keeps the
  // same status it always had.
  if (!Array.isArray(probe.data)) {
    return { status: "unreachable", detail: "Home Assistant /api/states did not return an array." };
  }

  return { status: "ok", entities: buildEntities(probe.data as HaRawEntity[]) };
}

// --- POST /api/services/{domain}/{service} --------------------------------

async function callService(
  domain: string,
  service: string,
  entityId: string,
  data?: Record<string, unknown>,
): Promise<HaActionResult> {
  const probe = await ha.postJson<unknown>(`/api/services/${domain}/${service}`, {
    entity_id: entityId,
    ...data,
  });
  if (probe.status === "ok") return { ok: true };
  return toActionFailure(probe, entityId);
}

/**
 * A temperature "nudge" has no direct HA service — it is read-current,
 * add-delta, write-back. Fetches the single entity's live state immediately
 * before writing so two nudges in quick succession compound off HA's own
 * number, not off a client-cached one that might already be stale.
 */
async function nudgeClimateTemp(entityId: string, delta: number): Promise<HaActionResult> {
  const probe = await ha.getJson<{ attributes?: Record<string, unknown> } | null>(
    `/api/states/${encodeURIComponent(entityId)}`,
  );
  if (probe.status !== "ok") return toActionFailure(probe, entityId);

  const attrs = probe.data?.attributes ?? {};
  const single = numberOrNull(attrs.temperature);
  const low = numberOrNull(attrs.target_temp_low);
  const high = numberOrNull(attrs.target_temp_high);

  const lim = {
    minTemp: numberOrNull(attrs.min_temp),
    maxTemp: numberOrNull(attrs.max_temp),
    targetTempStep: numberOrNull(attrs.target_temp_step),
    unit: typeof attrs.unit_of_measurement === "string" ? attrs.unit_of_measurement : null,
  };
  const atLimit = { ok: false, status: "invalid", detail: `${entityId} is already at its temperature limit.` } as const;

  if (single != null) {
    const next = nudgedTemp(single, delta, lim);
    return next === single ? atLimit : callService("climate", "set_temperature", entityId, { temperature: next });
  }
  if (low != null && high != null) {
    const next = nudgedRange(low, high, delta, lim);
    if (next.low === low && next.high === high) return atLimit;
    return callService("climate", "set_temperature", entityId, { target_temp_low: next.low, target_temp_high: next.high });
  }
  return {
    ok: false,
    status: "invalid",
    detail: `${entityId} has no adjustable target temperature in its current mode.`,
  };
}

/**
 * Absolute set: refuses (never clamps) a value outside the entity's min_temp/max_temp, so a voice
 * request for 35 degrees is not silently written as 30. No limits or a failed state read pass through; HA still validates.
 */
async function setClimateTemp(entityId: string, temperature: number): Promise<HaActionResult> {
  const probe = await ha.getJson<{ attributes?: Record<string, unknown> } | null>(
    `/api/states/${encodeURIComponent(entityId)}`,
  );
  const attrs = probe.status === "ok" ? (probe.data?.attributes ?? {}) : {};
  const min = numberOrNull(attrs.min_temp);
  const max = numberOrNull(attrs.max_temp);
  if (min != null && max != null && (temperature < min || temperature > max)) {
    return { ok: false, status: "invalid", detail: `Set a temperature between ${min}° and ${max}°.` };
  }
  return callService("climate", "set_temperature", entityId, { temperature });
}

/**
 * Fails closed, unlike setClimateTemp: a failed read or an unavailable light writes nothing, and a
 * field the light does not state it can take is refused.
 */
async function setLight({ entityId, on, brightnessPct, kelvin, hs }: HaActionRequest): Promise<HaActionResult> {
  const refuse = (detail: string): HaActionResult => ({ ok: false, status: "invalid", detail });
  const has = (v: unknown) => v !== undefined;
  const within = (v: unknown, min: number, max: number) => typeof v === "number" && v >= min && v <= max;

  if (!entityId.startsWith("light.")) return refuse("set_light is only valid for a light.");
  if (typeof on !== "boolean") return refuse("set_light requires on: true or false.");
  if (!on && (has(brightnessPct) || has(kelvin) || has(hs))) return refuse("Turning a light off takes no level or colour.");
  if (has(brightnessPct) && !(Number.isInteger(brightnessPct) && within(brightnessPct, 1, 100))) {
    return refuse("brightnessPct must be a whole number from 1 to 100.");
  }
  if (has(kelvin) && !Number.isInteger(kelvin)) return refuse("kelvin must be a whole number.");
  if (has(hs) && !(Array.isArray(hs) && hs.length === 2 && within(hs[0], 0, 360) && within(hs[1], 0, 100))) {
    return refuse("hs must be [hue 0-360, strength 0-100].");
  }
  if (has(kelvin) && has(hs)) return refuse("Set kelvin or hs, not both.");

  const read = await readLight(entityId);
  if ("failure" in read) return read.failure;
  const detail = lightRefusal(read.light, { brightnessPct, kelvin, hs });
  if (detail) return refuse(detail);
  return writeLight(entityId, on, on ? { brightness_pct: brightnessPct, color_temp_kelvin: kelvin, hs_color: hs } : undefined);
}

/** One light's live state and capabilities. */
export async function readLight(entityId: string): Promise<{ light: HaLight; state: string; lastChanged?: string; members: string[] } | { failure: HaActionResult }> {
  const probe = await ha.getJson<(HaRawEntity & { last_changed?: string }) | null>(`/api/states/${encodeURIComponent(entityId)}`);
  if (probe.status !== "ok") return { failure: toActionFailure(probe, entityId) };
  const state = typeof probe.data?.state === "string" ? probe.data.state : "unavailable";
  return { light: mapLight({ entity_id: entityId, state, attributes: probe.data?.attributes ?? {} }), state, lastChanged: probe.data?.last_changed, members: stringArrayAttr(probe.data?.attributes ?? {}, "entity_id") };
}

/** Why this light can't take these values now, or null when it can. */
export function lightRefusal(light: HaLight, { brightnessPct, kelvin, hs }: Pick<HaActionRequest, "brightnessPct" | "kelvin" | "hs">): string | null {
  const { entityId } = light;
  if (!light.available) return `${entityId} is not answering, so it can't be set.`;
  if (brightnessPct !== undefined && !light.dimmable) return `${entityId} can't be dimmed.`;
  if (hs !== undefined && !light.colour) return `${entityId} has no colour.`;
  if (kelvin !== undefined) {
    if (!light.kelvin) return `${entityId} has no white temperature.`;
    const { min, max } = light.kelvin;
    if (kelvin < min || kelvin > max) return `Set a temperature between ${min} K and ${max} K.`;
  }
  return null;
}

/** The one light write; callers validate first. */
export function writeLight(entityId: string, on: boolean, data?: Record<string, unknown>): Promise<HaActionResult> {
  return callService("light", on ? "turn_on" : "turn_off", entityId, data);
}

/**
 * Validates the request against its entity's own domain (never trusts the
 * client's claimed action-domain pairing) and dispatches to HA. Every branch
 * that fails returns ok:false with a status drawn from the same vocabulary
 * getHaStates() uses, so the client can render one consistent set of states.
 */
export async function performHaAction(req: HaActionRequest): Promise<HaActionResult> {
  const creds = haCredentials();
  if (!creds) return { ok: false, status: "unconfigured", detail: unconfiguredDetail(UNCONFIGURED_DETAIL) };

  const dot = req.entityId.indexOf(".");
  const domain = dot > 0 ? req.entityId.slice(0, dot) : "";

  switch (req.action) {
    case "set_light":
      return setLight(req);

    case "toggle":
      if (domain !== "light" && domain !== "switch") {
        return { ok: false, status: "invalid", detail: `toggle is not valid for entity domain "${domain || "?"}"` };
      }
      return callService(domain, "toggle", req.entityId);

    case "lock":
    case "unlock":
      if (domain !== "lock") {
        return {
          ok: false,
          status: "invalid",
          detail: `${req.action} is not valid for entity domain "${domain || "?"}"`,
        };
      }
      {
        const probe = await ha.getJson<{ state?: string } | null>(`/api/states/${encodeURIComponent(req.entityId)}`);
        if (probe.status !== "ok") return toActionFailure(probe, req.entityId);
        if (!lockState(probe.data?.state ?? "").available) {
          return { ok: false, status: "invalid", detail: `${req.entityId} is not answering, so it can't be ${req.action}ed.` };
        }
      }
      return callService("lock", req.action, req.entityId);

    case "set_hvac_mode":
      if (domain !== "climate") {
        return {
          ok: false,
          status: "invalid",
          detail: `set_hvac_mode is not valid for entity domain "${domain || "?"}"`,
        };
      }
      if (!req.hvacMode) {
        return { ok: false, status: "invalid", detail: "set_hvac_mode requires hvacMode." };
      }
      return callService("climate", "set_hvac_mode", req.entityId, { hvac_mode: req.hvacMode });

    case "nudge_temp":
      if (domain !== "climate") {
        return { ok: false, status: "invalid", detail: `nudge_temp is not valid for entity domain "${domain || "?"}"` };
      }
      if (typeof req.delta !== "number" || !Number.isFinite(req.delta)) {
        return { ok: false, status: "invalid", detail: "nudge_temp requires a numeric delta." };
      }
      return nudgeClimateTemp(req.entityId, req.delta);

    // Absolute counterpart to nudge_temp — see HaActionRequest.temperature's
    // comment for why both exist. It reads the entity's limits only to refuse
    // an out-of-range value; the caller already knows the value it wants written.
    case "set_temp":
      if (domain !== "climate") {
        return { ok: false, status: "invalid", detail: `set_temp is not valid for entity domain "${domain || "?"}"` };
      }
      if (typeof req.temperature !== "number" || !Number.isFinite(req.temperature)) {
        return { ok: false, status: "invalid", detail: "set_temp requires a numeric temperature." };
      }
      return setClimateTemp(req.entityId, req.temperature);

    case "set_fan_mode":
      if (domain !== "climate") {
        return { ok: false, status: "invalid", detail: `set_fan_mode is not valid for entity domain "${domain || "?"}"` };
      }
      if (!req.fanMode) {
        return { ok: false, status: "invalid", detail: "set_fan_mode requires fanMode." };
      }
      return callService("climate", "set_fan_mode", req.entityId, { fan_mode: req.fanMode });

    case "set_preset_mode":
      if (domain !== "climate") {
        return {
          ok: false,
          status: "invalid",
          detail: `set_preset_mode is not valid for entity domain "${domain || "?"}"`,
        };
      }
      if (!req.presetMode) {
        return { ok: false, status: "invalid", detail: "set_preset_mode requires presetMode." };
      }
      return callService("climate", "set_preset_mode", req.entityId, { preset_mode: req.presetMode });

    case "set_swing_mode":
      if (domain !== "climate") {
        return {
          ok: false,
          status: "invalid",
          detail: `set_swing_mode is not valid for entity domain "${domain || "?"}"`,
        };
      }
      if (!req.swingMode) {
        return { ok: false, status: "invalid", detail: "set_swing_mode requires swingMode." };
      }
      return callService("climate", "set_swing_mode", req.entityId, { swing_mode: req.swingMode });

    case "activate_scene":
      if (domain !== "scene") {
        return {
          ok: false,
          status: "invalid",
          detail: `activate_scene is not valid for entity domain "${domain || "?"}"`,
        };
      }
      return callService("scene", "turn_on", req.entityId);

    default:
      return { ok: false, status: "invalid", detail: "Unknown action." };
  }
}

// --- entity registry (settings entities) -------------------------------------

/** Config/diagnostic entity ids: cached 10 min; a failed read is cached for 60 s (kiosk display shows everything, light and switch actions are refused). */
const cachedHiddenIds = createHiddenIdsCache({
  read: async () => {
    const creds = haCredentials();
    return creds ? fetchRegistryHiddenIds(creds, TIMEOUT_MS) : new Set<string>();
  },
  ttlMs: 10 * 60 * 1000,
  failTtlMs: 60 * 1000,
  onFail: () => console.warn("[ha] entity registry read failed; kiosk shows all entities and refuses light and switch actions for 60s"),
});
export const getHiddenSettingsIds = cachedHiddenIds;
