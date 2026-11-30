import fs from "node:fs";
import path from "node:path";
import type { BinsConfig } from "./bin-night.ts";

/**
 * User-editable dashboard config, persisted as JSON under DATA_DIR (a volume
 * in production). Holds everything that is per-install and often secret
 * (widget API keys), so it is never committed to git.
 */
export interface WidgetFieldSpec {
  label: string;
  /** Dot path into the JSON response, e.g. "queries.total" or "torrents[0].name" */
  path: string;
  format?: "number" | "bytes" | "rate" | "percent" | "text";
}

export interface WidgetInstance {
  id: string;
  /** Container name this widget attaches to. */
  container: string;
  /** Builtin type (sonarr, radarr, qbittorrent, pihole, seerr, prowlarr, bazarr, glances) or "generic". */
  type: string;
  url: string;
  key?: string;
  username?: string;
  password?: string;
  /** Wire-only (never stored): the browser sees these instead of key/password, and sends clear* to remove one. */
  keySet?: boolean;
  passwordSet?: boolean;
  headersSet?: boolean;
  clearKey?: boolean;
  clearPassword?: boolean;
  /** generic only: path appended to url */
  endpoint?: string;
  /** generic only */
  fields?: WidgetFieldSpec[];
  headers?: Record<string, string>;
}

