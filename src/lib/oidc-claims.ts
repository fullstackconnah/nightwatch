/* id_token claim checks, alias-free so node:test can load them. Throws a plain Error; oidc.ts wraps it as verify_failed. */
import { jwtVerify, type JWTPayload, type JWTVerifyGetKey } from "jose";

/** The key lookup is a parameter so a test can sign with a local key set. */
export async function checkIdToken(idToken: string, jwks: JWTVerifyGetKey, issuer: string, clientId: string, expectedNonce: string): Promise<JWTPayload> {
  // issuer/audience add the iss/aud checks; requiredClaims makes a token with no exp or iat fail (jose checks them only when present).
  const { payload } = await jwtVerify(idToken, jwks, { issuer, audience: clientId, requiredClaims: ["exp", "iat"] });
  // OIDC Core 3.1.3.7: several audiences need azp, and it must be this client.
  if (Array.isArray(payload.aud) && payload.aud.length > 1 && payload.azp !== clientId) {
    throw new Error("multi-audience id_token without azp for this client");
  }
  if (typeof payload.nonce !== "string" || payload.nonce !== expectedNonce) throw new Error("nonce mismatch");
  return payload;
}
