import { NextRequest, NextResponse } from "next/server";
import type { JWTPayload } from "jose";
import {
  OIDC_FLOW_COOKIE,
  clearedOidcFlowCookieOptions,
  exchangeCode,
  oidcAllowListCheck,
  oidcConfig,
  verifyIdToken,
  verifyOidcFlowToken,
} from "@/lib/oidc";
import { exchangeErrorCode, isSecureRequest, logOidcFailure, requestOrigin, ssoErrorUrl } from "@/lib/oidc-origin";
import { REAUTH_SKEW_S, SESSION_COOKIE, createSessionToken, isMissingSecretError, sessionCookieOptions } from "@/lib/auth";
import { authTimeVerdict } from "@/lib/oidc-claims";
import { sessionEpoch } from "@/lib/config";


export const dynamic = "force-dynamic";

/** Every failure path lands here: 302 to /login?sso_error=<code>, with the
 *  transient flow cookie always cleared (single-use, cleared on callback
 *  regardless of outcome — see src/lib/oidc.ts). The raw error never reaches
 *  the URL, only one of the four codes the login page knows how to render. */
function ssoErrorRedirect(req: NextRequest, code: "denied" | "exchange_failed" | "verify_failed" | "config" | "settings" | "reauth") {
  const url = ssoErrorUrl(req, code);
  if (code === "reauth") url.searchParams.set("reauth", "1"); // keeps the SSO button on the step-up flow
  const res = NextResponse.redirect(url);
  res.cookies.set(OIDC_FLOW_COOKIE, "", clearedOidcFlowCookieOptions());
  return res;
}

export async function GET(req: NextRequest) {
  if (!oidcConfig()) {
    return ssoErrorRedirect(req, "config");
  }

  const { searchParams } = req.nextUrl;

  // Authelia redirects back with ?error=... on user cancel / access_denied /
  // any authorization-stage refusal, without ever hitting the token endpoint.
  if (searchParams.get("error")) {
    return ssoErrorRedirect(req, "denied");
  }

  const flow = await verifyOidcFlowToken(req.cookies.get(OIDC_FLOW_COOKIE)?.value);
  const state = searchParams.get("state");
  const code = searchParams.get("code");

  // Missing/expired/tampered flow cookie, no code, or a state that doesn't
  // match what /api/auth/oidc/login stashed — all collapse to "denied": none
  // of these represent a completed, trustworthy consent from Authelia.
  if (!flow || !code || !state || state !== flow.state) {
    return ssoErrorRedirect(req, "denied");
  }

  const redirectUri = `${requestOrigin(req)}/api/auth/oidc/callback`;

  let idToken: string;
  try {
    const tokens = await exchangeCode(code, redirectUri, flow.verifier);
    idToken = tokens.id_token;
  } catch (err) {
    logOidcFailure(err);
    return ssoErrorRedirect(req, exchangeErrorCode(err));
  }

  let payload: JWTPayload;
  try {
    payload = await verifyIdToken(idToken, flow.nonce);
  } catch (err) {
    logOidcFailure(err);
    return ssoErrorRedirect(req, "verify_failed");
  }
  const verdict = oidcAllowListCheck(payload);
  if (verdict !== "allowed") return ssoErrorRedirect(req, verdict);

  // shortcut: assumes the IdP honours max_age=0 and sends auth_time (OIDC Core 3.1.2.1); an IdP that does not makes SSO-only step-up refuse every time, exit is ADMIN_PASSWORD_HASH.
  const authTime = authTimeVerdict({ authTime: payload.auth_time, reauthAt: flow.reauthAt, nowS: Math.floor(Date.now() / 1000), skewS: REAUTH_SKEW_S });
  if (!authTime.ok) {
    logOidcFailure(new Error("step-up sign-in without a recent auth_time"));
    return ssoErrorRedirect(req, "reauth");
  }

  // Same session helper the password login mints from — no forked session
  // logic, no id_token/access_token ever set on any client-visible cookie.
  // Post-login destination is always "/", never a caller-supplied path.
  let token: string;
  try {
    token = await createSessionToken(sessionEpoch(), { authTime: authTime.aat });
  } catch (e) {
    // Production without SESSION_SECRET: the login page shows its "SSO is not available" copy, not a raw 500.
    if (!isMissingSecretError(e)) throw e;
    return ssoErrorRedirect(req, "config");
  }
  const res = NextResponse.redirect(new URL("/", requestOrigin(req)));
  res.cookies.set(SESSION_COOKIE, token, sessionCookieOptions(isSecureRequest(req)));
  res.cookies.set(OIDC_FLOW_COOKIE, "", clearedOidcFlowCookieOptions());
  return res;
}
