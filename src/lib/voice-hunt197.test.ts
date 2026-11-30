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

test("401 and 403 get dashboard sign-in copy by default and PIN copy on the kiosk", () => {
  assert.ok(hook.includes('return surface === "kiosk" ? "The kiosk is locked: enter the PIN again." : "Sign in again to use voice."'));
  assert.ok(hook.includes("setError(voiceAuthError(res.status, surface) ?? data.detail"));
  assert.ok(hook.includes("setPipelineError(voiceAuthError(res.status, surface) ?? data.detail"));
  assert.match(hook, /surface: VoiceSurface = "dashboard"/);
  assert.ok(read("../components/kiosk/kiosk-voice.tsx").includes('useVoicePipeline("kiosk")'));
});

test("a stalled body read rethrows the timeout so the outer catch words it as unreachable", () => {
  assert.equal(hook.split(".json().catch((e) => (rethrowAbort(e), {}))").length - 1, 2);
  assert.ok(hook.includes('e.name === "TimeoutError" || e.name === "AbortError"'));
});

test("a browser without MediaRecorder counts as unsupported", () => {
  assert.match(hook, /typeof MediaRecorder !== "undefined"/);
});

test("the mic shows its error as a visible status line, not only a title", () => {
  assert.match(mic, /\{recorder\.error && \(\s*\n\s*<p role="status" className="[^"]*microlabel !text-warn\/80">/);
});

test("the mic keeps a changing label without aria-pressed, and a focusable aria-disabled unsupported state", () => {
  assert.doesNotMatch(mic, /aria-pressed/);
  assert.match(mic, /aria-disabled="true"/);
  assert.match(mic, /aria-describedby=\{reasonId\}/);
  assert.doesNotMatch(mic.split("const recording")[0], /^\s+disabled$/m);
});

test("a timeout says the service took too long, any other failure says it was not reached", () => {
  assert.match(hook, /e instanceof Error && e\.name === "TimeoutError"/);
  assert.ok(hook.includes('"The transcription service took too long. Try again."'));
  assert.ok(hook.includes('"The speech service took too long. Try again."'));
  assert.match(hook, /setError\(unreachableCopy\(e, "transcription"\)\)/);
  assert.match(hook, /setPipelineError\(afterBlob \? "Could not play the answer aloud\." : unreachableCopy\(e, "speech"\)\)/);
});
