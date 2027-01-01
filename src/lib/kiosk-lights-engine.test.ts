import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { register } from "node:module";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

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
process.env.TZ = "UTC";
const store = await import("./kiosk-lights-store.ts");
const engine = await import("./kiosk-lights-engine.ts");

const realFetch = globalThis.fetch;
const savedDataDir = process.env.DATA_DIR;
const savedFlag = process.env.KIOSK_LIGHTS_ENGINE;
const file = () => path.join(dir, "kiosk-lights.json");
const stored = () => JSON.parse(fs.readFileSync(file(), "utf8"));
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const MIN = 60_000;
const SIX30 = Date.parse("2027-01-04T19:30:00Z"); // Tue 6:30 in Sydney

interface Fake { state: string; attributes: Record<string, unknown>; last_changed?: string }
let dir = "";
let ha: Record<string, Fake> = {};
let writes: [string, Record<string, unknown>][] = [];
let calls = 0;
let failWrites = false;
let failFor = new Set<string>();
let away = false;
let onRead: ((id: string) => Promise<void> | void) | null = null;
const hidden = new Set(["light.hidden"]);
const dimmable = { supported_color_modes: ["color_temp"], supported_features: 32, min_color_temp_kelvin: 2200, max_color_temp_kelvin: 5000 };
const pct = (p: number) => Math.round((p * 255) / 100);
const put = (entityId: string, level: number | null) => {
  ha[entityId].state = level === null ? "off" : "on";
  if (level !== null) ha[entityId].attributes.brightness = pct(level);
};

/** A group reads on when any member is, at the mean of the lit ones. */
const read = (key: string): Fake => {
  const members = ha[key].attributes.entity_id as string[] | undefined;
  if (!members) return ha[key];
  const lit = members.map((m) => ha[m]).filter((m) => m.state === "on");
  const brightness = lit.reduce((sum, m) => sum + (m.attributes.brightness as number), 0) / (lit.length || 1);
  return { state: lit.length ? "on" : "off", attributes: { ...ha[key].attributes, ...(lit.length && { brightness: Math.round(brightness) }) } };
};

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kiosk-engine-"));
  process.env.DATA_DIR = dir;
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ homeassistant: { url: "http://ha.invalid:8123", token: "test-token" }, display: { timezone: "Australia/Sydney" } }));
  store.resetKioskLightsState();
  engine.resetLightsEngine();
  writes = []; calls = 0; failFor = new Set(); failWrites = false; away = false; onRead = null;
  ha = {
    "light.a": { state: "off", attributes: { ...dimmable } },
    "light.plain": { state: "off", attributes: { supported_color_modes: ["onoff"] } },
    "light.hidden": { state: "on", attributes: { ...dimmable } },
  };
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    calls++;
    if (away) throw new Error("down");
    const p = new URL(String(url)).pathname;
    if (p === "/api/states") return Response.json(Object.keys(ha).map((entity_id) => ({ entity_id, ...read(entity_id) })));
    if (p.startsWith("/api/states/")) {
      const key = p.slice("/api/states/".length);
      await onRead?.(key);
      return key in ha ? Response.json(read(key)) : new Response("no", { status: 404 });
    }
    const { entity_id, ...data } = JSON.parse(String(init?.body));
    const service = p.split("/").pop()!;
    if (failWrites || failFor.has(entity_id)) return new Response("no", { status: 500 });
    writes.push([`${service} ${entity_id}`, data]);
    // A group forwards to its members, as Home Assistant's light group does.
    const on = read(entity_id).state === "on";
    for (const t of (ha[entity_id].attributes.entity_id as string[] | undefined) ?? [entity_id]) {
      if (service === "turn_off") put(t, null);
      else if (service === "toggle") put(t, on ? null : 100);
      else put(t, data.brightness_pct ?? 100);
    }
    return Response.json([]);
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  if (savedDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = savedDataDir;
  if (savedFlag === undefined) delete process.env.KIOSK_LIGHTS_ENGINE;
  else process.env.KIOSK_LIGHTS_ENGINE = savedFlag;
  fs.rmSync(dir, { recursive: true, force: true });
});

