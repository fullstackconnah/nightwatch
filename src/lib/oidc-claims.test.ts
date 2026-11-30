import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";

import { checkIdToken } from "./oidc-claims.ts";
import { logOidcFailure } from "./oidc-origin.ts";

const ISS = "https://idp.example.test";
const CLIENT = "nightwatch";
const NONCE = "n-123";
const { publicKey, privateKey } = await generateKeyPair("ES256");
const jwks = createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), kid: "k1", alg: "ES256" }] });

/** exp and iat are on by default; a case turns one off with null. */
function idToken(over: { aud?: string | string[]; azp?: string; exp?: number | null; iat?: number | null } = {}) {
  const jwt = new SignJWT({ nonce: NONCE, ...(over.azp ? { azp: over.azp } : {}) })
    .setProtectedHeader({ alg: "ES256", kid: "k1" })
    .setIssuer(ISS)
    .setSubject("u1")
    .setAudience(over.aud ?? CLIENT);
  if (over.exp !== null) jwt.setExpirationTime(over.exp ?? "5m");
  if (over.iat !== null) jwt.setIssuedAt(over.iat ?? undefined);
  return jwt.sign(privateKey);
}
const verify = (t: string) => checkIdToken(t, jwks, ISS, CLIENT, NONCE);
const refused = Error;

afterEach(() => mock.restoreAll());

describe("checkIdToken (hunt 186 F3)", () => {
  it("a good single-audience token passes", async () => assert.equal((await verify(await idToken())).sub, "u1"));
  it("a token with no exp is refused", async () => assert.rejects(verify(await idToken({ exp: null })), refused));
  it("a token with no iat is refused", async () => assert.rejects(verify(await idToken({ iat: null })), refused));
  it("aud [client, other] with no azp is refused", async () => assert.rejects(verify(await idToken({ aud: [CLIENT, "other"] })), refused));
  it("aud [client, other] with azp for another client is refused", async () => assert.rejects(verify(await idToken({ aud: [CLIENT, "other"], azp: "other" })), refused));
  it("aud [client, other] with azp = client passes", async () => assert.equal((await verify(await idToken({ aud: [CLIENT, "other"], azp: CLIENT }))).sub, "u1"));
  it("aud [client] alone needs no azp", async () => assert.equal((await verify(await idToken({ aud: [CLIENT] }))).sub, "u1"));
});

describe("logOidcFailure (hunt 186 F4)", () => {
  it("logs the code and the message, and no token appears", async () => {
    const token = await idToken({ exp: null });
    const warn = mock.method(console, "warn", () => {});
    await verify(token).catch((e) => logOidcFailure(Object.assign(e, { code: "verify_failed" })));
    assert.equal(warn.mock.callCount(), 1);
    const [tag, code, message] = warn.mock.calls[0].arguments;
    assert.equal(tag, "oidc callback");
    assert.equal(code, "verify_failed");
    assert.ok(String(message).length > 0);
    for (const part of token.split(".")) assert.ok(!JSON.stringify(warn.mock.calls[0].arguments).includes(part));
  });
  it("cuts the message to 200 characters and survives a non-Error", () => {
    const warn = mock.method(console, "warn", () => {});
    logOidcFailure(Object.assign(new Error("x".repeat(500)), { code: "exchange_failed" }));
    logOidcFailure("a string");
    assert.equal((warn.mock.calls[0].arguments[2] as string).length, 200);
    assert.deepEqual(warn.mock.calls[1].arguments, ["oidc callback", "error", "unknown error"]);
  });
});