export interface AppConfig {
  /** Ordered overview sections; containers not listed fall back to their compose project. */
  groups: { name: string; containers: string[] }[];
  /** container name -> app URL override (open-app link) */
  urls: Record<string, string>;
  /** container name -> icon URL or selfh.st slug */
  icons: Record<string, string>;
  /** container names hidden from the overview grid */
  hidden: string[];
  widgets: WidgetInstance[];
  /** Jellyfin connection used for transcode telemetry in the GPU resource view.
   *  Deliberately NOT a widgets[] entry: widgets[] feeds the widget fetcher, and an
   *  entry whose type has no builtin falls through to the generic fetcher, which
   *  would GET Jellyfin's web root, fail to parse HTML as JSON, and render an error
   *  tile on the Overview. */
  jellyfin?: {
    url?: string;
    key?: string;
    /** Display username (Jellyfin's own `UserName`, not an email) whose
     *  sessions the kiosk's now-playing pill may surface. The filter runs
     *  SERVER-side, here and nowhere else: the kiosk surface is unauthenticated
     *  on the LAN, so anyone standing at the wall tablet could read the
     *  response, and another household member's viewing activity — what they
     *  watched, when, how far in — must never reach that response in the
     *  first place. Unset means "no Jellyfin source for the pill", not "show
     *  everyone" — see getJellyfinNowPlaying()'s own comment. */
    kioskUser?: string;
  };
  /** Home Assistant connection for the /smarthome entity panel. Token is a
   *  long-lived access token minted in HA (Profile → Security). Same
   *  deliberate not-a-widgets[]-entry reasoning as jellyfin above.
   *  `updatedAt` (ISO) is stamped by POST /api/settings/integrations on every
   *  save, purely so the settings UI can show "last saved <relative>" —
   *  nothing else reads it. */
  homeassistant?: {
    url?: string;
    token?: string;
    updatedAt?: string;
    /** Optional overrides for the kiosk's front-door camera surface. Every
     *  field is optional because src/lib/ha-doorbell.ts auto-detects all of
     *  it from HA's own entity registry (door-ish camera entities, plus the
     *  ding/person/motion entities that share each camera's device slug) —
     *  this block exists for the cases where that heuristic picks wrong: a
     *  camera named nothing like a door, or a doorbell whose trigger lives
     *  on a separate device. `cameras` also doubles as the allowlist the
     *  public proxy route enforces, so naming one here means NO other camera
     *  in the house is reachable from the unauthenticated kiosk surface. */
    doorbell?: {
      /** Camera entity_ids, most important first — the first is the default view. */
      cameras?: string[];
      /** Always open THIS camera, whatever fired — overriding the device
       *  pairing that would otherwise show the ringing device's own view.
       *  Needed because "which camera rang" and "which camera to look at" are
       *  not the same question: measured on this house's Ring doorbell, its
       *  `camera.*` entity serves the last RECORDED EVENT (byte-identical
       *  snapshots over 36s; MJPEG frames all arriving within 0.3s; an IR night
       *  picture at 11am), while the Reolink beside it is genuinely live. A bell
       *  press should still say "Doorbell rang" — the trigger decides the words,
       *  this decides the picture. Ignored unless it names a camera the resolver
       *  already allows, so it can never widen the allowlist or blank the view. */
      viewCamera?: string;
      /** Entity_ids whose firing opens the modal (event.*, binary_sensor.*, or a
       *  timestamp sensor.*). Overrides auto-detection entirely when present. */
      triggers?: string[];
      /** Set false to keep the modal from opening itself; the manual button stays. */
      autoOpen?: boolean;
    };
  };
  /** Nginx Proxy Manager admin API (port 81) for the /proxy route map.
   *  NPM only exposes its API to an authenticated admin, so this is the
   *  admin login; a bearer token is requested server-side per session. */
  npm?: { url?: string; email?: string; password?: string; updatedAt?: string };
  /** Forgejo API for the /git commit stream (token: user settings →
   *  Applications → access token, read scopes only). */
  forgejo?: { url?: string; token?: string; updatedAt?: string };
  /** GitHub PAT (read-only) for the local→cloud mirror sync visualizer. */
  github?: { token?: string; updatedAt?: string };
  /** The kiosk calendar's private feed link. The link itself is the secret, so it never leaves the server (sanitizeConfig drops this block). */
  calendar?: { url: string; updatedAt: string };
  /** Minecraft stack: mc-manager API + RCON + CurseForge search key. */
  minecraft?: {
    managerUrl?: string;
    managerToken?: string;
    curseforgeKey?: string;
    rconHost?: string;
    rconPort?: number;
    rconPassword?: string;
    updatedAt?: string;
  };
  /** Media manager: the PC-side media worker's address and bearer token (server-side only). */
  media?: { workerUrl?: string; workerToken?: string; updatedAt?: string };
  /** Bin night: what the wall kiosk's "goes out tonight" line is built from. Nothing secret; see bin-night.ts. */
  bins?: BinsConfig;
  /** The day the owner last restored a backup by hand, YYYY-MM-DD in the display zone. Written only by the restoreDrill save. */
  restoreTestedOn?: string;
  /** Hermes model routing, set from the settings page's "Hermes · model"
   *  panel. This copy is the settings UI's own read model (so GET
   *  /api/settings has something to show); it is NOT what the hermes daemon
   *  reads. Every save also mirrors the same values into a sibling
   *  data/hermes-model.json (see HermesModelFile / writeHermesModelFile
   *  below), which the daemon hot-reads on its own schedule — no restart
   *  required. Keep the two in sync; POST /api/hermes/model is the only
   *  writer of either. */
  hermes?: {
    tier?: "local" | "openrouter" | "anthropic";
    model?: string;
    openrouterApiKey?: string;
    anthropicApiKey?: string;
  };
  /** Smart-display config for the public /kiosk weather + morning-briefing
   *  cards. Coordinates are server-only config, never echoed to the client —
   *  /kiosk/api/weather returns `place` alone (see weather.ts). Same
   *  not-a-widgets[]-entry reasoning as jellyfin/homeassistant above: this
   *  feeds two dedicated lib modules (weather.ts, briefing.ts), not the
   *  generic widget fetcher. Optional as a whole — installs that haven't set
   *  it get the "unconfigured" status vocabulary from those modules rather
   *  than a crash. */
  display?: {
    lat?: number;
    lon?: number;
    place?: string;
    timezone?: string;
    newsFeeds?: string[];
  };
  /** Absolute host paths (e.g. "/mnt/docker/downloads") pinned from the
   *  Resources page's CONTENTS drill-down for always-visible size tracking on
   *  the DISK tab's PINNED panel — media folders and the like the owner wants
   *  watched without re-drilling into them every time. Persisted here rather
   *  than derived, so a pin survives even if its folder is later denied by du
   *  or moved; the panel degrades that one row honestly instead of dropping
   *  it. Mutated via POST /api/resources/pins, not the settings PUT route. */
  pinnedFolders?: string[];
  /** Kiosk AC auto-off nightly sweep (docs/superpowers/specs/
   *  2026-08-23-ac-auto-off-design.md). skipDate/lastRunDate live here —
   *  server-side, not localStorage — so two kiosk devices can't double-fire
   *  a sweep and a mid-night tab reload can't re-run one. Written ONLY by
   *  the public POST /kiosk/api/climate-auto-off route (strictly validated;
   *  same LAN-exposure class as the kiosk's existing HA action route). */
  climateAutoOff?: {
    enabled?: boolean;
    /** "HH:MM" 24h, local kiosk time. */
    time?: string;
    /** "YYYY-MM-DD" — skip the sweep whose window starts this date. */
    skipDate?: string;
    /** "YYYY-MM-DD" — sweep already fired for this window date. */
    lastRunDate?: string;
    updatedAt?: string;
  };
  /** Config-over-env overrides for nightwatch's own operational settings —
   *  the MCP bearer token, kiosk PIN, Hermes/voice sibling-daemon
   *  credentials, OIDC SSO config and the admin password hash. Every field
   *  is optional: an absent or empty-string field means "use the matching
   *  env var" (see systemSetting() below). Written by POST /api/settings/system
   *  (all fields except adminPasswordHash) and POST /api/settings/password
   *  (adminPasswordHash only). NOT env-only: NODE_EXTRA_CA_CERTS and
   *  SESSION_SECRET stay env-only by design (process-start semantics — a
   *  live config write can't retroactively change the Node TLS trust store
   *  or re-sign already-issued session JWTs), so they have no field here. */
  system?: {
    mcpToken?: string;
    /** Bearer token for GET /api/desk/glance (the desktop widget); 32+ chars, differs from mcpToken. Config-file only, no Settings UI. */
    deskToken?: string;
    /** Opt-in (default off) for GET /api/desk/camera and glance's `camera`; a boolean, read per request, config-file only. */
    deskCamera?: boolean;
    kioskPin?: string;
    hermesApiUrl?: string;
    hermesApiToken?: string;
    orchestraUrl?: string;
    orchestraToken?: string;
    /** Bearer for the orchestra write API (lane Start/Stop/Restart); read only through orchestraWriteCredentials, never returned to the browser. */
    orchestraWriteToken?: string;
    /** Public hostname the outside check opens through Cloudflare; blank = off; hostname only. */
    outsideCheckHost?: string;
    voiceServerUrl?: string;
    voiceTtsUrl?: string;
    voiceSttModel?: string;
    voiceTtsModel?: string;
    voiceTtsVoice?: string;
    oidcIssuer?: string;
    oidcClientId?: string;
    oidcClientSecret?: string;
    /** Accounts allowed to sign in through SSO (sub or verified email, comma or space separated). Never sent to the browser. */
    oidcAllowedUsers?: string;
    /** bcrypt hash, same shape as env ADMIN_PASSWORD_HASH. Only ever written
     *  by POST /api/settings/password after verifying the CURRENT password
     *  against the effective hash — never editable as a raw field. */
    adminPasswordHash?: string;
    /** Bumped only by POST /api/settings/password; sessions minted at an older epoch are refused. Never editable. */
    sessionEpoch?: number;
    updatedAt?: string;
  };
}

