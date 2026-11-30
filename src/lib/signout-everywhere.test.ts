import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { createSessionToken, isRequestAuthenticated, verifySessionToken } from "./auth.ts";
import { bumpSessionEpoch, loadAuthState, loadConfig, saveAuthState, saveConfig, sessionEpoch } from "./config.ts";
import { isPublicPath } from "./public-paths.ts";

// Hunt 186 B: "Sign out everywhere". The routes import the "@/" alias, which node:test cannot load, so the route and UI are source scans.
const read = (p: string) => fs.readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");

let savedSecret: string | undefined;
before(() => {
  savedSecret = process.env.SESSION_SECRET;
  process.env.SESSION_SECRET = "test-only-session-secret-not-real";
});
after(() => {
  if (savedSecret === undefined) delete process.env.SESSION_SECRET;
  else process.env.SESSION_SECRET = savedSecret;
});

describe("bumpSessionEpoch", () => {
  let dir = "";
  let prev: string | undefined;
  beforeEach(() => {
    prev = process.env.DATA_DIR;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "nw-signout-"));
    process.env.DATA_DIR = dir;
    saveConfig(loadConfig()); // resets the loadConfig cache for this dir
  });
  afterEach(() => {
    if (prev === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("writes the higher of both stores + 1 to both, and an old token then fails", async () => {
    saveConfig({ ...loadConfig(), system: { sessionEpoch: 3 } });
    saveAuthState({ v: 2, sessionEpoch: 5 });
    const old = await createSessionToken(sessionEpoch());
    assert.equal(await verifySessionToken(old, sessionEpoch()), true);
    const r = bumpSessionEpoch();
    assert.deepEqual(r.ok && r.epoch, 6);
    assert.equal(loadAuthState().sessionEpoch, 6);
    assert.equal(loadConfig().system?.sessionEpoch, 6);
    assert.equal(await verifySessionToken(old, sessionEpoch()), false);
    assert.equal(await verifySessionToken(await createSessionToken(6), sessionEpoch()), true);
  });

  it("pol187: sign out everywhere keeps config system.updatedAt; a password change sets it", () => {
    saveConfig({ ...loadConfig(), system: { sessionEpoch: 1, updatedAt: "2020-01-01T00:00:00.000Z" } });
    saveAuthState({ v: 2, sessionEpoch: 1 });
    const r = bumpSessionEpoch();
    assert.equal(r.ok, true);
    assert.equal(loadConfig().system?.updatedAt, "2020-01-01T00:00:00.000Z");
    assert.equal(loadConfig().system?.sessionEpoch, 2);
    assert.notEqual(loadAuthState().updatedAt, "2020-01-01T00:00:00.000Z");
    const p = bumpSessionEpoch({ adminPasswordHash: "h" });
    assert.equal(p.ok, true);
    assert.notEqual(loadConfig().system?.updatedAt, "2020-01-01T00:00:00.000Z");
  });
  it("a stale config copy cannot hand out an epoch an old session already holds", () => {
    saveConfig({ ...loadConfig(), system: { sessionEpoch: 9 } });
    saveAuthState({ v: 2, sessionEpoch: 2 });
    const r = bumpSessionEpoch();
    assert.equal(r.ok && r.epoch, 10);
  });

  it("merges the extra fields into both stores (the password change's hash)", () => {
    saveAuthState({ v: 2, sessionEpoch: 0, adminPasswordHash: "old" });
    const r = bumpSessionEpoch({ adminPasswordHash: "new-hash" });
    assert.equal(r.ok, true);
    assert.equal(loadAuthState().adminPasswordHash, "new-hash");
    assert.equal(loadConfig().system?.adminPasswordHash, "new-hash");
  });

  it("with auth.json missing it carries the config's hash across (not a wiped password)", () => {
    saveConfig({ ...loadConfig(), system: { adminPasswordHash: "cfg-hash", sessionEpoch: 2 } });
    assert.equal(fs.existsSync(path.join(dir, "auth.json")), false);
    const r = bumpSessionEpoch();
    assert.equal(r.ok && r.epoch, 3);
    const raw = JSON.parse(fs.readFileSync(path.join(dir, "auth.json"), "utf8"));
    assert.equal(raw.v, 2);
    assert.equal(raw.adminPasswordHash, "cfg-hash");
    assert.equal(raw.sessionEpoch, 3);
  });

  it("with no extra it leaves a stored hash alone", () => {
    saveAuthState({ v: 2, sessionEpoch: 0, adminPasswordHash: "keep" });
    bumpSessionEpoch();
    assert.equal(loadAuthState().adminPasswordHash, "keep");
  });

  it("an auth.json write failure answers not-ok and leaves the epoch unchanged", () => {
    saveAuthState({ v: 2, sessionEpoch: 4 });
    fs.mkdirSync(path.join(dir, "auth.json.tmp")); // the atomic write cannot clear a directory here
    const r = bumpSessionEpoch();
    assert.equal(r.ok, false);
    assert.equal(loadAuthState().sessionEpoch, 4);
    assert.equal(sessionEpoch(), 4);
  });

  it("an unreadable auth.json is never overwritten", () => {
    fs.writeFileSync(path.join(dir, "auth.json"), "{ not json");
    const r = bumpSessionEpoch();
    assert.equal(r.ok, false);
    assert.equal(fs.readFileSync(path.join(dir, "auth.json"), "utf8"), "{ not json");
  });

  it("a counter at the safe-integer limit refuses and writes nothing", () => {
    saveAuthState({ v: 2, sessionEpoch: Number.MAX_SAFE_INTEGER });
    const r = bumpSessionEpoch();
    assert.equal(r.ok, false);
    assert.equal(loadAuthState().sessionEpoch, Number.MAX_SAFE_INTEGER);
  });
});

describe("sign out everywhere: the route", () => {
  it("logout is behind the middleware: no session means no call reaches the route", async () => {
    assert.equal(isPublicPath("/api/auth/logout"), false);
    assert.equal(await isRequestAuthenticated(undefined, undefined, "POST", "/api/auth/logout", 0, ""), false);
  });
  it("bumps only for everywhere:true, before the cookie is cleared, and a failed bump keeps the cookie", () => {
    const s = read("../app/api/auth/logout/route.ts");
    assert.match(s, /everywhere === true/);
    assert.ok(s.indexOf("bumpSessionEpoch(") > s.indexOf("everywhere === true"));
    assert.ok(s.indexOf("bumpSessionEpoch(") < s.indexOf("res.cookies.set(SESSION_COOKIE"));
    assert.ok(s.includes("Couldn't sign out other devices. You're still signed in."));
    const failure = s.slice(s.indexOf("if (!bump.ok)"), s.indexOf("res.cookies.set(SESSION_COOKIE"));
    assert.match(failure, /status: 500/);
    assert.doesNotMatch(failure, /cookies\.set/);
  });
  it("the password route uses the shared helper", () => {
    const s = read("../app/api/settings/password/route.ts");
    assert.match(s, /bumpSessionEpoch\(\{ adminPasswordHash: newHash \}\)/);
    assert.doesNotMatch(s, /saveAuthState|saveConfig/);
  });
});

describe("sign out everywhere: the Access setting", () => {
  const ui = read("../components/settings/settings-access.tsx");
  it("a danger WriteAction with the house confirm copy, posting everywhere:true and going to /login", () => {
    assert.ok(ui.includes('<Sub title="Sign out everywhere">'));
    assert.ok(ui.includes('say="Sign out every browser and the kiosk, including this one?"'));
    assert.match(ui, /\/api\/auth\/logout", \{ everywhere: true \}/);
    assert.match(ui, /window\.location\.href = "\/login"/);
    const at = ui.indexOf('say="Sign out every browser');
    const frame = ui.slice(ui.lastIndexOf("<WriteAction", at), ui.indexOf("/>", at));
    assert.match(frame, /\bdanger\b/);
    assert.match(frame, /yes="Yes, sign out"/);
  });
});