const tick = (now: number) => engine.tick(now, { hidden: async () => hidden, sun: async () => [] });
const send = async (action: string, body: unknown, now: number) => {
  const r = await store.handleLightsAction(action, { body: JSON.stringify(body), contentLength: 0, hidden: async () => hidden, now });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return r;
};
const schedule = (patch: Record<string, unknown> = {}, now = SIX30 - 5 * MIN) => send("schedule-put", {
  create: true, id: id(1), entityId: "light.a", on: true, days: [0, 1, 2, 3, 4, 5, 6], at: { kind: "time", hhmm: "06:30" },
  do: { turn: "on", pct: 80, kelvin: 2700 }, fadeMin: 0, ...patch,
}, now);
const fade = () => schedule({ fadeMin: 5 });
const timer = (minutes: number | null, now: number, entityId = "light.a") => send("timer", { entityId, minutes }, now);

describe("the engine flag", () => {
  it("is off unless exactly 1: no loop, no call, engine false", async () => {
    for (const flag of [undefined, "0", "true"]) {
      if (flag === undefined) delete process.env.KIOSK_LIGHTS_ENGINE;
      else process.env.KIOSK_LIGHTS_ENGINE = flag;
      assert.equal(engine.startLightsEngine(), false);
      assert.equal(((await store.handleLightsGet()).json as { engine: boolean }).engine, false);
    }
    assert.equal(calls, 0);
    process.env.KIOSK_LIGHTS_ENGINE = "1";
    assert.equal(((await store.handleLightsGet()).json as { engine: boolean }).engine, true);
  });
});

describe("schedules", () => {
  it("fires once, across a restart, with the exact call", async () => {
    await schedule();
    await tick(SIX30);
    assert.deepEqual(writes, [["turn_on light.a", { brightness_pct: 80, color_temp_kelvin: 2700, transition: 2 }]]);
    store.resetKioskLightsState(); engine.resetLightsEngine();
    await tick(SIX30 + MIN);
    assert.equal(writes.length, 1);
    assert.equal(stored().schedules[0].lastDate, "2027-01-05");
    assert.deepEqual(stored().ramps, {});
  });
  it("saved at 6:35 for 6:30 does not fire", async () => {
    await schedule({}, SIX30 + 5 * MIN);
    await tick(SIX30 + 5 * MIN + 1000);
    assert.deepEqual(writes, []);
  });
  it("runs 9 minutes late; 11 minutes late is missed", async () => {
    await schedule();
    await tick(SIX30 + 11 * MIN);
    assert.deepEqual(writes, []);
    assert.deepEqual(stored().schedules[0].missed, { date: "2027-01-05", reason: "server" });
    await schedule({ id: id(2) });
    await tick(SIX30 + 9 * MIN);
    assert.equal(writes.length, 1);
  });
  it("retries while Home Assistant is away, then records it", async () => {
    await schedule();
    away = true;
    await tick(SIX30);
    assert.equal(stored().schedules[0].lastDate, undefined);
    await tick(SIX30 + 11 * MIN);
    assert.equal(stored().schedules[0].missed.reason, "home_assistant");
  });
  it("retries a first write that failed", async () => {
    await schedule();
    failWrites = true;
    await tick(SIX30);
    failWrites = false;
    await tick(SIX30 + 15_000);
    assert.equal(writes.length, 1);
    assert.deepEqual(stored().ramps, {});
  });
  it("writes nothing when the save before the write fails", async () => {
    await schedule();
    await store.readKioskLights();
    fs.rmSync(file());
    fs.mkdirSync(file()); // the rename onto a directory fails
    await tick(SIX30);
    assert.deepEqual(writes, []);
  });
  it("keeps a user edit that lands during a tick", async () => {
    await schedule();
    onRead = async () => { onRead = null; await send("light", { entityId: "light.a", name: "Mine" }, SIX30); };
    await tick(SIX30);
    assert.equal(stored().lights["light.a"].name, "Mine");
    assert.equal(stored().schedules[0].lastDate, "2027-01-05");
  });
  it("never writes a hidden or vanished light", async () => {
    await schedule();
    const doc = stored();
    doc.schedules.push({ ...doc.schedules[0], id: id(2), entityId: "light.hidden" }, { ...doc.schedules[0], id: id(3), entityId: "light.nowhere" });
    doc.schedules.shift();
    doc.lights["light.hidden"] = { autoOffMin: 60 };
    fs.writeFileSync(file(), JSON.stringify(doc));
    store.resetKioskLightsState();
    ha["light.hidden"].last_changed = new Date(SIX30 - 600 * MIN).toISOString();
    await tick(SIX30);
    assert.deepEqual(writes, []);
  });
  it("an off light is left alone by a turn-off schedule", async () => {
    await schedule({ do: { turn: "off" }, fadeMin: 15 });
    await tick(SIX30);
    assert.deepEqual(writes, []);
  });
  it("switches a light that cannot dim off at the end of the fade", async () => {
    await schedule({ entityId: "light.plain", do: { turn: "off" }, fadeMin: 30 });
    ha["light.plain"].state = "on";
    await tick(SIX30);
    await tick(SIX30 + 20 * MIN);
    assert.deepEqual(writes, []);
    await tick(SIX30 + 30 * MIN);
    assert.deepEqual(writes, [["turn_off light.plain", {}]]);
  });
});

