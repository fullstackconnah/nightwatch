import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { register } from "node:module";
import { afterEach, beforeEach, describe, it } from "node:test";

// ha.ts imports "@/lib/..."; map it for this process only (same loader as ha-action-401.test.ts).
const SRC = new URL("../", import.meta.url).href;
register("data:text/javascript," + encodeURIComponent(`
const SRC = ${JSON.stringify(SRC)};
export async function resolve(s, c, next) {
  if (s.startsWith("@/")) return next(SRC + s.slice(2) + ".ts", c);
  if (s.startsWith(".") && !/\.[a-z]+$/.test(s)) {
    try { return await next(s, c); } catch { return next(s + ".ts", c); }
  }
  return next(s, c);
}`));
const { performHaAction } = await import("./ha.ts");
const { nudgedTemp, tempStep } = await import("./ha-facts.ts");

const realFetch = globalThis.fetch;
const savedDataDir = process.env.DATA_DIR;
let dir = "";
let posts: { url: string; body: Record<string, unknown> }[] = [];

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ha-hunt181-"));
  process.env.DATA_DIR = dir;
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ homeassistant: { url: "http://ha.invalid:8123", token: "test-token" } }));
  posts = [];
});
afterEach(() => {
  globalThis.fetch = realFetch;
  if (savedDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = savedDataDir;
  fs.rmSync(dir, { recursive: true, force: true });
});

/** HA answers GET /api/states/<id> with `state`, and records every service POST. */
function fakeHa(state: { state?: string; attributes?: Record<string, unknown> }) {
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    if (init?.method === "POST") {
      posts.push({ url: String(url), body: JSON.parse(String(init.body ?? "{}")) });
      return new Response("[]", { status: 200 });
    }
    return new Response(JSON.stringify({ state: "heat", attributes: {}, ...state }), { status: 200 });
  }) as typeof fetch;
}
const nudge = (delta: number) => performHaAction({ entityId: "climate.ac", action: "nudge_temp", delta });

describe("181-2 thermostat step and limits", () => {
  it("rounds to the entity's own step", async () => {
    fakeHa({ attributes: { temperature: 21, target_temp_step: 1 } });
    assert.equal((await nudge(0.5)).ok, true);
    assert.deepEqual(posts[0]?.body.temperature, 22); // 21.5 snaps to the whole-degree grid
  });
  it("falls back to 0.5 for C and 1 for F when the step is missing or not positive", () => {
    assert.equal(tempStep(null, "°C"), 0.5);
    assert.equal(tempStep(0, null), 0.5);
    assert.equal(tempStep(-1, "°F"), 1);
    assert.equal(tempStep(null, "°F"), 1);
    assert.equal(tempStep(0.1, "°F"), 0.1);
  });
  it("does not exceed max_temp, and at the limit sends nothing", async () => {
    fakeHa({ attributes: { temperature: 30, max_temp: 30, min_temp: 16, target_temp_step: 1 } });
    const r = await nudge(1);
    assert.equal(r.ok, false);
    assert.equal(r.status, "invalid");
    assert.equal(posts.length, 0);
  });
  it("clamps a nudge that would pass the limit, and honours min_temp", async () => {
    fakeHa({ attributes: { temperature: 16.5, min_temp: 16, target_temp_step: 1 } });
    assert.equal((await nudge(-1)).ok, true);
    assert.equal(posts[0]?.body.temperature, 16);
  });
  it("a range thermostat uses the same step and limits", async () => {
    fakeHa({ attributes: { target_temp_low: 20, target_temp_high: 24, target_temp_step: 1 } });
    assert.equal((await nudge(0.5)).ok, true);
    assert.deepEqual([posts[0]?.body.target_temp_low, posts[0]?.body.target_temp_high], [21, 25]);
    posts = [];
    // off the edge by less than the tap: both ends stay put, the band never changes width
    fakeHa({ attributes: { target_temp_low: 20, target_temp_high: 29.5, max_temp: 30, min_temp: 16, target_temp_step: 0.5 } });
    assert.equal((await nudge(1)).ok, false);
    assert.equal(posts.length, 0);
    posts = [];
    fakeHa({ attributes: { target_temp_low: 20.5, target_temp_high: 30, max_temp: 30, target_temp_step: 0.5 } });
    assert.equal((await nudge(0.5)).ok, false); // high at max: nothing moves
    assert.equal(posts.length, 0);
    fakeHa({ attributes: { target_temp_low: 16.5, target_temp_high: 25, min_temp: 16, target_temp_step: 0.5 } });
    assert.equal((await nudge(-1)).ok, false);
    assert.equal(posts.length, 0);
    posts = [];
    fakeHa({ attributes: { target_temp_low: 16, target_temp_high: 24.5, min_temp: 16, target_temp_step: 0.5 } });
    assert.equal((await nudge(-1)).ok, false);
    assert.equal(posts.length, 0);
    posts = [];
    fakeHa({ attributes: { target_temp_low: 30, target_temp_high: 30, max_temp: 30, target_temp_step: 1 } });
    assert.equal((await nudge(1)).ok, false);
    assert.equal(posts.length, 0);
  });
  it("the optimistic number follows the same rule and stays within the limits", () => {
    const lim = { minTemp: 16, maxTemp: 30, targetTempStep: 1, unit: "°C" };
    assert.equal(nudgedTemp(29.5, 1, lim), 30);
    assert.equal(nudgedTemp(30, 1, lim), 30);
    assert.equal(nudgedTemp(21, 1, { ...lim, targetTempStep: null }), 22);
  });
});

