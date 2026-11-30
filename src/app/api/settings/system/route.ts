import { randomBytes } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { NextRequest, NextResponse } from "next/server";
import { contentLengthError } from "@/lib/upload-limit";
import bcrypt from "bcryptjs";
import { candidatePasswordHashes } from "@/lib/auth-server";
import { SESSION_COOKIE, sessionIsFresh } from "@/lib/auth";
import { REAUTH_REFUSAL, checkCurrentPassword, currentPasswordLimiter, stepUpNeeded } from "@/lib/step-up";
import { mergeOrchestraSettings } from "@/lib/orchestra-settings";
import { loadConfigForSave, saveConfig, sessionEpoch, saveErrorText, secretForSettingUrl, syncHermesMcpToken, systemSetting, type AppConfig } from "@/lib/config";
import { httpUrlError, mcpTokenError } from "@/lib/settings-checks";
import { secretForUrl } from "@/lib/settings/dash-put";
import { hermesCredentials } from "@/lib/hermes-ctl";
import { orchestraCredentials, orchestraTokenSet, orchestraWriteTokenSet } from "@/lib/orchestra";
import { mergeOutsideHost } from "@/lib/outside-check";

export const dynamic = "force-dynamic";

// Auth: gated by src/middleware.ts, same as every other /api/* route.

/**
 * Read-modify-write route for config.json's `system` block (GOAL A) — the
 * settings page's System, Voice and SSO cards all write here. Mirrors
 * src/app/api/settings/integrations/route.ts's shape: spreads the rest of
 * `current` through unchanged, only ever touches these named fields, and
 * follows the same secret idiom (an absent or empty secret field means "keep
 * the current value"; an explicit `clearX: true` flag is the only way to
 * actually remove one — see mergedSecret() there for the original pattern).
 * Non-secret fields (the URLs, model names, IDs) are always taken from the
 * body when the key is present, INCLUDING an explicit empty string — that's
 * this route's own "clear" gesture for a plain text field, and it works
 * because systemSetting() in src/lib/config.ts treats a stored empty string
 * exactly like an absent one and falls back to the env var.
 *
 * adminPasswordHash is NOT editable here — see POST /api/settings/password,
 * which is the only writer of that one field (current-password verification
 * makes it a fundamentally different, one-purpose flow).
 */

interface Body {
  mcpToken?: unknown;
  generateMcpToken?: unknown;
  clearMcpToken?: unknown;

  kioskPin?: unknown;
  clearKioskPin?: unknown;

  hermesApiUrl?: unknown;
  hermesApiToken?: unknown;
  clearHermesApiToken?: unknown;

  outsideCheckHost?: unknown;

  orchestraUrl?: unknown;
  orchestraToken?: unknown;
  clearOrchestraToken?: unknown;
  orchestraWriteToken?: unknown;
  clearOrchestraWriteToken?: unknown;

  voiceServerUrl?: unknown;
  voiceTtsUrl?: unknown;
  voiceSttModel?: unknown;
  voiceTtsModel?: unknown;
  voiceTtsVoice?: unknown;

  oidcIssuer?: unknown;
  oidcClientId?: unknown;
  oidcClientSecret?: unknown;
  clearOidcClientSecret?: unknown;

  currentPassword?: unknown;
}

function str(v: unknown): string | undefined {
  return typeof v === "string" ? v.trim() : undefined;
}

/** `newValue` wins only if non-empty; otherwise the existing stored value
 *  survives — same idiom as integrations route's mergedSecret(). */
function mergedSecret(newValue: string | undefined, existing: string | undefined): string | undefined {
  return newValue ? newValue : existing;
}

const KIOSK_PIN_RE = /^\d{4,8}$/;

const MAX_BODY_BYTES = 64 * 1024;

