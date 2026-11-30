import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// network.ts and jellyfin.ts import through the "@/" alias, which node:test cannot load:
// read their source, as network-copy.test.ts does.
const body = (file: string, fn: string): string =>
  readFileSync(new URL(file, import.meta.url), "utf8").split(fn)[1]?.split("\n}\n")[0] ?? "";

test("an unreadable byte counter skips the row instead of reading as 0 B", () => {
  const parser = body("./network.ts", "function parseNetDevFull");
  assert.match(parser, /!Number\.isFinite\(rxBytes\) \|\| !Number\.isFinite\(txBytes\)\) continue/);
  assert.doesNotMatch(parser, /rxBytes: Number\(cols\[0\]\) \|\| 0/);
  assert.doesNotMatch(parser, /txBytes: Number\(cols\[8\]\) \|\| 0/);
});

test("a Transcode with no TranscodingInfo yet ranks 1, ahead of direct play", () => {
  const rank = body("./jellyfin.ts", "function sortRank");
  assert.match(rank, /isVideoTranscode\) return 0/);
  assert.match(rank, /isAudioTranscode\) return 1/);
  assert.match(rank, /playMethod === "Transcode"\) return 1/);
  assert.ok(rank.indexOf('playMethod === "Transcode"') < rank.indexOf("return 2"));
});
