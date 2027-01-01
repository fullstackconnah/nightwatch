import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { register } from "node:module";
import { afterEach, beforeEach, describe, it, type TestContext } from "node:test";

// The routes import "@/lib/..." and "next/server", which plain node cannot resolve; map them for this process only.
const SRC = new URL("../", import.meta.url).href;
register("data:text/javascript," + encodeURIComponent(`
const SRC = ${JSON.stringify(SRC)};
export async function resolve(s, c, next) {
  if (s.startsWith("@/")) return next(SRC + s.slice(2) + ".ts", c);
  if (s === "next/server" || s === "next/headers") return next(s + ".js", c);
  if (s.startsWith(".") && !/\\.[a-z]+$/.test(s)) {
    try { return await next(s, c); } catch { return next(s + ".ts", c); }
  }
  return next(s, c);
}`));
const { NextRequest } = await import("next/server");
const action = await import("../app/kiosk/api/ha/action/route.ts");
const feed = await import("../app/kiosk/api/ha/states/route.ts");
const assistant = await import("../app/kiosk/api/assistant/route.ts");
const lightsRoute = await import("../app/kiosk/api/lights/route.ts");
const lightsWrite = await import("../app/kiosk/api/lights/[action]/route.ts");
const { resetKioskLightsState } = await import("./kiosk-lights-store.ts");

// The entity registry comes over a websocket; "light.hidden" is a setting entity in it.
class Registry {
  onmessage: ((ev: { data: string }) => void) | null = null;
  onerror = null;
  onclose = null;
  constructor() { this.emit({ type: "auth_required" }); }
  emit(m: unknown) { queueMicrotask(() => this.onmessage?.({ data: JSON.stringify(m) })); }
  send(data: string) {
    if (JSON.parse(data).type === "auth") this.emit({ type: "auth_ok" });
    else this.emit({ type: "result", id: 1, success: true, result: [{ entity_id: "light.hidden", entity_category: "config" }] });
  }
  close() {}
}

const full = {
  supported_color_modes: ["color_temp", "hs"], supported_features: 32,
  min_color_temp_kelvin: 2200, max_color_temp_kelvin: 5000,
};
const realFetch = globalThis.fetch;
const realSocket = globalThis.WebSocket;
const savedDataDir = process.env.DATA_DIR;
let dir = "";
let entities: Record<string, { state: string; attributes: Record<string, unknown> }> = {};
let listed: string[] | null = null;
let writes: [string, Record<string, unknown>][] = [];

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kiosk-lights-route-"));
  process.env.DATA_DIR = dir;
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ homeassistant: { url: "http://ha.invalid:8123", token: "test-token" } }));
  resetKioskLightsState();
  writes = [];
  listed = null;
  entities = {
    "light.full": { state: "off", attributes: { ...full, friendly_name: "Alpha" } },
    "light.plain": { state: "off", attributes: { friendly_name: "Bravo", supported_color_modes: ["onoff"], supported_features: 0 } },
    "light.gone": { state: "unavailable", attributes: { friendly_name: "Charlie" } },
    "light.corner": { state: "off", attributes: { ...full, friendly_name: "Corner light", entity_id: ["light.top", "light.low"] } },
    "light.top": { state: "off", attributes: { ...full, friendly_name: "Corner light top" } },
    "light.low": { state: "off", attributes: { ...full, friendly_name: "Corner light low" } },
    "light.hidden": { state: "off", attributes: { ...full, friendly_name: "Delta" } },
    "switch.fan": { state: "off", attributes: { friendly_name: "Fan" } },
  };
  globalThis.WebSocket = Registry as unknown as typeof WebSocket;
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const p = new URL(String(url)).pathname;
    if (p === "/api/states") return Response.json(Object.entries(entities).filter(([id]) => listed?.includes(id) ?? true).map(([entity_id, e]) => ({ entity_id, ...e })));
    if (p.startsWith("/api/states/")) {
      const id = p.slice("/api/states/".length);
      return id in entities ? Response.json(entities[id]) : new Response("no", { status: 404 });
    }
    const { entity_id, ...data } = JSON.parse(String(init?.body));
    writes.push([`${p.slice("/api/services/".length)} ${entity_id}`, data]);
    return Response.json([]);
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  globalThis.WebSocket = realSocket;
  if (savedDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = savedDataDir;
  fs.rmSync(dir, { recursive: true, force: true });
});

