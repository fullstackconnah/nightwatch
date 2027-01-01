import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { register } from "node:module";
import { afterEach, beforeEach, describe, it } from "node:test";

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
const kiosk = await import("../app/kiosk/api/ha/action/route.ts");
const dashboard = await import("../app/api/ha/action/route.ts");
const { getHaStates, performHaAction } = await import("./ha.ts");

const realFetch = globalThis.fetch;
const savedDataDir = process.env.DATA_DIR;
let dir = "";
let entities: Record<string, { state: string; attributes: Record<string, unknown> } | null> = {};
let calls: { method: string; path: string; body: unknown }[] = [];

const full = {
  supported_color_modes: ["color_temp", "hs"], supported_features: 32, color_mode: "color_temp",
  min_color_temp_kelvin: 2200, max_color_temp_kelvin: 5000, color_temp_kelvin: 3000, hs_color: [30, 60], brightness: 128,
};

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ha-set-light-"));
  process.env.DATA_DIR = dir;
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ homeassistant: { url: "http://ha.invalid:8123", token: "test-token" } }));
  calls = [];
  entities = {
    "light.full": { state: "on", attributes: full },
    "light.dim": { state: "on", attributes: { supported_color_modes: ["brightness"] } },
    "light.plain": { state: "on", attributes: { supported_color_modes: ["onoff"], color_mode: "onoff", supported_features: 0 } },
    "light.gone": { state: "unavailable", attributes: full },
    "light.nolimits": { state: "on", attributes: { supported_color_modes: ["color_temp"] } },
  };
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const p = new URL(String(url)).pathname;
    calls.push({ method: init?.method ?? "GET", path: p, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (p === "/api/states") return Response.json(Object.entries(entities).map(([entity_id, e]) => ({ entity_id, ...e })));
    if (p.startsWith("/api/states/")) {
      const id = p.slice("/api/states/".length);
      return id in entities ? Response.json(entities[id]) : new Response("no", { status: 404 });
    }
    return Response.json([]);
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  if (savedDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = savedDataDir;
  fs.rmSync(dir, { recursive: true, force: true });
});

const writes = () => calls.filter((c) => c.path.startsWith("/api/services/"));
const set = (entityId: string, fields: Record<string, unknown>) =>
  performHaAction({ entityId, action: "set_light", ...fields } as Parameters<typeof performHaAction>[0]);

describe("set_light service calls", () => {
  const cases: [string, Record<string, unknown>, string, Record<string, unknown>][] = [
    ["off", { on: false }, "turn_off", {}],
    ["bare on", { on: true }, "turn_on", {}],
    ["level", { on: true, brightnessPct: 40 }, "turn_on", { brightness_pct: 40 }],
    ["level floor", { on: true, brightnessPct: 1 }, "turn_on", { brightness_pct: 1 }],
    ["level ceiling", { on: true, brightnessPct: 100 }, "turn_on", { brightness_pct: 100 }],
    ["kelvin at min", { on: true, kelvin: 2200 }, "turn_on", { color_temp_kelvin: 2200 }],
    ["kelvin at max", { on: true, kelvin: 5000 }, "turn_on", { color_temp_kelvin: 5000 }],
    ["hs", { on: true, hs: [360, 0] }, "turn_on", { hs_color: [360, 0] }],
    ["level and hs", { on: true, brightnessPct: 5, hs: [0, 100] }, "turn_on", { brightness_pct: 5, hs_color: [0, 100] }],
  ];
  for (const [name, fields, service, data] of cases) {
    it(name, async () => {
      assert.deepEqual(await set("light.full", fields), { ok: true });
      assert.deepEqual(writes(), [{ method: "POST", path: `/api/services/light/${service}`, body: { entity_id: "light.full", ...data } }]);
    });
  }
});

describe("set_light refusals never write", () => {
  const cases: [string, string, Record<string, unknown>][] = [
    ["not a light", "switch.plug", { on: true }],
    ["no on", "light.full", {}],
    ["on not boolean", "light.full", { on: "yes" }],
    ["off with level", "light.full", { on: false, brightnessPct: 5 }],
    ["off with kelvin", "light.full", { on: false, kelvin: 3000 }],
    ["off with hs", "light.full", { on: false, hs: [1, 1] }],
    ["level 0", "light.full", { on: true, brightnessPct: 0 }],
    ["level 101", "light.full", { on: true, brightnessPct: 101 }],
    ["level fraction", "light.full", { on: true, brightnessPct: 1.5 }],
    ["level null", "light.full", { on: true, brightnessPct: null }],
    ["hue 361", "light.full", { on: true, hs: [361, 1] }],
    ["strength -1", "light.full", { on: true, hs: [1, -1] }],
    ["hs not finite", "light.full", { on: true, hs: [NaN, 1] }],
    ["hs short", "light.full", { on: true, hs: [1] }],
    ["kelvin fraction", "light.full", { on: true, kelvin: 3000.5 }],
    ["kelvin and hs", "light.full", { on: true, kelvin: 3000, hs: [1, 1] }],
    ["kelvin below the light", "light.full", { on: true, kelvin: 2199 }],
    ["kelvin above the light", "light.full", { on: true, kelvin: 5001 }],
    ["kelvin, light states no limits", "light.nolimits", { on: true, kelvin: 3000 }],
    ["level on a plain light", "light.plain", { on: true, brightnessPct: 50 }],
    ["kelvin on a dim-only light", "light.dim", { on: true, kelvin: 3000 }],
    ["hs on a dim-only light", "light.dim", { on: true, hs: [1, 1] }],
    ["unavailable on", "light.gone", { on: true }],
    ["unavailable off", "light.gone", { on: false }],
    ["failed read", "light.absent", { on: true }],
  ];
  for (const [name, id, fields] of cases) {
    it(name, async () => {
      assert.equal((await set(id, fields)).ok, false);
      assert.deepEqual(writes(), []);
    });
  }
  it("an empty state body", async () => {
    entities["light.empty"] = null;
    assert.equal((await set("light.empty", { on: true })).ok, false);
    assert.deepEqual(writes(), []);
  });
});

describe("light capabilities and groups", () => {
  const lights = async () => (await getHaStates()).entities!.lights;
  const one = async (id: string) => (await lights()).find((l) => l.entityId === id)!;

  it("reports what a light can do", async () => {
    const l = await one("light.full");
    assert.equal(l.dimmable, true);
    assert.equal(l.transition, true);
    assert.deepEqual(l.kelvin, { min: 2200, max: 5000, now: 3000 });
    assert.deepEqual(l.colour, { h: 30, s: 60 });
    assert.equal(l.colourMode, "color_temp");
  });
  it("keeps the capability of a light that is off", async () => {
    entities["light.full"] = { state: "off", attributes: { ...full, color_mode: null, color_temp_kelvin: null, hs_color: null } };
    const l = await one("light.full");
    assert.deepEqual(l.kelvin, { min: 2200, max: 5000, now: null });
    assert.deepEqual(l.colour, { h: null, s: null });
    assert.equal("colourMode" in l, false);
  });
  it("gives a plain on/off light no capability fields", async () => {
    assert.deepEqual(Object.keys(await one("light.plain")).sort(), ["available", "brightnessPct", "entityId", "name", "on"]);
  });
  it("lists group members, ignoring unknown, non-light and own ids", async () => {
    entities["light.group"] = {
      state: "on",
      attributes: { ...full, entity_id: ["light.full", "light.plain", "light.unknown", "switch.x", "light.group", 7] },
    };
    entities["switch.x"] = { state: "on", attributes: {} };
    const g = await one("light.group");
    assert.deepEqual(g.members, [
      { entityId: "light.full", name: "light.full", available: true, kelvin: { min: 2200, max: 5000, now: 3000 }, colour: { h: 30, s: 60 }, colourMode: "color_temp" },
      { entityId: "light.plain", name: "light.plain", available: true },
    ]);
    assert.equal("members" in (await one("light.full")), false);
  });
  it("accepts a direct write to a group member", async () => {
    entities["light.group"] = { state: "on", attributes: { ...full, entity_id: ["light.dim"] } };
    assert.deepEqual(await set("light.dim", { on: true, brightnessPct: 10 }), { ok: true });
    assert.equal(writes().length, 1);
  });
});

describe("the routes", () => {
  const post = (route: typeof kiosk | typeof dashboard, body: unknown) =>
    route.POST(new NextRequest("http://localhost/api/ha/action", {
      method: "POST", body: JSON.stringify(body),
      headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(JSON.stringify(body))) },
    }));

  it("the kiosk refuses a bad set_light before it talks to Home Assistant", async () => {
    const bad: Record<string, unknown>[] = [
      { entityId: "switch.plug", on: true },
      { entityId: "light.full" },
      { entityId: "light.full", on: 1 },
      { entityId: "light.full", on: false, brightnessPct: 5 },
      { entityId: "light.full", on: true, brightnessPct: 101 },
      { entityId: "light.full", on: true, brightnessPct: 2.5 },
      { entityId: "light.full", on: true, brightnessPct: null },
      { entityId: "light.full", on: true, kelvin: 999999 },
      { entityId: "light.full", on: true, kelvin: "3000" },
      { entityId: "light.full", on: true, hs: [361, 0] },
      { entityId: "light.full", on: true, hs: [0, 101] },
      { entityId: "light.full", on: true, hs: "red" },
      { entityId: "light.full", on: true, kelvin: 3000, hs: [1, 1] },
    ];
    for (const b of bad) {
      const res = await post(kiosk, { action: "set_light", ...b });
      assert.equal(res.status, 400, JSON.stringify(b));
      assert.doesNotMatch(((await res.json()) as { error: string }).error, /action must be one of/);
    }
    assert.deepEqual(calls, []);
  });
  it("the dashboard action route refuses set_light", async () => {
    const res = await post(dashboard, { action: "set_light", entityId: "light.full", on: true });
    assert.equal(res.status, 400);
    assert.deepEqual(calls, []);
  });
});

