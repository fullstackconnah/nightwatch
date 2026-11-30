const DAY_MS = 86_400_000;
/** Recording must be this old before any projection is made (longer than the 24h thin-history cut-offs kept in disk-growth.tsx and resource-overview.tsx). */
const FORECAST_MIN_HISTORY_MS = 72 * 3_600_000;
/** A forecast further out than this is not worth a wall alert. */
const GROWTH_HORIZON_DAYS = 30;

/**
 * Days until the disk is full, from the usage trend since the last clean-up
 * (a drop of more than 1% of the disk). Null whenever the data doesn't support
 * an honest projection: thin history, a segment under 3 points or 24h, no
 * growth, or a result beyond the horizon.
 */
export function forecastDays(
  points: { t: number; usedBytes: number }[],
  remainingBytes: number,
  recordingSince: number | null,
  now: number,
): number | null {
  if (remainingBytes <= 0) return null;
  if (recordingSince == null || now - recordingSince < FORECAST_MIN_HISTORY_MS) return null;
  if (points.length === 0) return null;

  const total = points[points.length - 1].usedBytes + remainingBytes;
  let start = 0;
  for (let i = 1; i < points.length; i++) {
    if (points[i].usedBytes < points[i - 1].usedBytes - total * 0.01) start = i;
  }
  const seg = points.slice(start);
  if (seg.length < 3 || seg[seg.length - 1].t - seg[0].t < DAY_MS) return null;

  const n = seg.length;
  const mt = seg.reduce((s, p) => s + p.t, 0) / n;
  const mu = seg.reduce((s, p) => s + p.usedBytes, 0) / n;
  let num = 0;
  let den = 0;
  for (const p of seg) {
    num += (p.t - mt) * (p.usedBytes - mu);
    den += (p.t - mt) ** 2;
  }
  const perDay = (num / den) * DAY_MS;
  if (!(perDay > 0)) return null;

  const days = remainingBytes / perDay;
  return days <= GROWTH_HORIZON_DAYS ? Math.max(1, Math.round(days)) : null;
}