const post = (url: string, body: unknown) => {
  const text = JSON.stringify(body);
  return new NextRequest(`http://localhost${url}`, { method: "POST", body: text, headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(text)) } });
};
const save = (name: string, body: unknown) => lightsWrite.POST(post(`/kiosk/api/lights/${name}`, body), { params: Promise.resolve({ action: name }) });
const saved = async (name: string, body: unknown) => {
  const res = await save(name, body);
  const json = await res.json();
  assert.equal(res.status, 200, JSON.stringify(json));
  return json;
};
const toggle = async (entityId: string) => assert.equal((await action.POST(post("/kiosk/api/ha/action", { action: "toggle", entityId }))).status, 200);
const say = async (utterance: string) => (await assistant.POST(post("/kiosk/api/assistant", { utterance }))).json();
const feedLights = async () => (await (await feed.GET()).json()).entities.lights as { entityId: string; name: string; icon?: string }[];
/** The file may hold the groups' members, but nothing a person chose. */
const nothingSaved = () => {
  const { lights, order, moods } = JSON.parse(fs.readFileSync(path.join(dir, "kiosk-lights.json"), "utf8"));
  assert.deepEqual([lights, order, moods], [{}, [], []]);
};
const id = "00000000-0000-4000-8000-000000000001";
const settings = { tapLevel: 40, fadeS: 2 };

describe("kiosk toggle", () => {
  it("on sends the saved level and fade, off sends the fade", async () => {
    await saved("light", { entityId: "light.full", ...settings });
    await toggle("light.full");
    entities["light.full"].state = "on";
    await toggle("light.full");
    assert.deepEqual(writes, [["light/turn_on light.full", { brightness_pct: 40, transition: 2 }], ["light/turn_off light.full", { transition: 2 }]]);
  });
  it("a zero fade is still sent", async () => {
    await saved("light", { entityId: "light.full", fadeS: 0 });
    await toggle("light.full");
    assert.deepEqual(writes, [["light/turn_on light.full", { transition: 0 }]]);
  });
  it("a light that can't dim or fade gets neither", async () => {
    await saved("light", { entityId: "light.plain", ...settings });
    await toggle("light.plain");
    assert.deepEqual(writes, [["light/turn_on light.plain", {}]]);
  });
  it("no saved tap settings, a name only, and switches send plain toggle", async () => {
    await toggle("light.full");
    await saved("light", { entityId: "light.full", name: "Reading nook" });
    await toggle("light.full");
    await toggle("switch.fan");
    assert.deepEqual(writes, [["light/toggle light.full", {}], ["light/toggle light.full", {}], ["switch/toggle switch.fan", {}]]);
  });
  it("unreadable settings send plain toggle", async () => {
    fs.mkdirSync(path.join(dir, "kiosk-lights.json"));
    await toggle("light.full");
    assert.deepEqual(writes, [["light/toggle light.full", {}]]);
  });
  it("a failed state read sends plain toggle", async () => {
    await saved("light", { entityId: "light.full", ...settings });
    delete entities["light.full"];
    await toggle("light.full");
    assert.deepEqual(writes, [["light/toggle light.full", {}]]);
  });
});

