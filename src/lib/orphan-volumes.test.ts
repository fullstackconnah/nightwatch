import assert from "node:assert/strict";
import { test } from "node:test";
import { ANONYMOUS_LABEL, isOrphanVolume, orphanVolumeNames, parseVolumeNames, pruneFailure, removeVolumes, volumesToPrune, usedVolumeNames, VolumePruneError } from "./orphan-volumes.ts";

const anon = { Name: "a1", Labels: { [ANONYMOUS_LABEL]: "" } };
const named = { Name: "pgdata", Labels: {} };

test("anonymous and unreferenced is an orphan", () => {
  assert.equal(isOrphanVolume(anon, new Set()), true);
});

test("named and unreferenced is not an orphan", () => {
  assert.equal(isOrphanVolume(named, new Set()), false);
  assert.equal(isOrphanVolume({ Name: "x", Labels: null }, new Set()), false);
});

test("anonymous but referenced by a stopped container is not an orphan", () => {
  assert.equal(isOrphanVolume(anon, new Set(["a1"])), false);
});

test("removes only the listed names, skips an in-use refusal, keeps going", async () => {
  const seen: string[] = [];
  const res = await removeVolumes(["a", "b", "c"], async (n) => {
    seen.push(n);
    if (n === "b") throw Object.assign(new Error("in use"), { statusCode: 409 });
  });
  assert.deepEqual(seen, ["a", "b", "c"]);
  assert.deepEqual(res, { removed: ["a", "c"], skipped: ["b"], failed: [] });
});

test("other failures are listed, not thrown", async () => {
  const res = await removeVolumes(["a"], async () => { throw Object.assign(new Error("x"), { statusCode: 403 }); });
  assert.deepEqual([res.removed, res.skipped, res.failed], [[], [], ["a"]]);
});

test("A5: nothing removed, all refused: the original Docker error is thrown (keeps the 403 hint)", async () => {
  const err403 = Object.assign(new Error("forbidden"), { statusCode: 403 });
  const res = await removeVolumes(["a", "b"], async () => { throw err403; });
  assert.equal(pruneFailure(res, 2), err403);
  assert.equal(pruneFailure(res, 2) instanceof VolumePruneError, false);
});

test("A5: some removed, some failed: partial-removal error; all removed: nothing", async () => {
  const res = await removeVolumes(["a", "b", "c"], async (n) => {
    if (n === "b") throw Object.assign(new Error("boom"), { statusCode: 500 });
  });
  const err = pruneFailure(res, 3) as VolumePruneError;
  assert.ok(err instanceof VolumePruneError);
  assert.equal(err.message, "Removed 2 of 3 volumes. Docker refused to remove the rest.");
  assert.equal(pruneFailure(await removeVolumes(["a"], async () => {}), 1), undefined);
});

test("orphanVolumeNames: only the anonymous unused name; null volumes gives []", () => {
  const volumes: { Name: string; Labels: Record<string, string> }[] = [
    { Name: "pgdata", Labels: {} },
    { Name: "stopped-mount", Labels: { [ANONYMOUS_LABEL]: "" } },
    { Name: "a2", Labels: { [ANONYMOUS_LABEL]: "" } },
  ];
  const containers = [{ Mounts: [{ Type: "volume", Name: "stopped-mount" }] }];
  assert.deepEqual(orphanVolumeNames(volumes, containers), ["a2"]);
  assert.deepEqual(orphanVolumeNames(null, containers), []);
  assert.deepEqual(orphanVolumeNames(undefined, containers), []);
});

test("usedVolumeNames: volume mounts by Name, stopped counted, binds ignored", () => {
  const names = usedVolumeNames([
    { Mounts: [{ Type: "volume", Name: "v1" }, { Type: "bind", Name: "b1" }] },
    { Mounts: [{ Type: "volume", Name: "v2" }] },
    {},
  ]);
  assert.deepEqual([...names].sort(), ["v1", "v2"]);
});

test("H191: a deadline stops the loop; one removed then the deadline reports both", async () => {
  const seen: string[] = [];
  const res = await removeVolumes(["a", "b", "c"], async (n) => {
    seen.push(n);
    if (n === "b") throw Object.assign(new Error("aborted"), { code: "ABORT_ERR" });
  });
  assert.deepEqual(seen, ["a", "b"]);
  const err = pruneFailure(res, 3) as VolumePruneError;
  assert.ok(err instanceof VolumePruneError);
  assert.equal(err.deadline, true);
  assert.equal(err.message, "Removed 1 of 3 volumes, then Docker stopped answering. The rest may still have gone through.");
});

test("H191: a deadline on the first remove with none removed throws the deadline error itself", async () => {
  const dl = Object.assign(new Error("aborted"), { code: "ABORT_ERR" });
  assert.equal(pruneFailure(await removeVolumes(["a", "b"], async () => { throw dl; }), 2), dl);
});

test("H203-5: only names both shown and still orphaned go; an unsent orphan is never touched", () => {
  const r = volumesToPrune(["a", "b", "gone"], ["a", "b", "unsent"]);
  assert.deepEqual(r, { remove: ["a", "b"], skipped: ["gone"] });
  assert.ok(!r.remove.includes("unsent"));
});

test("H203-5: an empty sent list removes nothing", () => {
  assert.deepEqual(volumesToPrune([], ["a"]), { remove: [], skipped: [] });
});

test("H203-5: parseVolumeNames accepts docker names and rejects the rest", () => {
  assert.deepEqual(parseVolumeNames(["a1", "my_vol.2-x"]), ["a1", "my_vol.2-x"]);
  for (const bad of [undefined, null, "a", [], [1], ["-lead"], ["a/b"], ["a b"], [""], ["a", "a"].concat(["../x"]), Array.from({ length: 501 }, (_, i) => `v${i}`)]) {
    assert.equal(parseVolumeNames(bad), null, JSON.stringify(bad)?.slice(0, 40));
  }
  assert.equal(parseVolumeNames(Array.from({ length: 500 }, (_, i) => `v${i}`))?.length, 500);
});
