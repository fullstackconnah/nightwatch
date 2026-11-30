import fs from "node:fs";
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

export const SCAN_BUSY = "Two folder scans are already running. Try again in a moment.";

/** A folder scan is worth caching unless it failed outright (error and nothing listed); a partial result is kept. */
export function pathScanIsValid(scan: { error?: string | null; entries: unknown[] }): boolean {
  return !(scan.error && scan.entries.length === 0);
}

/** Loader for a keyed memo: runs `scan` under a limit of `max`; over the limit it rejects with SCAN_BUSY so nothing is cached. */
export function createPathScanLoader<T>(max: number, scan: (path: string) => Promise<T>): (path: string) => Promise<T> {
  const limit = createLimiter(max);
  return (p) => limit(() => scan(p)) ?? Promise.reject(new Error(SCAN_BUSY));
}

/** The 429 answer for a SCAN_BUSY rejection, or null for any other error. */
export function busyResult(e: unknown): { ok: false; status: 429; error: string } | null {
  return e instanceof Error && e.message === SCAN_BUSY ? { ok: false, status: 429, error: SCAN_BUSY } : null;
}

export interface DupCandidate {
  absPath: string;
  /** Allocated disk space (st.blocks * 512): what deleting this copy frees. */
  allocated: number;
}

/** Collects duplicate candidates keyed by the REAL byte length (not the allocated size, which sparse or
 *  block-rounded files change). Hardlinks count once and files under `minSize` are ignored. */
export function createDupCollector(minSize: number) {
  const isFirstPath = newIdentityFilter();
  const bySize = new Map<number, DupCandidate[]>();
  return {
    bySize,
    consider(absPath: string, allocated: number, identity: string | null, size: number): void {
      if (size < minSize || !isFirstPath(identity)) return;
      const list = bySize.get(size) ?? [];
      list.push({ absPath, allocated });
      bySize.set(size, list);
    },
  };
}

/** One duplicate group: the first copy stays, the others are removable, and the waste is the disk space they hold. */
export function buildDupGroup(size: number, hash: string, files: DupCandidate[], rel: (absPath: string) => string) {
  return {
    size,
    hash,
    files: files.map((f) => rel(f.absPath)),
    wastedBytes: files.slice(1).reduce((a, f) => a + f.allocated, 0),
  };
}

export const SCAN_BUDGET_MS = 60_000;
export const MAX_ENTRIES = 100_000;
const YIELD_EVERY = 500; // entries between event-loop yields, so a poll can land mid-walk

export type ScanCapReason = "entries" | "time" | null;

/**
 * Iterative (no recursion: a deep media tree can visit tens of thousands of directories) walk of a
 * host-rootfs directory tree. Yields to the event loop every YIELD_EVERY entries. Never follows a
 * symlink or crosses into another mountpoint; a deeper folder it cannot read counts in skippedDirs.
 */
export async function walkFiles(
  rootAbs: string,
  hostPathFor: (absPath: string) => string,
  mountpoints: ReadonlySet<string>,
  onFile: (absPath: string, bytes: number, mtimeMs: number, identity: string | null, logicalBytes: number) => void,
  onProgress: (entriesScanned: number) => void,
): Promise<{ entriesScanned: number; capHit: ScanCapReason; skippedDirs: number }> {
  const started = Date.now();
  const stack: string[] = [rootAbs];
  let entries = 0;
  let capHit: ScanCapReason = null;
  let skippedDirs = 0;

  outer: while (stack.length > 0) {
    if (Date.now() - started > SCAN_BUDGET_MS) {
      capHit = "time";
      break;
    }
    if (entries >= MAX_ENTRIES) {
      capHit = "entries";
      break;
    }

    const dirAbs = stack.pop()!;
    const dirHostPath = hostPathFor(dirAbs);
    const dirents = readWalkDir((p) => fs.readdirSync(p, { withFileTypes: true }), dirHostPath, dirAbs, rootAbs);
    if (!dirents) {
      skippedDirs++; // deeper folder unreadable: counted, not fatal (an unreadable root threw)
      continue;
    }

    for (const d of dirents) {
      if (Date.now() - started > SCAN_BUDGET_MS) {
        capHit = "time";
        break outer;
      }
      if (entries >= MAX_ENTRIES) {
        capHit = "entries";
        break outer;
      }
      if (d.isSymbolicLink()) continue; // never follow

      entries++;
      if (entries % YIELD_EVERY === 0) {
        onProgress(entries);
        await new Promise((resolve) => setImmediate(resolve));
      }

      const childAbs = dirAbs === "/" ? `/${d.name}` : `${dirAbs}/${d.name}`;

      if (d.isDirectory()) {
        if (mountpoints.has(childAbs)) continue; // different filesystem: stay on this one, matches du -x elsewhere
        stack.push(childAbs);
      } else if (d.isFile()) {
        const childHostPath = `${dirHostPath}/${d.name}`;
        try {
          const st = fs.lstatSync(childHostPath);
          onFile(childAbs, st.blocks * 512, st.mtimeMs, fileIdentity(st), st.size);
        } catch {
          // vanished or permission denied: skip
        }
      }
      // sockets/fifos/devices are neither sized nor descended into
    }
  }

  onProgress(entries);
  return { entriesScanned: entries, capHit, skippedDirs };
}
