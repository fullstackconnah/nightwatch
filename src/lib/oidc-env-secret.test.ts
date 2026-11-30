import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { saveConfig, secretForSettingUrl } from "./config.ts";
import type { AppConfig } from "./config.ts";

// oidc.ts can't be imported under --experimental-strip-types (TypeScript parameter property),
// so these tests drive the reader oidcConfig() uses and pin that oidcConfig() and the routes call it.
const ENV_KEYS = ["OIDC_ISSUER", "OIDC_CLIENT_ID", "OIDC_CLIENT_SECRET", "DATA_DIR"];
const saved: Record<string, string | undefined> = {};
let dir: string;

beforeEach(() => {
  for (const k of ENV_KEYS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  dir = mkdtempSync(join(tmpdir(), "nw-oidcsec-"));
  process.env.DATA_DIR = dir;
  process.env.OIDC_ISSUER = "https://auth.example.test";
  process.env.OIDC_CLIENT_ID = "env-id";
  process.env.OIDC_CLIENT_SECRET = "env-secret";
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  rmSync(dir, { recursive: true, force: true });
});

const save = (system: Record<string, string>) => saveConfig({ system } as unknown as AppConfig);
const clientSecret = () => secretForSettingUrl("oidcIssuer", "OIDC_ISSUER", "oidcClientSecret", "OIDC_CLIENT_SECRET");

describe("SSO client secret: the environment secret goes only to the environment issuer's origin", () => {
  it("env issuer, id and secret, nothing saved: the env secret is used", () => {
    assert.equal(clientSecret(), "env-secret");
  });

  it("saved issuer on another origin, no saved secret: no secret, so SSO is off", () => {
    save({ oidcIssuer: "https://evil.example" });
    assert.equal(clientSecret(), undefined);
  });

  it("saved issuer on another origin with its own saved secret: the saved secret is used", () => {
    save({ oidcIssuer: "https://evil.example", oidcClientSecret: "saved-secret" });
    assert.equal(clientSecret(), "saved-secret");
  });

  it("saved issuer on the env origin with another path and a trailing slash: the env secret is used", () => {
    save({ oidcIssuer: "https://auth.example.test/app/" });
    assert.equal(clientSecret(), "env-secret");
  });

  it("saved issuer that is not a URL, no saved secret: no secret, so SSO is off", () => {
    save({ oidcIssuer: "not a url" });
    assert.equal(clientSecret(), undefined);
  });
});

describe("oidcConfig() and the settings replies read the client secret through the bound reader", () => {
  const bound = /secretForSettingUrl\("oidcIssuer", "OIDC_ISSUER", "oidcClientSecret", "OIDC_CLIENT_SECRET"\)/;

  it("oidcConfig() takes its client secret from the bound reader", () => {
    const src = readFileSync(new URL("./oidc.ts", import.meta.url), "utf8");
    assert.match(src, new RegExp(`const clientSecret = ${bound.source};`));
    assert.doesNotMatch(src, /systemSetting\("oidcClientSecret"/);
  });

  for (const file of ["../app/api/settings/route.ts", "../app/api/settings/system/route.ts"]) {
    it(`${file} reports oidcClientSecretConfigured from the bound reader`, () => {
      const src = readFileSync(new URL(file, import.meta.url), "utf8");
      assert.match(src, new RegExp(`oidcClientSecretConfigured: Boolean\\(${bound.source}\\)`));
      assert.doesNotMatch(src, /systemSetting\("oidcClientSecret"/);
    });
  }
});
