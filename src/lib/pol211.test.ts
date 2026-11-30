import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseNetDevFull } from "./net-dev-parse.ts";
import { sortRank, sortStreams } from "./transcode-sort.ts";
import type { TranscodeStream } from "./types/transcode.ts";

// network.ts imports through the "@/" alias, which node:test cannot load:
// the row and tick checks below still read their source, as network-copy.test.ts does.
const body = (file: string, fn: string): string =>
  readFileSync(new URL(file, import.meta.url), "utf8").split(fn)[1]?.split("\n}\n")[0] ?? "";

test("an unreadable byte counter is kept as null (unknown), never 0 B and never a dropped row", () => {
  const content = [
    "Inter-|   Receive                                                |  Transmit",
    " face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed",
    "  eth0: 1000 11 12 13 0 0 0 0 2000 21 22 23 0 0 0 0",
    "  eth1: abc 5 6 7 0 0 0 0 xyz 8 9 10 0 0 0 0",
    "garbage line without a colon",
  ].join("\n");
  const m = parseNetDevFull(content);
  assert.deepEqual([...m.keys()], ["eth0", "eth1"]);
  assert.deepEqual(m.get("eth0"), {
    rxBytes: 1000, rxPackets: 11, rxErrors: 12, rxDropped: 13,
    txBytes: 2000, txPackets: 21, txErrors: 22, txDropped: 23,
  });
  const bad = m.get("eth1")!;
  assert.equal(bad.rxBytes, null);
  assert.equal(bad.txBytes, null);
  assert.equal(bad.rxPackets, 5);
  const row = body("./network.ts", "const counters = ctx.devCounters");
  assert.match(row, /rxBytes: counters\?\.rxBytes \?\? null/);
  assert.match(row, /txBytes: counters\?\.txBytes \?\? null/);
  const types = readFileSync(new URL("./types/network.ts", import.meta.url), "utf8");
  assert.match(types, /rxBytes: number \| null;/);
  assert.match(types, /txBytes: number \| null;/);
});

test("an unreadable counter row has packets falling back to 0", () => {
  const m = parseNetDevFull("h1\nh2\n  lo: x y z w 0 0 0 0 q r s t 0 0 0 0\n");
  assert.deepEqual(m.get("lo"), {
    rxBytes: null, rxPackets: 0, rxErrors: 0, rxDropped: 0,
    txBytes: null, txPackets: 0, txErrors: 0, txDropped: 0,
  });
});

test("telemetry emits no interface rate on a tick without a previous known counter", () => {
  const tick = body("./telemetry.ts", "for (const [name, curr] of Object.entries(ifaceCounters))");
  assert.match(tick, /if \(!p\) continue/);
});

const stream = (id: string, o: Partial<TranscodeStream>): TranscodeStream => ({
  id, title: id, user: null, client: null, device: null, playMethod: "DirectPlay",
  isVideoTranscode: false, isAudioTranscode: false, hardwareAccel: false, hardwareAccelType: null,
  videoFrom: null, videoTo: null, audioFrom: null, audioTo: null,
  width: null, height: null, bitrate: null, fps: null, completionPct: null, reasons: [], ...o,
});

test("a Transcode with no TranscodingInfo yet ranks 0, level with video transcodes and ahead of audio-only", () => {
  const direct = stream("direct", {});
  const audio = stream("audio", { playMethod: "Transcode", isAudioTranscode: true });
  const starting = stream("starting", { playMethod: "Transcode" });
  const video = stream("video", { playMethod: "Transcode", isVideoTranscode: true });
  assert.deepEqual([video, starting, audio, direct].map(sortRank), [0, 0, 1, 2]);
  assert.deepEqual(sortStreams([direct, audio, starting, video]).map((s) => s.id), ["starting", "video", "audio", "direct"]);
});