describe("fades", () => {
  it("steps by the clock, 5 s ticks, and ends on the target", async () => {
    await fade();
    assert.equal(await tick(SIX30), 5000);
    await tick(SIX30 + 150_000);
    await tick(SIX30 + 5 * MIN);
    assert.deepEqual(writes, [
      ["turn_on light.a", { brightness_pct: 1, color_temp_kelvin: 2700, transition: 2 }],
      ["turn_on light.a", { brightness_pct: 41, transition: 2 }],
      ["turn_on light.a", { brightness_pct: 80, transition: 2 }],
    ]);
    assert.deepEqual(stored().ramps, {});
  });
  for (const [name, level] of [["dims", 50], ["turns off", null]] as const) {
    it(`stops for good when a person ${name}`, async () => {
      await fade();
      await tick(SIX30);
      put("light.a", level);
      await tick(SIX30 + MIN);
      await tick(SIX30 + 5 * MIN);
      assert.equal(writes.length, 1);
      assert.deepEqual(stored().ramps, {});
    });
  }
  it("resumes at the clock's level after a restart", async () => {
    await fade();
    await tick(SIX30);
    store.resetKioskLightsState(); engine.resetLightsEngine();
    await tick(SIX30 + 150_000);
    assert.equal(writes[1][1].brightness_pct, 41);
  });
  it("does not write after a kiosk write lands between the read and the step", async () => {
    await fade();
    await tick(SIX30);
    onRead = async () => { onRead = null; await store.beforeKioskWrite(["light.a"], SIX30 + MIN); };
    await tick(SIX30 + MIN);
    assert.equal(writes.length, 1);
  });
  it("auto-off does not cut a running fade, and dimming does not restart it", async () => {
    await send("light", { entityId: "light.a", autoOffMin: 60 }, SIX30 - 5 * MIN);
    await fade();
    put("light.a", 30);
    ha["light.a"].last_changed = new Date(SIX30 - 90 * MIN).toISOString();
    await schedule({ id: id(2), fadeMin: 30 });
    await tick(SIX30);
    await tick(SIX30 + 15 * MIN);
    assert.ok(writes.every(([w]) => w.startsWith("turn_on")));
    await tick(SIX30 + 31 * MIN);
    put("light.a", 10); // dimmed by hand; last_changed stays
    await tick(SIX30 + 32 * MIN);
    assert.deepEqual(writes.at(-1), ["turn_off light.a", { transition: 2 }]);
  });
  it("does not clear the recovered warning when the engine saves", async () => {
    fs.writeFileSync(file(), "nonsense");
    await store.readKioskLights();
    await store.mutateLights((doc) => ({ ...doc, sun: [] }));
    assert.equal(((await store.handleLightsGet()).json as { recovered?: boolean }).recovered, true);
  });
});

