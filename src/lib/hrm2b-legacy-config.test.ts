import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { loadConfig, loadConfigForSave, saveConfig } from "./config.ts";
import { mergeDashPut } from "./settings/dash-put.ts";
import { sanitizeConfig } from "./settings/public-config.ts";

// An old data/config.json still holds the removed Hermes block and its system keys (hrm2b).
const LEGACY_SECRET = "legacy-secret-value";
const legacyFile = {
  groups: [{ name: "Media", containers: ["jellyfin"] }],
  urls: { jellyfin: "http://homelab.local:8096" },
  icons: {},
  hidden: [],
  widgets: [],
  jellyfin: { url: "http://homelab.local:8096", kioskUser: "kiosk" },
  display: { place: "Home", timezone: "Australia/Sydney" },
  somethingNew: { keepMe: true },
  hermes: { tier: "openrouter", model: "m", openrouterApiKey: LEGACY_SECRET, anthropicApiKey: LEGACY_SECRET },
  system: {
    mcpToken: "m".repeat(48),
    kioskPin: "1234",
    orchestraUrl: "http://orchestra.example:7420",
    hermesApiUrl: "http://hermes.example:8642",
    hermesApiToken: LEGACY_SECRET,
    voiceServerUrl: "http://voice.example:9000",
    voiceTtsUrl: "http://voice.example:9001",
    voiceSttModel: "stt",
    voiceTtsModel: "tts",
    voiceTtsVoice: "amy",
  },
};

describe("hrm2b: a config.json that still holds the Hermes and voice keys", () => {
  let dir: string;
  let prev: string | undefined;
  beforeEach(() => {
    prev = process.env.DATA_DIR;
    dir = mkdtempSync(join(tmpdir(), "nw-hrm2b-"));
    process.env.DATA_DIR = dir;
    writeFileSync(join(dir, "config.json"), JSON.stringify(legacyFile, null, 2));
  });
  afterEach(() => {
    if (prev === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prev;
    rmSync(dir, { recursive: true, force: true });
  });

  const realSettingsHold = (c: ReturnType<typeof loadConfig>) => {
    assert.deepEqual(c.groups, legacyFile.groups);
    assert.deepEqual(c.urls, legacyFile.urls);
    assert.deepEqual(c.jellyfin, legacyFile.jellyfin);
    assert.deepEqual(c.display, legacyFile.display);
    assert.deepEqual((c as unknown as Record<string, unknown>).somethingNew, legacyFile.somethingNew);
    assert.equal(c.system?.mcpToken, legacyFile.system.mcpToken);
    assert.equal(c.system?.kioskPin, "1234");
    assert.equal(c.system?.orchestraUrl, legacyFile.system.orchestraUrl);
  };

  it("loads without throwing, keeps every real setting and ignores the legacy keys", () => {
    const c = loadConfig();
    realSettingsHold(c);
    assert.equal("hermes" in c, false);
    assert.deepEqual(Object.keys(c.system ?? {}).sort(), ["kioskPin", "mcpToken", "orchestraUrl"]);
  });

  it("never sends a legacy secret to the browser", () => {
    assert.ok(!JSON.stringify(sanitizeConfig(loadConfig())).includes(LEGACY_SECRET));
  });

  it("a settings save succeeds, keeps every real setting and drops the legacy keys from the file", () => {
    const merged = mergeDashPut(loadConfigForSave(), { widgets: [] });
    assert.ok("next" in merged);
    saveConfig(merged.next);
    realSettingsHold(loadConfig());
    const onDisk = readFileSync(join(dir, "config.json"), "utf8");
    assert.ok(!onDisk.includes(LEGACY_SECRET));
    assert.ok(!/hermes|voice/i.test(onDisk));
    assert.equal(JSON.parse(onDisk).somethingNew.keepMe, true);
  });
});

describe("pol216: a hand-edited config.json with an array system", () => {
  it("passes the array through unchanged instead of turning it into an index object", () => {
    const prev = process.env.DATA_DIR;
    const dir = mkdtempSync(join(tmpdir(), "nw-pol216-"));
    process.env.DATA_DIR = dir;
    try {
      writeFileSync(join(dir, "config.json"), JSON.stringify({ system: ["a", "b"] }));
      assert.deepEqual((loadConfig() as unknown as Record<string, unknown>).system, ["a", "b"]);
    } finally {
      if (prev === undefined) delete process.env.DATA_DIR;
      else process.env.DATA_DIR = prev;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
