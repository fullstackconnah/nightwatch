import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { register } from "node:module";
import { afterEach, beforeEach, describe, it } from "node:test";
import { SignJWT } from "jose";

// The route imports "@/lib/..." and "next/server", which plain node cannot resolve; map them for this process only.
const SRC = new URL("../../../../", import.meta.url).href;
register("data:text/javascript," + encodeURIComponent(`
const SRC = ${JSON.stringify(SRC)};
export async function resolve(s, c, next) {
  if (s.startsWith("@/")) return next(SRC + s.slice(2) + ".ts", c);
  if (s === "next/server" || s === "next/headers") return next(s + ".js", c);
  return next(s, c);
}`));
const { NextRequest } = await import("next/server");
const { default: bcrypt } = await import("bcryptjs");
const { POST } = await import("./route.ts");

const PASSWORD = "correct horse battery";
const HASH = bcrypt.hashSync(PASSWORD, 4);
const ENV = ["DATA_DIR", "SESSION_SECRET", "ADMIN_PASSWORD_HASH"] as const;
const saved: Record<string, string | undefined> = {};
const realCompare = bcrypt.compare;
let dir = "";
let file = "";

const STORED = { discordBotToken: "old-token", discordAllowedUserIds: ["111111111111111111", "222222222222222222"], discordChannelId: "999999999999999999", dryRun: false, updatedAt: "2026-01-01T00:00:00.000Z" };