describe("saving against Home Assistant", () => {
  const level = { entityId: "light.full", create: true, id, name: "Read" };
  it("refuses values the light can't take and members of another group", async () => {
    for (const body of [{ ...level, entityId: "light.plain", pct: 5 }, { ...level, kelvin: 9000 }, { ...level, entityId: "light.gone", pct: 5 }, { ...level, members: { "light.top": { kelvin: 3000 } } }]) {
      assert.equal((await save("level-put", body)).status, 400, JSON.stringify(body));
    }
    assert.equal((await save("light", { entityId: "light.nothing", name: "x" })).status, 400);
    await saved("level-put", { ...level, entityId: "light.corner", members: { "light.top": { kelvin: 3000 } } });
  });
  it("refuses a hidden light on every writing action", async () => {
    const hidden = { entityId: "light.hidden" };
    const mood = (set: unknown) => ({ create: true, id, name: "Calm", set });
    const cases: [string, unknown][] = [
      ["light", { ...hidden, name: "x" }],
      ["level-put", { ...level, ...hidden, pct: 5 }],
      ["level-remove", { ...hidden, id }],
      ["order", { order: ["light.full", "light.hidden"] }],
      ["mood-put", mood({ "light.hidden": { pct: 5 } })],
      ["mood-put", mood({ "light.corner": { members: { "light.hidden": { kelvin: 3000 } } } })],
      ["reset", hidden],
    ];
    for (const [name, body] of cases) {
      const res = await save(name, body);
      assert.deepEqual([res.status, await res.json()], [400, { error: "entityId is not exposed on the kiosk." }], name);
    }
    nothingSaved();
  });
  it("a level and a reset can be removed for a light that has gone", async () => {
    await saved("level-put", { ...level, pct: 5 });
    delete entities["light.full"];
    await saved("level-remove", { entityId: "light.full", id });
    await saved("reset", { entityId: "light.full" });
  });
  it("GET returns the document and an over-cap body is refused", async () => {
    await saved("order", { order: ["light.plain"] });
    assert.deepEqual(await (await lightsRoute.GET()).json(), { v: 1, lights: {}, order: ["light.plain"], moods: [], schedules: [], timers: {}, engine: false });
    const res = await save("light", { entityId: "light.full", name: "x".repeat(2100) });
    assert.deepEqual([res.status, await res.json()], [400, { error: "too_large" }]);
  });
});

describe("kiosk writes win", () => {
  const seed = () => {
    const ramp = { source: "schedule", from: 1, to: 80, startAt: 0, endAt: 9e12, thenOff: false, related: [] };
    fs.writeFileSync(path.join(dir, "kiosk-lights.json"), JSON.stringify({ v: 1, ramps: { "light.full": ramp }, timers: { "light.full": { offAt: 9e12 } }, resume: { "light.full": 40 } }));
    resetKioskLightsState();
  };
  const stored = () => JSON.parse(fs.readFileSync(path.join(dir, "kiosk-lights.json"), "utf8"));
  const press = (body: object) => action.POST(new NextRequest("http://x/kiosk/api/ha/action", { method: "POST", body: JSON.stringify(body), headers: { "content-length": String(JSON.stringify(body).length) } }));

  it("set_light off drops the fade and the timer, keeping the level to come back to", async () => {
    seed();
    assert.equal((await press({ entityId: "light.full", action: "set_light", on: false })).status, 200);
    assert.deepEqual([stored().ramps, stored().timers, stored().resume], [{}, {}, { "light.full": 40 }]);
  });
  it("set_light on drops the fade and the saved level", async () => {
    seed();
    assert.equal((await press({ entityId: "light.full", action: "set_light", on: true, brightnessPct: 5 })).status, 200);
    assert.deepEqual([stored().ramps, stored().resume], [{}, {}]);
  });
  it("applying a mood drops the fade and the saved level", async () => {
    seed();
    const doc = { ...stored(), moods: [{ id: "00000000-0000-4000-8000-000000000001", name: "Calm", set: { "light.full": { pct: 10 } } }] };
    fs.writeFileSync(path.join(dir, "kiosk-lights.json"), JSON.stringify(doc));
    resetKioskLightsState();
    assert.equal((await save("mood-apply", { id: doc.moods[0].id })).status, 200);
    assert.deepEqual([stored().ramps, stored().resume], [{}, {}]);
  });
  const saveLevel = (extra: object = {}) => {
    fs.writeFileSync(path.join(dir, "kiosk-lights.json"), JSON.stringify({ v: 1, resume: { "light.full": 80 }, ...extra }));
    resetKioskLightsState();
  };
  const on = (more: object = {}) => press({ entityId: "light.full", action: "set_light", on: true, ...more });

  it("set_light on with no level comes back at the saved level", async () => {
    for (const more of [{}, { kelvin: 3000 }]) {
      saveLevel();
      writes = [];
      assert.equal((await on(more)).status, 200);
      assert.equal(writes[0][1].brightness_pct, 80);
    }
  });
  it("set_light sends no saved level over an explicit one, or to a light already on", async () => {
    saveLevel();
    await on({ brightnessPct: 5 });
    entities["light.full"].state = "on";
    saveLevel();
    await on();
    assert.deepEqual(writes.map(([, d]) => d.brightness_pct), [5, undefined]);
  });
  it("a mood entry with no level comes back at the saved level", async () => {
    saveLevel({ moods: [{ id, name: "Calm", set: { "light.full": {} } }] });
    assert.equal((await save("mood-apply", { id })).status, 200);
    assert.deepEqual(writes, [["light/turn_on light.full", { brightness_pct: 80 }]]);
  });
  it("a refused set_light leaves a dimming timer alone", async () => {
    seed();
    const timers = { "light.full": { offAt: Date.now() + 60_000 } };
    fs.writeFileSync(path.join(dir, "kiosk-lights.json"), JSON.stringify({ ...stored(), timers }));
    resetKioskLightsState();
    assert.equal((await on({ kelvin: 9000 })).status, 400);
    assert.deepEqual([stored().timers, Object.keys(stored().ramps)], [timers, ["light.full"]]);
  });
  it("a tap drops the fade", async () => {
    seed();
    assert.equal((await press({ entityId: "light.full", action: "toggle" })).status, 200);
    assert.deepEqual(stored().ramps, {});
  });
});

