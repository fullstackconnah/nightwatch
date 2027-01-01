import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { applyLightSettings, editDoc, emptyDoc, parseLightsFile, parseRequest, type LightsCommand, type LightsDoc } from "./kiosk-lights.ts";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const parse = (action: string, body: unknown) => parseRequest(action, body);
const good = (action: string, body: unknown): LightsCommand => {
  const r = parse(action, body);
  assert.ok(!("error" in r), `${action} ${JSON.stringify(body)}: ${"error" in r && r.error}`);
  return r as LightsCommand;
};
const bad = (action: string, body: unknown) => assert.ok("error" in parse(action, body), `${action} ${JSON.stringify(body)} should be refused`);
const edit = (doc: LightsDoc, action: string, body: unknown) => editDoc(doc, good(action, body) as Parameters<typeof editDoc>[1], 0);
const done = (doc: LightsDoc, action: string, body: unknown): LightsDoc => {
  const r = edit(doc, action, body);
  assert.ok("doc" in r, `${action} refused: ${"error" in r && r.error}`);
  return (r as { doc: LightsDoc }).doc;
};
const light = (fields: Record<string, unknown>) => ({ entityId: "light.a", ...fields });
const level = (fields: Record<string, unknown> = {}) => ({ entityId: "light.a", create: true, id: id(1), name: "Read", pct: 50, ...fields });
const mood = (fields: Record<string, unknown> = {}) => ({ create: true, id: id(1), name: "Calm", set: { "light.a": { pct: 10 } }, ...fields });

describe("request parsing", () => {
  it("light: names 1-24 trimmed, no control characters, null clears", () => {
    assert.deepEqual(good("light", light({ name: "  Desk  " })), { action: "light", entityId: "light.a", patch: { name: "Desk" } });
    good("light", light({ name: "x".repeat(24) }));
    good("light", light({ name: null, icon: null, tapLevel: null, fadeS: null }));
    for (const name of ["", "   ", "x".repeat(25), "a\nb", "a\u0000", 7]) bad("light", light({ name }));
  });
  it("light: tapLevel, fadeS and icon", () => {
    for (const tapLevel of [1, 100]) good("light", light({ tapLevel }));
    for (const tapLevel of [0, 101, 1.5, "5"]) bad("light", light({ tapLevel }));
    for (const fadeS of [0, 1, 2, 5]) good("light", light({ fadeS }));
    for (const fadeS of [3, 4, 10, "1"]) bad("light", light({ fadeS }));
    for (const icon of ["bulb", "lamp", "shelf", "spot", "strip", "ceiling"]) good("light", light({ icon }));
    bad("light", light({ icon: "star" }));
  });
  it("refuses unknown keys, non light ids and non objects", () => {
    bad("light", light({ autoOffMin: 61 }));
    bad("light", light({ levels: [] }));
    bad("light", { entityId: "switch.a", name: "x" });
    bad("light", { entityId: "light.A", name: "x" });
    bad("light", null);
    bad("light", []);
    bad("level-put", level({ extra: 1 }));
    bad("level-remove", { entityId: "light.a", id: id(1), create: true });
    bad("order", { order: [], x: 1 });
    bad("mood-put", mood({ set: { "light.a": { pct: 1, colour: {} } } }));
    bad("mood-put", mood({ set: { "light.a": { members: { "light.b": { kelvin: 3000, pct: 1 } } } } }));
    bad("mood-apply", { id: id(1), x: 1 });
    bad("reset", { entityId: "light.a", x: 1 });
  });
  it("values: level names 1-16, one of kelvin or hs or members, uuid ids", () => {
    good("level-put", level({ name: "x".repeat(16) }));
    bad("level-put", level({ name: "x".repeat(17) }));
    bad("level-put", level({ name: null }));
    bad("level-put", level({ id: "abc" }));
    bad("level-put", level({ create: "true" }));
    bad("level-put", level({ pct: undefined }));
    bad("level-put", level({ pct: 0 }));
    bad("level-put", level({ pct: 101 }));
    bad("level-put", level({ kelvin: 3000, hs: [1, 1] }));
    bad("level-put", level({ kelvin: 2999.5 }));
    bad("level-put", level({ hs: [361, 1] }));
    bad("level-put", level({ members: {} }));
    bad("level-put", level({ kelvin: 3000, members: { "light.b": { kelvin: 3000 } } }));
    good("level-put", level({ members: { "light.b": { kelvin: 3000 }, "light.c": { hs: [10, 20] } } }));
    good("mood-put", mood({ set: { "light.a": { on: false } } }));
    good("mood-put", mood({ set: { "light.a": {} } }));
    bad("mood-put", mood({ set: { "light.a": { on: false, pct: 5 } } }));
    bad("mood-put", mood({ set: {} }));
  });
});

