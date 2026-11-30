import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { KeyedMemo, Memo } from "./cache.ts";
import {
  SCAN_BUSY,
  buildDupGroup,
  busyResult,
  byBytesThenName,
  createDupCollector,
  createLimiter,
  createPathScanLoader,
  hashHeadTail,
  isSaneClientPath,
  pathScanIsValid,
  readWalkDir,
  walkFiles,
} from "./disk-scan-pure.ts";

const MIB = 1024 * 1024;

function tmp(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "h195-"));
}

test("H195-1 hashing uses the real length: identical files match, a different tail does not", async () => {
  const dir = tmp();
  try {
    const mk = (name: string, tailByte: number) => {
      const b = Buffer.alloc(3 * MIB + 7, 1);
      b[b.length - 1] = tailByte;
      fs.writeFileSync(path.join(dir, name), b);
      return path.join(dir, name);
    };
    const a = mk("a", 1);
    const b = mk("b", 1);
    const c = mk("c", 2);
    const size = 3 * MIB + 7;
    const [ha, hb, hc] = await Promise.all([a, b, c].map((f) => hashHeadTail(f, size)));
    assert.ok(ha);
    assert.equal(ha, hb);
    assert.notEqual(ha, hc);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("H195-1 a short read (file smaller than the size asked for) gives null, not a hash", async () => {
  const dir = tmp();
  try {
    const small = path.join(dir, "s");
    fs.writeFileSync(small, Buffer.alloc(MIB / 2, 1));
    assert.equal(await hashHeadTail(small, 3 * MIB), null); // head short
    const mid = path.join(dir, "m");
    fs.writeFileSync(mid, Buffer.alloc(MIB + 10, 1));
    assert.equal(await hashHeadTail(mid, 5 * MIB), null); // tail window past the end
    assert.equal(await hashHeadTail(path.join(dir, "missing"), MIB), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("H195-2 an unreadable deeper folder reads as null (the walk counts it); an unreadable root throws", () => {
  const boom = () => {
    throw new Error("EACCES");
  };
  assert.equal(readWalkDir(boom, "/h/a/b", "/a/b", "/a"), null);
  assert.throws(() => readWalkDir(boom, "/h/a", "/a", "/a"));
});

test("H195-3 NUL bytes and over-long paths are rejected", () => {
  assert.equal(isSaneClientPath("/mnt/ok"), true);
  assert.equal(isSaneClientPath("/mnt/a\0b"), false);
  assert.equal(isSaneClientPath("/" + "a".repeat(5000)), false);
  assert.equal(isSaneClientPath("/" + "a".repeat(4095)), true);
});

test("H195-4 the third concurrent scan is refused while two run, and a slot frees on finish", async () => {
  const limit = createLimiter(2);
  const gates: (() => void)[] = [];
  const hold = () => new Promise<void>((r) => gates.push(r));
  const p1 = limit(hold);
  const p2 = limit(hold);
  assert.ok(p1 && p2);
  assert.equal(limit(hold), null);
  gates[0]();
  await p1;
  const p3 = limit(async () => 3);
  assert.equal(await p3, 3);
  gates[1]();
  await p2;
});

test("H195-4 a failing task still releases its slot", async () => {
  const limit = createLimiter(1);
  await assert.rejects(limit(() => Promise.reject(new Error("x")))!);
  assert.ok(limit(async () => 1));
});

test("H195-5 a failed scan is re-run on the next call; a good one is cached", async () => {
  type S = { error: string | null; entries: number[] };
  let calls = 0;
  const results: S[] = [
    { error: "readdir failed", entries: [] },
    { error: null, entries: [1] },
  ];
  const memo = new Memo<S>({
    key: "h195.test",
    ttlMs: 60_000,
    load: async () => results[Math.min(calls++, 1)],
    isValid: pathScanIsValid,
  });
  assert.equal((await memo.get()).error, "readdir failed");
  assert.equal((await memo.get()).error, null);
  assert.equal(calls, 2);
  await memo.get();
  assert.equal(calls, 2);
});

test("H195-6 equal sizes sort by name", () => {
  const items = [
    { name: "b", bytes: 5 },
    { name: "c", bytes: 9 },
    { name: "a", bytes: 5 },
  ];
  assert.deepEqual(items.sort(byBytesThenName).map((i) => i.name), ["c", "a", "b"]);
  assert.deepEqual([...items].reverse().sort(byBytesThenName).map((i) => i.name), ["c", "a", "b"]);
});

test("H195-5 the path memo real isValid: a failed result is invalid, a partial one is valid", () => {
  assert.equal(pathScanIsValid({ error: "readdir failed", entries: [] }), false);
  assert.equal(pathScanIsValid({ error: "denied", entries: [1] }), true);
  assert.equal(pathScanIsValid({ error: null, entries: [] }), true);
});

test("H195-4 a third distinct path gets 429 while two scans run; an in-flight path joins without a slot", async () => {
  const gates: (() => void)[] = [];
  let started = 0;
  const memo = new KeyedMemo<string>({
    key: "h195.busy",
    ttlMs: 60_000,
    load: createPathScanLoader(2, (p) => {
      started++;
      return new Promise<string>((r) => gates.push(() => r(p)));
    }),
    isValid: () => true,
  });
  const a = memo.get("/a");
  const b = memo.get("/b");
  const a2 = memo.get("/a"); // joins the scan already running
  await new Promise((r) => setImmediate(r));
  assert.equal(started, 2);
  const busy = await memo.get("/c").then(() => null, (e) => busyResult(e));
  assert.deepEqual(busy, { ok: false, status: 429, error: SCAN_BUSY });
  assert.equal(busyResult(new Error("other")), null);
  gates.forEach((g) => g());
  assert.deepEqual(await Promise.all([a, b, a2]), ["/a", "/b", "/a"]);
  const c = memo.get("/c"); // the refusal was not cached and a slot is free again
  await new Promise((r) => setImmediate(r));
  assert.equal(started, 3);
  gates[2]();
  assert.equal(await c, "/c");
});

test("H195-1 duplicates group by real size, and waste is the disk space of the removable copies", async () => {
  const dir = tmp();
  try {
    const size = 2 * MIB + 5;
    for (const n of ["a", "b"]) fs.writeFileSync(path.join(dir, n), Buffer.alloc(size, 7));
    const col = createDupCollector(MIB);
    // same allocated size (4 MiB) but different real sizes: never grouped
    col.consider("/x", 4 * MIB, null, 3 * MIB + 1);
    col.consider("/y", 4 * MIB, null, 3 * MIB + 9);
    col.consider("/small", 4096, null, 100); // under the minimum
    assert.equal([...col.bySize.values()].filter((l) => l.length >= 2).length, 0);
    // two identical files: grouped, waste = one copy's allocated space (not its real size)
    col.consider("/a", 3 * MIB, null, size);
    col.consider("/b", 3 * MIB, null, size);
    col.consider("/b-link", 3 * MIB, "1:2", size); // first sighting of a hardlink identity stays
    col.consider("/b-link2", 3 * MIB, "1:2", size); // its repeat is dropped
    const list = col.bySize.get(size)!;
    assert.deepEqual(list.map((c) => c.absPath), ["/a", "/b", "/b-link"]);
    const hashes = await Promise.all(list.slice(0, 2).map((c) => hashHeadTail(path.join(dir, c.absPath), size)));
    assert.ok(hashes[0]);
    assert.equal(hashes[0], hashes[1]);
    const g = buildDupGroup(size, hashes[0]!, list.slice(0, 2), (p) => p.slice(1));
    assert.deepEqual(g.files, ["a", "b"]);
    assert.equal(g.size, size);
    assert.equal(g.wastedBytes, 3 * MIB);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("H195-2 walkFiles counts one unreadable subfolder as skippedDirs 1 and carries on", async () => {
  const dir = tmp();
  try {
    fs.mkdirSync(path.join(dir, "bad"));
    fs.mkdirSync(path.join(dir, "ok"));
    fs.writeFileSync(path.join(dir, "ok", "f"), "x");
    // "/bad" is listed by the root but its host path does not exist, so reading it fails (any platform, any user)
    const hostPathFor = (p: string) => (p === "/" ? dir : p === "/bad" ? path.join(dir, "gone") : dir + p);
    const seen: string[] = [];
    const r = await walkFiles("/", hostPathFor, new Set(), (abs) => seen.push(abs), () => {});
    assert.equal(r.skippedDirs, 1);
    assert.deepEqual(seen, ["/ok/f"]);
    assert.equal(r.capHit, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
