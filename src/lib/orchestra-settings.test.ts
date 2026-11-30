import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { mergeOrchestraSettings, publicSystem } from "./orchestra-settings.ts";
import { resetLastOk, trackLastOk } from "./orchestra-view.ts";
import type { OrchestraSnapshot } from "./types/orchestra.ts";

const SENTINEL = "tok-SENTINEL-do-not-leak";

describe("mergeOrchestraSettings", () => {
  const existing = { orchestraUrl: "http://192.0.2.10:7420", orchestraToken: "old-token" };

  it("keeps url and token when the body omits them", () => {
    assert.deepEqual(mergeOrchestraSettings({}, existing), { ...existing, orchestraWriteToken: undefined });
  });

  it("sets them when given, and an empty token keeps the stored one", () => {
    assert.deepEqual(
      mergeOrchestraSettings({ orchestraUrl: " http://192.0.2.11:7420 ", orchestraToken: "new" }, existing),
      { orchestraUrl: "http://192.0.2.11:7420", orchestraToken: "new", orchestraWriteToken: undefined },
    );
    assert.equal((mergeOrchestraSettings({ orchestraToken: "" }, existing) as { orchestraToken: string }).orchestraToken, "old-token");
  });

  it("an explicit empty url clears it (falls back to the env var)", () => {
    assert.equal((mergeOrchestraSettings({ orchestraUrl: "" }, existing) as { orchestraUrl: string }).orchestraUrl, "");
  });

  it("clearOrchestraToken drops the stored token and leaves the url alone", () => {
    assert.deepEqual(mergeOrchestraSettings({ clearOrchestraToken: true }, existing), { orchestraUrl: existing.orchestraUrl, orchestraToken: undefined, orchestraWriteToken: undefined });
    // a clear wins over a typed token, like clearMcpToken
    assert.equal((mergeOrchestraSettings({ clearOrchestraToken: true, orchestraToken: "x" }, existing) as { orchestraToken?: string }).orchestraToken, undefined);
    assert.equal((mergeOrchestraSettings({ clearOrchestraToken: false }, existing) as { orchestraToken?: string }).orchestraToken, "old-token");
    // only a real boolean true clears; a string or number from a sloppy client keeps the token
    for (const sloppy of ["true", 1]) {
      assert.equal((mergeOrchestraSettings({ clearOrchestraToken: sloppy }, existing) as { orchestraToken?: string }).orchestraToken, "old-token");
    }
  });

  it("A1: the stored token follows a path change but not an origin change or a removed url", () => {
    const tok = (b: object) => (mergeOrchestraSettings(b, existing) as { orchestraToken?: string }).orchestraToken;
    assert.equal(tok({ orchestraUrl: existing.orchestraUrl }), "old-token");
    assert.equal(tok({ orchestraUrl: "http://192.0.2.10:7420/api" }), "old-token");
    assert.equal(tok({ orchestraUrl: "https://orchestra.example" }), undefined);
    assert.equal(tok({ orchestraUrl: "https://orchestra.example", orchestraToken: "fake-token" }), "fake-token");
    assert.equal(tok({ orchestraUrl: "" }), undefined);
    assert.deepEqual(mergeOrchestraSettings({ orchestraUrl: "nope" }, existing), { error: "Orchestra service URL must be an http(s) URL" });
  });

  it("rejects a url that is not http(s)", () => {
    for (const bad of ["ftp://x:1", "192.0.2.10:7420", "not a url", "javascript:alert(1)"]) {
      assert.deepEqual(mergeOrchestraSettings({ orchestraUrl: bad }, existing), { error: "Orchestra service URL must be an http(s) URL" });
    }
  });
});

describe("publicSystem (what GET /api/settings returns)", () => {
  it("never returns the OIDC allow-list", () => {
    const out = publicSystem({ oidcAllowedUsers: "x" });
    assert.equal(JSON.stringify(out).includes("oidcAllowedUsers"), false);
  });

  it("returns orchestraUrl but never any secret, whatever the stored block holds", () => {
    const out = publicSystem({
      orchestraUrl: "http://192.0.2.10:7420",
      orchestraToken: SENTINEL,
      mcpToken: SENTINEL,
      kioskPin: SENTINEL,
      hermesApiToken: SENTINEL,
      oidcClientSecret: SENTINEL,
      adminPasswordHash: SENTINEL,
    });
    assert.equal(out?.orchestraUrl, "http://192.0.2.10:7420");
    assert.equal(JSON.stringify(out).includes(SENTINEL), false);
  });
});

