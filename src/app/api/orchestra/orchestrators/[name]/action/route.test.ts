import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { register } from "node:module";
import { afterEach, beforeEach, describe, it } from "node:test";

// The route imports "@/lib/..." and "next/server", which plain node cannot resolve; map them for this process only
// (same trick as kiosk-unlock-route.test.ts).
const SRC = new URL("../../../../../../", import.meta.url).href;
register("data:text/javascript," + encodeURIComponent(`
const SRC = ${JSON.stringify(SRC)};
export async function resolve(s, c, next) {
  if (s.startsWith("@/")) return next(SRC + s.slice(2) + ".ts", c);
  if (s === "next/server" || s === "next/headers") return next(s + ".js", c);
  return next(s, c);
}`));
const { NextRequest } = await import("next/server");
const { POST } = await import("./route.ts");
const { KIOSK_ELEVATION_COOKIE, SESSION_COOKIE, createKioskElevationToken, createSessionToken, kioskPinTag } = await import("../../../../../../lib/auth.ts");
const { sessionEpoch } = await import("../../../../../../lib/config.ts");

const ENV = ["DATA_DIR", "KIOSK_PIN", "SESSION_SECRET", "ORCHESTRA_URL", "ORCHESTRA_TOKEN", "ORCHESTRA_WRITE_TOKEN"] as const;
const saved: Record<string, string | undefined> = {};
const realFetch = globalThis.fetch;
let dir = "";
let calls: { url: string; init: RequestInit }[] = [];
let upstream: () => Response | Promise<Response> = () => Response.json({ ok: true, result: "stopped" });

beforeEach(() => {
  for (const k of ENV) saved[k] = process.env[k];
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "orch-action-"));
  process.env.DATA_DIR = dir;
  process.env.SESSION_SECRET = "test-only-action-route-secret";
  process.env.KIOSK_PIN = "123456";
  process.env.ORCHESTRA_URL = "http://192.0.2.10:7420";
  process.env.ORCHESTRA_TOKEN = "read-token-aaaaaaaaaaaaaaaa";
  process.env.ORCHESTRA_WRITE_TOKEN = "write-token-bbbbbbbbbbbbbbb";
  calls = [];
  upstream = () => Response.json({ ok: true, result: "stopped" });
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), init });
    return upstream();
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

