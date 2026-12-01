export const BRIEFING_POLL_MS = 10_000;
// Content landing is not the end: the server rolls its per-day cache itself,
// so a slow poll lets a wall display pick up tomorrow's headlines.
export const BRIEFING_SETTLED_MS = 30 * 60_000;

// The morning period is shorter than 12 hours, so an answer older than this is a previous day's.
export const BRIEFING_MAX_AGE_MS = 12 * 60 * 60 * 1000;

export function briefingTooOld(lastAnsweredAt: number | null, now: number): boolean {
  return lastAnsweredAt !== null && now - lastAnsweredAt > BRIEFING_MAX_AGE_MS;
}

export function briefingRefreshMs(latest?: { status: string; news?: unknown }): number {
  if (!latest) return BRIEFING_POLL_MS;
  return BRIEFING_SETTLED_MS;
}

/** What the card renders. Only no data (first load) is "being prepared"; ok with no news is a steady state (no feed, or an empty one) and draws nothing. */
export function briefingView(data?: { status: string; news?: unknown }): "placeholder" | "none" | "headlines" | "unavailable" {
  if (!data) return "placeholder";
  if (data.status !== "ok") return "unavailable";
  return data.news ? "headlines" : "none";
}
