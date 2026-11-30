/**
 * Pure decisions behind a log track's arrival handling, split out of the
 * component so node:test can reach them (the component imports through `@/`).
 */

/** Ids in `view` that have not yet been announced or animated. Nothing before the seed latched. */
export function pickArrived(view: readonly { id: string }[], seen: ReadonlySet<string>, seeded: boolean): Set<string> {
  const arrived = new Set<string>();
  if (!seeded) return arrived;
  for (const l of view) if (!seen.has(l.id)) arrived.add(l.id);
  return arrived;
}

/**
 * How many lines landed after `prevLastId`. Counts by identity, not length: a
 * full ring buffer keeps a constant length while old lines drop off the front.
 * If the previous last line has itself dropped out, every line is new.
 */
export function countNewLines(prevLastId: string | undefined, lines: readonly { id: string }[]): number {
  if (lines.length === 0) return 0;
  if (prevLastId === undefined) return lines.length;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].id === prevLastId) return lines.length - 1 - i;
  }
  return lines.length;
}

/**
 * Seed lines to keep when EventSource re-seeds a container that already has a buffer
 * (a browser auto-reconnect): the buffer stays and only seed lines newer than its last
 * ts (or the same ms but a line the buffer lacks) are appended. Both paths cap from the end.
 */
export function mergeSeed<T extends { ts: number }>(existing: readonly T[], seed: readonly T[], cap: number): T[] {
  const last = existing.at(-1)?.ts ?? -Infinity;
  // ts keeps ms only, so a new line can share the last ms: drop it only when the buffer holds the same text at that ts.
  const text = (l: T) => (l as { text?: string }).text;
  const held = existing.filter((l) => l.ts === last);
  const fresh = seed.filter((l) => l.ts > last || (l.ts === last && !held.some((h) => text(h) === text(l))));
  const next = [...existing, ...fresh];
  return next.length > cap ? next.slice(next.length - cap) : next;
}
