import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, it } from "node:test";
import * as config from "./config.ts";

// Modules behind the "@/" alias cannot load under node:test, so routes are source-scanned.
const src = (rel: string) => readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), "utf8");

describe("hunt 25 F1/F4: config.ts under a temp DATA_DIR", () => {
  let dir: string;
  let prev: string | undefined;
  beforeEach(() => {
    prev = process.env.DATA_DIR;
    dir = mkdtempSync(join(tmpdir(), "nw-h25-"));
    process.env.DATA_DIR = dir;
  });
  afterEach(() => {
    if (prev === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prev;
    rmSync(dir, { recursive: true, force: true });
  });

  it("F7: an unreadable config.json logs once per mtime; a missing one never logs", () => {
    const logs: unknown[][] = [];
    const orig = console.error;
    console.error = (...a: unknown[]) => void logs.push(a);
    try {
      config.loadConfig();
      assert.equal(logs.length, 0, "missing file is silent");
      const p = join(dir, "config.json");
      writeFileSync(p, "{ broken");
      config.loadConfig();
      config.loadConfig();
      assert.equal(logs.length, 1);
      assert.match(String(logs[0][0]), /config\.json could not be read; using defaults until it is fixed/);
      const later = new Date(Date.now() + 5000);
      writeFileSync(p, "{ still broken");
      utimesSync(p, later, later);
      config.loadConfig();
      assert.equal(logs.length, 2);
    } finally {
      console.error = orig;
    }
  });
});

describe("hunt 25 route scans", () => {
  it("F3: next.system spreads existing first, and the clear flags are applied before the spread-override keys", () => {
    const r = src("app/api/settings/system/route.ts");
    assert.match(r, /^\s+system: \{\s*\n\s+\.\.\.existing,[^\n]*\n\s+mcpToken,/m);
    // each secret is an explicit key after the spread, so an undefined (cleared) value overrides the old one
    for (const k of ["oidcClientSecret", "kioskPin"]) {
      assert.match(r, new RegExp(`^\\s+${k},$`, "m"));
    }
    // object-spread semantics the route relies on
    const next = { ...{ foo: 1, kioskPin: "old" }, kioskPin: undefined };
    assert.equal(next.foo, 1);
    assert.equal(JSON.parse(JSON.stringify(next)).kioskPin, undefined);
  });
});

describe("hunt 25 H25D-1/2: read failures log a code, never the parse message", () => {
  let dir: string;
  let prev: string | undefined;
  let logged: string[];
  const realError = console.error;
  beforeEach(() => {
    prev = process.env.DATA_DIR;
    dir = mkdtempSync(join(tmpdir(), "nw-h25-leak-"));
    process.env.DATA_DIR = dir;
    logged = [];
    console.error = (...a: unknown[]) => void logged.push(a.map(String).join(" "));
  });
  afterEach(() => {
    console.error = realError;
    if (prev === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prev;
    rmSync(dir, { recursive: true, force: true });
  });

  it("H25D-2: config.json with an unquoted fake key logs once and does not leak it", () => {
    writeFileSync(join(dir, "config.json"), '{"apiKey": sk-fakesecret}');
    config.loadConfig();
    assert.equal(logged.length, 1);
    assert.ok(!logged.join("\n").includes("sk-fake"));
  });
  it("H25D-2: strict config read does not leak either", () => {
    writeFileSync(join(dir, "config.json"), '{"apiKey": sk-fakesecret2}');
    assert.throws(() => config.loadConfigForSave());
    assert.ok(!logged.join("\n").includes("sk-fake"));
  });
});
