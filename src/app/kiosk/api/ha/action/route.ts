import { NextRequest, NextResponse } from "next/server";
import { contentLengthError } from "@/lib/upload-limit";
import { getHiddenSettingsIds, performHaAction, lightRefusal, readLight } from "@/lib/ha";
import { kioskActionRefusal } from "@/lib/ha-settings-entities";
import { afterKioskWrite, beforeKioskWrite, kioskToggle, readKioskLights, restoreLevel } from "@/lib/kiosk-lights-store";
import type { HaActionRequest, HaActionResult } from "@/lib/types/ha";

export const dynamic = "force-dynamic";

/**
 * Public write surface for the kiosk smart-home panel — reachable with no
 * session (see middleware.ts PUBLIC_PATHS: "/kiosk" covers "/kiosk/api/*").
 * Because this is unauthenticated on the LAN, it carries its OWN allowlist
 * below rather than trusting performHaAction()'s domain checks alone —
 * defense in depth, so a bug or future loosening in ha.ts can't quietly
 * widen what an anonymous device on the network can do. Light and switch
 * ids the states route hides (config/diagnostic) are refused here too.
 *
 * "lock" / "unlock" are excluded on purpose and permanently: locks are a
 * physical-security boundary (who can get into the house), not a comfort
 * control like a light or thermostat, and they are deliberately not exposed
 * on the kiosk at all — see the top-level task brief. Do not add them here.
 */

const PUBLIC_ACTIONS = [
  "toggle",
  "activate_scene",
  "set_hvac_mode",
  "nudge_temp",
  "set_temp",
  "set_fan_mode",
  "set_preset_mode",
  "set_swing_mode",
  "set_light",
] as const;
type PublicHaAction = (typeof PUBLIC_ACTIONS)[number];

/** Domains the kiosk is allowed to touch at all. Locks are never in this
 *  list — see file header. Anything else HA exposes (automation, person,
 *  camera, ...) was never reachable from here to begin with. */
const ALLOWED_DOMAINS = new Set(["light", "switch", "scene", "climate"]);

const ENTITY_ID_RE = /^[a-z_]+\.[a-zA-Z0-9_]+$/;

/** Nudge is a relative adjustment, not an absolute setpoint — a wall tablet
 *  fat-fingering repeated taps should never be able to walk a thermostat
 *  more than 2 degrees in one request. */
const MAX_NUDGE_DELTA = 2;
const MAX_HVAC_MODE_LEN = 30;

/** Absolute backstop for set_temp, independent of whatever min/max a given
 *  entity advertises (this route never looks those up — it has no read
 *  path to HA, only write). Same defense-in-depth reasoning as
 *  MAX_NUDGE_DELTA: a client bug or a fat-fingered tablet must not be able
 *  to ask HA for a temperature no sane thermostat in this house would ever
 *  want, even if HA itself would reject something further out. */
const MIN_SET_TEMP = 5;
const MAX_SET_TEMP = 35;

/** Fan/preset/swing mode names are per-unit ("Level 1".."Level 7", "Auto",
 *  "eco", "sleep") — this route doesn't know a fixed list to validate
 *  against, so it only bounds the shape (non-empty, capped length) the same
 *  way MAX_HVAC_MODE_LEN does for hvacMode, and leaves HA to reject a value
 *  a given unit doesn't actually support. */
const MAX_MODE_NAME_LEN = 30;

/** Sanity backstop for set_light's kelvin; each light's own limits are checked in ha.ts. */
const MIN_KELVIN = 1000;
const MAX_KELVIN = 20000;

interface KioskHaActionBody {
  action: PublicHaAction;
  entityId: string;
  hvacMode?: string;
  delta?: number;
  temperature?: number;
  fanMode?: string;
  presetMode?: string;
  swingMode?: string;
  on?: boolean;
  brightnessPct?: number;
  kelvin?: number;
  hs?: [number, number];
}

function validationError(detail: string): NextResponse {
  return NextResponse.json({ error: detail }, { status: 400 });
}

const within = (v: unknown, min: number, max: number): v is number => typeof v === "number" && v >= min && v <= max;

type LightFields = Pick<KioskHaActionBody, "on" | "brightnessPct" | "kelvin" | "hs">;

