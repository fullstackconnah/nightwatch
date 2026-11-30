import type { OrchestratorRunState } from "./types/orchestra.ts";

/* The pure parts of a lane Start / Stop / Restart: which buttons, what they ask, what a refusal says, and the settle poll. */

export type LaneAction = "start" | "stop" | "restart";
export type LaneOutcome = "matched" | "sent" | "unknown";

export function laneButtons(state: OrchestratorRunState): LaneAction[] {
  return state === "running" || state === "stalled" ? ["stop", "restart"] : state === "stopped" ? ["start"] : [];
}

/** The confirm sentence. The names are the live in-flight agents when the frame opens; every one is spoken. */
export function confirmSay(action: "stop" | "restart", lane: string, names: string[]): string {
  const verb = action === "stop" ? "Stop" : "Restart";
  const n = names.length;
  const fresh = action === "restart" ? " The lane starts a fresh session" : "";
  if (n === 0) return `${verb} ${lane}? No agents are in flight.${fresh ? `${fresh}.` : ""}`;
  if (n === 1) {
    return `${verb} ${lane}? ${names[0]} is in flight and stops with it.${action === "stop" ? " It does not resume on Start." : `${fresh}; it does not resume.`}`;
  }
  return `${verb} ${lane}? ${n} agents in flight stop with it: ${names.join(", ")}.${action === "stop" ? " They do not resume on Start." : `${fresh}; they do not resume.`}`;
}

/** Stopping agents is confirmed by the question naming them; a retry after a 409 in-flight has them on screen. */
export const forceFor = (named: number, retried: boolean): boolean => named > 0 || retried;

export const flightText = (a: LaneAction): string => (a === "stop" ? "Stopping…" : a === "start" ? "Starting…" : "Restarting… up to 15 seconds.");

const NOTES = {
  sent: "Sent. The strip shows the change when Orchestra sees it.",
} as const;
const DONE: Record<LaneAction, string> = { stop: "stopped", start: "started", restart: "restarted" };

/** The result line after a write ends without a refusal (S8 speaks it, S9 and S10 also show it). */
export function noteFor(outcome: LaneOutcome, a: LaneAction, lane: string): string {
  if (outcome === "matched") return `${lane} ${DONE[a]}.`;
  if (outcome === "sent") return NOTES.sent;
  return `Orchestra did not answer in time. The ${a} may still finish; the strip shows it when it does.`;
}

const FALLBACK = "Nightwatch could not send that. Reload the page and try again.";
const BY_CODE: Record<string, string> = {
  "already-running": "Already running.",
  "not-running": "Not running.",
  busy: "This lane is still busy with its last action. Try again in a minute.",
  "writes-off": "Writes are off on the PC.",
  "orchestra-rejected-write-token": "Orchestra refused the write token. Check it matches the PC and that writes are on there.",
  ambiguous: "Two sessions are running in this lane’s folder. Stop one from the PC.",
  "controls-off": "Controls are off: no write token is set in Settings.",
  "not-found": "Orchestra does not know this lane.",
  "stop-failed": "The lane did not stop. Check it on the PC.",
  "start-failed": "The lane did not start. Check it on the PC.",
  "orchestra-failed": "Orchestra sent an answer nightwatch could not read.",
};

/** A refusal's sentence, keyed on the route's `error` code; null means "outcome unknown", not a refusal (S10). The raw code is never shown. */
export function actionCopy(code: string | undefined, ctx: { status?: number; agents?: string[]; action?: LaneAction } = {}): string | null {
  if (code === "orchestra-unreachable" || code === "orchestra-timeout") return null;
  if (code === "in-flight") {
    const a = ctx.agents ?? [];
    if (a.length === 0) return "Agents started since this page last checked. Try again stops them too.";
    return a.length === 1 ? `${a[0]} started since this page last checked. Try again stops it too.` : `${a.join(", ")} started since this page last checked. Try again stops them too.`;
  }
  if (code === "start-failed" && ctx.action === "restart") return "Stopped, but it did not start again. Check it on the PC.";
  if (code && Object.hasOwn(BY_CODE, code)) return BY_CODE[code];
  if (ctx.status === 403) return "Only a full sign-in can start or stop lanes.";
  return FALLBACK;
}

/** A write whose answer is not known: Orchestra timed out or was unreachable, or a proxy answered 502 or 504 with no code. It may still have landed. */
export const isUnknownWrite = (ok: boolean, status: number, code: string | undefined): boolean =>
  !ok && (code === "orchestra-unreachable" || code === "orchestra-timeout" || (code === undefined && (status === 502 || status === 504)));

/** After an unanswered Restart a live lane proves nothing (the old session may never have died). */
export function outcomeFor(unknown: boolean, matched: boolean, action: LaneAction): LaneOutcome {
  if (unknown) return matched && action !== "restart" ? "matched" : "unknown";
  return matched ? "matched" : "sent";
}

const sleepMs = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Polls until the lane's `live` reads `want`. The 20 s is a wall-clock deadline from the first read; a read that throws,
 * or a null or missing `live` (service unreachable, lane gone from the snapshot), counts as not matched and the poll goes on.
 */
export async function settle(
  read: () => Promise<boolean | null | undefined>,
  want: boolean,
  { every = 2000, max = 20000, sleep = sleepMs, now = Date.now, stop }: { every?: number; max?: number; sleep?: (ms: number) => Promise<void>; now?: () => number; stop?: () => boolean } = {},
): Promise<boolean> {
  const end = now() + max;
  for (;;) {
    if (stop?.()) return false;
    try {
      const live = await read();
      if (live === want) return true;
    } catch {
      /* not matched; try again until the deadline */
    }
    if (stop?.() || now() + every > end) return false;
    await sleep(every);
  }
}
