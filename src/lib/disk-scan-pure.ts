import crypto from "node:crypto";
import fsp from "node:fs/promises";

const HASH_CHUNK = 1024 * 1024; // 1 MiB head + 1 MiB tail
export const MAX_PATH_LENGTH = 4096;

/** A client path with a NUL byte or over 4096 chars never reaches the filesystem. */
export function isSaneClientPath(p: string): boolean {
  return p.length <= MAX_PATH_LENGTH && !p.includes("\0");
}

/** At most `max` tasks at once. Over the limit returns null without starting `fn`. */
export function createLimiter(max: number): <T>(fn: () => Promise<T>) => Promise<T> | null {
  let active = 0;
  return (fn) => {
    if (active >= max) return null;
    active++;
    return fn().finally(() => {
      active--;
    });
  };
}

/** Biggest first; equal sizes keep a stable order by name so rescans never swap them. */
export function byBytesThenName(a: { bytes: number; name: string }, b: { bytes: number; name: string }): number {
  return b.bytes - a.bytes || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
}

/** Hashes the first 1MiB and, for files larger than that, the last 1MiB, so a
 *  multi-GB file costs at most 2MiB of reads. `size` is the real byte length (st.size).
 *  Null when unreadable or when either read comes up short (the file changed). */
export async function hashHeadTail(hostPath: string, size: number): Promise<string | null> {
  let fd: fsp.FileHandle | null = null;
  try {
    fd = await fsp.open(hostPath, "r");
    const hash = crypto.createHash("sha256");

    const headLen = Math.min(HASH_CHUNK, size);
    const headBuf = Buffer.alloc(headLen);
    const head = await fd.read(headBuf, 0, headLen, 0);
    if (head.bytesRead < headLen) return null;
    hash.update(headBuf);

    if (size > HASH_CHUNK) {
      const tailBuf = Buffer.alloc(HASH_CHUNK);
      const tail = await fd.read(tailBuf, 0, HASH_CHUNK, size - HASH_CHUNK);
      if (tail.bytesRead < HASH_CHUNK) return null;
      hash.update(tailBuf);
    }

    return hash.digest("hex");
  } catch {
    return null; // unreadable: skip silently, same posture as du's denied paths
  } finally {
    if (fd) await fd.close().catch(() => {});
  }
}

// shortcut: dev and ino as numbers, exact below 2^53; switch to { bigint: true } if a filesystem here ever exceeds that
// null when nlink <= 1 (or 0/missing, as some FUSE mounts report): such a file cannot be a hardlink, and
// those mounts can reuse one dev:ino for different files, so it must never be dropped as a repeat.
export function fileIdentity(st: { dev: number; ino: number; nlink: number }): string | null {
  return st.nlink > 1 ? `${st.dev}:${st.ino}` : null;
}

/** Returns a filter that is true only the first time it sees an identity, so
 *  hardlinks to one file count once (the first path met stays). A null identity is always first. */
export function newIdentityFilter(): (identity: string | null) => boolean {
  const seen = new Set<string>();
  return (identity) => {
    if (identity === null) return true;
    if (seen.has(identity)) return false;
    seen.add(identity);
    return true;
  };
}

/** Reads one folder of a scan walk. A failed read of the ROOT throws (a result of "nothing found" would read as clean);
 *  a failed read of a deeper folder returns null so the walk skips it. `rootAbs` is the path as typed, not the host path. */
export function readWalkDir<T>(
  read: (hostPath: string) => T[],
  hostPath: string,
  dirAbs: string,
  rootAbs: string,
): T[] | null {
  try {
    return read(hostPath);
  } catch (e) {
    if (dirAbs !== rootAbs) return null; // permission denied or vanished mid-walk
    const msg = e instanceof Error ? e.message : String(e);
    throw new Error(`cannot read ${rootAbs}: ${msg.split(hostPath).join(rootAbs)}`); // Node's errno text quotes the host path
  }
}
