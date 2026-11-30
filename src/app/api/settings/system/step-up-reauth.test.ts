import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { register } from "node:module";
import { afterEach, beforeEach, describe, it } from "node:test";
import { SignJWT } from "jose";

// Same loader hook as hermes-daemon/step-up.test.ts: "@/lib/..." and "next/server" are not plain-node specifiers.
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

const ENV = ["DATA_DIR", "SESSION_SECRET", "ADMIN_PASSWORD_HASH"] as const;
const saved: Record<string, string | undefined> = {};
let dir = "";
const REAUTH = { error: "Sign in again to change this. Sign-in settings need a sign-in from the last 10 minutes.", stepUp: "reauth" };

beforeEach(() => {
  for (const k of ENV) saved[k] = process.env[k];
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "system-reauth-"));
  process.env.DATA_DIR = dir;
  process.env.SESSION_SECRET = "test-only-system-reauth-secret";
  delete process.env.ADMIN_PASSWORD_HASH; // an SSO-only install: no password to ask for
});
afterEach(() => {
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

const session = (ageS: number) =>
  new SignJWT({ sub: "admin", typ: "session", ep: 0 })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt(Math.floor(Date.now() / 1000) - ageS)
    .setExpirationTime("7d")
    .sign(new TextEncoder().encode(process.env.SESSION_SECRET));
function post(patch: unknown, cookie?: string) {
  const body = JSON.stringify(patch);
  return POST(new NextRequest("http://localhost/api/settings/system", {
    method: "POST",
    body,
    headers: { "content-length": String(Buffer.byteLength(body)), ...(cookie ? { cookie: "hd_session=" + cookie } : {}) },
  }));
}
const SSO = { oidcIssuer: "https://idp.example.test", oidcClientId: "nightwatch" };
const savedIssuer = () => {
  const f = path.join(dir, "config.json");
  return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")).system?.oidcIssuer : undefined;
};

describe("POST /api/settings/system: no admin password set asks for a recent sign-in (hunt 186 F1)", () => {
  it("a 5-minute-old session saves the SSO issuer", async () => {
    const res = await post(SSO, await session(300));
    assert.equal(res.status, 200);
    assert.equal(savedIssuer(), SSO.oidcIssuer);
  });
  it("an 11-minute-old session is refused 403 reauth and nothing is saved", async () => {
    const res = await post(SSO, await session(660));
    assert.equal(res.status, 403);
    assert.deepEqual(await res.json(), REAUTH);
    assert.equal(savedIssuer(), undefined);
  });
  it("no cookie and a bad cookie are refused, never saved", async () => {
    for (const cookie of [undefined, "garbage"]) {
      const res = await post(SSO, cookie);
      assert.equal(res.status, 403);
      assert.equal((await res.json()).stepUp, "reauth");
    }
    assert.equal(savedIssuer(), undefined);
  });
});