export type SystemSettings = NonNullable<AppConfig["system"]>;

const DEFAULT_CONFIG: AppConfig = {
  groups: [],
  urls: {},
  icons: {},
  hidden: [],
  widgets: [],
};

export function dataDir(): string {
  return process.env.DATA_DIR || path.join(process.cwd(), "data");
}

function configPath(): string {
  return path.join(dataDir(), "config.json");
}

function backupPath(): string {
  return configPath() + ".bak";
}

let cache: { mtimeMs: number; config: AppConfig } | null = null;
let loggedFallbackMtime: number | null = null;

/** Log only an error's code or name: V8's JSON.parse message quotes the text around the bad token, which can be a secret. */
function errCode(e: unknown): string {
  const x = e as { code?: string; name?: string } | null;
  return x?.code ?? x?.name ?? "unknown";
}

/** Non-strict fallback to defaults for an existing-but-bad file: say so once per file version. */
function logFallback(cause: unknown): void {
  let mtime: number;
  try {
    mtime = fs.statSync(configPath()).mtimeMs;
  } catch {
    return;
  }
  if (loggedFallbackMtime === mtime) return;
  loggedFallbackMtime = mtime;
  console.error("[config] config.json could not be read; using defaults until it is fixed", cause);
}

/** Why the last readConfig fell back to defaults, or null when it read the file (or there is none to read). */
let lastProblem: "blank" | "unreadable" | null = null;

