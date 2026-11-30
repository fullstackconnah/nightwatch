import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { SignJWT } from "jose";
import { REAUTH_WINDOW_S, sessionIsFresh } from "./auth.ts";

// Fake value only; real secrets never appear in tests.
const SECRET = "test-only-session-fresh-secret";
const prev = process.env.SESSION_SECRET;
beforeEach(() => { process.env.SESSION_SECRET = SECRET; });
afterEach(() => {
  if (prev === undefined) delete process.env.SESSION_SECRET;
  else process.env.SESSION_SECRET = prev;
});

const now = () => Math.floor(Date.now() / 1000);
const token = (claims: Record<string, unknown>, iat: number | undefined, secret = SECRET) => {
  const jwt = new SignJWT({ sub: "admin", typ: "session", ep: 0, ...claims }).setProtectedHeader({ alg: "HS256" }).setExpirationTime("7d");
  if (iat !== undefined) jwt.setIssuedAt(iat);
  return jwt.sign(new TextEncoder().encode(secret));
};

describe("sessionIsFresh: a no-password install asks for a recent sign-in", () => {
  it("the window is ten minutes", () => assert.equal(REAUTH_WINDOW_S, 600));
  it("5 minutes old passes", async () => assert.equal(await sessionIsFresh(await token({}, now() - 300), 0), true));
  it("11 minutes old fails", async () => assert.equal(await sessionIsFresh(await token({}, now() - 660), 0), false));
  it("issued 30 s in the future passes (skew), 120 s in the future fails", async () => {
    assert.equal(await sessionIsFresh(await token({}, now() + 30), 0), true);
    assert.equal(await sessionIsFresh(await token({}, now() + 120), 0), false);
  });
  it("no cookie, a garbage cookie and a token signed with another secret fail", async () => {
    assert.equal(await sessionIsFresh(undefined, 0), false);
    assert.equal(await sessionIsFresh("not-a-jwt", 0), false);
    assert.equal(await sessionIsFresh(await token({}, now(), "another-secret-entirely"), 0), false);
  });
  it("a token with no iat fails", async () => assert.equal(await sessionIsFresh(await token({}, undefined), 0), false));
  it("a fresh token of another kind, or under an old epoch, fails", async () => {
    assert.equal(await sessionIsFresh(await token({ typ: "kiosk" }, now()), 0), false);
    assert.equal(await sessionIsFresh(await token({ ep: 1 }, now()), 2), false);
  });
});
