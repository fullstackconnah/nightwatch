// Docker 23+ labels every anonymous volume with this.
export const ANONYMOUS_LABEL = "com.docker.volume.anonymous";

/** Orphan = anonymous and mounted by no container, running or stopped. Named
 *  unused volumes may hold a stopped stack's data, so they are never orphans. */
export function isOrphanVolume(
  v: { Name: string; Labels?: Record<string, string> | null },
  usedNames: ReadonlySet<string>,
): boolean {
  return !!v.Labels && ANONYMOUS_LABEL in v.Labels && !usedNames.has(v.Name);
}

/** Thrown when some removals failed; the volumes that did go are already gone. */
export class VolumePruneError extends Error {
  removed: number;
  deadline: boolean;
  constructor(removed: number, total: number, deadline = false) {
    super(
      deadline
        ? `Removed ${removed} of ${total} volumes, then Docker stopped answering. The rest may still have gone through.`
        : `Removed ${removed} of ${total} volumes. Docker refused to remove the rest.`,
    );
    this.removed = removed;
    this.deadline = deadline;
  }
}

/** Removes exactly `names`, one by one. Docker refuses an in-use volume (409),
 *  and a volume that vanished (404) is already gone; both count as skipped.
 *  Any other failure is logged and listed in `failed`; the rest still go. */
export async function removeVolumes(
  names: readonly string[],
  remove: (name: string) => Promise<void>,
): Promise<{ removed: string[]; skipped: string[]; failed: string[]; firstError?: unknown; deadline?: boolean }> {
  const removed: string[] = [];
  const skipped: string[] = [];
  const failed: string[] = [];
  let firstError: unknown;
  let deadline = false;
  for (const name of names) {
    try {
      await remove(name);
      removed.push(name);
    } catch (e) {
      // A deadline means Docker stopped answering: more removes would only pile on, so stop here.
      if ((e as { code?: string } | null)?.code === "ABORT_ERR") {
        if (failed.length === 0) firstError = e;
        failed.push(name);
        deadline = true;
        break;
      }
      const status = (e as { statusCode?: number }).statusCode;
      if (status === 409 || status === 404) skipped.push(name);
      else {
        console.error("docker volume remove failed", name, e);
        if (failed.length === 0) firstError = e;
        failed.push(name);
      }
    }
  }
  return failed.length > 0 ? { removed, skipped, failed, firstError, ...(deadline && { deadline }) } : { removed, skipped, failed };
}

/** What to throw after removeVolumes: nothing if all went; Docker's own error if none was removed
 *  (keeps the proxy 403 hint); a partial-removal error only when some volumes did go. */
export function pruneFailure(
  res: { removed: string[]; failed: string[]; firstError?: unknown; deadline?: boolean },
  total: number,
): unknown {
  if (res.failed.length === 0) return undefined;
  return res.removed.length === 0 ? res.firstError : new VolumePruneError(res.removed.length, total, !!res.deadline);
}

/** Names of volumes mounted by any container, running or stopped. */
export function usedVolumeNames(
  containers: readonly { Mounts?: readonly { Type?: string; Name?: string }[] }[],
): Set<string> {
  const used = new Set<string>();
  for (const c of containers) {
    for (const m of c.Mounts || []) {
      if (m.Type === "volume" && m.Name) used.add(m.Name);
    }
  }
  return used;
}

/** Names of the orphans among `volumes`, for Clear (the snapshot keeps the Volume objects for sizes). */
export function orphanVolumeNames(
  volumes: readonly { Name: string; Labels?: Record<string, string> | null }[] | null | undefined,
  containers: readonly { Mounts?: readonly { Type?: string; Name?: string }[] }[],
): string[] {
  const used = usedVolumeNames(containers);
  return (volumes ?? []).filter((v) => isOrphanVolume(v, used)).map((v) => v.Name);
}

// Docker's own volume-name rule; also keeps odd strings out of the remove call.
const VOLUME_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;
export const MAX_PRUNE_NAMES = 500;

/** The names the panel sent, or null when the body is not a non-empty list of valid volume names. */
export function parseVolumeNames(v: unknown): string[] | null {
  if (!Array.isArray(v) || v.length === 0 || v.length > MAX_PRUNE_NAMES) return null;
  return v.every((n) => typeof n === "string" && VOLUME_NAME_RE.test(n)) ? (v as string[]) : null;
}

/** Prune scope: only names the user was shown AND that are still orphans. A shown name that stopped
 *  being an orphan is skipped; an orphan that was never sent is never touched. */
export function volumesToPrune(sent: readonly string[], freshOrphans: readonly string[]): { remove: string[]; skipped: string[] } {
  const fresh = new Set(freshOrphans);
  return { remove: sent.filter((n) => fresh.has(n)), skipped: sent.filter((n) => !fresh.has(n)) };
}