const fullCookie = async () => `${SESSION_COOKIE}=${await createSessionToken(sessionEpoch())}`;
async function act(
  body: unknown,
  { name = "dev", cookie, type = "application/json" }: { name?: string; cookie?: string | null; type?: string } = {},
) {
  const headers: Record<string, string> = { "content-type": type };
  const c = cookie === undefined ? await fullCookie() : cookie;
  if (c) headers.cookie = c;
  const req = new NextRequest(`http://localhost/api/orchestra/orchestrators/${name}/action`, {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  return POST(req, { params: Promise.resolve({ name }) });
}

describe("POST /api/orchestra/orchestrators/[name]/action", () => {
  it("refuses a kiosk elevation and a missing cookie with 403 and never calls upstream", async () => {
    const kiosk = `${KIOSK_ELEVATION_COOKIE}=${await createKioskElevationToken(sessionEpoch(), await kioskPinTag("123456"))}`;
    for (const cookie of [kiosk, null]) {
      const res = await act({ action: "stop" }, { cookie });
      assert.equal(res.status, 403);
    }
    assert.equal(calls.length, 0);
  });

  it("refuses a non-JSON content type with 415, and accepts a charset suffix", async () => {
    const res = await act({ action: "stop" }, { type: "text/plain" });
    assert.equal(res.status, 415);
    assert.equal(calls.length, 0);
    const ok = await act({ action: "stop" }, { type: "application/json; charset=utf-8" });
    assert.equal(ok.status, 200);
  });

  it("refuses an unknown action, a bad lane name, a bad force and a bad body with 400, fetch 0", async () => {
    for (const [body, name] of [
      [{ action: "reboot" }, "dev"],
      [{ action: "stop" }, "Dev;calc"],
      [{ action: "stop", force: "yes" }, "dev"],
      [{}, "dev"],
      [[], "dev"],
      ["not json", "dev"],
    ] as const) {
      const res = await act(body, { name });
      assert.equal(res.status, 400, JSON.stringify(body) + name);
    }
    assert.equal(calls.length, 0);
  });

  it("413 for a body over the cap", async () => {
    const res = await act({ action: "stop", pad: "x".repeat(2000) });
    assert.equal(res.status, 413);
    assert.equal(calls.length, 0);
  });

  it("no write token: 403 controls-off and no upstream call", async () => {
    delete process.env.ORCHESTRA_WRITE_TOKEN;
    const res = await act({ action: "stop" });
    assert.equal(res.status, 403);
    assert.equal((await res.json()).error, "controls-off");
    assert.equal(calls.length, 0);
  });

  it("sends the WRITE token (never the read token) to the matching upstream path with a boolean force", async () => {
    const res = await act({ action: "restart", force: true });
    assert.equal(res.status, 200);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "http://192.0.2.10:7420/v1/orchestrators/dev/restart");
    const h = calls[0].init.headers as Record<string, string>;
    assert.equal(h.Authorization, "Bearer write-token-bbbbbbbbbbbbbbb");
    assert.equal(JSON.stringify(calls[0].init).includes("read-token"), false);
    assert.deepEqual(JSON.parse(String(calls[0].init.body)), { force: true });
  });

  it("success carries fixed fields only; an unknown result is orchestra-failed", async () => {
    upstream = () => Response.json({ ok: true, action: "start", lane: "dev", result: "starting", pid: 7, token: "leak" }, { status: 202 });
    const res = await act({ action: "start" });
    assert.equal(res.status, 202);
    assert.deepEqual(await res.json(), { ok: true, action: "start", lane: "dev", result: "starting" });
    upstream = () => Response.json({ ok: true, result: "exploded" });
    const bad = await act({ action: "stop" });
    assert.equal(bad.status, 502);
    assert.equal((await bad.json()).error, "orchestra-failed");
  });

  it("upstream 409 in-flight keeps the names; an unknown 409 code is orchestra-failed", async () => {
    upstream = () => Response.json({ error: "in-flight", agents: ["dev-builder", 7, "dev-fixer"] }, { status: 409 });
    const res = await act({ action: "stop" });
    assert.equal(res.status, 409);
    assert.deepEqual(await res.json(), { error: "in-flight", agents: ["dev-builder", "dev-fixer"] });
    for (const code of ["already-running", "not-running", "busy", "ambiguous"]) {
      upstream = () => Response.json({ error: code }, { status: 409 });
      const r = await act({ action: "start" });
      assert.equal(r.status, 409);
      assert.equal((await r.json()).error, code);
    }
    upstream = () => Response.json({ error: "because of C:\\secret" }, { status: 409 });
    const odd = await act({ action: "start" });
    assert.equal(odd.status, 502);
    assert.equal((await odd.json()).error, "orchestra-failed");
  });

  it("upstream 401/403 is a 502, never 401; writes-disabled is a 409 writes-off", async () => {
    for (const status of [401, 403]) {
      upstream = () => Response.json({ error: "unauthorized" }, { status });
      const res = await act({ action: "stop" });
      assert.equal(res.status, 502);
      assert.equal((await res.json()).error, "orchestra-rejected-write-token");
    }
    upstream = () => Response.json({ error: "writes-disabled" }, { status: 403 });
    const off = await act({ action: "stop" });
    assert.equal(off.status, 409);
    assert.equal((await off.json()).error, "writes-off");
  });

  it("upstream 404 is 404; 500 maps to a whitelisted code; anything else is orchestra-failed", async () => {
    upstream = () => Response.json({ error: "not found" }, { status: 404 });
    assert.equal((await act({ action: "stop" })).status, 404);
    upstream = () => Response.json({ error: "stop-failed" }, { status: 500 });
    const f = await act({ action: "stop" });
    assert.equal(f.status, 502);
    assert.equal((await f.json()).error, "stop-failed");
    upstream = () => Response.json({ error: "weird" }, { status: 500 });
    assert.equal((await (await act({ action: "stop" })).json()).error, "orchestra-failed");
    for (const status of [400, 405, 413, 415, 503]) {
      upstream = () => Response.json({ error: "x" }, { status });
      const r = await act({ action: "stop" });
      assert.equal(r.status, 502);
      assert.equal((await r.json()).error, "orchestra-failed");
    }
  });

  it("an accepted action whose body cannot be read is 504 orchestra-timeout, so the client settles on the real state", async () => {
    for (const status of [200, 202]) {
      upstream = () => new Response("not json", { status });
      const res = await act({ action: "stop" });
      assert.equal(res.status, 504);
      assert.equal((await res.json()).error, "orchestra-timeout");
    }
    upstream = () => new Response("not json", { status: 500 });
    assert.equal((await act({ action: "stop" })).status, 502);
  });

  it("a network error is 502 orchestra-unreachable; a timeout is 504 orchestra-timeout", async () => {
    upstream = () => {
      throw new Error("connect ECONNREFUSED");
    };
    const res = await act({ action: "stop" });
    assert.equal(res.status, 502);
    assert.equal((await res.json()).error, "orchestra-unreachable");
    upstream = () => {
      throw Object.assign(new Error("t"), { name: "TimeoutError" });
    };
    const t = await act({ action: "stop" });
    assert.equal(t.status, 504);
    assert.equal((await t.json()).error, "orchestra-timeout");
    upstream = () => {
      throw Object.assign(new Error("fetch failed"), { cause: { name: "TimeoutError" } });
    };
    assert.equal((await act({ action: "stop" })).status, 504);
  });

  it("a redirect is not followed and maps to 502 orchestra-failed", async () => {
    upstream = () => new Response(null, { status: 307, headers: { location: "http://198.51.100.9/x" } });
    const res = await act({ action: "stop" });
    assert.equal(res.status, 502);
    assert.equal((await res.json()).error, "orchestra-failed");
    assert.equal(calls[0].init.redirect, "manual");
  });

  it("no reply body ever carries a token", async () => {
    const echo = { echo: "write-token-bbbbbbbbbbbbbbb", agents: ["write-token-bbbbbbbbbbbbbbb"], token: "read-token-aaaaaaaaaaaaaaaa" };
    const mks = [
      () => Response.json({ error: "unauthorized", ...echo }, { status: 401 }),
      () => Response.json({ error: "busy", ...echo }, { status: 409 }),
      () => Response.json({ error: "stop-failed", ...echo }, { status: 500 }),
      () => Response.json({ error: "not found", ...echo }, { status: 404 }),
      () => Response.json({ ok: true, result: "stopped", ...echo }),
    ];
    for (const mk of mks) {
      upstream = mk;
      const text = await (await act({ action: "stop" })).text();
      assert.equal(text.includes("write-token-bbbb") || text.includes("read-token"), false);
    }
  });
});
