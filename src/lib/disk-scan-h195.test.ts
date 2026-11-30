import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Memo } from "./cache.ts";
import { byBytesThenName, createLimiter, hashHeadTail, isSaneClientPath, readWalkDir } from "./disk-scan-pure.ts";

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
    isValid: (s) => !(s.error && s.entries.length === 0),
  });
  assert.equal((await memo.get()).error, "readdir failed");
  assert.equal((await memo.get()).error, null);
  assert.equal(calls, 2);
  await memo.get();
  assert.equal(calls, 2);
});

test("H195-5 disk-usage passes isValid for the path memo", () => {
  const src = fs.readFileSync(new URL("./disk-usage.ts", import.meta.url), "utf8");
  assert.match(src, /isValid: \(scan\) => !\(scan\.error && scan\.entries\.length === 0\)/);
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
