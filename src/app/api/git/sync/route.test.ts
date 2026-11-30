import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { register } from "node:module";
import { after, afterEach, describe, it } from "node:test";

// The route imports "@/lib/..." and "next/server", which plain node cannot resolve; map them for this process only.
const SRC = new URL("../../../../", import.meta.url).href;
register("data:text/javascript," + encodeURIComponent(`
const SRC = ${JSON.stringify(SRC)};
export async function resolve(s, c, next) {
  if (s.startsWith("@/")) return next(SRC + s.slice(2) + ".ts", c);
  if (s === "next/server" || s === "next/headers") return next(s + ".js", c);
  return next(s, c);
}`));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nw-sync-"));
fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ forgejo: { url: "http://forge.test", token: "t" } }));
process.env.DATA_DIR = dir;
const { NextRequest } = await import("next/server");
const { POST } = await import("./route.ts");

after(() => fs.rmSync(dir, { recursive: true, force: true }));
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });
const post = (body: unknown) => POST(new NextRequest("http://localhost/api/git/sync", { method: "POST", body: JSON.stringify(body) }));

describe("POST /api/git/sync owner and repo", () => {
  it("answers 400 and never calls Forgejo for dot segments or odd characters", async () => {
    let calls = 0;
    globalThis.fetch = (async () => { calls++; return new Response("{}"); }) as typeof fetch;
    for (const [owner, repo] of [["..", "x"], ["x", ".."], [".", "x"], ["a b", "x"], ["x", "a/b"]]) {
      assert.equal((await post({ owner, repo })).status, 400, `${owner}/${repo}`);
    }
    assert.equal(calls, 0);
  });
  it("lets a normal name through to Forgejo", async () => {
    let calls = 0;
    globalThis.fetch = (async () => { calls++; return new Response("{}"); }) as typeof fetch;
    await post({ owner: "lab", repo: "my-repo_1.x" });
    assert.ok(calls > 0);
  });
});
