import { test } from "node:test";
import assert from "node:assert/strict";
import { forecastDays } from "./disk-forecast.ts";

const H = 3_600_000;
const D = 24 * H;
const GB = 1e9;
const now = 100 * D;
const since = now - 10 * D;

/** Hourly points from `from` to `to` (hours before now), usage = base + perDay * elapsed days. */
function seg(fromH: number, toH: number, base: number, perDayGB: number) {
  const out: { t: number; usedBytes: number }[] = [];
  for (let h = fromH; h >= toH; h--) out.push({ t: now - h * H, usedBytes: base + (perDayGB * GB * (fromH - h)) / 24 });
  return out;
}

test("(a) steady 1 GB/day, 10 GB left -> 10 days", () => {
  assert.equal(forecastDays(seg(120, 0, 100 * GB, 1), 10 * GB, since, now), 10);
});

test("(b) growth, 32 GB drop, flat 30h -> null", () => {
  const pts = [...seg(150, 31, 100 * GB, 1), ...seg(30, 0, 100 * GB - 27 * GB, 0)];
  assert.equal(forecastDays(pts, 10 * GB, since, now), null);
});

test("(c) only the post-drop segment counts", () => {
  const pts = [...seg(150, 61, 100 * GB, 1), ...seg(60, 0, 70 * GB, 2)];
  assert.equal(forecastDays(pts, 20 * GB, since, now), 10);
});

test("(d) drop only 12h ago -> null", () => {
  const pts = [...seg(150, 13, 100 * GB, 1), ...seg(12, 0, 60 * GB, 2)];
  assert.equal(forecastDays(pts, 10 * GB, since, now), null);
});

test("(e) under 72h of recording -> null", () => {
  assert.equal(forecastDays(seg(120, 0, 100 * GB, 1), 10 * GB, now - 48 * H, now), null);
});

test("(f) shrinking usage -> null", () => {
  assert.equal(forecastDays(seg(120, 0, 100 * GB, -0.1), 10 * GB, since, now), null);
});

test("(g) 4000 days -> null, 0.3 days -> 1", () => {
  assert.equal(forecastDays(seg(120, 0, 100 * GB, 1), 4000 * GB, since, now), null);
  assert.equal(forecastDays(seg(120, 0, 100 * GB, 10), 3 * GB, since, now), 1);
});

test("(h) full disk (0 bytes left) -> null, not 1 day", () => {
  assert.equal(forecastDays(seg(120, 0, 100 * GB, 1), 0, since, now), null);
});