describe("mood-apply", () => {
  it("runs every light it can and reports the rest", async () => {
    const set = { "light.full": { pct: 30, kelvin: 2700 }, "light.plain": { on: false }, "light.low": { pct: 10 } };
    await saved("mood-put", { create: true, id, name: "Calm", set });
    entities["light.low"].state = "unavailable";
    const json = await saved("mood-apply", { id });
    assert.deepEqual(json.results, [{ entityId: "light.full", ok: true }, { entityId: "light.plain", ok: true }, { entityId: "light.low", ok: false, reason: "unavailable" }]);
    assert.deepEqual(writes, [["light/turn_on light.full", { brightness_pct: 30, color_temp_kelvin: 2700 }], ["light/turn_off light.plain", {}]]);
  });
  it("sets a group's level first, then each member's colour", async () => {
    const set = { "light.corner": { pct: 60, members: { "light.top": { kelvin: 3000 }, "light.low": { hs: [10, 80] } } } };
    await saved("mood-put", { create: true, id, name: "Two", set });
    assert.deepEqual((await saved("mood-apply", { id })).results, [{ entityId: "light.corner", ok: true }]);
    assert.deepEqual(writes, [
      ["light/turn_on light.corner", { brightness_pct: 60 }],
      ["light/turn_on light.top", { color_temp_kelvin: 3000 }],
      ["light/turn_on light.low", { hs_color: [10, 80] }],
    ]);
  });
  it("a light gone or hidden since saving is not switched", async () => {
    fs.writeFileSync(path.join(dir, "kiosk-lights.json"), JSON.stringify({ v: 1, moods: [{ id, name: "Old", set: { "light.hidden": {}, "light.nothing": {} } }] }));
    assert.deepEqual((await saved("mood-apply", { id })).results, [{ entityId: "light.hidden", ok: false, reason: "hidden" }, { entityId: "light.nothing", ok: false, reason: "gone" }]);
    assert.deepEqual(writes, []);
  });
});

