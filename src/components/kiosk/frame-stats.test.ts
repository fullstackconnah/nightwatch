import test from "node:test";
import assert from "node:assert/strict";
import { frameStats } from "./frame-stats.ts";

test("frameStats: steady 60", () => {
  const s = frameStats(Array.from({ length: 61 }, (_, i) => (i * 1000) / 60));
  assert.equal(Math.round(s!.fps), 60);
  assert.equal(Math.round(s!.longestMs), 17);
});

test("frameStats: one 80 ms gap", () => {
  const s = frameStats([0, 20, 40, 120, 140]);
  assert.equal(s!.longestMs, 80);
  assert.equal(Math.round(s!.fps), 29);
});

test("frameStats: fewer than two frames", () => {
  assert.equal(frameStats([]), null);
  assert.equal(frameStats([5]), null);
});