beforeEach(() => {
  for (const k of ENV) saved[k] = process.env[k];
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "hermes-step-up-"));
  process.env.DATA_DIR = dir;
  process.env.SESSION_SECRET = "test-only-hermes-step-up-secret";
  process.env.ADMIN_PASSWORD_HASH = HASH;
  fs.mkdirSync(path.join(dir, "hermes"));
  file = path.join(dir, "hermes", "hermes-settings.json");
  fs.writeFileSync(file, JSON.stringify(STORED));
  // One shared counter (step-up.ts keeps it on globalThis); a wrong guess in one case must not lock the next.
  (globalThis as unknown as { __nwStepUpLimiter?: { reset(): void } }).__nwStepUpLimiter?.reset();
});
afterEach(() => {
  bcrypt.compare = realCompare;
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

function post(patch: unknown) {
  const body = JSON.stringify(patch);
  return POST(new NextRequest("http://localhost/api/settings/hermes-daemon", {
    method: "POST",
    body,
    headers: { "content-length": String(Buffer.byteLength(body)) },
  }));
}
const bytes = () => fs.readFileSync(file);
const stored = () => JSON.parse(fs.readFileSync(file, "utf8"));

describe("POST /api/settings/hermes-daemon: keys it does not know survive a save (hunt 71)", () => {
  it("keeps an unknown key in the file, and the named keys still win", async () => {
    fs.writeFileSync(file, JSON.stringify({ ...STORED, futureKey: 1, digestHour: 3 }));
    const res = await post({ digestHour: 7 });
    assert.equal(res.status, 200);
    assert.equal(stored().futureKey, 1);
    assert.equal(stored().digestHour, 7);
    assert.equal(stored().discordBotToken, "old-token");
  });

  it("a key the user clears in the save stays cleared", async () => {
    fs.writeFileSync(file, JSON.stringify({ ...STORED, discordWebhookUrl: "https://discord.com/api/webhooks/1/abc", futureKey: "x" }));
    const res = await post({ clearDiscordWebhookUrl: true, currentPassword: PASSWORD });
    assert.equal(res.status, 200);
    assert.equal("discordWebhookUrl" in stored(), false);
    assert.equal(stored().futureKey, "x");
  });

  it("a file with only known keys keeps exactly its keys", async () => {
    const res = await post({ digestHour: 7 });
    assert.equal(res.status, 200);
    assert.deepEqual(Object.keys(stored()).sort(), [...Object.keys(STORED), "digestHour"].sort());
  });
});

describe("POST /api/settings/hermes-daemon: Discord access asks for the current password", () => {
  it("a new allowlist with no password is refused 400 and the file is byte-identical", async () => {
    const before = bytes();
    const res = await post({ discordAllowedUserIds: ["111111111111111111", "222222222222222222", "333333333333333333"] });
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: "Enter your current password to change this.", stepUp: "missing" });
    assert.ok(bytes().equals(before));
  });

  it("a wrong password is 403 and the file is unchanged; the sixth try is locked out with 429", async () => {
    const before = bytes();
    const patch = { discordBotToken: "new-token", currentPassword: "nope" };
    const res = await post(patch);
    assert.equal(res.status, 403);
    assert.deepEqual(await res.json(), { error: "Current password is incorrect.", stepUp: "wrong" });
    for (let i = 0; i < 4; i++) assert.equal((await post(patch)).status, 403);
    const locked = await post(patch);
    assert.equal(locked.status, 429);
    assert.deepEqual(await locked.json(), { error: "Too many attempts. Wait a minute and try again.", stepUp: "limited" });
    assert.ok(bytes().equals(before));
  });

  it("the right password saves the change", async () => {
    const res = await post({ discordBotToken: "new-token", discordAllowedUserIds: ["111111111111111111"], currentPassword: PASSWORD });
    assert.equal(res.status, 200);
    assert.equal(stored().discordBotToken, "new-token");
    assert.deepEqual(stored().discordAllowedUserIds, ["111111111111111111"]);
  });

  it("a changed channel id alone is gated", async () => {
    const before = bytes();
    const res = await post({ discordChannelId: "888888888888888888" });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).stepUp, "missing");
    assert.ok(bytes().equals(before));
  });

  it("clearing the webhook or the bot token is gated", async () => {
    assert.equal((await post({ clearDiscordWebhookUrl: true })).status, 400);
    assert.equal((await post({ clearDiscordBotToken: true })).status, 400);
  });

  it("a save of only dry run, pipeline or an unchanged allowlist and channel needs no password", async () => {
    assert.equal((await post({ dryRun: true })).status, 200);
    assert.equal((await post({ pipelineEnabled: true })).status, 200);
    assert.equal((await post({ discordAllowedUserIds: ["111111111111111111", " 222222222222222222 "], discordChannelId: "999999999999999999", dryRun: false })).status, 200);
    assert.equal(stored().pipelineEnabled, true);
  });

  it("a field error is answered before the password check and uses no attempt", async () => {
    const res = await post({ discordBotToken: "new-token", digestHour: 99, currentPassword: "nope" });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).stepUp, undefined);
    // The limiter allows 5 wrong tries (the 6th is 429), so a slot spent by the 400 would make the 5th wrong try 429.
    const patch = { discordBotToken: "new-token", currentPassword: "nope" };
    for (let i = 0; i < 5; i++) assert.equal((await post(patch)).status, 403);
    assert.equal((await post(patch)).status, 429);
  });

  it("an empty allowlist over an absent key is not gated and leaves the key absent", async () => {
    fs.writeFileSync(file, JSON.stringify({ dryRun: false, updatedAt: "2026-01-01T00:00:00.000Z" }));
    const res = await post({ discordAllowedUserIds: [], dryRun: true });
    assert.equal(res.status, 200);
    assert.equal("discordAllowedUserIds" in stored(), false);
    assert.equal(stored().dryRun, true);
  });

  it("a blank channel id over an absent key is not gated and leaves the key absent", async () => {
    fs.writeFileSync(file, JSON.stringify({ dryRun: false, updatedAt: "2026-01-01T00:00:00.000Z" }));
    const res = await post({ discordChannelId: "  ", dryRun: true });
    assert.equal(res.status, 200);
    assert.equal("discordChannelId" in stored(), false);
  });

  it("a non-empty allowlist replaced by an empty one is gated and the file is untouched", async () => {
    const before = bytes();
    const res = await post({ discordAllowedUserIds: [] });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).stepUp, "missing");
    assert.ok(bytes().equals(before));
  });

  it("with no admin password configured and a fresh session a gated change saves (hunt 186 F1: the reauth cases are below)", async () => {
    delete process.env.ADMIN_PASSWORD_HASH;
    const fresh = await new SignJWT({ sub: "admin", typ: "session", ep: 0 }).setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime("7d").sign(new TextEncoder().encode(process.env.SESSION_SECRET));
    const body = JSON.stringify({ discordAllowedUserIds: ["333333333333333333"] });
    const res = await POST(new NextRequest("http://localhost/api/settings/hermes-daemon", { method: "POST", body, headers: { "content-length": String(Buffer.byteLength(body)), cookie: "hd_session=" + fresh } }));
    assert.equal(res.status, 200);
    assert.deepEqual(stored().discordAllowedUserIds, ["333333333333333333"]);
  });

  it("answers 409 and saves nothing when the file changes while the password is checked", async () => {
    bcrypt.compare = (async (...a: Parameters<typeof realCompare>) => {
      fs.writeFileSync(file, JSON.stringify({ ...STORED, discordChannelId: "777777777777777777" }));
      return (realCompare as (...x: unknown[]) => Promise<boolean>)(...a);
    }) as typeof realCompare;
    const res = await post({ discordBotToken: "new-token", currentPassword: PASSWORD });
    assert.equal(res.status, 409);
    assert.match((await res.json()).error, /Settings changed while the password was checked/);
    assert.equal(stored().discordChannelId, "777777777777777777");
    assert.equal(stored().discordBotToken, "old-token");
  });
});

