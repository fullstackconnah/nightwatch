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

const saved = process.env.DATA_DIR;
let dir = "";
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "hermes-model-"));
  process.env.DATA_DIR = dir;
});
afterEach(() => {
  if (saved === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = saved;
  fs.rmSync(dir, { recursive: true, force: true });
});

function post(patch: unknown, length?: string) {
  const body = JSON.stringify(patch);
  return POST(new NextRequest("http://localhost/api/hermes/model", {
    method: "POST",
    body,
    headers: { "content-length": length ?? String(Buffer.byteLength(body)) },
  }));
}

describe("POST /api/hermes/model: body cap and model name (H194-3)", () => {
  it("refuses an over-cap Content-Length with 413", async () => {
    const res = await post({ tier: "local", model: "hermes-local" }, String(1024 * 1024));
    assert.equal(res.status, 413);
  });

  it("refuses an invalid model name with 400 and the check's text", async () => {
    const res = await post({ tier: "local", model: "bad name; rm -rf" });
    assert.equal(res.status, 400);
    assert.match((await res.json()).error, /must be a model name/);
  });

  it("still saves a valid model", async () => {
    const res = await post({ tier: "local", model: "hermes-local" });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).model, "hermes-local");
  });
});
