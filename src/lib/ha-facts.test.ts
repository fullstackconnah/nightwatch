import test from "node:test";
import assert from "node:assert/strict";
import { canNudge, doorbellAgeSec, lockState, nudgedRange, nudgedTemp } from "./ha-facts.ts";

test("lockState: unknown and unavailable are not available; known states are", () => {
  assert.deepEqual(lockState("unknown"), { state: "unknown", available: false });
  assert.deepEqual(lockState("unavailable"), { state: "unavailable", available: false });
  assert.deepEqual(lockState("locked"), { state: "locked", available: true });
  assert.deepEqual(lockState("something-new"), { state: "unknown", available: false });
});

const NOW = Date.parse("2026-11-26T00:00:00.000Z");
test("doorbellAgeSec: past is its age, small future skew clamps to 0, a far-future time is no event", () => {
  assert.equal(doorbellAgeSec(NOW - 12_000, NOW), 12);
  assert.equal(doorbellAgeSec(NOW + 5_000, NOW), 0);
  assert.equal(doorbellAgeSec(NOW + 60_000, NOW), 0);
  assert.equal(doorbellAgeSec(NOW + 61_000, NOW), null);
  assert.equal(doorbellAgeSec(NOW + 10 * 60_000, NOW), null);
  assert.equal(doorbellAgeSec(NaN, NOW), null);
});

test("nudgedTemp: the optimistic value rounds to a half degree like the server", () => {
  assert.equal(nudgedTemp(21.3, 0.5), 22);
  assert.equal(nudgedTemp(21, 0.5), 21.5);
  assert.equal(nudgedTemp(21, -0.5), 20.5);
});

test("canNudge: off-grid limits disable a tap that would pass them, single or range", () => {
  const lim = { minTemp: 16, maxTemp: 29.7, targetTempStep: 0.5, unit: "°C" };
  assert.equal(canNudge(29.5, 29.5, 0.5, lim), true); // a single target follows the server clamp: 29.5 + 0.5 lands on 29.7
  assert.equal(nudgedTemp(29.5, 0.5, lim), 29.7);
  assert.equal(canNudge(29.7, 29.7, 0.5, lim), false); // at the limit itself
  assert.equal(canNudge(25, 29.5, 0.5, lim), false); // a range keeps the full-step rule
  assert.deepEqual(nudgedRange(25, 29.5, 0.5, lim), { low: 25, high: 29.5 }); // width unchanged
  assert.equal(canNudge(29, 29, 0.5, lim), true);
  assert.equal(canNudge(16.2, 16.2, -0.5, lim), true); // clamps to 16
  assert.equal(canNudge(16, 16, -0.5, lim), false);
  assert.equal(canNudge(16.5, 16.5, -0.5, lim), true);
  assert.equal(canNudge(20, 29, 0.5, lim), true);
  assert.equal(canNudge(20, 29.5, 0.5, lim), false); // one end blocks the whole range
  assert.equal(canNudge(30, 30, 1, { maxTemp: 30, targetTempStep: 1 }), false); // exact limit
  assert.equal(canNudge(21, 21, 0.5, {}), true); // no limits known
});

test("nudgedRange: both ends move one step together or not at all", () => {
  const lim = { minTemp: 16, maxTemp: 29.7, targetTempStep: 0.5, unit: "°C" };
  assert.deepEqual(nudgedRange(20, 29.5, 0.5, lim), { low: 20, high: 29.5 }); // width unchanged at the limit
  assert.deepEqual(nudgedRange(20, 29, 0.5, lim), { low: 20.5, high: 29.5 });
  assert.deepEqual(nudgedRange(16.2, 24, -0.5, lim), { low: 16.2, high: 24 });
});
