import { BODY_OVER_CAP, readJsonCapped } from "./read-capped.ts";
import { secretForSettingUrl, systemSetting, unconfiguredDetail } from "./config.ts";
import type {
  OrchestraDetailResponse,
  OrchestraSnapshot,
  OrchestraState,
  OrchestratorDetail,
  OrchestratorInFlight,
  OrchestratorRunState,
  OrchestratorSummary,
} from "./types/orchestra.ts";

/**
 * Server-only client for the orchestra service (Claude Code orchestrators on the owner's PC), read-only.
 * Same shape as hermes-ctl.ts: unconfigured / unreachable / unauthorized / ok, every upstream field read
 * defensively. The token is only ever put in the Authorization header; no result carries it.
 *
 * The service answers 400 to any Host header other than `<bind>:<port>`, so the configured URL must be
 * the literal IP:port, not a hostname.
 */

const TIMEOUT_MS = 5000;
const BODY_MAX = 1024 * 1024;
export const ORCHESTRA_NAME = /^[a-z][a-z0-9-]{1,23}$/;

export interface OrchestraCredentials {
  url: string;
  token: string;
}

export function orchestraCredentials(): OrchestraCredentials | null {
  const url = systemSetting("orchestraUrl", "ORCHESTRA_URL");
  const token = secretForSettingUrl("orchestraUrl", "ORCHESTRA_URL", "orchestraToken", "ORCHESTRA_TOKEN");
  if (!url || !token) return null;
  return { url: url.replace(/\/+$/, ""), token };
}

/** Whether a token would actually be sent (an env token only counts for the env URL's origin). */
export const orchestraTokenSet = (): boolean =>
  Boolean(secretForSettingUrl("orchestraUrl", "ORCHESTRA_URL", "orchestraToken", "ORCHESTRA_TOKEN"));

/** The write token (lane Start/Stop/Restart), same origin rule as the read token; only postOrchestraAction sends it. */
export function orchestraWriteCredentials(): OrchestraCredentials | null {
  const url = systemSetting("orchestraUrl", "ORCHESTRA_URL");
  const token = secretForSettingUrl("orchestraUrl", "ORCHESTRA_URL", "orchestraWriteToken", "ORCHESTRA_WRITE_TOKEN");
  if (!url || !token) return null;
  return { url: url.replace(/\/+$/, ""), token };
}

export const orchestraWriteTokenSet = (): boolean => orchestraWriteCredentials() !== null;

const UNCONFIGURED =
  "The orchestra service is not connected. Set ORCHESTRA_URL (the service's literal IP:port) and ORCHESTRA_TOKEN in the server environment.";

type Fetched =
  | { kind: "ok"; status: number; body: unknown }
  | { kind: Exclude<OrchestraState, "ok" | "unconfigured">; detail: string };

