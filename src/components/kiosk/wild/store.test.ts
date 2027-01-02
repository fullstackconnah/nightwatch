// W2: one store of loaded picture faces, for the scene, the board, the night view and the picker.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createFaceStore } from "./store.ts";

const tick = () => new Promise((done) => setImmediate(done));

describe("the face store", () => {
  it("loads once, says so, and keeps a failure until retried", async () => {
    let calls = 0;
    let told = 0;
    let works = false;
    const store = createFaceStore(async (id: string) => {
      calls++;
      if (!works) throw new Error("offline");
      return `face ${id}`;
    });
    store.subscribe(() => told++);
    assert.equal(store.get("blinds"), undefined);
    store.load("blinds");
    store.load("blinds");
    await tick();
    assert.equal(calls, 1);
    assert.equal(store.get("blinds"), false);
    assert.equal(told, 1);
    store.load("blinds");
    await tick();
    assert.equal(calls, 1);
    works = true;
    store.retry("blinds");
    assert.equal(store.get("blinds"), undefined);
    await tick();
    assert.equal(store.get("blinds"), "face blinds");
    store.retry("blinds");
    await tick();
    assert.equal(calls, 2);
    store.fail("blinds");
    assert.equal(store.get("blinds"), false);
  });
});