/** statSync with throwIfNoEntry, never existsSync: Node 22 on Windows leaks native memory per existing path. */
function lastGoodExists(): boolean {
  try {
    return fs.statSync(backupPath(), { throwIfNoEntry: false }) !== undefined;
  } catch {
    return false;
  }
}

function readConfig(strict: boolean): AppConfig {
  lastProblem = null;
  try {
    const stat = fs.statSync(configPath());
    if (cache && cache.mtimeMs === stat.mtimeMs) return cache.config;
    const text = fs.readFileSync(configPath(), "utf8");
    const blank = !text.trim();
    const parsed = blank ? null : JSON.parse(text);
    const emptyObject = !!parsed && typeof parsed === "object" && !Array.isArray(parsed) && Object.keys(parsed).length === 0;
    if (blank || emptyObject) {
      // A blank file is a fresh install (touch data/config.json, hunt 32 F4) unless a last-good copy sits beside it: then it was blanked (hunt 64), so a save must not build on defaults. `{}` is the same (hunt 71).
      if (lastGoodExists()) {
        lastProblem = "blank";
        if (strict) throw new Error(CONFIG_UNREADABLE);
        logFallback("config.json is empty and a last-good copy is at data/config.json.bak");
        return DEFAULT_CONFIG;
      }
      if (blank) return DEFAULT_CONFIG;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      lastProblem = "unreadable";
      if (strict) throw new Error("config.json is not an object");
      logFallback("config.json is not an object");
      return DEFAULT_CONFIG; // never cached, so a later strict read re-reads the file and refuses
    }
    // An explicit null (hand edit) keeps the default instead of overriding it.
    const config: AppConfig = { ...DEFAULT_CONFIG, ...Object.fromEntries(Object.entries(parsed).filter(([, v]) => v !== null)) };
    cache = { mtimeMs: stat.mtimeMs, config };
    return config;
  } catch (e) {
    lastProblem = (e as NodeJS.ErrnoException).code === "ENOENT" ? null : lastProblem ?? "unreadable";
    // A save must never build on defaults it fell back to: only a missing file (first run) is safe.
    if (strict && (e as NodeJS.ErrnoException).code !== "ENOENT") {
      console.error("config read for save failed:", errCode(e));
      throw new Error(CONFIG_UNREADABLE);
    }
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") logFallback(errCode(e));
    return DEFAULT_CONFIG;
  }
}

export type ConfigProblem = "blank" | "unreadable" | "unreadable-no-copy";

/** Why config.json is being ignored right now (the Settings notice), or null. Read-only: never throws, writes nothing. */
export function configProblem(): ConfigProblem | null {
  readConfig(false);
  if (lastProblem === "unreadable") return lastGoodExists() ? "unreadable" : "unreadable-no-copy";
  return lastProblem;
}

/** An integration's "not configured" detail, unless config.json is unreadable: then defaults hide a block the owner may already have. Call it at use, not at load. */
export function unconfiguredDetail(detail: string): string {
  return configProblem() === null ? detail : "The saved settings can't be read, so this is off until they are restored. Open Settings for details.";
}

export const CONFIG_UNREADABLE = "Couldn't read the saved settings, so nothing was saved. Check data/config.json.";

export function loadConfig(): AppConfig {
  return readConfig(false);
}

/** For read-modify-write saves: throws CONFIG_UNREADABLE instead of returning defaults when the file exists but cannot be read or parsed. */
export function loadConfigForSave(): AppConfig {
  return readConfig(true);
}

export const DATA_DIR_UNWRITABLE = "The dashboard can't write its data folder. Give uid 1000 ownership of ./data on the server.";