describe("181-3 an unknown lock cannot be locked", () => {
  for (const raw of ["unavailable", "unknown", "garbled"]) {
    it(`${raw} lock: invalid, no service call`, async () => {
      fakeHa({ state: raw });
      const r = await performHaAction({ entityId: "lock.front", action: "lock" });
      assert.equal(r.ok, false);
      assert.equal(r.status, "invalid");
      assert.equal(posts.length, 0);
    });
  }
  it("a locked lock can still be unlocked", async () => {
    fakeHa({ state: "locked" });
    assert.equal((await performHaAction({ entityId: "lock.front", action: "unlock" })).ok, true);
    assert.match(posts[0]?.url ?? "", /services\/lock\/unlock$/);
  });
});

describe("181-2 a kiosk half-degree delta on a whole-degree entity", () => {
  it("still moves one step each way", () => {
    const lim = { targetTempStep: 1, unit: "°C" };
    assert.equal(nudgedTemp(21, 0.5, lim), 22);
    assert.equal(nudgedTemp(21, -0.5, lim), 20);
  });
});

describe("190 set_temp refuses out-of-range values", () => {
  const setTemp = (temperature: number) => performHaAction({ entityId: "climate.ac", action: "set_temp", temperature });
  it("passes an in-range value through unchanged", async () => {
    fakeHa({ attributes: { min_temp: 16, max_temp: 30 } });
    assert.equal((await setTemp(22)).ok, true);
    assert.equal(posts[0]?.body.temperature, 22);
  });
  it("accepts exactly min and exactly max", async () => {
    fakeHa({ attributes: { min_temp: 16, max_temp: 30 } });
    for (const t of [16, 30]) assert.equal((await setTemp(t)).ok, true);
    assert.deepEqual(posts.map((p) => p.body.temperature), [16, 30]);
  });
  it("the assistant climate.temp case speaks the refusal detail", () => {
    // No route harness exists; assert on source like the sibling route tests.
    const src = fs.readFileSync(new URL("../app/kiosk/api/assistant/route.ts", import.meta.url), "utf8");
    const block = src.slice(src.indexOf('case "climate.temp"'), src.indexOf('case "climate.mode"'));
    assert.match(block, /r\.status === "invalid" && r\.detail \? r\.detail/);
  });
  it("refuses above max and below min with no service call, never clamping", async () => {
    fakeHa({ attributes: { min_temp: 16, max_temp: 30 } });
    for (const t of [35, 10]) {
      const r = await setTemp(t);
      assert.equal(r.ok, false);
      assert.equal(r.status, "invalid");
      assert.equal(r.detail, "Set a temperature between 16° and 30°.");
    }
    assert.equal(posts.length, 0);
  });
  it("passes through when the entity reports no limits", async () => {
    fakeHa({ attributes: {} });
    assert.equal((await setTemp(35)).ok, true);
    assert.equal(posts[0]?.body.temperature, 35);
  });
  it("passes through when the state read fails (HA still validates)", async () => {
    globalThis.fetch = (async (_u: string | URL, init?: RequestInit) => {
      if (init?.method === "POST") { posts.push({ url: "", body: JSON.parse(String(init.body ?? "{}")) }); return new Response("[]", { status: 200 }); }
      return new Response("nope", { status: 500 });
    }) as typeof fetch;
    assert.equal((await setTemp(35)).ok, true);
    assert.equal(posts.length, 1);
  });
});
