import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

// Source scan: login-form.tsx imports "@/" aliases, so node:test cannot load it.
const form = readFileSync(new URL("../app/login/login-form.tsx", import.meta.url), "utf8").replace(/\r\n/g, "\n");

describe("login form: a second Enter is ignored, the password field autocompletes", () => {
  it("submit calls preventDefault, then returns while busy, before it sets busy", () => {
    assert.match(form, /async function submit\(e: React\.FormEvent\) \{\s*e\.preventDefault\(\);\s*if \(busy\) return;\s*setBusy\(true\);/);
  });
  it("the password input carries name=password and autoComplete=current-password", () => {
    const start = form.indexOf("<Input");
    const input = form.slice(start, form.indexOf("/>", start));
    assert.ok(input.includes('id="password"'));
    assert.ok(input.includes('name="password"'));
    assert.ok(input.includes('autoComplete="current-password"'));
  });
});
