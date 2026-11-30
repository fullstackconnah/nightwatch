import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyFailure } from "./gpu-failure.ts";

const err = (props: Record<string, unknown>, message = "Command failed") => Object.assign(new Error(message), props);

test("H199-7: a missing nvidia-smi (ENOENT) is no-binary", () => {
  assert.equal(classifyFailure(err({ code: "ENOENT" }, "spawn nvidia-smi ENOENT")).reason, "no-binary");
  assert.equal(classifyFailure(err({}, "nvidia-smi: command not found")).reason, "no-binary");
});

test("H199-7: a driver/library mismatch is driver-mismatch and the detail is nvidia-smi's first stderr line", () => {
  const r = classifyFailure(err({ stderr: "\nFailed to initialize NVML: Driver/library version mismatch\nmore\n" }));
  assert.equal(r.reason, "driver-mismatch");
  assert.equal(r.detail, "Failed to initialize NVML: Driver/library version mismatch");
});

test("H199-7: no devices is no-device", () => {
  assert.equal(classifyFailure(err({ stdout: "No devices were found" })).reason, "no-device");
});

test("H199-7: a timeout (killed, no stderr) is a generic error and the detail falls back to the message", () => {
  const r = classifyFailure(err({ killed: true, signal: "SIGTERM" }, "Command failed: nvidia-smi"));
  assert.deepEqual(r, { reason: "error", detail: "Command failed: nvidia-smi" });
});

test("H199-7: an unsupported field is a generic error carrying nvidia-smi's own message; long detail is cut to 200", () => {
  assert.equal(classifyFailure(err({ stderr: 'Field "x" is not a valid field to query.' })).detail, 'Field "x" is not a valid field to query.');
  assert.equal(classifyFailure(err({ stderr: "y".repeat(500) })).detail.length, 200);
});
