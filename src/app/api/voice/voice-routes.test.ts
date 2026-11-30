import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { register } from "node:module";
import { after, describe, it } from "node:test";

// The routes import "@/lib/..." and "next/server", which plain node cannot resolve; map them for this process only.
const SRC = new URL("../../../", import.meta.url).href;
register("data:text/javascript," + encodeURIComponent(`
const SRC = ${JSON.stringify(SRC)};
export async function resolve(s, c, next) {
  if (s.startsWith("@/")) return next(SRC + s.slice(2) + ".ts", c);
  if (s === "next/server" || s === "next/headers") return next(s + ".js", c);
  return next(s, c);
}`));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nw-voice-"));
fs.writeFileSync(path.join(dir, "config.json"), "{}");
process.env.DATA_DIR = dir;
delete process.env.VOICE_SERVER_URL;
const { NextRequest } = await import("next/server");
const transcribe = await import("./transcribe/route.ts");
const speak = await import("./speak/route.ts");
const status = await import("./status/route.ts");

after(() => fs.rmSync(dir, { recursive: true, force: true }));

const MB = 1024 * 1024;
const audio = (body: Blob, headers: Record<string, string>) =>
  transcribe.POST(new NextRequest("http://localhost/api/voice/transcribe", { method: "POST", body, headers }));
const say = (body: unknown, headers: Record<string, string> = {}) => {
  const raw = JSON.stringify(body);
  return speak.POST(
    new NextRequest("http://localhost/api/voice/speak", {
      method: "POST",
      body: raw,
      headers: { "content-length": String(new TextEncoder().encode(raw).length), ...headers },
    }),
  );
};

describe("POST /api/voice/transcribe", () => {
  it("answers 411 without a Content-Length", async () => {
    const res = await audio(new Blob([new Uint8Array(4)]), { "content-type": "audio/webm" });
    assert.equal(res.status, 411);
  });
  it("answers 413 for a declared body over 8MB", async () => {
    const res = await audio(new Blob([new Uint8Array(4)]), { "content-type": "audio/webm", "content-length": String(8 * MB + 1) });
    assert.equal(res.status, 413);
  });
  it("answers 400 for an empty body", async () => {
    const res = await audio(new Blob([]), { "content-type": "audio/webm", "content-length": "0" });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).detail, "No audio received.");
  });
});

describe("POST /api/voice/speak", () => {
  it("answers 400 for empty or missing text", async () => {
    assert.equal((await say({ text: "   " })).status, 400);
    assert.equal((await say({})).status, 400);
  });
  it("answers 400 for text over the 800 character cap", async () => {
    const res = await say({ text: "a".repeat(801) });
    assert.equal(res.status, 400);
    assert.match((await res.json()).detail, /800/);
  });
  it("answers 411 without a Content-Length", async () => {
    const res = await speak.POST(new NextRequest("http://localhost/api/voice/speak", { method: "POST", body: '{"text":"hi"}' }));
    assert.equal(res.status, 411);
  });
});

describe("GET /api/voice/status", () => {
  it("reports configured:false when no voice server is set", async () => {
    const res = await status.GET();
    assert.deepEqual(await res.json(), { configured: false });
  });
});