/** A root-owned ./data (Docker creates it that way) gives EACCES/EPERM: say what to fix, pass anything else through. */
export function mapWriteError(e: unknown): unknown {
  const code = (e as NodeJS.ErrnoException | null)?.code;
  return code === "EACCES" || code === "EPERM" ? new Error(DATA_DIR_UNWRITABLE) : e;
}

/** The 500 body text for a failed save: the data-folder hint when that is the cause, else the generic one. */
export function saveErrorText(e: unknown): string {
  return e instanceof Error && e.message === DATA_DIR_UNWRITABLE ? e.message : "save failed";
}

/** Copy the current config.json to config.json.bak (0600, tmp+rename) before a save replaces it, but only when it is a non-empty JSON object (not blank, `{}` or damaged), so a damaged file never displaces a good copy. A failed copy never blocks the save. */
function keepLastGood(): void {
  try {
    const text = fs.readFileSync(configPath(), "utf8");
    const parsed = text.trim() ? JSON.parse(text) : null;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || Object.keys(parsed).length === 0) return;
    const tmp = backupPath() + ".tmp";
    fs.rmSync(tmp, { force: true }); // the mode applies only when the file is created
    const fd = fs.openSync(tmp, "w", 0o600);
    try {
      fs.writeFileSync(fd, text, "utf8");
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, backupPath());
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT" && !(e instanceof SyntaxError)) console.error("[config] could not keep a last-good copy:", errCode(e));
  }
}

export function saveConfig(config: AppConfig): void {
  try {
    keepLastGood();
    writeJsonAtomic(configPath(), config, 0o600);
  } catch (e) {
    throw mapWriteError(e);
  }
  cache = null;
}

/** Shared atomic tmp+rename writer: write to a sibling `.tmp` file, then
 *  rename over the target. The rename is what makes this safe for a
 *  concurrently-hot-reading process (the daemon's readers below, and this
 *  module's own loadConfig()) — a reader never observes a half-written
 *  file, only the old version or the fully-written new one. */
export function writeJsonAtomic(filePath: string, data: unknown, mode?: number): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = filePath + ".tmp";
  // writeFileSync's mode applies only when it creates the file; drop a leftover .tmp so secrets never land in a looser one
  if (mode !== undefined) fs.rmSync(tmp, { force: true });
  const fd = fs.openSync(tmp, "w", mode);
  try {
    fs.writeFileSync(fd, JSON.stringify(data, null, 2), "utf8");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, filePath);
}

/** Best-effort JSON read, shared by every hermes/*.json reader below — a
 *  missing or unparsable file (never written yet, or a hand-edited slip)
 *  just means "nothing to report", not an error. */
function readJsonBestEffort<T>(filePath: string): T | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as T;
    return null;
  } catch {
    return null;
  }
}

// A dedicated SUBDIRECTORY, not files at the data-dir root: the hermes
// daemon bind-mounts this directory read-only. Mounting a single file
// doesn't work — our atomic tmp+rename replaces the inode, and a Docker
// file bind-mount pins the old inode, so the daemon would never see another
// update (observed live 2026-08-02). Mounting all of data/ would hand
// hermes every secret in config.json; the subdir carries only these two
// contract files (hermes-model.json, hermes-settings.json).
function hermesDir(): string {
  return path.join(dataDir(), "hermes");
}

/**
 * Shape written verbatim to data/hermes/hermes-model.json by POST /api/hermes/model.
 * This is a hot-read contract with the separate hermes daemon process — keep
 * every field name and optionality EXACT, since the daemon parses this file
 * directly rather than going through this module.
 */
export interface HermesModelFile {
  tier: "local" | "openrouter" | "anthropic";
  model: string;
  openrouterApiKey?: string;
  anthropicApiKey?: string;
  updatedAt: string;
}

function hermesModelPath(): string {
  return path.join(hermesDir(), "hermes-model.json");
}

/** Best-effort read for the settings UI's "last saved" display. */
export function readHermesModelFile(): HermesModelFile | null {
  return readJsonBestEffort<HermesModelFile>(hermesModelPath());
}

/** Same atomic tmp+rename pattern as saveConfig, so the daemon's hot-read
 *  never observes a half-written file. */