async function get(creds: OrchestraCredentials, path: string): Promise<Fetched> {
  try {
    const res = await fetch(`${creds.url}${path}`, {
      headers: { Authorization: `Bearer ${creds.token}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
    if (res.status === 401 || res.status === 403) {
      return { kind: "unauthorized", detail: `The orchestra service rejected the API token (HTTP ${res.status}).` };
    }
    if (res.status === 404) return { kind: "ok", status: 404, body: null };
    if (!res.ok) {
      await res.body?.cancel();
      return { kind: "unreachable", detail: `The orchestra service answered HTTP ${res.status}.` };
    }
    try {
      return { kind: "ok", status: res.status, body: await readJsonCapped(res, BODY_MAX) };
    } catch (e) {
      // A timeout while the body streams is still a timeout; only a parse failure is an unreadable answer.
      if (e instanceof SyntaxError) return { kind: "unreachable", detail: "The orchestra service sent an unreadable answer." };
      if (e instanceof Error && e.message === BODY_OVER_CAP) return { kind: "unreachable", detail: "The orchestra service sent an answer too large to read." };
      throw e;
    }
  } catch (e) {
    if (e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError")) {
      return { kind: "unreachable", detail: `The orchestra service did not answer within ${TIMEOUT_MS / 1000}s.` };
    }
    return { kind: "unreachable", detail: "The orchestra service could not be reached." };
  }
}

// --- defensive mapping ---------------------------------------------------------

interface Raw {
  [key: string]: unknown;
}
const obj = (v: unknown): Raw => (v && typeof v === "object" ? (v as Raw) : {});
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const count = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const RUN_STATES: readonly string[] = ["running", "stopped", "stalled", "unknown"];

function mapWaiting(v: unknown): OrchestratorInFlight["waiting"] {
  const w = obj(v);
  const tool = str(w.tool);
  const m = w.sinceMin;
  return tool && typeof m === "number" && Number.isFinite(m) && m >= 0 ? { tool: tool.slice(0, 64), sinceMin: m } : null;
}

/** One shape for the list and the detail: the agent path (`where`) is never copied. */
function mapInFlight(v: unknown): OrchestratorInFlight[] {
  return (Array.isArray(v) ? v : []).flatMap((e) => {
    const name = str(obj(e).name);
    const q = obj(e).quietMin;
    return name ? [{ name, quietMin: Number.isInteger(q) && (q as number) >= 0 ? (q as number) : null, waiting: mapWaiting(obj(e).waiting) }] : [];
  });
}

function mapSummary(raw: unknown): OrchestratorSummary | null {
  const r = obj(raw);
  const name = str(r.name);
  if (!name || !ORCHESTRA_NAME.test(name)) return null;
  const state = str(r.state);
  return {
    name,
    title: str(r.title),
    state: (state && RUN_STATES.includes(state) ? state : "unknown") as OrchestratorRunState,
    lastActivityAt: str(r.lastActivityAt),
    model: str(r.model),
    home: str(r.home),
    inFlightCount: count(r.inFlightCount),
    stalledCount: count(r.stalledCount),
    watcher: str(r.watcher),
    inFlight: mapInFlight(r.inFlight),
    live: typeof r.live === "boolean" ? r.live : null,
  };
}

function mapDetail(raw: unknown): OrchestratorDetail | null {
  const base = mapSummary(raw);
  if (!base) return null;
  const r = obj(raw);
  return { ...base, addDirs: strings(r.addDirs), plugins: strings(r.plugins), checkpoint: str(r.checkpoint), sessionId: str(r.sessionId) };
}

// --- snapshots -------------------------------------------------------------------

/** Only /api/orchestra/status calls this, behind requireFullSession, so a write token that resolves is all canControl needs. */
export async function getOrchestraSnapshot(creds: OrchestraCredentials | null = orchestraCredentials()): Promise<OrchestraSnapshot> {
  const fetchedAt = new Date().toISOString();
  if (!creds) return { status: "unconfigured", detail: unconfiguredDetail(UNCONFIGURED), fetchedAt, orchestrators: [], canControl: false };
  const r = await get(creds, "/v1/orchestrators");
  if (r.kind !== "ok") return { status: r.kind, detail: r.detail, fetchedAt, orchestrators: [], canControl: false };
  const list = obj(r.body).orchestrators;
  if (!Array.isArray(list)) {
    return { status: "unreachable", detail: "The orchestra service sent an unreadable answer.", fetchedAt, orchestrators: [], canControl: false };
  }
  const orchestrators = list.map(mapSummary).filter((o): o is OrchestratorSummary => o !== null);
  return { status: "ok", detail: "", fetchedAt, orchestrators, canControl: orchestraWriteTokenSet() };
}

/** Invalid name: no upstream call. Unknown name (upstream 404): status "ok" with orchestrator null. */
export async function getOrchestraDetail(
  name: string,
  creds: OrchestraCredentials | null = orchestraCredentials(),
): Promise<OrchestraDetailResponse> {
  const fetchedAt = new Date().toISOString();
  if (!ORCHESTRA_NAME.test(name)) return { status: "ok", detail: "Invalid orchestrator name.", fetchedAt, orchestrator: null };
  if (!creds) return { status: "unconfigured", detail: unconfiguredDetail(UNCONFIGURED), fetchedAt, orchestrator: null };
  const r = await get(creds, `/v1/orchestrators/${name}`);
  if (r.kind !== "ok") return { status: r.kind, detail: r.detail, fetchedAt, orchestrator: null };
  const orchestrator = mapDetail(r.body);
  if (!orchestrator && r.status !== 404) {
    return { status: "unreachable", detail: "The orchestra service sent an unreadable answer.", fetchedAt, orchestrator: null };
  }
  return { status: "ok", detail: "", fetchedAt, orchestrator };
}

// --- lane actions (Start / Stop / Restart) ----------------------------------------

export const ORCHESTRA_ACTIONS = ["start", "stop", "restart"] as const;
export type OrchestraAction = (typeof ORCHESTRA_ACTIONS)[number];

const ACTION_TIMEOUT_MS = 30_000; // above orchestra's worst-case Restart
const ACTION_BODY_MAX = 4096;
const RESULTS: readonly string[] = ["stopped", "starting", "restarting"];
const CONFLICTS: readonly string[] = ["already-running", "not-running", "in-flight", "busy", "ambiguous"];
const FAILS: readonly string[] = ["stop-failed", "start-failed"];

/** What the route answers: our own fixed codes only, never upstream free text, never 401 (client.ts logs the browser out on 401). */
export interface OrchestraActionReply {
  status: number;
  body: Record<string, unknown>;
}
const fail = (status: number, error: string, extra: Record<string, unknown> = {}): OrchestraActionReply => ({ status, body: { error, ...extra } });

/** POST one lane action with the write token. Every outcome is mapped to a fixed reply; the token goes only into the header. */
export async function postOrchestraAction(
  creds: OrchestraCredentials,
  name: string,
  action: OrchestraAction,
  force: boolean,
): Promise<OrchestraActionReply> {
  let res: Response;
  try {
    res = await fetch(`${creds.url}/v1/orchestrators/${name}/${action}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${creds.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ force }),
      signal: AbortSignal.timeout(ACTION_TIMEOUT_MS),
      cache: "no-store",
      redirect: "manual", // a 3xx must not carry the write token elsewhere: it maps to orchestra-failed
    });
  } catch (e) {
    const err = e as { name?: string; cause?: { name?: string } };
    if (err?.name === "TimeoutError" || err?.cause?.name === "TimeoutError") return fail(504, "orchestra-timeout");
    return fail(502, "orchestra-unreachable");
  }
  let body: Raw = {};
  let unreadable = false;
  try {
    body = obj(await readJsonCapped(res, ACTION_BODY_MAX));
  } catch {
    // an unreadable body leaves {}: the status alone decides below
    unreadable = true;
    await res.body?.cancel().catch(() => {});
  }
  const code = str(body.error);
  if (res.status === 200 || res.status === 202) {
    // accepted but unanswered: same outcome as a timeout, so the client settles on the real state
    if (unreadable) return fail(504, "orchestra-timeout");
    const result = str(body.result);
    return result && RESULTS.includes(result) ? { status: res.status, body: { ok: true, action, lane: name, result } } : fail(502, "orchestra-failed");
  }
  if (res.status === 404) return fail(404, "not-found");
  if (res.status === 401 || res.status === 403) {
    // orchestra answers a write token with 401 when writes are off there, so this also covers "writes off on the PC"
    return code === "writes-disabled" ? fail(409, "writes-off") : fail(502, "orchestra-rejected-write-token");
  }
  if (res.status === 409 && code && CONFLICTS.includes(code)) {
    return fail(409, code, code === "in-flight" ? { agents: strings(body.agents).slice(0, 50).map((a) => a.slice(0, 64)) } : {});
  }
  if (res.status === 500 && code && FAILS.includes(code)) return fail(502, code);
  return fail(502, "orchestra-failed");
}
