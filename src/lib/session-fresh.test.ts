import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { SignJWT } from "jose";
import { REAUTH_WINDOW_S, createSessionToken, sessionIsFresh } from "./auth.ts";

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

describe("sessionIsFresh: an SSO session is judged by the provider's auth_time, not iat", () => {
  it("via sso with a fresh iat but an 11-minute-old or missing aat fails", async () => {
    assert.equal(await sessionIsFresh(await token({ via: "sso", aat: now() - 660 }, now()), 0), false);
    assert.equal(await sessionIsFresh(await token({ via: "sso" }, now()), 0), false);
  });
  it("via sso with an aat 2 minutes old passes, even when iat is old", async () => {
    assert.equal(await sessionIsFresh(await token({ via: "sso", aat: now() - 120 }, now()), 0), true);
    assert.equal(await sessionIsFresh(await token({ via: "sso", aat: now() - 120 }, now() - 660), 0), true);
  });
  it("via sso with an aat far in the future fails", async () => {
    assert.equal(await sessionIsFresh(await token({ via: "sso", aat: now() + 600 }, now()), 0), false);
  });
  it("a session with no via keeps the iat rule, whatever aat says", async () => {
    assert.equal(await sessionIsFresh(await token({}, now() - 300), 0), true);
    assert.equal(await sessionIsFresh(await token({ aat: now() - 9999 }, now()), 0), true);
  });
});
describe("sessionIsFresh: tokens from the real createSessionToken", () => {
  it("an SSO token with a 2-minute-old authTime is fresh", async () => assert.equal(await sessionIsFresh(await createSessionToken(0, { authTime: now() - 120 }), 0), true));
  it("an SSO token with no authTime is not fresh, even with a new iat", async () => assert.equal(await sessionIsFresh(await createSessionToken(0, {}), 0), false));
  it("a password token (no sso) stays fresh by iat", async () => assert.equal(await sessionIsFresh(await createSessionToken(0), 0), true));
});