describe("sun schedules", () => {
  const sunset = { at: { kind: "sunset", offsetMin: 0 } };
  const noon = Date.parse("2027-01-04T01:00:00Z");
  it("says it is waiting once, then runs when the times arrive", async () => {
    await schedule(sunset, noon);
    await tick(noon + MIN);
    assert.deepEqual(stored().schedules[0].missed, { date: "2027-01-04", reason: "sun" });
    const sun = [{ date: "2027-01-04", sunrise: "2027-01-04T05:50", sunset: "2027-01-04T20:10" }];
    const with_ = (now: number) => engine.tick(now, { hidden: async () => hidden, sun: async () => sun });
    await with_(noon + 2 * MIN);
    assert.equal(stored().schedules[0].missed, undefined);
    await with_(Date.parse("2027-01-04T09:10:00Z"));
    assert.equal(writes.length, 1);
    assert.deepEqual(stored().sun, sun);
    assert.equal(stored().schedules[0].missed, undefined);
  });
});

describe("groups", () => {
  it("a write to a member drops the group's fade", async () => {
    ha["light.pair"] = { state: "off", attributes: { ...dimmable, entity_id: ["light.a"] } };
    await schedule({ entityId: "light.pair", fadeMin: 5 });
    await tick(SIX30);
    assert.deepEqual(stored().ramps["light.pair"].related, ["light.a"]);
    await store.beforeKioskWrite(["light.a"], SIX30 + MIN);
    assert.deepEqual(stored().ramps, {});
  });
});