export function writeHermesModelFile(data: HermesModelFile): void {
  try {
    writeJsonAtomic(hermesModelPath(), data);
  } catch (e) {
    throw mapWriteError(e);
  }
}

/**
 * Shape written verbatim to data/hermes/hermes-settings.json by
 * POST /api/settings/hermes-daemon — the hermes ops daemon's second hot-read
 * file, living in the SAME bind-mounted subdirectory as hermes-model.json
 * (see hermesDir() above for why it must be a directory mount). Keys present
 * override the daemon's own env var; keys absent fall back to the daemon's
 * env, same config-over-env precedence as systemSetting() below — but this
 * file is a contract with a SEPARATE process, so that precedence is the
 * daemon's own responsibility to implement, not this module's. Field names
 * and optionality are EXACT per that contract; do not deviate.
 */
export interface HermesSettingsFile {
  discordWebhookUrl?: string;
  discordBotToken?: string;
  discordChannelId?: string;
  discordAllowedUserIds?: string[];
  dryRun?: boolean;
  digestHour?: number;
  digestMinute?: number;
  pipelineEnabled?: boolean;
  pipelineDailyBudgetUsd?: number;
  pipelineModel?: string;
  pipelineModelHard?: string;
  /** Kept in lockstep with config.json's system.mcpToken by
   *  syncHermesMcpToken() below whenever the settings page sets or
   *  regenerates the MCP token — hermes uses this to call back into
   *  nightwatch's own MCP server, so the two must never desync. */
  nightwatchMcpToken?: string;
  updatedAt: string;
}

function hermesSettingsPath(): string {
  return path.join(hermesDir(), "hermes-settings.json");
}

/** Best-effort read for the settings UI's Hermes · Daemon card. */
export function readHermesSettingsFile(): HermesSettingsFile | null {
  return readJsonBestEffort<HermesSettingsFile>(hermesSettingsPath());
}

export const HERMES_SETTINGS_UNREADABLE = "Could not read the saved Hermes settings, so nothing was saved.";

/** For read-modify-write saves: only a missing file means "start fresh" (null); any other failure throws, so a bad file is never overwritten. */
export function readHermesSettingsFileForSave(): HermesSettingsFile | null {
  try {
    const text = fs.readFileSync(hermesSettingsPath(), "utf8");
    if (!text.trim()) return null; // empty file = start fresh, same as config.json
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("hermes-settings.json is not an object");
    return parsed as HermesSettingsFile;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    console.error("hermes settings read for save failed:", errCode(e));
    throw new Error(HERMES_SETTINGS_UNREADABLE);
  }
}

/** Same atomic tmp+rename pattern as writeHermesModelFile. */
export function writeHermesSettingsFile(data: HermesSettingsFile): void {
  writeJsonAtomic(hermesSettingsPath(), data);
}

/**
 * CRITICAL SYNC RULE: whenever POST /api/settings/system sets or regenerates
 * system.mcpToken, it must call this in the SAME request so hermes-settings.json's
 * nightwatchMcpToken never drifts from the token nightwatch's own MCP server
 * actually expects. Preserves every other key already in hermes-settings.json —
 * a strict read (only a missing file means "start fresh"; an unreadable one
 * throws rather than being overwritten — the caller catches it, since the
 * mcpToken itself is already saved by then). */
export function syncHermesMcpToken(token: string): void {
  const existing = readHermesSettingsFileForSave() ?? { updatedAt: new Date().toISOString() };
  writeHermesSettingsFile({ ...existing, nightwatchMcpToken: token, updatedAt: new Date().toISOString() });
}

/**
 * The one precedence rule for every nightwatch-consumed operational setting:
 * a non-empty config.json value under `system` WINS over the matching env
 * var, which stays as the fallback for installs that haven't moved a
 * setting into the UI yet (or for the two env-only exceptions documented on
 * AppConfig.system above, which never call this at all). Every hot-read
 * consumer (mcp/auth.ts, the kiosk PIN check, hermes-ctl.ts, voice.ts,
 * oidc.ts, auth.ts's password check) routes through this one function
 * rather than reading process.env directly, so the precedence rule lives in
 * exactly one place. Cheap by construction: loadConfig() is already an
 * mtime-cached read, so this costs nothing extra on the hot per-request path.
 */
