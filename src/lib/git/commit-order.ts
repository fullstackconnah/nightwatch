/** A commit with no author date stays null so the UI shows a dash, never the 1970 epoch. */
export const commitDate = (d: string | undefined): string | null => d || null;

/** Missing or unparseable (NaN) dates rank oldest, so the sort stays a strict weak order. */
const rank = (d: string | null, now: number): number => Math.min(d ? Date.parse(d) : NaN, now) || -Infinity;

/** Newest first; null and unparseable dates last. One clock read per sort: call newestFirst() once per .sort(). */
export const newestFirst = (now = Date.now()) => (a: { date: string | null }, b: { date: string | null }): number =>
  (rank(b.date, now) - rank(a.date, now)) || 0;
