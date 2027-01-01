import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { register } from "node:module";
import { afterEach, beforeEach, describe, it } from "node:test";

// ha.ts imports "@/lib/..." which plain node cannot resolve; map it for this process only.
const SRC = new URL("../", import.meta.url).href;
register("data:text/javascript," + encodeURIComponent(`
const SRC = ${JSON.stringify(SRC)};
export async function resolve(s, c, next) {
  if (s.startsWith("@/")) return next(SRC + s.slice(2) + ".ts", c);
  if (s.startsWith(".") && !/\\.[a-z]+$/.test(s)) {
    try { return await next(s, c); } catch { return next(s + ".ts", c); }
  }
  return next(s, c);
}`));
const { handleLightsAction, handleLightsGet, readKioskLights, resetKioskLightsState } = await import("./kiosk-lights-store.ts");

const realFetch = globalThis.fetch;
const savedDataDir = process.env.DATA_DIR;
let dir = "";
let hidden: Set<string> | null;
const file = () => path.join(dir, "kiosk-lights.json");
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const now = 1_000_000_000_000;

const send = (action: string, body: unknown, at = now) => {
  const text = JSON.stringify(body);
  return handleLightsAction(action, { body: text, contentLength: 0, hidden: async () => hidden, now: at });
};
const name = (entityId: string, value: string) => send("light", { entityId, name: value });

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kiosk-lights-"));
  process.env.DATA_DIR = dir;
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ homeassistant: { url: "http://ha.invalid:8123", token: "test-token" } }));
  hidden = new Set(["light.hidden"]);
  resetKioskLightsState();
  const attributes = { supported_color_modes: ["color_temp"], min_color_temp_kelvin: 2200, max_color_temp_kelvin: 5000 };
  globalThis.fetch = (async () =>
    Response.json(["light.a", "light.b", "light.hidden"].map((entity_id) => ({ entity_id, state: "on", attributes })))) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  if (savedDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = savedDataDir;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("kiosk lights store", () => {
  it("saves, answers with the whole document, and reads it back from disk", async () => {
    const r = await name("light.a", "Desk");
    assert.equal(r.status, 200);
    const doc = { v: 1, lights: { "light.a": { name: "Desk" } }, order: [], moods: [], schedules: [], timers: {}, engine: false };
    assert.deepEqual(r.json, doc);
    resetKioskLightsState();
    assert.deepEqual((await handleLightsGet()).json, doc);
  });
  it("a corrupt file is kept aside (last 3) and reported", async () => {
    for (let i = 0; i < 4; i++) {
      fs.writeFileSync(file(), "{nope");
      resetKioskLightsState();
      assert.deepEqual((await handleLightsGet()).json, { v: 1, lights: {}, order: [], moods: [], schedules: [], timers: {}, engine: false, recovered: true });
      await new Promise((r) => setTimeout(r, 5)); // the kept name is a timestamp
    }
    assert.equal(fs.readdirSync(dir).filter((n) => n.includes(".corrupt.")).length, 3);
  });
  it("two writes at once both land", async () => {
    await Promise.all([name("light.a", "One"), name("light.b", "Two")]);
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(file(), "utf8")).lights).sort(), ["light.a", "light.b"]);
  });
  it("writes unknown top-level keys back unchanged and does not serve them", async () => {
    const later = [{ id: "s1" }];
    fs.writeFileSync(file(), JSON.stringify({ v: 1, lights: {}, order: [], moods: [], later, ramps: {}, resume: { "light.a": 5 } }));
    const r = await name("light.a", "Desk");
    for (const key of ["later", "ramps", "sun", "resume"]) assert.equal(key in (r.json as object), false, key);
    assert.deepEqual(JSON.parse(fs.readFileSync(file(), "utf8")).later, later);
  });
  it("sets armedFrom itself, refuses it from a client, and removes a gone light's schedule", async () => {
    const put = { create: true, id: id(1), entityId: "light.a", on: true, days: [1], at: { kind: "time", hhmm: "06:30" }, do: { turn: "on", pct: 50 }, fadeMin: 0 };
    for (const extra of [{ armedFrom: 1 }, { lastDate: "2027-01-01" }, { missed: null }, { fadeMin: 1 }, { days: [] }, { at: { kind: "sunset", offsetMin: 10 } }]) {
      assert.equal((await send("schedule-put", { ...put, ...extra })).status, 400, JSON.stringify(extra));
    }
    assert.equal((await send("schedule-put", { ...put, entityId: "light.hidden" })).status, 400);
    assert.equal((await send("schedule-put", put)).status, 200);
    const saved = () => JSON.parse(fs.readFileSync(file(), "utf8")).schedules;
    assert.equal(saved()[0].armedFrom, now);
    globalThis.fetch = (async () => Response.json([])) as typeof fetch;
    assert.equal((await send("schedule-put", { ...put, create: false, on: false })).status, 200);
    assert.equal((await send("schedule-remove", { id: id(1) })).status, 200);
    assert.deepEqual(saved(), []);
    assert.equal((await send("timer", { entityId: "light.a", minutes: null })).status, 200);
  });
  it("an unreadable file answers 503 and reads as no settings", async () => {
    fs.mkdirSync(file());
    assert.equal((await handleLightsGet()).status, 503);
    assert.equal((await name("light.a", "x")).status, 503);
    assert.equal(await readKioskLights(), null);
  });
  it("an unreadable registry refuses a save and a mood", async () => {
    assert.equal((await send("mood-put", { create: true, id: id(1), name: "Calm", set: { "light.a": {} } })).status, 200);
    const before = fs.readFileSync(file(), "utf8");
    hidden = null;
    assert.equal((await name("light.a", "x")).status, 503);
    assert.equal((await send("mood-apply", { id: id(1) })).status, 503);
    assert.equal(fs.readFileSync(file(), "utf8"), before);
  });
  it("refuses an unknown action, an over-cap body, bad JSON and the 41st write in a minute", async () => {
    assert.equal((await send("nope", {})).status, 404);
    assert.deepEqual((await handleLightsAction("light", { body: "x".repeat(2049), contentLength: 0, hidden: async () => hidden, now })).json, { error: "too_large" });
    assert.deepEqual((await handleLightsAction("light", { body: "{", contentLength: 0, hidden: async () => hidden, now })).json, { error: "bad_json" });
    for (let i = 0; i < 40; i++) assert.equal((await name("light.a", "x")).status, 200);
    assert.equal((await name("light.a", "x")).status, 429);
    assert.equal((await send("light", { entityId: "light.a", name: "y" }, now + 61_000)).status, 200);
  });
});