// A registry read that succeeds, so the kiosk route gets as far as Home Assistant.
class RegistryWs {
  onmessage?: (ev: { data: string }) => void;
  constructor() { this.say({ type: "auth_required" }); }
  say(msg: unknown) { queueMicrotask(() => this.onmessage?.({ data: JSON.stringify(msg) })); }
  send(raw: string) {
    this.say((JSON.parse(raw) as { type: string }).type === "auth"
      ? { type: "auth_ok" }
      : { type: "result", id: 1, success: true, result: [{ entity_id: "light.cfg", entity_category: "config" }] });
  }
  close() {}
}

describe("the kiosk route forwards a valid set_light", () => {
  const realWs = globalThis.WebSocket;
  beforeEach(() => { globalThis.WebSocket = RegistryWs as unknown as typeof WebSocket; });
  afterEach(() => { globalThis.WebSocket = realWs; });
  const post = (entityId: string, fields: Record<string, unknown>) => {
    const body = JSON.stringify({ action: "set_light", entityId, ...fields });
    return kiosk.POST(new NextRequest("http://localhost/kiosk/api/ha/action", {
      method: "POST", body, headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) },
    }));
  };
  const cases: [string, Record<string, unknown>, string, Record<string, unknown>][] = [
    ["off", { on: false }, "turn_off", {}],
    ["on", { on: true }, "turn_on", {}],
    ["level with kelvin", { on: true, brightnessPct: 40, kelvin: 3000 }, "turn_on", { brightness_pct: 40, color_temp_kelvin: 3000 }],
    ["hs", { on: true, hs: [120, 50] }, "turn_on", { hs_color: [120, 50] }],
  ];
  for (const [name, fields, service, data] of cases) {
    it(name, async () => {
      assert.equal((await post("light.full", fields)).status, 200);
      assert.deepEqual(writes(), [{ method: "POST", path: `/api/services/light/${service}`, body: { entity_id: "light.full", ...data } }]);
    });
  }
  it("a hidden id is refused without a service call", async () => {
    entities["light.cfg"] = { state: "on", attributes: full }; // writable, so only the hidden check can refuse it
    const res = await post("light.cfg", { on: true });
    assert.equal(res.status, 400);
    assert.match(((await res.json()) as { error: string }).error, /not exposed on the kiosk/);
    assert.deepEqual(calls, []);
  });
});

