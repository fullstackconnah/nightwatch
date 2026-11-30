import test from "node:test";
import assert from "node:assert/strict";
import { PACK_MAX_BYTES, uploadFileError } from "./upload-check.ts";

const TYPE = "Choose a .zip modpack file.";
const SIZE = "This file is over the 2 GB limit.";

test("size: 0 bytes is empty; exactly the limit passes, limit + 1 does not", () => {
  assert.equal(uploadFileError({ name: "a.zip", size: 0 }), "This file is empty.");
  assert.equal(uploadFileError({ name: "a.zip", size: PACK_MAX_BYTES }), null);
  assert.equal(uploadFileError({ name: "a.zip", size: PACK_MAX_BYTES + 1 }), SIZE);
});

test("type: .ZIP passes; .zip.exe and no extension do not", () => {
  assert.equal(uploadFileError({ name: "Pack.ZIP", size: 1 }), null);
  assert.equal(uploadFileError({ name: "a.zip.exe", size: 1 }), TYPE);
  assert.equal(uploadFileError({ name: "pack", size: 1 }), TYPE);
});

test("a wrong type is named before a wrong size", () => {
  assert.equal(uploadFileError({ name: "a.exe", size: PACK_MAX_BYTES + 1 }), TYPE);
});
