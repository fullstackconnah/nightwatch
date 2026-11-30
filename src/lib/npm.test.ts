import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { saveConfig } from "./config.ts";
import type { AppConfig } from "./config.ts";
import { getProxyManagerSnapshot } from "./npm.ts";

const realFetch = globalThis.fetch;
let dir: string;
let prevDataDir: string | undefined;
let calls: { method: string; url: string }[];

function setCreds(url: string, password: string) {
  saveConfig({ npm: { url, email: "admin@example.test", password } } as unknown as AppConfig);
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** Stub fetch: `tokens` answers the login, `target` answers probes of the upstream. */
function stub(opts: { tokens?: () => Promise<Response> | Response; target?: (method: string) => Response; host?: string }) {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ method, url });
    if (url.endsWith("/api/tokens")) return (opts.tokens ?? (() => json({ token: "t" })))();
    if (url.endsWith("/proxy-hosts")) {
      return json([{ id: 1, domain_names: ["a.test"], forward_scheme: "http", forward_host: opts.host ?? "up.test", forward_port: 80, enabled: 1, certificate_id: null }]);
    }
    if (url.includes("/api/nginx/")) return json([]);
    return (opts.target ?? (() => new Response("", { status: 200 })))(method);
  }) as typeof fetch;
}

const logins = () => calls.filter((c) => c.url.endsWith("/api/tokens")).length;

beforeEach(() => {
  prevDataDir = process.env.DATA_DIR;
  dir = mkdtempSync(join(tmpdir(), "nw-npm-"));
  process.env.DATA_DIR = dir;
  calls = [];
});

afterEach(() => {
  globalThis.fetch = realFetch;
  if (prevDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = prevDataDir;
  rmSync(dir, { recursive: true, force: true });
});

describe("route probes", () => {
  it("does not retry with GET after a HEAD timeout", async () => {
    setCreds("http://npm-probe.test:81", "pw");
    stub({
      target: () => {
        throw new DOMException("timed out", "TimeoutError");
      },
    });
    const snap = await getProxyManagerSnapshot();
    assert.equal(snap.routes[0].health, "down");
    const probes = calls.filter((c) => c.url.startsWith("http://up.test"));
    assert.deepEqual(probes.map((p) => p.method), ["HEAD"]);
  });
});

describe("TLS upstream", () => {
  const tlsFail = (code: string) => () => {
    throw Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error(code), { code }) });
  };
  for (const code of ["DEPTH_ZERO_SELF_SIGNED_CERT", "SELF_SIGNED_CERT_IN_CHAIN", "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "CERT_HAS_EXPIRED", "ERR_TLS_CERT_ALTNAME_INVALID"]) {
    it(`a certificate check failure (${code}) means up`, async () => {
      setCreds("http://npm-tls.test:81", "pw");
      stub({ target: tlsFail(code), host: `tls-${code.toLowerCase()}.test` }); // the health memo is per target and shared across tests
      assert.equal((await getProxyManagerSnapshot()).routes[0].health, "up");
    });
  }
  it("a refused connection is still down", async () => {
    setCreds("http://npm-refused.test:81", "pw");
    stub({ target: tlsFail("ECONNREFUSED"), host: "refused.test" });
    assert.equal((await getProxyManagerSnapshot()).routes[0].health, "down");
  });
});

describe("certificates in use", () => {
  it("marks a certificate in use only when an enabled route serves it", async () => {
    setCreds("http://npm-inuse.test:81", "pw");
    const host = (id: number, enabled: number, certificate_id: number) => ({ id, domain_names: [`h${id}.test`], forward_scheme: "http", forward_host: "up.test", forward_port: 80, enabled, certificate_id });
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/api/tokens")) return json({ token: "t" });
      if (url.endsWith("/proxy-hosts")) return json([host(1, 1, 1), host(2, 0, 2)]);
      if (url.endsWith("/certificates")) return json([1, 2, 3].map((id) => ({ id, provider: "letsencrypt", domain_names: [`c${id}.test`], expires_on: "2026-12-01 00:00:00" })));
      if (url.includes("/api/nginx/")) return json([]);
      return new Response("", { status: 200 });
    }) as typeof fetch;
    const snap = await getProxyManagerSnapshot();
    assert.deepEqual(snap.certificates.map((c) => [c.id, c.inUse]).sort(), [[1, true], [2, false], [3, false]]);
    assert.equal(snap.certificates[0].expiresOn, "2026-12-01T00:00:00.000Z", "naive NPM UTC date parses to ISO");
  });
  it("a T-form date parses and junk gives null", async () => {
    setCreds("http://npm-dates.test:81", "pw");
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/api/tokens")) return json({ token: "t" });
      if (url.endsWith("/certificates")) return json([
        { id: 1, provider: "x", domain_names: [], expires_on: "2026-12-01T00:00:00.000Z" },
        { id: 2, provider: "x", domain_names: [], expires_on: "not a date" },
      ]);
      if (url.includes("/api/nginx/")) return json([]);
      return new Response("", { status: 200 });
    }) as typeof fetch;
    const snap = await getProxyManagerSnapshot();
    assert.equal(snap.certificates.find((c) => c.id === 1)!.expiresOn, "2026-12-01T00:00:00.000Z");
    assert.equal(snap.certificates.find((c) => c.id === 2)!.expiresOn, null);
  });
});

