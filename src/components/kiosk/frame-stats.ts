/** Frames per second and the longest gap over a run of requestAnimationFrame timestamps (ms). */
export function frameStats(ts: number[]): { fps: number; longestMs: number } | null {
  if (ts.length < 2) return null;
  let longestMs = 0;
  for (let i = 1; i < ts.length; i++) longestMs = Math.max(longestMs, ts[i] - ts[i - 1]);
  return { fps: ((ts.length - 1) * 1000) / (ts[ts.length - 1] - ts[0]), longestMs };
}