describe("names, icons and order", () => {
  const renames: [string, string, string | null, string][] = [
    ["a member's word hidden by the group's other name", "Shelf 1", "Corner 1", "turn on the corner 1"],
    ["a group renamed over its member's words", "Corner top shelf", null, "turn on the corner light top"],
  ];
  for (const [label, group, member, utterance] of renames) {
    it(`${label} does not switch the group`, async () => {
      await saved("light", { entityId: "light.corner", name: group });
      if (member) await saved("light", { entityId: "light.top", name: member });
      await say(utterance);
      assert.deepEqual(writes.filter((w) => w[0].endsWith("light.corner")), []);
    });
  }
  it("the kiosk feed shows them; unreadable settings leave it alone", async () => {
    listed = ["light.full", "light.plain", "light.gone"];
    const before = await feedLights();
    await saved("light", { entityId: "light.plain", name: "Zed", icon: "lamp" });
    await saved("order", { order: ["light.gone", "light.plain"] });
    const after = await feedLights();
    assert.deepEqual(after.map((l) => [l.entityId, l.name, l.icon]), [["light.gone", "Charlie", undefined], ["light.plain", "Zed", "lamp"], ["light.full", "Alpha", undefined]]);
    resetKioskLightsState();
    fs.rmSync(path.join(dir, "kiosk-lights.json"));
    fs.mkdirSync(path.join(dir, "kiosk-lights.json"));
    assert.deepEqual(await feedLights(), before);
  });
  it("voice finds a renamed light under both names and applies its tap settings", async () => {
    await saved("light", { entityId: "light.full", name: "Reading nook", ...settings });
    assert.equal((await say("turn on the reading nook")).say, "Turning on Reading nook.");
    assert.equal((await say("turn on alpha")).say, "Turning on Reading nook.");
    const sent = ["light/turn_on light.full", { brightness_pct: 40, transition: 2 }];
    assert.deepEqual(writes, [sent, sent]);
  });
  it("naming one member never switches its group, renamed or not", async () => {
    await saved("light", { entityId: "light.corner", name: "Den" });
    await saved("light", { entityId: "light.top", name: "Den lamp" });
    for (const u of ["turn on the corner light top", "turn on the den lamp"]) await say(u);
    await say("turn on the corner light");
    await say("turn on the den");
    assert.deepEqual(writes.map((w) => w[0]), ["light/toggle light.top", "light/toggle light.top", "light/toggle light.corner", "light/toggle light.corner"]);
  });
});

describe("mood limits", () => {
  const put = (set: unknown) => save("mood-put", { create: true, id, name: "Big", set });
  const result = async (res: Response) => [res.status, await res.json()];

  it("a 32-light colour mood over 2048 bytes saves", async () => {
    const set: Record<string, unknown> = {};
    for (let i = 0; i < 32; i++) {
      const entityId = `light.upstairs_living_room_ceiling_lamp_${i}`;
      entities[entityId] = { state: "off", attributes: { ...full, friendly_name: `Lamp ${i}` } };
      set[entityId] = { on: true, pct: 50, hs: [200, 60] };
    }
    assert.ok(Buffer.byteLength(JSON.stringify(set)) > 2048);
    const res = await put(set);
    assert.equal(res.status, 200, await res.clone().text());
  });
  it("a mood over 8192 bytes and any other action over 2048 are too large", async () => {
    assert.deepEqual(await result(await put({ "light.full": { pct: 5 }, pad: "x".repeat(8200) })), [400, { error: "too_large" }]);
    assert.deepEqual(await result(await save("mood-apply", { id, pad: "x".repeat(2100) })), [400, { error: "too_large" }]);
  });
  it("refuses a group and one of its members set separately, in either order", async () => {
    const group = { pct: 60 };
    const member = { pct: 10 };
    for (const set of [{ "light.corner": group, "light.top": member }, { "light.top": member, "light.corner": group }]) {
      assert.deepEqual(await result(await put(set)), [400, { error: "light.top is already part of light.corner." }]);
    }
    nothingSaved();
    assert.equal((await put({ "light.corner": { pct: 60, members: { "light.top": { kelvin: 3000 } } } })).status, 200);
  });
});

