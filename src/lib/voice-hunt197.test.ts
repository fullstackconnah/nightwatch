import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// use-voice.ts and the mic are React modules that can't be imported under node:test, so these pin the source.
const read = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), "utf8");
const hook = read("./use-voice.ts");
const mic = read("../components/integrations/hermes-voice-mic.tsx");

test("transcribe and speak fetches carry a 45 s abort signal", () => {
  assert.match(hook, /FETCH_TIMEOUT_MS = 45_000/);
  assert.equal((hook.match(/signal: AbortSignal\.timeout\(FETCH_TIMEOUT_MS\)/g) ?? []).length, 2);
});

test("starting a recording clears the old spoken-answer error", () => {
  assert.match(hook, /void recorder\.start\(\);\s*\n\s+setPipelineError\(null\);/);
});

test("the status probe throws on a 5xx so SWR retries, and keeps configured:false for a refusal", () => {
  assert.match(hook, /if \(r\.status >= 500\) throw new Error/);
  assert.match(hook, /r\.ok \? r\.json\(\) : \{ configured: false \}/);
});

test("401 and 403 from transcribe and speak get the sign-in copy", () => {
  assert.match(hook, /status === 401 \|\| status === 403 \? "Sign in again to use voice\."/);
  assert.match(hook, /setError\(voiceAuthError\(res\.status\) \?\? data\.detail/);
  assert.match(hook, /setPipelineError\(voiceAuthError\(res\.status\) \?\? data\.detail/);
});

test("a browser without MediaRecorder counts as unsupported", () => {
  assert.match(hook, /typeof MediaRecorder !== "undefined"/);
});

test("the mic shows its error as a visible status line, not only a title", () => {
  assert.match(mic, /\{recorder\.error && \(\s*\n\s*<p role="status" className="[^"]*microlabel !text-warn\/80">/);
});

test("the mic exposes aria-pressed and a focusable aria-disabled unsupported state", () => {
  assert.match(mic, /aria-pressed=\{recording\}/);
  assert.match(mic, /aria-disabled="true"/);
  assert.match(mic, /aria-describedby=\{reasonId\}/);
  assert.doesNotMatch(mic.split("const recording")[0], /^\s+disabled$/m);
});