function parseLight(v: Record<string, unknown>, domain: string): LightFields | { error: string } {
  const { on, brightnessPct, kelvin, hs } = v;
  if (domain !== "light") return { error: "set_light is only valid for a light." };
  if (typeof on !== "boolean") return { error: "on must be true or false." };
  if (!on && (brightnessPct !== undefined || kelvin !== undefined || hs !== undefined)) {
    return { error: "Turning a light off takes no level or colour." };
  }
  if (brightnessPct !== undefined && !(within(brightnessPct, 1, 100) && Number.isInteger(brightnessPct))) {
    return { error: "brightnessPct must be a whole number from 1 to 100." };
  }
  if (kelvin !== undefined && !(within(kelvin, MIN_KELVIN, MAX_KELVIN) && Number.isInteger(kelvin))) {
    return { error: `kelvin must be a whole number from ${MIN_KELVIN} to ${MAX_KELVIN}.` };
  }
  if (hs !== undefined && !(Array.isArray(hs) && hs.length === 2 && within(hs[0], 0, 360) && within(hs[1], 0, 100))) {
    return { error: "hs must be [hue 0-360, strength 0-100]." };
  }
  if (kelvin !== undefined && hs !== undefined) return { error: "Set kelvin or hs, not both." };
  return { on, brightnessPct, kelvin, hs: hs as [number, number] | undefined };
}

function parseBody(value: unknown): KioskHaActionBody | { error: string } {
  if (!value || typeof value !== "object") return { error: "Request body must be a JSON object." };
  const v = value as Record<string, unknown>;

  if (!(PUBLIC_ACTIONS as readonly string[]).includes(v.action as string)) {
    return { error: `action must be one of: ${PUBLIC_ACTIONS.join(", ")}.` };
  }
  const action = v.action as PublicHaAction;

  if (typeof v.entityId !== "string" || !ENTITY_ID_RE.test(v.entityId)) {
    return { error: "entityId must look like <domain>.<object_id>." };
  }
  const entityId = v.entityId;
  const domain = entityId.slice(0, entityId.indexOf("."));
  if (!ALLOWED_DOMAINS.has(domain)) {
    return { error: `entityId domain "${domain}" is not exposed on the kiosk.` };
  }

  let hvacMode: string | undefined;
  if (action === "set_hvac_mode") {
    if (typeof v.hvacMode !== "string" || !v.hvacMode || v.hvacMode.length > MAX_HVAC_MODE_LEN) {
      return { error: `hvacMode must be a non-empty string of at most ${MAX_HVAC_MODE_LEN} characters.` };
    }
    hvacMode = v.hvacMode;
  }

  let delta: number | undefined;
  if (action === "nudge_temp") {
    if (typeof v.delta !== "number" || !Number.isFinite(v.delta)) {
      return { error: "delta must be a finite number." };
    }
    if (Math.abs(v.delta) > MAX_NUDGE_DELTA) {
      return { error: `delta must not exceed ${MAX_NUDGE_DELTA} degrees per request.` };
    }
    delta = v.delta;
  }

  let temperature: number | undefined;
  if (action === "set_temp") {
    if (typeof v.temperature !== "number" || !Number.isFinite(v.temperature)) {
      return { error: "temperature must be a finite number." };
    }
    if (v.temperature < MIN_SET_TEMP || v.temperature > MAX_SET_TEMP) {
      return { error: `temperature must be between ${MIN_SET_TEMP} and ${MAX_SET_TEMP} degrees.` };
    }
    temperature = v.temperature;
  }

  let fanMode: string | undefined;
  if (action === "set_fan_mode") {
    if (typeof v.fanMode !== "string" || !v.fanMode || v.fanMode.length > MAX_MODE_NAME_LEN) {
      return { error: `fanMode must be a non-empty string of at most ${MAX_MODE_NAME_LEN} characters.` };
    }
    fanMode = v.fanMode;
  }

  let presetMode: string | undefined;
  if (action === "set_preset_mode") {
    if (typeof v.presetMode !== "string" || !v.presetMode || v.presetMode.length > MAX_MODE_NAME_LEN) {
      return { error: `presetMode must be a non-empty string of at most ${MAX_MODE_NAME_LEN} characters.` };
    }
    presetMode = v.presetMode;
  }

  let swingMode: string | undefined;
  if (action === "set_swing_mode") {
    if (typeof v.swingMode !== "string" || !v.swingMode || v.swingMode.length > MAX_MODE_NAME_LEN) {
      return { error: `swingMode must be a non-empty string of at most ${MAX_MODE_NAME_LEN} characters.` };
    }
    swingMode = v.swingMode;
  }

  // The board's tap on a light names the state it wants; without it this is a plain toggle.
  if (action === "toggle" && v.on !== undefined && (domain !== "light" || typeof v.on !== "boolean")) {
    return { error: "on must be true or false, for a light." };
  }

  let light: LightFields = action === "toggle" ? { on: v.on as boolean | undefined } : {};
  if (action === "set_light") {
    const parsed = parseLight(v, domain);
    if ("error" in parsed) return parsed;
    light = parsed;
  }

  return { action, entityId, hvacMode, delta, temperature, fanMode, presetMode, swingMode, ...light };
}