it("loads a malformed `groups` as none and keeps the rest of the file", async () => {
  const moods = [{ id: id(1), name: "Late", set: { "light.a": { on: false } } }];
  const schedules = [{ id: id(2) }];
  for (const groups of [null, [], "x", { "light.a": "light.b" }, { "light.a": ["light.b", 1] }]) {
    resetKioskLightsState();
    fs.writeFileSync(file(), JSON.stringify({ v: 1, moods, schedules, groups }));
    const doc = await readKioskLights();
    assert.deepEqual([doc?.moods, doc?.schedules, doc?.groups], [moods, schedules, undefined], JSON.stringify(groups));
    assert.deepEqual(fs.readdirSync(dir).filter((n) => n.includes(".corrupt.")), []);
  }
});

describe("the recovered notice", () => {
  const corrupt = async () => {
    fs.writeFileSync(file(), "{nope");
    assert.equal(((await handleLightsGet()).json as { recovered?: boolean }).recovered, true);
  };
  it("clears after a successful write", async () => {
    await corrupt();
    const r = await name("light.a", "Desk");
    assert.equal(r.status, 200);
    assert.equal("recovered" in (r.json as object), false);
    assert.equal("recovered" in ((await handleLightsGet()).json as object), false);
  });
  it("stays set when the write fails", async () => {
    await corrupt();
    fs.mkdirSync(file()); // the rename over a directory fails
    assert.equal((await name("light.a", "Desk")).status, 503);
    assert.equal(((await handleLightsGet()).json as { recovered?: boolean }).recovered, true);
  });
});
