import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { register } from "node:module";
import { afterEach, beforeEach, describe, it } from "node:test";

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
const { POST } = await import("./route.ts");

const ENV = ["DATA_DIR", "SESSION_SECRET"] as const;
const saved: Record<string, string | undefined> = {};
let dir = "";
let file = "";

beforeEach(() => {
  for (const k of ENV) saved[k] = process.env[k];
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "hermes-models-"));
  process.env.DATA_DIR = dir;
  process.env.SESSION_SECRET = "test-only-hermes-models-secret";
  fs.mkdirSync(path.join(dir, "hermes"));
  file = path.join(dir, "hermes", "hermes-settings.json");
});
afterEach(() => {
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
const seed = (extra: object) => fs.writeFileSync(file, JSON.stringify({ updatedAt: "2026-01-01T00:00:00.000Z", ...extra }));
const stored = () => JSON.parse(fs.readFileSync(file, "utf8"));

describe("POST /api/settings/hermes-daemon: model fields (H194-2)", () => {
  it("a blank model over an absent key stays absent", async () => {
    seed({});
    assert.equal((await post({ pipelineModel: "", pipelineModelHard: "   " })).status, 200);
    assert.equal("pipelineModel" in stored(), false);
    assert.equal("pipelineModelHard" in stored(), false);
  });

  it("a blank model over a stored one clears it", async () => {
    seed({ pipelineModel: "x", pipelineModelHard: "y" });
    assert.equal((await post({ pipelineModel: "", pipelineModelHard: " " })).status, 200);
    assert.equal("pipelineModel" in stored(), false);
    assert.equal("pipelineModelHard" in stored(), false);
  });

  it("a typed name is trimmed and saved", async () => {
    seed({});
    assert.equal((await post({ pipelineModel: "  m  " })).status, 200);
    assert.equal(stored().pipelineModel, "m");
  });

  it("a key missing from the body keeps the stored model", async () => {
    seed({ pipelineModel: "x" });
    assert.equal((await post({ dryRun: true })).status, 200);
    assert.equal(stored().pipelineModel, "x");
  });
});
