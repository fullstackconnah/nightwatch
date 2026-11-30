import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// network.ts and jellyfin.ts import through the "@/" alias, which node:test cannot load:
// read their source, as network-copy.test.ts does.
const body = (file: string, fn: string): string =>
  readFileSync(new URL(file, import.meta.url), "utf8").split(fn)[1]?.split("\n}\n")[0] ?? "";

test("an unreadable byte counter is kept as null (unknown), never 0 B and never a dropped row", () => {
  const parser = body("./network.ts", "function parseNetDevFull");
  assert.doesNotMatch(parser, /\) continue; \/\/ unreadable/);
  assert.match(parser, /Number\.isFinite\(rxBytes\) \? rxBytes : null/);
  assert.match(parser, /Number\.isFinite\(txBytes\) \? txBytes : null/);
  const row = body("./network.ts", "const counters = ctx.devCounters");
  assert.match(row, /rxBytes: counters\?\.rxBytes \?\? null/);
  assert.match(row, /txBytes: counters\?\.txBytes \?\? null/);
  const types = readFileSync(new URL("./types/network.ts", import.meta.url), "utf8");
  assert.match(types, /rxBytes: number \| null;/);
  assert.match(types, /txBytes: number \| null;/);
});

test("telemetry emits no interface rate on a tick without a previous known counter", () => {
  const tick = body("./telemetry.ts", "for (const [name, curr] of Object.entries(ifaceCounters))");
  assert.match(tick, /if \(!p\) continue/);
});

test("a Transcode with no TranscodingInfo yet ranks 0, level with video transcodes and ahead of audio-only", () => {
  const rank = body("./jellyfin.ts", "function sortRank");
  assert.match(rank, /isVideoTranscode\) return 0/);
  assert.match(rank, /playMethod === "Transcode"\) return 0/);
  assert.match(rank, /isAudioTranscode\) return 1/);
  assert.ok(rank.indexOf("isAudioTranscode) return 1") < rank.indexOf('playMethod === "Transcode"')); // audio-only is checked first, or it would rank 0
  assert.ok(rank.indexOf('playMethod === "Transcode"') < rank.indexOf("return 2"));
});
