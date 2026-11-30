import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isJsonMedia } from "./json-media.ts";

test("only application/json counts, parameters and case ignored", () => {
  assert.equal(isJsonMedia("application/json"), true);
  assert.equal(isJsonMedia("application/json; charset=utf-8"), true);
  assert.equal(isJsonMedia("Application/JSON"), true);
  assert.equal(isJsonMedia("text/plain"), false);
  assert.equal(isJsonMedia("text/plain;application/json"), false);
  assert.equal(isJsonMedia("application/jsonp"), false);
  assert.equal(isJsonMedia(null), false);
  assert.equal(isJsonMedia(undefined), false);
});

test("the logout route reads the body only for a JSON media type", () => {
  const s = readFileSync(new URL("../app/api/auth/logout/route.ts", import.meta.url), "utf8");
  assert.match(s, /isJsonMedia\(req\.headers\.get\("content-type"\)\)/);
  assert.ok(s.indexOf("isJsonMedia(") < s.indexOf("req.json()"));
});
