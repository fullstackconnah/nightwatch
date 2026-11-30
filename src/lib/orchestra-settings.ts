import type { SystemSettings } from "./config.ts";
import { httpUrlError } from "./settings-checks.ts";
import { secretForUrl } from "./settings/dash-put.ts";

type Orchestra = Pick<SystemSettings, "orchestraUrl" | "orchestraToken" | "orchestraWriteToken">;

/** Same idioms as the Hermes pair in POST /api/settings/system: a present url key wins (even ""), an empty token keeps the stored one. */
export function mergeOrchestraSettings(
  body: { orchestraUrl?: unknown; orchestraToken?: unknown; clearOrchestraToken?: unknown; orchestraWriteToken?: unknown; clearOrchestraWriteToken?: unknown },
  existing: Orchestra,
): Orchestra | { error: string } {
  let orchestraUrl = existing.orchestraUrl;
  if ("orchestraUrl" in body && typeof body.orchestraUrl === "string") {
    const url = body.orchestraUrl.trim();
    const bad = httpUrlError("orchestraUrl", url);
    if (bad) return { error: bad };
    orchestraUrl = url;
  }
  const typed = typeof body.orchestraToken === "string" ? body.orchestraToken.trim() : "";
  // An explicit clear wins over a typed token, like clearMcpToken.
  // A stored token follows only the same origin; a new host never receives it.
  const kept = secretForUrl(existing.orchestraToken, existing.orchestraUrl, orchestraUrl);
  // The write token follows the same rules, independently: typed wins, blank keeps, an explicit clear wins, a new origin drops it.
  const typedWrite = typeof body.orchestraWriteToken === "string" ? body.orchestraWriteToken.trim() : "";
  const keptWrite = secretForUrl(existing.orchestraWriteToken, existing.orchestraUrl, orchestraUrl);
  return {
    orchestraUrl,
    orchestraToken: body.clearOrchestraToken === true ? undefined : typed || kept,
    orchestraWriteToken: body.clearOrchestraWriteToken === true ? undefined : typedWrite || keptWrite,
  };
}

/** The `system` fields GET /api/settings may send to the browser: plain-text settings only, never a secret. */
export function publicSystem(system: SystemSettings | undefined): SystemSettings | undefined {
  return system
    ? {
        hermesApiUrl: system.hermesApiUrl,
        orchestraUrl: system.orchestraUrl,
        outsideCheckHost: system.outsideCheckHost,
        voiceServerUrl: system.voiceServerUrl,
        voiceTtsUrl: system.voiceTtsUrl,
        voiceSttModel: system.voiceSttModel,
        voiceTtsModel: system.voiceTtsModel,
        voiceTtsVoice: system.voiceTtsVoice,
        oidcIssuer: system.oidcIssuer,
        oidcClientId: system.oidcClientId,
        updatedAt: system.updatedAt,
      }
    : system;
}