describe("POST /api/settings/hermes-daemon: no admin password set asks for a recent sign-in (hunt 186 F1)", () => {
  const ALLOW = { discordAllowedUserIds: ["111111111111111111", "222222222222222222", "333333333333333333"] };
  const REAUTH = { error: "Sign in again to change this. Sign-in settings need a sign-in from the last 10 minutes.", stepUp: "reauth" };
  const session = (ageS: number) =>
    new SignJWT({ sub: "admin", typ: "session", ep: 0 })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt(Math.floor(Date.now() / 1000) - ageS)
      .setExpirationTime("7d")
      .sign(new TextEncoder().encode(process.env.SESSION_SECRET));
  function postWith(patch: unknown, cookie?: string) {
    const body = JSON.stringify(patch);
    return POST(new NextRequest("http://localhost/api/settings/hermes-daemon", {
      method: "POST",
      body,
      headers: { "content-length": String(Buffer.byteLength(body)), ...(cookie ? { cookie: "hd_session=" + cookie } : {}) },
    }));
  }
  beforeEach(() => { delete process.env.ADMIN_PASSWORD_HASH; });

  it("a 5-minute-old session saves", async () => {
    const res = await postWith(ALLOW, await session(300));
    assert.equal(res.status, 200);
    assert.equal(stored().discordAllowedUserIds.length, 3);
  });
  it("an 11-minute-old session is refused 403 reauth and the file is byte-identical", async () => {
    const before = bytes();
    const res = await postWith(ALLOW, await session(660));
    assert.equal(res.status, 403);
    assert.deepEqual(await res.json(), REAUTH);
    assert.ok(bytes().equals(before));
  });
  it("no cookie and a bad cookie are refused, never saved", async () => {
    const before = bytes();
    for (const cookie of [undefined, "garbage"]) {
      const res = await postWith(ALLOW, cookie);
      assert.equal(res.status, 403);
      assert.equal((await res.json()).stepUp, "reauth");
    }
    assert.ok(bytes().equals(before));
  });
  it("with a password set the old behaviour stays: missing 400, wrong 403, ok 200 (a stale cookie does not matter)", async () => {
    process.env.ADMIN_PASSWORD_HASH = HASH;
    assert.equal((await postWith(ALLOW, await session(660))).status, 400);
    bcrypt.compare = async () => false;
    const wrong = await postWith({ ...ALLOW, currentPassword: "nope" }, await session(660));
    assert.equal(wrong.status, 403);
    assert.equal((await wrong.json()).stepUp, "wrong");
    bcrypt.compare = realCompare;
    assert.equal((await postWith({ ...ALLOW, currentPassword: PASSWORD }, await session(660))).status, 200);
  });
});