describe("group fades and members", () => {
  const T = SIX30;
  const pair = (a: number | null, b: number | null) => {
    ha["light.pair"] = { state: "off", attributes: { ...dimmable, entity_id: ["light.a", "light.b"] } };
    ha["light.b"] = { state: "off", attributes: { ...dimmable } };
    put("light.a", a); put("light.b", b);
  };
  const run = async (...mins: number[]) => { for (const m of mins) await tick(T + m * MIN); };
  const names = (from = 0) => writes.slice(from).map(([w]) => w);

  it("never lights a member that is off", async () => {
    pair(80, null);
    await timer(15, T, "light.pair");
    await run(10, 12, 15);
    assert.deepEqual(names().filter((w) => w === "turn_on light.pair" || w.endsWith("light.b")), []);
    assert.equal(names().at(-1), "turn_off light.pair");
    assert.equal(ha["light.b"].state, "off");
  });
  it("leaves a member switched off during a fade to off", async () => {
    pair(80, 80);
    await timer(15, T, "light.pair");
    await run(10, 11);
    put("light.b", null);
    const from = writes.length;
    await run(12, 13);
    assert.deepEqual([...new Set(names(from))], ["turn_on light.a"]);
  });
  it("leaves a member switched off during a fade up", async () => {
    pair(null, null);
    await schedule({ entityId: "light.pair", fadeMin: 5 });
    await run(0);
    assert.deepEqual(names(), ["turn_on light.pair"]);
    await run(1);
    put("light.b", null);
    const from = writes.length;
    await run(2, 3, 5);
    assert.deepEqual([...new Set(names(from))], ["turn_on light.a"]);
    assert.deepEqual(stored().ramps, {});
  });
  it("saves each lit member's level, and a group tap clears them", async () => {
    pair(80, 40);
    await timer(15, T, "light.pair");
    await run(10, 15);
    assert.deepEqual([stored().resume["light.a"], stored().resume["light.b"]], [80, 40]);
    await store.kioskToggle("light.pair");
    assert.deepEqual(stored().resume, {});
  });
  it("runs both of two single writes due together on a group and its member", async () => {
    pair(80, 80);
    await schedule({ entityId: "light.pair", do: { turn: "off" } });
    await schedule({ id: id(2), do: { turn: "on", pct: 30 } });
    await run(0);
    assert.deepEqual(names(), ["turn_off light.pair", "turn_on light.a"]);
  });
  it("after a restart, fades only the members on then", async () => {
    pair(80, 80);
    await timer(15, T, "light.pair");
    await run(10);
    put("light.b", null);
    engine.resetLightsEngine();
    const from = writes.length;
    await run(11, 12);
    assert.deepEqual([...new Set(names(from))], ["turn_on light.a"]);
  });
  for (const [first, second] of [["light.pair", "light.a"], ["light.a", "light.pair"]]) {
    it(`the newer fade wins: ${first} then ${second}`, async () => {
      pair(80, 80);
      await timer(15, T, first);
      await timer(15, T + 2 * MIN, second);
      await run(10, 12);
      // A member's fade only takes that member out of its group's; a group's ends its members'.
      const kept = first === "light.pair" ? [first, second] : [second];
      assert.deepEqual([Object.keys(stored().ramps), Object.keys(stored().timers)], [kept, kept]);
      if (first === "light.pair") assert.deepEqual(stored().ramps[first].skip, [second]);
    });
  }

  const level = (k: string) => (ha[k].state === "on" ? Math.round((Number(ha[k].attributes.brightness) * 100) / 255) : 0);
  /** Ticks every 30 s from minute 10 to 15, checking that no globe is ever raised. */
  const dimOut = async (from = 10, each?: (m: number) => void) => {
    for (let m = from; m <= 15; m += 0.5) {
      each?.(m);
      const before = [level("light.a"), level("light.b")];
      await tick(T + m * MIN);
      assert.ok(level("light.a") <= before[0] && level("light.b") <= before[1], `raised at minute ${m}`);
    }
  };
  const bothOff = () => assert.deepEqual([ha["light.a"].state, ha["light.b"].state, stored().ramps, stored().timers], ["off", "off", {}, {}]);
  const uneven = async () => { pair(80, 20); await timer(15, T, "light.pair"); };

  it("never raises a dimmer member on a fade to off", async () => {
    await uneven();
    await dimOut();
    bothOff();
  });
  it("carries on when the brighter member is switched off", async () => {
    await uneven();
    await run(10, 11);
    put("light.a", null);
    const from = writes.length;
    await dimOut(11.5);
    assert.ok(!names(from).includes("turn_on light.a"));
    bothOff();
  });
  for (const off of [false, true]) {
    it(`stays a fade across a restart${off ? " after the brighter member was switched off" : ""}`, async () => {
      await uneven();
      await run(10, 12);
      if (off) put("light.a", null);
      engine.resetLightsEngine();
      await dimOut(12.5);
      bothOff();
    });
  }
  it("does not read one member's failed write as a person", async () => {
    await uneven();
    await run(10);
    await dimOut(10.5, (m) => { failFor = new Set(m === 11 ? ["light.b"] : []); });
    bothOff();
  });
  it("does not read a member away for 30 s as a person", async () => {
    await uneven();
    await run(10);
    let old = 0;
    for (let m = 10.5; m <= 15; m += 0.5) {
      if (m === 11) { old = level("light.a"); ha["light.a"].state = "unavailable"; }
      if (m === 11.5) put("light.a", old);
      await tick(T + m * MIN);
    }
    bothOff();
  });
  it("ends the fade when a person brightens one member", async () => {
    await uneven();
    await run(10, 11);
    put("light.b", level("light.b") + 30);
    await run(11.5, 12, 15);
    assert.deepEqual([stored().ramps, stored().timers, ha["light.a"].state, ha["light.b"].state], [{}, {}, "on", "on"]);
  });
  it("allows for members with a brightness floor that read apart", async () => {
    await uneven();
    for (let m = 10; m < 15; m += 0.25) {
      await tick(T + m * MIN);
      for (const k of ["light.a", "light.b"]) if (level(k) < 10) put(k, 10);
    }
    await run(15);
    bothOff();
  });
  it("takes only the member out when its schedule starts beside the group's", async () => {
    pair(80, 80);
    await schedule({ entityId: "light.pair", do: { turn: "off" }, fadeMin: 30 });
    await schedule({ id: id(2), do: { turn: "on", pct: 20 }, fadeMin: 5 });
    await run(0, 1, 5);
    engine.resetLightsEngine();
    await run(10, 20, 30);
    assert.deepEqual([ha["light.b"].state, ha["light.a"].state, level("light.a"), stored().ramps], ["off", "on", 20, {}]);
    assert.equal(stored().resume["light.b"], 80);
  });
  it("brings both back at a saved level after one tap, then the group off and on", async () => {
    await uneven();
    await dimOut();
    await store.kioskToggle("light.a");
    await store.kioskToggle("light.pair");
    await store.kioskToggle("light.pair");
    assert.deepEqual([level("light.a"), level("light.b")], [50, 50]);
  });
});

