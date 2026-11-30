import assert from "node:assert/strict";
import test from "node:test";
import { readBytesCapped } from "./read-capped.ts";

test("readBytesCapped returns a small body, refuses a declared or streamed overrun", async () => {
  assert.equal((await readBytesCapped(new Response(new Uint8Array(10)), 16))?.length, 10);
  const declared = new Response(new Uint8Array(10), { headers: { "content-length": "99" } });
  assert.equal(await readBytesCapped(declared, 16), null);
  assert.equal(await readBytesCapped(new Response(new Uint8Array(40)), 16), null);
});

test("radar frame route reads the body capped, and sets the cache only after the PNG check", async () => {
  const { readFileSync } = await import("node:fs");
  const route = readFileSync(new URL("../app/kiosk/api/weather/radar/frame/route.ts", import.meta.url), "utf8");
  assert.match(route, /readBytesCapped\(res, FRAME_CAP_BYTES\)/);
  assert.ok(!route.includes("res.arrayBuffer()"));
  assert.match(route, /if \(!body \|\| !isPngBytes\(body\)\) \{\s+if \(layer === null\) frameCache\.markMiss/);
  assert.ok(route.indexOf("isPngBytes(body)") < route.indexOf("frameCache.set("));
});
