import test from "node:test";
import assert from "node:assert/strict";
import { mapJobBody } from "./hermes-job-map.ts";

test("F12: an unknown non-empty state is still running", () => {
  assert.equal(mapJobBody({ state: "queued", kind: "ask" }).state, "running");
});

test("F12: a missing or non-string state is an error with a message", () => {
  for (const raw of [{}, null, { state: 3 }, { state: "" }]) {
    const j = mapJobBody(raw);
    assert.equal(j.state, "error");
    assert.equal(j.error, "Hermes sent no job state.");
  }
});

test("F12: known states and the summarize kind are kept", () => {
  assert.equal(mapJobBody({ state: "done", kind: "summarize" }).kind, "summarize");
  assert.equal(mapJobBody({ state: "error", error: "boom" }).error, "boom");
});

test("pol46: a job's error is redacted and cut to 500 before it reaches the page", () => {
  const leaked = mapJobBody({ state: "error", error: "call failed. Authorization: Bearer abc123def456" }).error;
  assert.ok(leaked && !leaked.includes("abc123def456"));
  assert.ok((mapJobBody({ state: "error", error: "x".repeat(2000) }).error ?? "").length <= 500);
  assert.equal(mapJobBody({ state: "error", error: "model not found" }).error, "model not found");
});