describe("limits", () => {
  it("32 light entries: the 33rd is refused, an existing one still changes", () => {
    let doc = emptyDoc();
    for (let i = 0; i < 32; i++) doc = done(doc, "light", { entityId: `light.n${i}`, name: "x" });
    assert.deepEqual(edit(doc, "light", { entityId: "light.extra", name: "x" }), { status: 409, error: "full" });
    assert.deepEqual(edit(doc, "level-put", { ...level(), entityId: "light.extra" }), { status: 409, error: "full" });
    done(doc, "light", { entityId: "light.n0", name: "y" });
  });
  it("6 levels per light, create and update conflicts, removal", () => {
    let doc = emptyDoc();
    for (let i = 1; i <= 6; i++) doc = done(doc, "level-put", level({ id: id(i) }));
    assert.deepEqual(edit(doc, "level-put", level({ id: id(7) })), { status: 409, error: "full" });
    assert.deepEqual(edit(doc, "level-put", level({ id: id(1) })), { status: 409, error: "exists" });
    assert.deepEqual(edit(doc, "level-put", level({ id: id(7), create: false })), { status: 404, error: "missing" });
    assert.equal(done(doc, "level-put", level({ id: id(2), create: false, pct: 9 })).lights["light.a"].levels?.[1].pct, 9);
    assert.equal(done(doc, "level-remove", { entityId: "light.a", id: id(1) }).lights["light.a"].levels?.length, 5);
    assert.deepEqual(edit(doc, "level-remove", { entityId: "light.a", id: id(9) }), { status: 404, error: "missing" });
  });
  it("8 moods of up to 32 lights", () => {
    const set = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`light.n${i}`, { on: true }]));
    good("mood-put", mood({ set: set(32) }));
    bad("mood-put", mood({ set: set(33) }));
    good("order", { order: Object.keys(set(32)) });
    bad("order", { order: Object.keys(set(33)) });
    bad("order", { order: ["light.a", "light.a"] });
    let doc = emptyDoc();
    for (let i = 1; i <= 8; i++) doc = done(doc, "mood-put", mood({ id: id(i) }));
    assert.deepEqual(edit(doc, "mood-put", mood({ id: id(9) })), { status: 409, error: "full" });
    assert.deepEqual(edit(doc, "mood-put", mood()), { status: 409, error: "exists" });
    assert.deepEqual(edit(doc, "mood-put", mood({ id: id(9), create: false })), { status: 404, error: "missing" });
    assert.equal(done(doc, "mood-remove", { id: id(1) }).moods.length, 7);
    assert.deepEqual(edit(doc, "mood-remove", { id: id(9) }), { status: 404, error: "missing" });
  });
  it("clearing the last field drops the entry; reset leaves moods", () => {
    let doc = done(emptyDoc(), "light", light({ name: "x" }));
    assert.deepEqual(done(doc, "light", light({ name: null })).lights, {});
    doc = done(done(doc, "mood-put", mood()), "reset", { entityId: "light.a" });
    assert.deepEqual(doc.lights, {});
    assert.ok("light.a" in doc.moods[0].set);
  });
});

describe("stored file", () => {
  it("keeps unknown keys at the top and inside a light", () => {
    const raw = { v: 1, lights: { "light.a": { name: "x", autoOffMin: 60 } }, order: [], moods: [], schedules: [{ id: "s" }], timers: {}, ramps: {}, sun: [], resume: {}, later: 1 };
    const doc = parseLightsFile(JSON.stringify(raw)) as LightsDoc;
    assert.deepEqual(doc, raw);
    const next = done(doc, "light", light({ name: null }));
    assert.deepEqual(next.lights["light.a"], { autoOffMin: 60 });
    assert.deepEqual((next as unknown as { schedules: unknown }).schedules, [{ id: "s" }]);
  });
  it("loads a file from before schedules with its settings and moods intact", () => {
    const old = { v: 1, lights: { "light.a": { name: "x", tapLevel: 40 } }, order: ["light.a"], moods: [{ id: id(1), name: "Calm", set: { "light.a": { pct: 10 } } }] };
    assert.deepEqual(parseLightsFile(JSON.stringify(old)), { ...old, schedules: [], timers: {}, ramps: {}, sun: [], resume: {} });
  });
  it("rejects a wrong shape", () => {
    for (const raw of ["{", "[]", '{"v":2}', '{"v":1,"lights":[]}', '{"v":1,"order":{}}', '{"v":1,"moods":[{}]}', '{"v":1,"lights":{"light.a":null}}']) {
      assert.equal(parseLightsFile(raw), null, raw);
    }
  });
});

describe("applyLightSettings", () => {
  const entities = {
    lights: [
      { entityId: "light.a", name: "Alpha", members: [{ entityId: "light.b", name: "Beta" }] },
      { entityId: "light.b", name: "Beta" },
      { entityId: "light.c", name: "Gamma" },
    ],
  };
  it("overlays name and icon on copies, then orders with unlisted lights after", () => {
    const before = JSON.stringify(entities);
    const doc = { ...emptyDoc(), lights: { "light.b": { name: "Nook", icon: "lamp" as const } }, order: ["light.c", "light.gone", "light.b"] };
    const out = applyLightSettings(entities, doc);
    assert.deepEqual(out.lights.map((l) => l.entityId), ["light.c", "light.b", "light.a"]);
    assert.deepEqual(out.lights[1], { entityId: "light.b", name: "Nook", haName: "Beta", icon: "lamp" });
    assert.deepEqual(out.lights[2].members, [{ entityId: "light.b", name: "Nook", haName: "Beta", icon: "lamp" }]);
    assert.equal(JSON.stringify(entities), before);
  });
  it("unreadable or empty settings leave the feed as it was", () => {
    assert.equal(applyLightSettings(entities, null), entities);
    assert.deepEqual(applyLightSettings(entities, emptyDoc()), entities);
  });
});