describe("system route wiring (source-level)", () => {
  const src = readFileSync(new URL("../app/api/settings/system/route.ts", import.meta.url), "utf8");
  it("carries orchestraUrl and orchestraToken into the saved system block", () => {
    const block = /system: \{[\s\S]*?updatedAt: now,/.exec(src)?.[0] ?? "";
    assert.match(block, /orchestraUrl/);
    assert.match(block, /orchestraToken/);
  });
  it("declares clearOrchestraToken on the body type", () => {
    assert.match(src, /clearOrchestraToken\?: unknown/);
  });
});

describe("settings GET wiring (source-level)", () => {
  const src = readFileSync(new URL("../app/api/settings/route.ts", import.meta.url), "utf8");
  it("sanitizes through publicSystem and reports orchestraConfigured, never the token", () => {
    assert.match(readFileSync(new URL("./settings/public-config.ts", import.meta.url), "utf8"), /publicSystem\(config\.system\)/);
    assert.match(src, /orchestraConfigured/);
    assert.equal(/orchestraToken/.test(src.replace(/systemSetting\("orchestraToken", "ORCHESTRA_TOKEN"\)/g, "").replace(/systemSettingSaved\("orchestraToken"\)/g, "").replace(/orchestraTokenS(et|aved)/g, "")), false);
  });

  it("reports orchestraTokenSet from the token that would be used, as a boolean only", () => {
    assert.ok(src.includes("orchestraTokenSet: orchestraTokenSet(),"));
  });
});

describe("last-known snapshot", () => {
  const snap = (name: string) => ({ status: "ok", orchestrators: [{ name }] }) as unknown as OrchestraSnapshot;
  it("keeps the last ok snapshot until a settings save resets it", () => {
    resetLastOk();
    assert.equal(trackLastOk(snap("old")), trackLastOk(undefined));
    assert.equal(trackLastOk({ status: "unreachable" } as unknown as OrchestraSnapshot)?.orchestrators[0]?.name, "old");
    resetLastOk();
    assert.equal(trackLastOk({ status: "unreachable" } as unknown as OrchestraSnapshot), null);
  });
});

describe("mergeOrchestraSettings: the write token (B1)", () => {
  const existing = { orchestraUrl: "http://192.0.2.10:7420", orchestraToken: "old-token", orchestraWriteToken: "old-write" };
  const write = (b: object) => (mergeOrchestraSettings(b, existing) as { orchestraWriteToken?: string }).orchestraWriteToken;

  it("a typed value is saved (trimmed), blank keeps the stored one, omitted keeps it", () => {
    assert.equal(write({ orchestraWriteToken: " new-write " }), "new-write");
    assert.equal(write({ orchestraWriteToken: "" }), "old-write");
    assert.equal(write({ orchestraWriteToken: "   " }), "old-write");
    assert.equal(write({}), "old-write");
  });

  it("clearOrchestraWriteToken: true clears it and wins over a typed one; the read token is untouched", () => {
    assert.equal(write({ clearOrchestraWriteToken: true }), undefined);
    assert.equal(write({ clearOrchestraWriteToken: true, orchestraWriteToken: "x" }), undefined);
    assert.equal((mergeOrchestraSettings({ clearOrchestraWriteToken: true }, existing) as { orchestraToken?: string }).orchestraToken, "old-token");
    for (const sloppy of ["true", 1]) assert.equal(write({ clearOrchestraWriteToken: sloppy }), "old-write");
  });

  it("clearing the read token leaves the write token alone, and the reverse", () => {
    assert.equal(write({ clearOrchestraToken: true }), "old-write");
    assert.equal((mergeOrchestraSettings({ orchestraWriteToken: "n" }, existing) as { orchestraToken?: string }).orchestraToken, "old-token");
  });

  it("a changed origin or a removed url drops the stored write token; a typed one survives", () => {
    assert.equal(write({ orchestraUrl: "http://192.0.2.10:7420/api" }), "old-write");
    assert.equal(write({ orchestraUrl: "https://orchestra.example" }), undefined);
    assert.equal(write({ orchestraUrl: "" }), undefined);
    assert.equal(write({ orchestraUrl: "https://orchestra.example", orchestraWriteToken: "fresh" }), "fresh");
  });

  it("publicSystem never returns it", () => {
    assert.equal(JSON.stringify(publicSystem({ orchestraUrl: "http://192.0.2.10:7420", orchestraWriteToken: SENTINEL })).includes(SENTINEL), false);
  });

  it("the system route saves it and the settings replies carry only the Set/Saved flags", () => {
    const sys = readFileSync(new URL("../app/api/settings/system/route.ts", import.meta.url), "utf8");
    assert.match(sys, /orchestraWriteToken: orchestra\.orchestraWriteToken,/);
    assert.match(sys, /clearOrchestraWriteToken\?: unknown;/);
    assert.ok(sys.includes("orchestraWriteTokenSet: orchestraWriteTokenSet(),"));
    const get = readFileSync(new URL("../app/api/settings/route.ts", import.meta.url), "utf8");
    assert.equal(get.match(/orchestraWriteTokenSet: orchestraWriteTokenSet\(\),/g)?.length, 2);
    assert.equal(get.match(/orchestraWriteTokenSaved: systemSettingSaved\("orchestraWriteToken"\),/g)?.length, 2);
    assert.equal(/orchestraWriteToken\b(?!Set|Saved)/.test(get.replace(/systemSettingSaved\("orchestraWriteToken"\)/g, "")), false);
  });
});
