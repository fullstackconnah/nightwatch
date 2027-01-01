import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Ramp, Schedule } from "./kiosk-lights.ts";
import { mergeSun, rampLevel, rampStep, scheduleDue, zonedTime } from "./kiosk-lights-plan.ts";

process.env.TZ = "UTC";
const TZ = "Australia/Sydney";
const at = (iso: string) => Date.parse(iso);
const sched = (patch: Partial<Schedule> = {}): Schedule => ({
  id: "s", entityId: "light.a", on: true, days: [0, 1, 2, 3, 4, 5, 6], at: { kind: "time", hhmm: "06:30" },
  do: { turn: "off" }, fadeMin: 0, armedFrom: 0, ...patch,
});

describe("household time", () => {
  it("is Sydney's even when the process is UTC", () => {
    assert.equal(zonedTime("2027-01-05", "06:30", TZ), at("2027-01-04T19:30:00Z"));
  });
  it("runs a skipped time at the first minute after the gap", () => {
    assert.equal(zonedTime("2026-10-04", "02:30", TZ), at("2026-10-03T16:00:00Z"));
    const s = sched({ at: { kind: "time", hhmm: "02:30" } });
    assert.deepEqual(scheduleDue(s, at("2026-10-03T16:00:00Z"), TZ, []), { kind: "run", date: "2026-10-04" });
  });
  it("runs a repeated time once, the first time", () => {
    const s = sched({ at: { kind: "time", hhmm: "02:30" } });
    assert.equal(zonedTime("2027-04-04", "02:30", TZ), at("2027-04-03T15:30:00Z"));
    assert.equal(scheduleDue({ ...s, lastDate: "2027-04-04" }, at("2027-04-03T16:30:00Z"), TZ, []), null);
  });
});

describe("schedule due", () => {
  const now = at("2027-01-04T19:30:00Z"); // Tue 6:30
  it("ignores a time before it was saved", () => {
    assert.equal(scheduleDue(sched({ armedFrom: now + 300_000, lastDate: "2027-01-04" }), now + 310_000, TZ, []), null);
  });
  it("runs 9 minutes late, misses at 11", () => {
    assert.equal(scheduleDue(sched({ armedFrom: 1 }), now + 9 * 60_000, TZ, [])?.kind, "run");
    assert.equal(scheduleDue(sched({ armedFrom: 1 }), now + 11 * 60_000, TZ, [])?.kind, "missed");
  });
  it("keeps to its days", () => {
    assert.equal(scheduleDue(sched({ days: [1], armedFrom: now - 60_000 }), now, TZ, []), null);
    assert.equal(scheduleDue(sched({ days: [2], armedFrom: now - 60_000 }), now, TZ, [])?.kind, "run");
  });
  it("carries a sunset offset over midnight, on the sunset's day", () => {
    const s = sched({ days: [2], at: { kind: "sunset", offsetMin: 120 }, armedFrom: 1 });
    const sun = [{ date: "2027-01-05", sunrise: "2027-01-05T05:50", sunset: "2027-01-05T22:30" }];
    assert.deepEqual(scheduleDue(s, at("2027-01-05T13:30:00Z"), TZ, sun), { kind: "run", date: "2027-01-05" }); // 00:30 Wed
  });
  it("uses sun times up to 7 days old, not 8", () => {
    const s = sched({ at: { kind: "sunrise", offsetMin: 0 }, armedFrom: 1 });
    const now = at("2027-01-04T19:00:00Z"); // 6:00 on the 5th
    const old = (date: string) => [{ date, sunrise: `${date}T06:00`, sunset: `${date}T20:00` }];
    assert.deepEqual(scheduleDue({ ...s, lastDate: "2027-01-04" }, now, TZ, old("2026-12-29")), { kind: "run", date: "2027-01-05" });
    assert.deepEqual(scheduleDue({ ...s, lastDate: "2027-01-04" }, now, TZ, old("2026-12-28")), { kind: "sun", date: "2027-01-05" });
  });
  it("merges sun days and reports no change", () => {
    const day = { date: "2027-01-05", sunrise: "2027-01-05T05:50", sunset: "2027-01-05T20:10" };
    assert.deepEqual(mergeSun([], [day], "2027-01-05"), [day]);
    assert.equal(mergeSun([day], [day], "2027-01-05"), null);
  });
});

describe("ramp steps", () => {
  const ramp: Ramp = { source: "schedule", from: 1, to: 81, startAt: 0, endAt: 80_000, thenOff: false, related: [] };
  const light = (pct: number | null, on = true) => ({ on, pct, dimmable: true });
  it("follows the clock", () => {
    assert.equal(rampLevel(ramp, 40_000), 41);
    assert.deepEqual(rampStep(ramp, light(21), 21, 40_000), { kind: "write", level: 41 });
    assert.deepEqual(rampStep(ramp, light(41), 41, 40_000), { kind: "wait" });
    assert.deepEqual(rampStep(ramp, light(81), 81, 80_000), { kind: "finish" });
  });
  it("lets people win", () => {
    assert.deepEqual(rampStep(ramp, light(60), 21, 40_000), { kind: "drop", dimmed: true });
    assert.deepEqual(rampStep(ramp, light(null, false), 21, 40_000), { kind: "drop", dimmed: false });
  });
  it("after a restart accepts a level between the start and the clock's", () => {
    assert.deepEqual(rampStep(ramp, light(20), undefined, 40_000), { kind: "write", level: 41 });
    assert.equal(rampStep(ramp, light(70), undefined, 40_000).kind, "drop");
    assert.equal(rampStep(ramp, light(null, false), undefined, 40_000).kind, "drop");
  });
  it("does not call an off light a person before the first write", () => {
    assert.deepEqual(rampStep(ramp, light(null, false), null, 0), { kind: "write", level: 1 });
  });
});

describe("a bulb with a brightness floor", () => {
  const down: Ramp = { source: "timer", from: 60, to: 1, startAt: 0, endAt: 60_000, thenOff: true, related: [] };
  const reads = (pct: number) => ({ on: true, pct, dimmable: true });
  it("is not a person at 10 or lower on a fade to off", () => {
    assert.equal(rampStep(down, reads(5), 1, 60_000).kind, "finish");
    assert.equal(rampStep(down, reads(40), 30, 59_000).kind, "drop");
  });
});