describe("a fade Home Assistant cuts short", () => {
  it("is recorded when a fade to off was already under way", async () => {
    put("light.a", 80);
    await schedule({ do: { turn: "off" }, fadeMin: 30 });
    await tick(SIX30);
    await tick(SIX30 + 5 * MIN);
    assert.ok(writes.length);
    away = true;
    await tick(SIX30 + 45 * MIN);
    assert.equal(stored().schedules[0].missed?.reason, "home_assistant");
  });
});

describe("sleep timer", () => {
  const T = SIX30;
  it("dims over the last 5 minutes, turns off, and the next toggle returns to the level", async () => {
    put("light.a", 60);
    await timer(15, T);
    await tick(T + 9 * MIN);
    assert.deepEqual(writes, []);
    await tick(T + 10 * MIN);
    await tick(T + 15 * MIN);
    assert.deepEqual(writes, [
      ["turn_on light.a", { brightness_pct: 60, transition: 2 }],
      ["turn_off light.a", { transition: 2 }],
    ]);
    assert.deepEqual(stored().timers, {});
    assert.deepEqual(stored().resume, { "light.a": 60 });
    await store.kioskToggle("light.a");
    assert.deepEqual(writes.at(-1), ["turn_on light.a", { brightness_pct: 60 }]);
    assert.deepEqual(stored().resume, {});
  });
  const off = () => schedule({ do: { turn: "off" }, fadeMin: 30 });
  it("keeps the level from before a schedule's fade it takes over", async () => {
    put("light.a", 80);
    await off();
    await tick(T);
    await tick(T + 15 * MIN);
    await timer(15, T + 10 * MIN);
    await tick(T + 20 * MIN);
    assert.equal(stored().ramps["light.a"].source, "timer");
    assert.deepEqual(stored().resume, { "light.a": 80 });
  });
  it("keeps the level from before the dimming a schedule takes over", async () => {
    put("light.a", 80);
    await timer(15, T - 11 * MIN);
    await tick(T - MIN);
    await tick(T + 2 * MIN - 1);
    await off();
    const doc = stored();
    doc.schedules[0].armedFrom = T - 5 * MIN;
    fs.writeFileSync(file(), JSON.stringify(doc));
    store.resetKioskLightsState();
    await tick(T);
    assert.equal(stored().ramps["light.a"].source, "schedule");
    assert.deepEqual(stored().resume, { "light.a": 80 });
  });
  it("is ended by a kiosk write while it dims", async () => {
    put("light.a", 60);
    await timer(15, T);
    await tick(T + 10 * MIN);
    await store.beforeKioskWrite(["light.a"], T + 11 * MIN);
    put("light.a", 90);
    await tick(T + 12 * MIN);
    await tick(T + 15 * MIN);
    assert.equal(writes.length, 1);
    assert.deepEqual([stored().timers, stored().ramps], [{}, {}]);
  });
  it("is cancelled whole when a person changes the level while it dims", async () => {
    put("light.a", 60);
    await timer(15, T);
    await tick(T + 10 * MIN);
    put("light.a", 90);
    await tick(T + 11 * MIN);
    await tick(T + 15 * MIN);
    assert.equal(writes.length, 1);
    assert.deepEqual([stored().timers, stored().ramps, stored().resume], [{}, {}, {}]);
  });
  it("clears when the light is turned off by hand", async () => {
    put("light.a", 60);
    await timer(60, T);
    put("light.a", null);
    await tick(T + MIN);
    assert.deepEqual(stored().timers, {});
  });
  it("drops its dimming when cleared", async () => {
    put("light.a", 60);
    await timer(15, T);
    await tick(T + 10 * MIN);
    await timer(null, T + 11 * MIN);
    await tick(T + 15 * MIN);
    assert.equal(writes.length, 1);
  });
  it("keeps the real level when extended while it dims", async () => {
    put("light.a", 80);
    await timer(15, T);
    await tick(T + 10 * MIN);
    await tick(T + 12.5 * MIN);
    await timer(15, T + 12.5 * MIN);
    assert.deepEqual(Object.keys((await store.handleLightsGet() as { json: { timers: Record<string, object> } }).json.timers["light.a"]), ["offAt"]);
    await tick(T + 22.5 * MIN);
    await tick(T + 27.5 * MIN);
    await store.kioskToggle("light.a");
    assert.equal(writes.at(-1)?.[1].brightness_pct, 80);
  });
  it("is refused on a light that is off", async () => {
    const r = await store.handleLightsAction("timer", { body: JSON.stringify({ entityId: "light.a", minutes: 15 }), contentLength: 0, hidden: async () => hidden, now: T });
    assert.deepEqual([r.status, r.json], [400, { error: "light_off" }]);
  });
});

