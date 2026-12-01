// Pure input checks for the settings routes. Each returns an error message or null.
// Relative imports only, so node:test can load this file.

export const MCP_TOKEN_MIN = 24;
export const MAX_PINS = 50;
export const MAX_PIN_PATH = 4096;
export const MAX_CALENDAR_LINK = 2048;
export const MAX_RCON_HOST = 253;

/** Settings fields named in errors by the label the form shows (section added where the bare label is ambiguous). */
const URL_FIELD_LABELS: Record<string, string> = {
  managerUrl: "Manager URL",
  oidcIssuer: "SSO issuer",
  orchestraUrl: "Orchestra service URL",
};

/**
 * Blank is allowed (it means "clear" or "keep"); anything else must be an http(s) URL.
 * Every caller joins a path onto the saved URL (or sends a secret to it), so a login, ?query or #fragment is refused too.
 */
export function httpUrlError(code: string, value: string | undefined): string | null {
  if (!value) return null;
  const field = URL_FIELD_LABELS[code] ?? code;
  if (!URL.canParse(value) || !/^https?:$/.test(new URL(value).protocol)) return `${field} must be an http(s) URL`;
  const u = new URL(value);
  return u.username || u.password || u.search || u.hash
    ? `${field} must be a plain http(s) address, with no login, ?query or #fragment.`
    : null;
}

/** The private calendar link as it is fetched and saved: trimmed, the calendar-app scheme turned into the secure one. */
export function normalizeCalendarLink(raw: string): string {
  return raw.trim().replace(/^webcal:/i, "https:");
}

/**
 * The private calendar link is a secret that carries its token in the query, so unlike httpUrlError a ?query is fine here.
 * Messages are fixed copy and never repeat the link.
 */
export function calendarLinkError(raw: string): string | null {
  const text = raw.trim();
  if (text.length > MAX_CALENDAR_LINK) return "That link is too long for a calendar link.";
  const url = normalizeCalendarLink(text);
  if (!URL.canParse(url)) return NOT_A_LINK;
  const u = new URL(url);
  if (u.protocol === "http:") return "Use the secure version of the link. Your calendar's sharing settings show it.";
  if (u.protocol !== "https:") return NOT_A_LINK;
  return u.username || u.password ? "Paste the link without a username or password in it." : null;
}
const NOT_A_LINK = "That isn't a link. Paste the private link from your calendar's sharing settings.";

/** Only a typed token is checked; blank, Generate and "unchanged" never reach this. */
export function mcpTokenError(typed: string | undefined): string | null {
  return typed && typed.length < MCP_TOKEN_MIN ? `MCP token must be at least ${MCP_TOKEN_MIN} characters` : null;
}

/** `undefined` (key absent or blank in the UI) keeps the stored port. */
export function rconPortError(v: unknown): string | null {
  if (v === undefined) return null;
  return typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 65535 ? null : "rconPort must be an integer 1-65535";
}

export function rconHostError(v: string | undefined): string | null {
  return v && v.length > MAX_RCON_HOST ? `rconHost must be at most ${MAX_RCON_HOST} characters` : null;
}

/** Add or remove one pin. `norm` is the route's path normaliser; a stored pin matches by its normalised form. */
export function applyPin(
  current: string[],
  action: "pin" | "unpin",
  path: string,
  norm: (p: string) => string | null,
): { pins: string[] } | { error: string } {
  const key = (p: string) => norm(p) ?? p;
  if (action === "unpin") return { pins: current.filter((p) => key(p) !== path) };
  if (current.some((p) => key(p) === path)) return { pins: current };
  if (new Set(current.map(key)).size >= MAX_PINS) return { error: `At most ${MAX_PINS} pins` };
  return { pins: [...current, path] };
}
