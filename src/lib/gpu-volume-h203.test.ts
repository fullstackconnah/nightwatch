import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { pruneNames } from "./docker-chores.ts";
import { isTimeout, unavailableBackoffMs } from "./gpu-failure.ts";

const src = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

test("H203-3: a timeout backs off 60 s, any other error 10 s", () => {
  const killed = Object.assign(new Error("timed out"), { killed: true, signal: "SIGTERM" });
  assert.equal(isTimeout(killed), true);
  assert.equal(isTimeout(new Error("Field x is not valid")), false);
  assert.equal(unavailableBackoffMs("error", true), 60_000);
  assert.equal(unavailableBackoffMs("error", false), 10_000);
  assert.equal(unavailableBackoffMs("no-binary", false), 60_000);
});

test("H203-3: gpu.ts passes the timeout verdict into the cache", () => {
  const g = src("./gpu.ts");
  assert.match(g, /cacheUnavailable\(classifyFailure\(err\), isTimeout\(err\)\)/);
  assert.match(g, /unavailableBackoffMs\(cached\.reason, cached\.timedOut\)/);
});

test("H203-2: a failed compute-apps query sets processesOk false; the view says so", () => {
  const g = src("./gpu.ts");
  assert.match(g, /catch \(err\) \{\s*processRows = \[\];\s*processesOk = false;/);
  assert.match(g, /rows\[0\]\.device\.processesOk = processesOk/);
  const v = src("../components/resources/gpu-view.tsx");
  assert.match(v, /device\.processesOk === false/);
  assert.match(v, /Process list unavailable\./);
  assert.match(v, /value: device\.processesOk === false \? "—" : String\(device\.processes\.length\)/);
});

test("H203-4: the volumes list explains a proxy 403", () => {
  const r = src("../app/api/docker/volumes/route.ts");
  assert.match(r, /statusCode === 403/);
  assert.match(r, /VOLUMES=1/);
  assert.match(r, /Docker unreachable\./);
});

test("D-F1: Clear sends the held rows while open, the live list when closed", () => {
  assert.deepEqual(pruneNames(true, ["a", "b"], ["a", "b", "c"], () => false), ["a", "b"]);
  assert.deepEqual(pruneNames(false, ["a", "b"], ["a", "b", "c"], () => false), ["a", "b", "c"]);
  assert.deepEqual(pruneNames(true, ["a", "b"], ["a", "b"], (id) => id === "a"), ["b"]);
  assert.match(src("../components/docker/chores.tsx"), /count=\{isOpen \? names\.length : Math\.min\(c\.count, MAX_PRUNE_NAMES\)\}/);
});

test("H203-5: the prune route validates names; the client sends the shown names", () => {
  const r = src("../app/api/docker/prune/route.ts");
  assert.match(r, /parseVolumeNames\(/);
  assert.match(r, /status: 400/);
  assert.ok(r.indexOf("parseVolumeNames(") < r.indexOf("pruneReclaimable(target"));
  assert.match(src("../components/resources/reclaim-shared.tsx"), /postJson\("\/api\/docker\/prune", \{ target, names \}\)/);
  assert.match(src("../components/docker/chores.tsx"), /names=\{names\}/);
  const d = src("./docker.ts");
  assert.match(d, /volumesToPrune\(shown, orphanVolumeNames\(/);
});
