import test from "node:test";
import assert from "node:assert/strict";
import { commitDate, newestFirst } from "./commit-order.ts";

test("a missing author date is null, not the 1970 epoch", () => {
  assert.equal(commitDate(undefined), null);
  assert.equal(commitDate(""), null);
  assert.equal(commitDate("2026-11-09T01:00:00Z"), "2026-11-09T01:00:00Z");
});

test("null-dated commits sort last", () => {
  const rows = [{ date: null }, { date: "2026-11-01T00:00:00Z" }, { date: "2026-11-05T00:00:00Z" }, { date: null }];
  assert.deepEqual(rows.sort(newestFirst()).map((r) => r.date), ["2026-11-05T00:00:00Z", "2026-11-01T00:00:00Z", null, null]);
});

test("an unparseable date sorts last, like null, among good dates", () => {
  const rows = [{ date: "2026-11-01T00:00:00Z" }, { date: "not a date" }, { date: "2026-11-05T00:00:00Z" }, { date: null }];
  assert.deepEqual(rows.sort(newestFirst()).map((r) => r.date).slice(0, 2), ["2026-11-05T00:00:00Z", "2026-11-01T00:00:00Z"]);
  assert.equal(newestFirst()({ date: "not a date" }, { date: null }), 0);
});

test("a future-dated commit ranks as now, not above everything", () => {
  const now = Date.parse("2026-11-10T00:00:00Z");
  const future = new Date(now + 86_400_000).toISOString();
  const further = new Date(now + 2 * 86_400_000).toISOString();
  const recent = new Date(now - 60_000).toISOString();
  assert.equal(newestFirst(now)({ date: future }, { date: further }), 0);
  const rows = [{ date: recent }, { date: further }, { date: future }];
  assert.deepEqual(rows.sort(newestFirst(now)).map((r) => r.date), [further, future, recent]);
});
