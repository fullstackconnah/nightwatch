import { describe, it } from "node:test";
import { existsSync } from "node:fs";
import assert from "node:assert/strict";
import { isWildFace, KIOSK_CLOCK_FACES } from "./kiosk-clock-face.ts";
import { isPublicPath, PUBLIC_PATHS } from "./public-paths.ts";

describe("isPublicPath (PR B, segment match)", () => {
  it("has a file in public/ for every picker still it lets through", () => {
    const stills = PUBLIC_PATHS.filter((p) => p.startsWith("/kiosk-still-"));
    assert.ok(stills.length > 0);
    assert.deepEqual(stills.filter((p) => !existsSync(new URL(`../../public${p}`, import.meta.url))), []);
  });

  const publicOnes = [
    "/login", "/api/auth/login", "/api/auth/kiosk", "/api/auth/kiosk/refresh", "/api/auth/kiosk/lock",
    "/api/auth/oidc/login", "/api/auth/oidc/callback", "/kiosk", "/kiosk/api/vitals", "/kiosk/api/list/add", "/kiosk/api/lights", "/kiosk/api/lights/light",
    "/api/mcp", "/api/mcp/sse", "/dashboard.webmanifest", "/kiosk.webmanifest",
    "/kiosk-icon-180.png", "/kiosk-icon-192.png", "/kiosk-icon-512.png",
    // The picker's still of every scene: without this the kiosk is sent to sign in for it.
    // Ripe fetches the photograph of the month by its own path.
    ...["plum", "apple", "lemon", "peach"].map((f) => `/kiosk-ripe-${f}.webp`),
    ...KIOSK_CLOCK_FACES.filter(isWildFace).map((id) => `/kiosk-still-${id}.webp`),
  ];
  const protectedOnes = [
    "/api/mcpfoo", "/loginx", "/login-admin", "/api/authx", "/api/auth/loginx", "/api/auth/kioskx", "/api/auth/oidcx",
    "/kioskx", "/kiosk-icon-999.png", "/kiosk.webmanifest.bak", "/dashboard.webmanifestx", "/api/auth/logout",
    "/", "/api/settings", "/settings",
    "/kiosk-still-other.webp", "/kiosk-still-blinds.webp.bak",
  ];
  for (const p of publicOnes) it(`public: ${p}`, () => assert.equal(isPublicPath(p), true));
  for (const p of protectedOnes) it(`not public: ${p}`, () => assert.equal(isPublicPath(p), false));
});
