import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { register } from "node:module";
import { afterEach, beforeEach, describe, it } from "node:test";

// The route imports "@/lib/..." and "next/server", which plain node cannot resolve; map them for this process only.
const SRC = new URL("../../../../", import.meta.url).href;
register("data:text/javascript," + encodeURIComponent(`
const SRC = ${JSON.stringify(SRC)};
export async function resolve(s, c, next) {
  if (s.startsWith("@/")) return next(SRC + s.slice(2) + ".ts", c);
  if (s === "next/server" || s === "next/headers") return next(s + ".js", c);
  return next(s, c);
}`));
const { NextRequest } = await import("next/server");
const { POST } = await import("./route.ts");
const { allowAsk, reset } = await import("../../../../lib/kiosk-ask-limit.ts");

const ENV = ["DATA_DIR", "SESSION_SECRET", "HERMES_API_URL", "HERMES_API_TOKEN"] as const;
const saved: Record<string, string | undefined> = {};
const realFetch = globalThis.fetch;
let dir = "";

beforeEach(() => {
  for (const k of ENV) saved[k] = process.env[k];
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "hermes-ask-"));
  process.env.DATA_DIR = dir;
  process.env.SESSION_SECRET = "test-only-hermes-ask-secret";
  process.env.HERMES_API_URL = "http://hermes.test:8765";
  process.env.HERMES_API_TOKEN = "test-only-token";
  reset();
});
afterEach(() => {
  globalThis.fetch = realFetch;
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  fs.rmSync(dir, { recursive: true, force: true });
  reset();
});

function ask() {
  const body = JSON.stringify({ kind: "ask", question: "hi" });
  return POST(new NextRequest("http://localhost/api/hermes-ctl/run", {
    method: "POST",
    body,
    headers: { "content-length": String(Buffer.byteLength(body)) },
  }));
}

describe("POST /api/hermes-ctl/run: kiosk ask slot (H194-6)", () => {
  it("gives the slot back when Hermes is unreachable", async () => {
    globalThis.fetch = (async () => { throw new Error("connect ECONNREFUSED"); }) as typeof fetch;
    assert.notEqual((await ask()).status, 202);
    assert.equal(allowAsk().ok, true);
  });

  it("gives the slot back when Hermes is not configured", async () => {
    delete process.env.HERMES_API_TOKEN;
    assert.notEqual((await ask()).status, 202);
    assert.equal(allowAsk().ok, true);
  });

  it("gives the slot back on a 409 busy", async () => {
    globalThis.fetch = (async () => new Response(JSON.stringify({ error: "busy" }), { status: 409 })) as typeof fetch;
    assert.equal((await ask()).status, 409);
    assert.equal(allowAsk().ok, true);
  });

  it("gives the slot back on a non-202 status such as 500", async () => {
    globalThis.fetch = (async () => new Response("boom", { status: 500 })) as typeof fetch;
    assert.notEqual((await ask()).status, 202);
    assert.equal(allowAsk().ok, true);
  });

  it("keeps the slot when Hermes answered 202 with a non-JSON body", async () => {
    globalThis.fetch = (async () => new Response("not json", { status: 202 })) as typeof fetch;
    assert.notEqual((await ask()).status, 202);
    assert.deepEqual(allowAsk(), { ok: false, reason: "rate" });
  });

  it("keeps the slot when Hermes answered 202 without a jobId", async () => {
    globalThis.fetch = (async () => new Response(JSON.stringify({}), { status: 202 })) as typeof fetch;
    assert.notEqual((await ask()).status, 202);
    assert.deepEqual(allowAsk(), { ok: false, reason: "rate" });
  });

  it("keeps the slot on a timeout, because the POST may have reached the daemon", async () => {
    globalThis.fetch = (async () => { throw new DOMException("timed out", "TimeoutError"); }) as typeof fetch;
    assert.notEqual((await ask()).status, 202);
    assert.deepEqual(allowAsk(), { ok: false, reason: "rate" });
  });

  it("keeps the slot when the job started", async () => {
    globalThis.fetch = (async () => new Response(JSON.stringify({ jobId: "job-1" }), { status: 202 })) as typeof fetch;
    assert.equal((await ask()).status, 202);
    assert.deepEqual(allowAsk(), { ok: false, reason: "rate" });
  });
});
