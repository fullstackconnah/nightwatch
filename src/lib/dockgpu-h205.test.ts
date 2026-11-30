import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { imageDeleteTarget } from "./docker-images.ts";
import { pruneNames } from "./docker-chores.ts";
import { MAX_PRUNE_NAMES } from "./orphan-volumes.ts";

const src = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

test("H205-2: the confirm names every tag that goes", () => {
  assert.equal(imageDeleteTarget("nginx:1.25", 1), "nginx:1.25");
  assert.equal(imageDeleteTarget("<none> abc", 0), "<none> abc");
  assert.equal(imageDeleteTarget("nginx:1.25", 2), "nginx:1.25 and 1 other tag");
  assert.equal(imageDeleteTarget("nginx:1.25", 3), "nginx:1.25 and 2 other tags");
  assert.match(src("../components/resources/image-delete-action.tsx"), /Delete \{imageDeleteTarget\(label, tagCount\)\}\?/);
  assert.match(src("../components/docker/rows.tsx"), /tagCount=\{i\.tags\.length\}/);
});

test("H205-3: Clear never sends more than the route accepts", () => {
  const live = Array.from({ length: 600 }, (_, i) => `v${i}`);
  assert.equal(pruneNames(false, [], live, () => false).length, MAX_PRUNE_NAMES);
  assert.equal(pruneNames(true, live, [], () => false).length, MAX_PRUNE_NAMES);
  assert.match(src("../components/docker/chores.tsx"), /count=\{isOpen \? names\.length : Math\.min\(c\.count, MAX_PRUNE_NAMES\)\}/);
});

test("H205-6: an open chore with every held row gone shows no Clear", () => {
  assert.match(src("../components/docker/chores.tsx"), /prune && c\.count > 0 && !\(isOpen && names\.length === 0\)/);
});

test("H205-4: a compute-apps timeout sets the same 60 s back-off and the query is skipped meanwhile", () => {
  const g = src("./gpu.ts");
  assert.match(g, /__gpuAppsSkipUntil\?: number/);
  assert.match(g, /catch \(err\) \{\s*processRows = \[\];\s*processesOk = false;\s*if \(isTimeout\(err\)\) globalForGpu\.__gpuAppsSkipUntil = Date\.now\(\) \+ unavailableBackoffMs\("error", true\);/);
  assert.match(g, /\(globalForGpu\.__gpuAppsSkipUntil \?\? 0\) > Date\.now\(\)/);
});