export async function POST(req: NextRequest) {
  const tooBig = contentLengthError(req.headers.get("content-length"), MAX_BODY_BYTES, "The request");
  if (tooBig) return NextResponse.json({ error: tooBig.detail }, { status: tooBig.status });
  let body: Body;
  try {
    const parsed = await req.json();
    body = parsed;
  } catch {
    return NextResponse.json({ error: "invalid JSON body" }, { status: 400 });
  }
  // A patch route has no required field, so a null, array or string body gets its own 400.
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "body must be a JSON object" }, { status: 400 });
  }

  let current: AppConfig;
  try {
    current = loadConfigForSave();
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
  const existing = current.system ?? {}; // compared with a fresh load after the step-up check

  // --- MCP token: manual set, explicit clear, or server-generated ---------
  const generated = body.generateMcpToken === true;
  const clearedMcpToken = body.clearMcpToken === true;
  const typedMcpToken = str(body.mcpToken);
  let mcpToken = existing.mcpToken;
  let mcpTokenJustSet = false;
  // Only a typed token that would actually be stored is length-checked.
  const shortToken = !generated && !clearedMcpToken ? mcpTokenError(typedMcpToken) : null;
  if (shortToken) return NextResponse.json({ error: shortToken }, { status: 400 });
  if (generated) {
    // 24 random bytes -> 48 hex characters, per the settings page's
    // "Generate" button contract.
    mcpToken = randomBytes(24).toString("hex");
    mcpTokenJustSet = true;
  } else if (clearedMcpToken) {
    mcpToken = undefined;
  } else if (typedMcpToken) {
    mcpToken = typedMcpToken;
    mcpTokenJustSet = true;
  }

  // --- kiosk PIN ------------------------------------------------------------
  const clearedKioskPin = body.clearKioskPin === true;
  const typedKioskPin = str(body.kioskPin);
  if (typedKioskPin && !KIOSK_PIN_RE.test(typedKioskPin)) {
    return NextResponse.json({ error: "Kiosk PIN must be 4-8 digits" }, { status: 400 });
  }
  const kioskPin = clearedKioskPin ? undefined : mergedSecret(typedKioskPin, existing.kioskPin);

  // --- URL fields: http(s) only, blank allowed ---------------------------------
  const badUrl =
    httpUrlError("hermesApiUrl", str(body.hermesApiUrl)) ??
    httpUrlError("voiceServerUrl", str(body.voiceServerUrl)) ??
    httpUrlError("voiceTtsUrl", str(body.voiceTtsUrl)) ??
    httpUrlError("oidcIssuer", str(body.oidcIssuer));
  if (badUrl) return NextResponse.json({ error: badUrl }, { status: 400 });

  // --- Hermes API -------------------------------------------------------------
  const hermesApiUrl = "hermesApiUrl" in body ? (str(body.hermesApiUrl) ?? existing.hermesApiUrl) : existing.hermesApiUrl;
  const hermesApiToken = body.clearHermesApiToken === true
    ? undefined
    : mergedSecret(str(body.hermesApiToken), secretForUrl(existing.hermesApiToken, existing.hermesApiUrl, hermesApiUrl));

  // --- Orchestra ----------------------------------------------------------
  const orchestra = mergeOrchestraSettings(body, existing);
  if ("error" in orchestra) return NextResponse.json({ error: orchestra.error }, { status: 400 });

  // --- Outside check: a hostname only, blank = off --------------------------
  const outside = mergeOutsideHost(body, existing.outsideCheckHost);
  if ("error" in outside) return NextResponse.json({ error: outside.error }, { status: 400 });

  // --- Voice --------------------------------------------------------------
  const voiceServerUrl = "voiceServerUrl" in body ? (str(body.voiceServerUrl) ?? existing.voiceServerUrl) : existing.voiceServerUrl;
  const voiceTtsUrl = "voiceTtsUrl" in body ? (str(body.voiceTtsUrl) ?? existing.voiceTtsUrl) : existing.voiceTtsUrl;
  const voiceSttModel = "voiceSttModel" in body ? (str(body.voiceSttModel) ?? existing.voiceSttModel) : existing.voiceSttModel;
  const voiceTtsModel = "voiceTtsModel" in body ? (str(body.voiceTtsModel) ?? existing.voiceTtsModel) : existing.voiceTtsModel;
  const voiceTtsVoice = "voiceTtsVoice" in body ? (str(body.voiceTtsVoice) ?? existing.voiceTtsVoice) : existing.voiceTtsVoice;

  // --- SSO / OIDC -------------------------------------------------------------
  const oidcIssuer = "oidcIssuer" in body ? (str(body.oidcIssuer) ?? existing.oidcIssuer) : existing.oidcIssuer;
  const oidcClientId = "oidcClientId" in body ? (str(body.oidcClientId) ?? existing.oidcClientId) : existing.oidcClientId;
  const oidcClientSecret = body.clearOidcClientSecret === true
    ? undefined
    : mergedSecret(str(body.oidcClientSecret), secretForUrl(existing.oidcClientSecret, existing.oidcIssuer, oidcIssuer));

  // --- Step-up: changing a way back in (SSO, MCP token, kiosk PIN) needs the current password. ---
  // After every 400 above, so a typo never burns an attempt; before any save, Hermes sync or returned token.
  if (
    stepUpNeeded(
      {
        generateMcpToken: generated,
        clearMcpToken: clearedMcpToken,
        typedMcpToken,
        clearKioskPin: clearedKioskPin,
        typedKioskPin,
        clearOidcClientSecret: body.clearOidcClientSecret === true,
        typedOidcClientSecret: str(body.oidcClientSecret),
        oidcIssuer,
        oidcClientId,
      },
      existing,
    )
  ) {
    const password = typeof body.currentPassword === "string" ? body.currentPassword : "";
    const check = await checkCurrentPassword(password, candidatePasswordHashes().map((c) => c.hash), {
      limiter: currentPasswordLimiter,
      compare: bcrypt.compare,
    });
    if (check === "missing") return NextResponse.json({ error: "Enter your current password to change this.", stepUp: "missing" }, { status: 400 });
    if (check === "limited") return NextResponse.json({ error: "Too many attempts. Wait a minute and try again.", stepUp: "limited" }, { status: 429 });
    if (check === "wrong") return NextResponse.json({ error: "Current password is incorrect.", stepUp: "wrong" }, { status: 403 });
    // No password to ask for: a recent sign-in is the step-up (hunt 186 F1).
    if (check === "none" && !(await sessionIsFresh(req.cookies.get(SESSION_COOKIE)?.value, sessionEpoch()))) return NextResponse.json(REAUTH_REFUSAL, { status: 403 });
  }

  // The check above awaits bcrypt; another save may have landed meanwhile. Other sections and unknown keys come
  // from this fresh copy; a changed `system` section is refused, since every value built above came from the first load.
  // No await from here to saveConfig.
  let fresh: AppConfig;
  try {
    fresh = loadConfigForSave();
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
  if (!isDeepStrictEqual(fresh.system ?? {}, existing)) {
    return NextResponse.json({ error: "Settings changed while the password was checked. Nothing was saved; try again." }, { status: 409 });
  }
  const now = new Date().toISOString();
  const next: AppConfig = {
    ...fresh,
    system: {
      ...existing, // a field this build doesn't know survives; the keys below override it, so a cleared (undefined) secret stays cleared
      mcpToken,
      kioskPin,
      hermesApiUrl,
      hermesApiToken,
      orchestraUrl: orchestra.orchestraUrl,
      orchestraToken: orchestra.orchestraToken,
      orchestraWriteToken: orchestra.orchestraWriteToken,
      outsideCheckHost: outside.outsideCheckHost,
      voiceServerUrl,
      voiceTtsUrl,
      voiceSttModel,
      voiceTtsModel,
      voiceTtsVoice,
      oidcIssuer,
      oidcClientId,
      oidcClientSecret,
      // adminPasswordHash is never touched by this route — carried through
      // untouched from whatever POST /api/settings/password last wrote.
      adminPasswordHash: existing.adminPasswordHash,
      updatedAt: now,
    },
  };

  try {
    saveConfig(next);
  } catch (e) {
    console.error("settings/system save", e);
    return NextResponse.json(
      { error: saveErrorText(e) },
      { status: 500 },
    );
  }

  // CRITICAL SYNC RULE (GOAL B): a freshly set or regenerated MCP token
  // must land in hermes-settings.json's nightwatchMcpToken in the SAME
  // save, or hermes silently keeps calling back with a stale token.
  // Deliberately NOT mirrored on clear/keep-unchanged — only an actual new
  // value needs propagating. The token is already live once saveConfig
  // succeeded, so a sync failure is reported in the response, not as a 500.
  let hermesSyncFailed = false;
  if (mcpTokenJustSet && mcpToken) {
    try {
      syncHermesMcpToken(mcpToken);
    } catch (e) {
      console.error("settings/system hermes token sync", e);
      hermesSyncFailed = true;
    }
  }

  return NextResponse.json({
    ok: true,
    updatedAt: now,
    // The one deliberate exception to "secrets never echoed": a
    // server-generated token has never been seen by the operator, so it is
    // returned once, here, so the settings page can show it for the
    // `claude mcp add` copy hint. A manually-typed token is never echoed —
    // the client already has it.
    generatedMcpToken: generated ? mcpToken : undefined,
    hermesSyncFailed: hermesSyncFailed || undefined,
    system: {
      mcpTokenConfigured: Boolean(systemSetting("mcpToken", "MCP_TOKEN")),
      kioskPinConfigured: Boolean(systemSetting("kioskPin", "KIOSK_PIN")),
      // Same readers as GET /api/settings, so the reply matches a reload.
      hermesApiConfigured: Boolean(hermesCredentials()),
      orchestraConfigured: orchestraCredentials() !== null,
      orchestraTokenSet: orchestraTokenSet(),
      orchestraWriteTokenSet: orchestraWriteTokenSet(),
      outsideCheckConfigured: Boolean(systemSetting("outsideCheckHost", "OUTSIDE_CHECK_HOST")?.trim()),
      oidcClientSecretConfigured: Boolean(secretForSettingUrl("oidcIssuer", "OIDC_ISSUER", "oidcClientSecret", "OIDC_CLIENT_SECRET")),
    },
  });
}