const litPair = (a: number, b: number) => {
  ha["light.pair"] = { state: "off", attributes: { ...dimmable, entity_id: ["light.a", "light.b"] } };
  ha["light.b"] = { state: "off", attributes: { ...dimmable } };
  put("light.a", a); put("light.b", b);
};
describe("a tap that names what it wants", () => {
  const level = (k: string) => (ha[k].state === "on" ? Math.round((Number(ha[k].attributes.brightness) * 100) / 255) : 0);
  it("a second tap during a fade-out turns the light on at its saved level", async () => {
    put("light.a", 60);
    await timer(15, SIX30);
    await tick(SIX30 + 10 * MIN); // dimming: Home Assistant still says "on"
    await store.kioskToggle("light.a", false);
    put("light.a", 20); // Home Assistant reports "on" for the rest of the fade
    await store.kioskToggle("light.a", true);
    assert.deepEqual(writes.at(-1), ["turn_on light.a", { brightness_pct: 60 }]);
  });
  for (const want of [true, false]) {
    const call = want ? "turn_on light.a" : "turn_off light.a";
    it(`nothing saved: wanting ${want} never plain-toggles`, async () => {
      put("light.a", want ? 40 : null);
      await store.kioskToggle("light.a", want);
      assert.deepEqual(writes, [[call, {}]]);
    });
    it(`a failed state read: wanting ${want} never plain-toggles`, async () => {
      put("light.a", 40);
      await send("light", { entityId: "light.a", tapLevel: 30 }, SIX30);
      onRead = () => { throw new Error("down"); };
      await store.kioskToggle("light.a", want);
      assert.deepEqual(writes, [[call, {}]]);
    });
  }
  it("off wanted on a light already off keeps the level saved for it", async () => {
    put("light.a", 60);
    await timer(15, SIX30);
    await tick(SIX30 + 10 * MIN);
    await tick(SIX30 + 15 * MIN);
    await store.kioskToggle("light.a", false);
    assert.deepEqual(stored().resume, { "light.a": 60 });
  });
  it("without a wish it toggles the live state, as voice does", async () => {
    put("light.a", 40);
    await store.kioskToggle("light.a");
    assert.deepEqual(writes, [["toggle light.a", {}]]);
  });
  it("members turned on again outside do not keep an old level alive", async () => {
    litPair(80, 40);
    await timer(15, SIX30, "light.pair");
    await tick(SIX30 + 10 * MIN);
    await tick(SIX30 + 15 * MIN);
    put("light.a", 100);
    put("light.b", 100);
    await store.kioskToggle("light.pair");
    await store.kioskToggle("light.pair");
    assert.deepEqual([level("light.a"), level("light.b")], [100, 100]);
  });
  it("an unplugged member does not keep an old level alive", async () => {
    litPair(80, 40);
    await timer(15, SIX30, "light.pair");
    await tick(SIX30 + 10 * MIN);
    await tick(SIX30 + 15 * MIN);
    ha["light.a"].state = "unavailable";
    put("light.b", 100);
    await store.kioskToggle("light.pair", false);
    await store.kioskToggle("light.pair", true);
    assert.deepEqual(writes.at(-1), ["turn_on light.pair", {}]);
  });
});