describe("login retry", () => {
  it("re-logs in once on a 401 and then succeeds", async () => {
    setCreds("http://npm-401.test:81", "pw");
    let hostCalls = 0;
    let n = 0;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/api/tokens")) return json({ token: `t${++n}` });
      if (url.endsWith("/proxy-hosts") && ++hostCalls === 1) return new Response("", { status: 401 });
      if (url.includes("/api/nginx/")) return json([]);
      return new Response("", { status: 200 });
    }) as typeof fetch;
    assert.equal((await getProxyManagerSnapshot()).status, "ok");
    assert.equal(n, 2, "one login before, one after the 401");
  });
  it("two 401s in a row give unauthorized", async () => {
    setCreds("http://npm-401x2.test:81", "pw");
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/api/tokens")) return json({ token: "t" });
      return new Response("", { status: 401 });
    }) as typeof fetch;
    assert.equal((await getProxyManagerSnapshot()).status, "unauthorized");
  });
});

describe("login", () => {
  it("shares one login between concurrent cold polls", async () => {
    setCreds("http://npm-concurrent.test:81", "pw");
    stub({ tokens: async () => json({ token: "t" }) });
    await Promise.all([getProxyManagerSnapshot(), getProxyManagerSnapshot()]);
    assert.equal(logins(), 1);
  });

  it("does not retry a rejected login within 60 s, but does once the password changes", async () => {
    setCreds("http://npm-401.test:81", "wrong");
    stub({ tokens: () => json({ error: "no" }, 401) });
    assert.equal((await getProxyManagerSnapshot()).status, "unauthorized");
    assert.equal((await getProxyManagerSnapshot()).status, "unauthorized");
    assert.equal(logins(), 1);
    setCreds("http://npm-401.test:81", "right");
    await getProxyManagerSnapshot();
    assert.equal(logins(), 2);
  });

  it("does not cache a network failure", async () => {
    setCreds("http://npm-net.test:81", "pw");
    stub({
      tokens: () => {
        throw new Error("down");
      },
    });
    assert.equal((await getProxyManagerSnapshot()).status, "unreachable");
    await getProxyManagerSnapshot();
    assert.equal(logins(), 2);
  });
});

describe("odd NPM replies and credential changes", () => {
  const odd = (hosts: unknown) => {
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/api/tokens")) return json({ token: "t" });
      if (url.endsWith("/proxy-hosts")) return json(hosts);
      if (url.includes("/api/nginx/")) return json([]);
      return new Response("", { status: 200 });
    }) as typeof fetch;
  };
  for (const [name, body] of [["an object instead of an array", {}], ["a null row", [null]]] as const) {
    it(`a 200 with ${name} reads unreachable, not a throw`, async () => {
      setCreds(`http://npm-odd-${name.length}.test:81`, "pw");
      odd(body);
      const snap = await getProxyManagerSnapshot();
      assert.equal(snap.status, "unreachable");
      assert.equal(snap.detail, "Nginx Proxy Manager returned an unexpected response.");
      assert.deepEqual(snap.routes, []);
    });
  }
  it("changed credentials on the same URL log in again instead of reusing the token", async () => {
    setCreds("http://npm-creds.test:81", "pw-a");
    stub({});
    await getProxyManagerSnapshot();
    assert.equal(logins(), 1);
    setCreds("http://npm-creds.test:81", "pw-b");
    await getProxyManagerSnapshot();
    assert.equal(logins(), 2);
  });
});