export function systemSetting(key: keyof SystemSettings, envName: string): string | undefined {
  const fromConfig = loadConfig().system?.[key];
  if (typeof fromConfig === "string" && fromConfig.trim()) return fromConfig.trim();
  const fromEnv = process.env[envName];
  return fromEnv?.trim() ? fromEnv.trim() : undefined;
}

const originOf = (u: string | undefined): string | undefined => {
  try {
    return u ? new URL(u).origin : undefined;
  } catch {
    return undefined;
  }
};

/**
 * systemSetting() for an outbound secret: an ENVIRONMENT secret is only used for the environment URL's origin.
 * When no secret is saved and the URL in use is a saved one on another origin (or the env has no URL), the env
 * secret is dropped, so a signed-in session cannot point it at a new host. An unparsable URL is another origin.
 */
export function secretForSettingUrl(
  urlKey: keyof SystemSettings,
  urlEnv: string,
  secretKey: keyof SystemSettings,
  secretEnv: string,
): string | undefined {
  const secret = systemSetting(secretKey, secretEnv);
  if (!secret || systemSettingSaved(secretKey)) return secret;
  const url = originOf(systemSetting(urlKey, urlEnv));
  return url !== undefined && url === originOf(process.env[urlEnv]) ? secret : undefined;
}

/** The effective kiosk PIN (saved wins over KIOSK_PIN), trimmed; undefined when neither is set. */
export const kioskPin = (): string | undefined => systemSetting("kioskPin", "KIOSK_PIN");

/** Whether a kiosk PIN exists (saved or KIOSK_PIN): with none, an unlock is refused, so an existing elevation must not outlive it. */
export const kioskPinConfigured = (): boolean => Boolean(kioskPin());

/** Whether the value is saved in config.json itself (systemSetting() also says yes for the env var): a Clear only does something when it is. */
export function systemSettingSaved(key: keyof SystemSettings): boolean {
  const v = loadConfig().system?.[key];
  return typeof v === "string" && v.trim() !== "";
}

/** A stored epoch: a non-negative safe integer, else 0 (a malformed counter un-revokes, never locks anyone out). */
export const epochOf = (v: unknown): number => (Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : 0);

/**
 * Sign-out state, kept in its own file: the documented deploy step copies a config.json over the
 * server's, which can lower a counter stored there. Nothing copies auth.json.
 */
export type AuthState = { sessionEpoch?: number; updatedAt?: string; [key: string]: unknown };

export const AUTH_STATE_UNREADABLE = "Couldn't read the saved sign-in state, so nothing was saved. Check data/auth.json.";

function authStatePath(): string {
  return path.join(dataDir(), "auth.json");
}

// Keyed by path as well as mtime: the last good state is only ever served for the file it came from.
let authCache: { file: string; mtimeMs: number; state: AuthState } | null = null;
let authFailedAt: { file: string; mtimeMs: number } | null = null;

/** Missing file: {}. Unreadable or malformed: strict throws, else the last good state (or {}), logged once per mtime. */
function readAuthState(strict: boolean): AuthState {
  const file = authStatePath();
  const lastGood = authCache?.file === file ? authCache.state : {};
  let mtimeMs: number | undefined;
  try {
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    if (!stat) return {};
    mtimeMs = stat.mtimeMs;
    if (authCache?.file === file && authCache.mtimeMs === mtimeMs) return authCache.state;
    if (!strict && authFailedAt?.file === file && authFailedAt.mtimeMs === mtimeMs) return lastGood;
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("auth.json is not an object");
    authCache = { file, mtimeMs, state: parsed };
    return parsed;
  } catch (e) {
    if (strict) {
      console.error("auth state read for save failed:", errCode(e));
      throw new Error(AUTH_STATE_UNREADABLE);
    }
    if (mtimeMs !== undefined) {
      authFailedAt = { file, mtimeMs };
      console.error("[config] auth.json could not be read; using the last good value or the config's until it is fixed:", errCode(e));
    }
    return lastGood;
  }
}

export function loadAuthState(): AuthState {
  return readAuthState(false);
}