describe("a tap back on during a tap's fade-out", () => {
  let clock = SIX30;
  beforeEach(async () => {
    clock = SIX30;
    mock.method(Date, "now", () => clock);
    put("light.a", 80);
    await send("light", { entityId: "light.a", fadeS: 5 }, SIX30);
  });
  afterEach(() => mock.restoreAll());
  /** Tap, then leave Home Assistant reporting the lamp part way through the fade. */
  const tap = async (want: boolean | undefined, then = 30, entity = "light.a") => {
    await store.kioskToggle(entity, want);
    clock += 2000;
    if (entity === "light.a") put("light.a", then);
  };
  const sent = () => writes.at(-1)![1].brightness_pct;

  it("sends the level the lamp had before the tap", async () => {
    await tap(false);
    await tap(true);
    assert.equal(sent(), 80);
  });
  it("still sends it after off, on, off, on", async () => {
    await tap(false);
    await tap(true, 40);
    await tap(false, 20);
    await tap(true);
    assert.equal(sent(), 80);
  });
  it("counts the fade from the latest tap, not the first", async () => {
    await tap(false);
    await tap(true, 40);
    await tap(false, 20);
    clock += 4000; // 10 s after the first tap, 6 s after the latest
    await tap(true);
    assert.equal(sent(), 80);
  });
  it("sends no level once the fade is over", async () => {
    await tap(false);
    clock += 6000;
    await tap(true);
    assert.equal(sent(), undefined);
  });
  it("forgets the level when a slide sets one in between", async () => {
    await tap(false);
    await store.afterKioskWrite("light.a", true); // what the set_light route does
    await tap(true);
    assert.equal(sent(), undefined);
  });
  it("lets a turn-on level win", async () => {
    await send("light", { entityId: "light.a", tapLevel: 55 }, SIX30);
    await tap(false);
    await tap(true);
    assert.equal(sent(), 55);
  });
  it("lets a level saved by a fade win", async () => {
    await tap(false);
    await store.mutateLights((d) => ({ ...d, resume: { "light.a": 65 } }));
    await tap(true);
    assert.equal(sent(), 65);
  });
  it("keeps nothing for a group", async () => {
    litPair(80, 20);
    await send("light", { entityId: "light.pair", fadeS: 5 }, SIX30);
    await tap(false, 0, "light.pair");
    put("light.a", 30);
    await tap(true, 0, "light.pair");
    assert.equal(sent(), undefined);
  });
  it("adds no level to a tap that names nothing", async () => {
    await tap(false);
    put("light.a", null);
    await tap(undefined);
    assert.equal(sent(), undefined);
  });
});
