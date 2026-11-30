import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

// Source scans: these files import "@/" aliases, so node:test cannot load them.
const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const oidc = read("./oidc.ts");
const login = read("../app/api/auth/oidc/login/route.ts");
const callback = read("../app/api/auth/oidc/callback/route.ts");
const page = read("../app/login/page.tsx");
const form = read("../app/login/login-form.tsx");

describe("SSO step-up: the flag and the provider prompt", () => {
  it("only a step-up authorize URL carries prompt=login and max_age=0", () => {
    assert.match(oidc, /buildAuthorizationUrl\(redirectUri: string, reauth = false\)/);
    assert.match(oidc, /if \(reauth\) \{\s*url\.searchParams\.set\("prompt", "login"\);\s*url\.searchParams\.set\("max_age", "0"\);\s*\}/);
    assert.equal((oidc.match(/"max_age"/g) ?? []).length, 1);
  });
  it("the login route reads the exact flag and stores reauthAt in the signed flow cookie", () => {
    assert.ok(login.includes('searchParams.get("reauth") === "1"'));
    assert.match(login, /reauthAt: Math\.floor\(Date\.now\(\) \/ 1000\)/);
  });
  it("the callback decides from the flow cookie and never reads reauth from its own URL", () => {
    assert.ok(!callback.includes('searchParams.get("reauth")'));
    assert.ok(callback.includes("flow.reauthAt"));
    assert.ok(callback.includes("authTimeVerdict("));
    const verdictAt = callback.indexOf("authTimeVerdict(");
    assert.ok(verdictAt > -1 && verdictAt < callback.indexOf("createSessionToken("), "the step-up verdict runs before the session token is minted");
    assert.ok(callback.includes('ssoErrorRedirect(req, "reauth")'));
  });
  it("a reauth refusal keeps reauth=1 on the error URL so Try again re-runs the step-up", () => {
    assert.ok(callback.includes('if (code === "reauth") url.searchParams.set("reauth", "1")'));
  });
  it("the login page passes only the exact flag on, and the form sends the SSO button to the step-up route", () => {
    assert.ok(page.includes('reauth === "1"'));
    assert.ok(page.includes('"reauth"'));
    assert.ok(form.includes('"/api/auth/oidc/login?reauth=1"'));
    assert.match(form, /reauth: "Your provider didn't ask for your password, so this can't be confirmed. Try again, or set ADMIN_PASSWORD_HASH on the server."/);
  });
});