describe("a group that goes unavailable", () => {
  const ids = async () => (await feedLights()).map((l) => l.entityId).filter((i) => /corner|top|low/.test(i)).sort();
  const cornerMembers = async () => ((await feedLights()).find((l) => l.entityId === "light.corner") as { members?: { entityId: string; available: boolean }[] }).members?.map((m) => [m.entityId, m.available]);
  const file = () => path.join(dir, "kiosk-lights.json");
  const drop = () => {
    entities["light.corner"] = { state: "unavailable", attributes: { friendly_name: "Corner light" } };
    for (const m of ["light.top", "light.low"]) entities[m] = { ...entities[m], state: "unavailable" };
  };
  const all = ["light.corner", "light.low", "light.top"];

  it("keeps its silent members off the feed, each with its own live availability", async () => {
    await feedLights();
    drop();
    entities["light.low"].state = "off"; // it answers, so it also shows as its own light
    assert.deepEqual(await ids(), ["light.corner", "light.low"]);
    assert.deepEqual(await cornerMembers(), [["light.top", false], ["light.low", true]]);
  });
  it("still does after a restart, from the saved file, which no client is sent", async () => {
    await feedLights();
    drop();
    resetKioskLightsState();
    assert.deepEqual(await ids(), ["light.corner"]);
    const res = await (await lightsRoute.GET()).json();
    assert.equal("groups" in res, false);
  });
  it("an available group's own list wins: a removed member comes back, and stays back", async () => {
    await feedLights();
    entities["light.corner"].attributes = { ...entities["light.corner"].attributes, entity_id: ["light.top"] };
    assert.deepEqual(await ids(), ["light.corner", "light.low"]);
    drop();
    assert.deepEqual(await ids(), ["light.corner", "light.low"]);
  });
  it("a group Home Assistant stops listing releases its members, and folds them if it returns unavailable", async () => {
    await feedLights();
    const corner = entities["light.corner"];
    delete entities["light.corner"];
    assert.deepEqual(await ids(), ["light.low", "light.top"]);
    entities["light.corner"] = corner;
    drop();
    assert.deepEqual(await ids(), ["light.corner"]);
  });
  it("one never seen available shows as it is", async () => {
    drop();
    assert.deepEqual(await ids(), all);
    assert.equal(await cornerMembers(), undefined);
  });
  it("saves only when membership changes", async () => {
    await feedLights();
    fs.rmSync(file());
    await feedLights();
    drop();
    await feedLights();
    assert.equal(fs.existsSync(file()), false);
  });
  const warned = (t: TestContext) => {
    const warn = t.mock.method(console, "warn", () => {});
    return () => warn.mock.calls.filter((c) => String(c.arguments[0]).includes("group members")).length;
  };
  const together = async () => {
    assert.deepEqual(await ids(), ["light.corner"]);
    assert.deepEqual(await cornerMembers(), [["light.top", false], ["light.low", false]]);
  };
  it("keeps the last seen members when the save fails, logging once until a save works", async (t) => {
    const logged = warned(t);
    await lightsRoute.GET(); // loads the empty document, so only the writes fail
    fs.mkdirSync(file());
    await feedLights();
    drop();
    for (let i = 0; i < 9; i++) await feedLights();
    await together();
    assert.equal(logged(), 1);
    fs.rmdirSync(file());
    await feedLights();
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(file(), "utf8")).groups), ["light.corner"]);
    fs.rmSync(file());
    fs.mkdirSync(file());
    entities["light.corner"] = { state: "on", attributes: { entity_id: ["light.top"] } };
    await feedLights();
    assert.equal(logged(), 2);
  });
  it("keeps the last seen members when the file can't be read", async (t) => {
    const logged = warned(t);
    fs.mkdirSync(file());
    await feedLights();
    drop();
    for (let i = 0; i < 9; i++) await feedLights();
    await together();
    assert.equal(logged(), 1);
  });
  it("still takes the saved members once the file can be read again", async (t) => {
    warned(t);
    fs.mkdirSync(file());
    drop();
    await feedLights();
    fs.rmdirSync(file());
    fs.writeFileSync(file(), JSON.stringify({ v: 1, groups: { "light.corner": ["light.top", "light.low"] } }));
    await together();
  });
  it("a file without the field loads unchanged", async () => {
    const old = JSON.stringify({ v: 1, lights: { "light.corner": { name: "Nook" } } });
    fs.writeFileSync(file(), old);
    drop();
    assert.equal((await feedLights()).find((l) => l.entityId === "light.corner")?.name, "Nook");
    assert.equal(fs.readFileSync(file(), "utf8"), old);
  });
  it("voice: an unavailable group is not found and nothing is written (unavailable lights are never matched)", async () => {
    await feedLights();
    drop();
    assert.equal((await say("turn off corner light")).say, "I couldn't find that light.");
    assert.deepEqual(writes, []);
  });
  it("a mood still can't set it beside its own member", async () => {
    await feedLights();
    drop();
    const res = await save("mood-put", { create: true, id, name: "Late", set: { "light.corner": { on: false }, "light.top": { on: false } } });
    assert.deepEqual([res.status, (await res.json()).error], [400, "light.top is already part of light.corner."]);
  });
});
