import test from "node:test";
import assert from "node:assert/strict";
import { createNetRateReader, withVitalsDeadline } from "./host-metrics-pure.ts";
import { kioskVitals } from "./kiosk-vitals-view.ts";

const netDev = (rx: number, tx: number) =>
  ["Inter-|   Receive", " face |bytes    packets", `  eth0: ${rx} 1 0 0 0 0 0 0 ${tx} 1 0 0 0 0 0 0`].join("\n");
let file = netDev(1000, 2000);
let clock = 1_000_000;
const readHostNetDev = createNetRateReader(() => file, () => clock);

test("H209-1: first /proc/net/dev sample is unmeasured, not 0 B/s", () => {
  assert.deepEqual(readHostNetDev(), { rate: null });
});

test("H209-1: a second sample gives a rate", () => {
  clock += 2000;
  file = netDev(11_000, 12_000);
  assert.deepEqual(readHostNetDev(), { rate: { rxPerSec: 5000, txPerSec: 5000 } });
});

test("H209-1: a clock that did not advance is unmeasured", () => {
  assert.deepEqual(readHostNetDev(), { rate: null });
});

test("H209-1: unreadable net/dev stays null so the caller falls back to si", () => {
  file = "garbage";
  assert.equal(readHostNetDev(), null);
});

test("H209-1: kioskVitals passes a null network through", () => {
  const base = {
    hostname: "h", os: "o", uptimeSeconds: 1,
    cpu: { percent: 1, cores: 1, model: "m", loadAvg: [0] },
    memory: { total: 1, used: 1, available: 0, percent: 100 },
    disk: [], tempC: null, ts: 1,
  };
  assert.equal(kioskVitals({ ...base, network: null }).network, null);
  assert.deepEqual(kioskVitals({ ...base, network: { rxPerSec: 1, txPerSec: 2 } }).network, { rxPerSec: 1, txPerSec: 2 });
});

test("H209-2: the deadline rejects a never-settling read and passes a fast one", async () => {
  await assert.rejects(withVitalsDeadline(new Promise(() => {}), 30), /timed out/);
  assert.equal(await withVitalsDeadline(Promise.resolve(7), 30), 7);
});

test("H209-3: a fast resolve clears the deadline timer", async () => {
  const realSet = globalThis.setTimeout;
  const realClear = globalThis.clearTimeout;
  const set: unknown[] = [];
  const cleared: unknown[] = [];
  globalThis.setTimeout = ((fn: () => void, ms?: number) => {
    const t = realSet(fn, ms);
    set.push(t);
    return t;
  }) as typeof setTimeout;
  globalThis.clearTimeout = ((t: Parameters<typeof clearTimeout>[0]) => {
    cleared.push(t);
    realClear(t);
  }) as typeof clearTimeout;
  try {
    assert.equal(await withVitalsDeadline(Promise.resolve(1), 60_000), 1);
  } finally {
    globalThis.setTimeout = realSet;
    globalThis.clearTimeout = realClear;
  }
  assert.equal(set.length, 1);
  assert.deepEqual(cleared, set);
});
