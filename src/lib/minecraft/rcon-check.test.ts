import test from "node:test";
import assert from "node:assert/strict";
import { rconCommandError } from "./rcon-check.ts";

const TOO_LONG = "command too long";

test("the character cap is 1000", () => {
  assert.equal(rconCommandError("a".repeat(1000)), null);
  assert.equal(rconCommandError("a".repeat(1001)), TOO_LONG);
});

test("the byte cap is 1400, counted in UTF-8 bytes", () => {
  assert.equal(rconCommandError("é".repeat(500)), null);
  assert.equal(rconCommandError("é".repeat(700)), null);
  assert.equal(rconCommandError("é".repeat(701)), TOO_LONG);
  assert.equal(rconCommandError("😀".repeat(400)), TOO_LONG); // 800 chars, 1600 bytes
});
