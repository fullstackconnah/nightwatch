import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { register } from "node:module";
import { after, before, it } from "node:test";

// ha-doorbell.ts imports "@/lib/..."; map it for this process only (same loader as ha-hunt181.test.ts).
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
const { openCamera } = await import("./ha-doorbell.ts");

const realFetch = globalThis.fetch;
let dir = "";
let hang = true;
let upstreamSignal: AbortSignal | undefined;

before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "nw-cam-connect-"));
  process.env.DATA_DIR = dir;
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ homeassistant: { url: "http://ha.invalid:8123", token: "t" } }));
  globalThis.fetch = ((_u: unknown, init: RequestInit) => {
    upstreamSignal = init.signal as AbortSignal;
    if (!hang) return Promise.resolve(new Response("x", { headers: { "content-type": "multipart/x-mixed-replace" } }));
    return new Promise((_, reject) => init.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
  }) as typeof fetch;
});
after(() => {
  globalThis.fetch = realFetch;
  fs.rmSync(dir, { recursive: true, force: true });
});

it("a stream whose headers never arrive fails after the connect deadline (the route then frees its slot)", async () => {
  const r = await openCamera("camera.door", "stream", new AbortController().signal, 30);
  assert.ok("error" in r && r.status === 502);
  const route = fs.readFileSync(new URL("../app/kiosk/api/doorbell/camera/route.ts", import.meta.url), "utf8");
  assert.match(route, /if \("error" in upstream\) \{\s+release\?\.\(\);/);
});

it("once headers arrive the connect deadline no longer touches the running stream", async () => {
  hang = false;
  const r = await openCamera("camera.door", "stream", new AbortController().signal, 20);
  assert.ok(r instanceof Response);
  await new Promise((res) => setTimeout(res, 60));
  assert.equal(upstreamSignal?.aborted, false);
});
