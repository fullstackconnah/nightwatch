// Docker ids are hex; names are [a-zA-Z0-9][a-zA-Z0-9_.-]. Anything else (slashes,
// encoded traversal) must never reach docker.getContainer(id)'s URL path.
export const isContainerId = (id: string): boolean => /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(id);

/** Action route for a container id or name. Never cut: a shortened name can hit another container. */
export const containerActionUrl = (id: string): string => `/api/docker/containers/${encodeURIComponent(id)}/action`;

// Image ids from the list route are "sha256:" + 64 hex; short ids are 12-64 hex.
export const isImageId = (id: string): boolean => /^(sha256:)?[a-f0-9]{12,64}$/.test(id);

// Logs tail: missing, blank, 0 or non-numeric -> 200; negative -> 1; fractions floor; capped at 5000.
export const clampLogsTail = (raw: string | null | undefined): number =>
  Math.min(Math.max(1, Math.floor(Number(raw) || 200)), 5000);

/** Logs are buffered whole, so one huge line could be megabytes. Keep the newest 1,000,000 characters, cut at a line start when one is in reach. */
export const LOGS_MAX_CHARS = 1_000_000;
export function capLogText(text: string, max = LOGS_MAX_CHARS): string {
  if (text.length <= max) return text;
  const tail = text.slice(-max);
  const nl = tail.indexOf("\n");
  return `Older lines were cut.\n${nl === -1 ? tail : tail.slice(nl + 1)}`;
}
