import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { register } from "node:module";
import { afterEach, beforeEach, describe, it } from "node:test";

// route.ts imports "@/lib/..." which plain node cannot resolve; map it for this process only.
const SRC = new URL("../../../../", import.meta.url).href;
register("data:text/javascript," + encodeURIComponent(`
const SRC = ${JSON.stringify(SRC)};
export async function resolve(s, c, next) {
  if (s.startsWith("@/")) return next(SRC + s.slice(2) + ".ts", c);
  if (s === "next/server") return next("next/server.js", c);
  if (/^\\.\\.?\\/[^.?]*$/.test(s)) return next(s + ".ts", c);
  return next(s, c);
}`));

const realFetch = globalThis.fetch;
let dir = "";
let fetched: string[];
let savedDir: string | undefined;

beforeEach(() => {
  savedDir = process.env.DATA_DIR;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "assistant-"));
  process.env.DATA_DIR = dir; // no config: Home Assistant is unconfigured, so no entity resolves
  fetched = [];
  globalThis.fetch = (async (url: string | URL | Request) => {
    fetched.push(String(url));
    throw new Error("no network in this test");
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  if (savedDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = savedDir;
  fs.rmSync(dir, { recursive: true, force: true });
});

async function ask(utterance: string) {
  const { POST } = await import("./route.ts");
  const body = JSON.stringify({ utterance });
  const req = new Request("http://kiosk.test/kiosk/api/assistant", {
    method: "POST",
    headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) },
    body,
  });
  return POST(req as never);
}

describe("kiosk assistant: no outside fallback", () => {
  it("an open question gets the unresolved reply and makes no network call", async () => {
    const res = await ask("What is the weather like in Perth today?");
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {
      ok: false,
      say: "I can only help with the lights, rooms and scenes.",
      kind: "unresolved",
    });
    assert.deepEqual(fetched, []);
  });
});