function statusCodeFor(status: HaActionResult["status"]): number {
  switch (status) {
    case "unconfigured":
      return 409; // nothing to talk to yet — a config problem, not a transient one
    case "unreachable":
      return 502;
    case "unauthorized":
      return 401;
    case "invalid":
      return 400;
    case "error":
    default:
      return 500;
  }
}

const MAX_BODY_BYTES = 64 * 1024;

export async function POST(req: NextRequest) {
  const tooBig = contentLengthError(req.headers.get("content-length"), MAX_BODY_BYTES, "The request");
  if (tooBig) return NextResponse.json({ error: tooBig.detail }, { status: tooBig.status });
  const raw = await req.json().catch(() => null);
  const parsed = parseBody(raw);
  if ("error" in parsed) return validationError(parsed.error);

  const actionReq: HaActionRequest = {
    entityId: parsed.entityId,
    action: parsed.action,
    hvacMode: parsed.hvacMode,
    delta: parsed.delta,
    temperature: parsed.temperature,
    fanMode: parsed.fanMode,
    presetMode: parsed.presetMode,
    swingMode: parsed.swingMode,
    on: parsed.on,
    brightnessPct: parsed.brightnessPct,
    kelvin: parsed.kelvin,
    hs: parsed.hs,
  };

  const hidden = await getHiddenSettingsIds().catch((err: unknown) => {
    console.error("kiosk ha action: hidden-id read failed", err);
    return null;
  });
  const refusal = kioskActionRefusal(parsed.entityId, hidden);
  if (refusal === "hidden") return validationError("entityId is not exposed on the kiosk.");
  if (refusal === "unknown") return NextResponse.json({ error: "Home Assistant action failed" }, { status: 503 });

  // A tap on a light follows its saved turn-on level and fade.
  // Kiosk writes win over a running fade.
  const setLight = parsed.action === "set_light";
  const key = parsed.entityId.toLowerCase();
  let members: string[] = [];
  if (setLight) {
    // Checked before the fade is dropped, so a refused request changes nothing.
    const read = await readLight(parsed.entityId);
    if (!("failure" in read)) {
      const detail = lightRefusal(read.light, parsed);
      if (detail) {
        console.error("kiosk ha action refused:", detail);
        return NextResponse.json({ error: "Home Assistant action failed" }, { status: 400 });
      }
      members = read.members;
      if (parsed.on && parsed.brightnessPct === undefined) actionReq.brightnessPct = restoreLevel((await readKioskLights())?.resume[key], read.light);
    }
    await beforeKioskWrite([key], Date.now());
  }
  const result = parsed.action === "toggle" ? await kioskToggle(parsed.entityId, parsed.on) : await performHaAction(actionReq);
  if (setLight && result.ok) await afterKioskWrite(key, parsed.on === true, members);
  if (result.ok) return NextResponse.json({ ok: true });

  // HA's own error text stays in the server log; the anonymous caller gets the generic line.
  console.error("kiosk ha action failed:", result.status, result.detail);
  return NextResponse.json(
    { error: "Home Assistant action failed" },
    { status: statusCodeFor(result.status) },
  );
}
