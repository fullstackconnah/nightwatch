import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  applyPin, httpUrlError, mcpTokenError, rconHostError, rconPortError,
} from "./settings-checks.ts";

describe("settings checks", () => {
  it("mcp token: short typed fails, blank and 24+ pass", () => {
    assert.equal(mcpTokenError("abc"), "MCP token must be at least 24 characters");
    assert.equal(mcpTokenError("a".repeat(23)) !== null, true);
    assert.equal(mcpTokenError("a".repeat(24)), null);
    assert.equal(mcpTokenError(undefined), null);
    assert.equal(mcpTokenError(""), null);
  });
  it("http url: typed bad fails naming the field, blank passes", () => {
    assert.equal(httpUrlError("oidcIssuer", ""), null);
    assert.equal(httpUrlError("oidcIssuer", undefined), null);
    assert.equal(httpUrlError("oidcIssuer", "https://example.test"), null);
    assert.equal(httpUrlError("oidcIssuer", "ftp://example.test"), "SSO issuer must be an http(s) URL");
    for (const f of ["managerUrl", "oidcIssuer", "orchestraUrl"]) {
      assert.doesNotMatch(httpUrlError(f, "nope") ?? "", /[a-z][A-Z]/, f);
    }
  });
  it("rcon port: integer 1-65535 only; absent keeps", () => {
    assert.equal(rconPortError(undefined), null);
    assert.equal(rconPortError(25575), null);
    for (const bad of [0, 65536, -1, 1.5, "25575", null, NaN]) assert.notEqual(rconPortError(bad), null, String(bad));
  });
  it("rcon host: at most 253", () => {
    assert.equal(rconHostError("a".repeat(253)), null);
    assert.notEqual(rconHostError("a".repeat(254)), null);
    assert.equal(rconHostError(undefined), null);
  });
  describe("pins", () => {
    const norm = (p: string) => (p.length > 1 ? p.replace(/\/+$/, "") : p);
    it("pin adds once; stored trailing-slash twin counts as present", () => {
      assert.deepEqual(applyPin(["/a"], "pin", "/b", norm), { pins: ["/a", "/b"] });
      assert.deepEqual(applyPin(["/a/"], "pin", "/a", norm), { pins: ["/a/"] });
    });
    it("unpin removes a stored pin that normalises to the same path", () => {
      assert.deepEqual(applyPin(["/a/", "/b"], "unpin", "/a", norm), { pins: ["/b"] });
    });
    it("the pin cap counts distinct normalised pins", () => {
      const stored = ["/a", "/a/", ...Array.from({ length: 48 }, (_, i) => `/p${i}`)];
      assert.deepEqual(applyPin(stored, "pin", "/new", norm), { pins: [...stored, "/new"] });
    });
    it("a 51st pin is refused, re-pinning at 50 is not", () => {
      const fifty = Array.from({ length: 50 }, (_, i) => `/p${i}`);
      assert.deepEqual(applyPin(fifty, "pin", "/new", norm), { error: "At most 50 pins" });
      assert.deepEqual(applyPin(fifty, "pin", "/p3", norm), { pins: fifty });
    });
  });
});

describe("hunt 27 input checks", () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
  it("base urls: no login, query or fragment; trailing slash and a path are fine", () => {
    for (const bad of ["http://h:8080/?x=1", "http://h/#a", "http://u:p@h/"]) {
      assert.equal(httpUrlError("Forgejo URL", bad), "Forgejo URL must be a plain http(s) address, with no login, ?query or #fragment.", bad);
    }
    assert.equal(httpUrlError("x", "http://h:8080/"), null);
    assert.equal(httpUrlError("x", "https://h/sub"), null);
  });
  it("oidc discovery and token POST use the no-cross-origin fetch", () => {
    const src = read("./oidc.ts");
    assert.doesNotMatch(src, /(?<![.\w])fetch\(/);
    assert.equal((src.match(/fetchNoCrossOriginRedirect\(/g) ?? []).length, 2);
  });
});
