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

/**
 * What the callback does with the id_token's auth_time (OIDC Core 2). No `reauthAt` (the signed flow cookie's step-up
 * mark) is an ordinary sign-in: always ok, and `aat` is kept only when auth_time is a sane number. A step-up is ok only
 * when auth_time is valid AND not older than the flow's start (less the skew). The skew is a parameter so this file stays alias-free.
 */
export function authTimeVerdict(a: { authTime: unknown; reauthAt?: number; nowS: number; skewS: number }): { ok: true; aat?: number } | { ok: false } {
  const valid = typeof a.authTime === "number" && Number.isFinite(a.authTime) && a.authTime - a.nowS <= a.skewS;
  const aat = valid ? { aat: a.authTime as number } : {};
  if (a.reauthAt === undefined) return { ok: true, ...aat };
  return valid && (a.authTime as number) >= a.reauthAt - a.skewS ? { ok: true, ...aat } : { ok: false };
}