/** For the password change: throws AUTH_STATE_UNREADABLE instead of writing over a file it cannot read. */
export function readAuthStateForSave(): AuthState {
  return readAuthState(true);
}

export function saveAuthState(state: AuthState): void {
  const file = authStatePath();
  authCache = null;
  try {
    writeJsonAtomic(file, state, 0o600);
  } catch (e) {
    throw mapWriteError(e);
  }
  // Keep what was just written as the last good state; a failed stat just leaves the cache empty.
  try {
    authCache = { file, mtimeMs: fs.statSync(file).mtimeMs, state };
  } catch {
    /* best effort */
  }
}

/**
 * At start, once: when auth.json is missing or readable without v 2, write it with v 2, the higher epoch
 * and the config's hash (if any); from then on the file owns the hash. A malformed or unreadable file is
 * never overwritten (the strict read throws), and a v 2 file is never touched.
 */
export function seedAuthState(): void {
  try {
    const existing = readAuthStateForSave();
    if (existing.v === 2) return;
    const sys = loadConfigForSave().system; // strict: an unreadable config writes nothing, the next start retries
    const hash = sys?.adminPasswordHash?.trim();
    saveAuthState({
      ...existing,
      v: 2,
      sessionEpoch: Math.max(epochOf(existing.sessionEpoch), epochOf(sys?.sessionEpoch)),
      ...(hash ? { adminPasswordHash: hash } : {}),
      updatedAt: new Date().toISOString(),
    });
  } catch (e) {
    console.error("[config] auth.json was not seeded:", errCode(e));
  }
}

/** Current session epoch: the higher of auth.json's and the config's; both mtime-cached, so cheap per request. */
export function sessionEpoch(): number {
  return Math.max(epochOf(loadAuthState().sessionEpoch), epochOf(loadConfig().system?.sessionEpoch));
}

export type EpochBump = { ok: true; epoch: number; updatedAt: string } | { ok: false; error: string };

/**
 * Ends every session by raising the epoch (the one writer; the password change and "Sign out everywhere" share it).
 * `extra` is merged into both stores (the password change's new hash). auth.json first: it owns the epoch, so a crash
 * between the two writes still revokes (the config is only a mirror for a rollback). A failed mirror still answers ok.
 */
export function bumpSessionEpoch(extra: { adminPasswordHash?: string } = {}): EpochBump {
  const now = new Date().toISOString();
  let current: AppConfig;
  let auth: AuthState;
  try {
    current = loadConfigForSave();
    auth = readAuthStateForSave();
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
  // The higher of both stores, so a stale config copy can never hand out an epoch an old session already holds.
  const nextEpoch = Math.max(epochOf(auth.sessionEpoch), epochOf(current.system?.sessionEpoch)) + 1;
  if (!Number.isSafeInteger(nextEpoch)) return { ok: false, error: "The sign-out counter is out of range, so nothing was saved." };
  try {
    // Like seedAuthState: a not-yet-v2 auth.json would otherwise hide the config's hash once it is v 2.
    const seededHash = auth.v !== 2 ? current.system?.adminPasswordHash?.trim() : undefined;
    const seed = seededHash ? { adminPasswordHash: seededHash } : {};
    saveAuthState({ ...auth, ...seed, v: 2, ...extra, sessionEpoch: nextEpoch, updatedAt: now });
  } catch (e) {
    console.error("session epoch save auth state", e);
    return { ok: false, error: saveErrorText(e) };
  }
  try {
    // Sign out everywhere (no `extra`) is not a settings change, so Settings keeps the old System save time.
    const stamp = "adminPasswordHash" in extra ? { updatedAt: now } : {};
    saveConfig({ ...current, system: { ...current.system, ...extra, sessionEpoch: nextEpoch, ...stamp } });
  } catch (e) {
    console.error("session epoch mirror to config failed", e);
  }
  return { ok: true, epoch: nextEpoch, updatedAt: now };
}

export function publicHost(): string {
  return process.env.PUBLIC_HOST || "homelab.local";
}

export function dockgeUrl(): string {
  return process.env.DOCKGE_URL || `http://${publicHost()}:5001`;
}