describe("the kiosk's toggle naming the wanted state", () => {
  const realWs = globalThis.WebSocket;
  beforeEach(() => { globalThis.WebSocket = RegistryWs as unknown as typeof WebSocket; });
  afterEach(() => { globalThis.WebSocket = realWs; });
  const post = (entityId: string, fields: Record<string, unknown>) => {
    const body = JSON.stringify({ action: "toggle", entityId, ...fields });
    return kiosk.POST(new NextRequest("http://localhost/kiosk/api/ha/action", {
      method: "POST", body, headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) },
    }));
  };
  it("refuses a non-boolean on, or on for a switch, before it talks to Home Assistant", async () => {
    for (const [id, on] of [["light.full", 1], ["light.full", "true"], ["light.full", null], ["switch.plug", true]] as const) {
      assert.equal((await post(id, { on })).status, 400, `${id} ${String(on)}`);
    }
    assert.deepEqual(calls, []);
  });
  it("passes the wanted state through", async () => {
    assert.equal((await post("light.full", { on: true })).status, 200);
    assert.deepEqual(writes().map((w) => w.path), ["/api/services/light/turn_on"]);
  });
});

// What the lamp key sends for a group: one write to the group itself, and Home Assistant forwards it to
// every member, so a member that was off lights too and unequal members end up level.
describe("the lamp key's set_light on a group", () => {
  const realWs = globalThis.WebSocket;
  beforeEach(() => { globalThis.WebSocket = RegistryWs as unknown as typeof WebSocket; });
  afterEach(() => { globalThis.WebSocket = realWs; });
  for (const [name, a, b] of [["one member off", 204, null], ["members at 80 and 20 percent", 204, 51]] as const) {
    it(name, async () => {
      const member = (level: number | null) => ({ state: level === null ? "off" : "on", attributes: { ...full, brightness: level } });
      entities["light.a"] = member(a);
      entities["light.b"] = member(b);
      entities["light.group"] = { state: "on", attributes: { ...full, entity_id: ["light.a", "light.b"] } };
      const body = JSON.stringify({ action: "set_light", entityId: "light.group", on: true, brightnessPct: 62 });
      const res = await kiosk.POST(new NextRequest("http://localhost/kiosk/api/ha/action", {
        method: "POST", body, headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) },
      }));
      assert.equal(res.status, 200);
      assert.deepEqual(writes(), [{ method: "POST", path: "/api/services/light/turn_on", body: { entity_id: "light.group", brightness_pct: 62 } }]);
    });
  }
});
