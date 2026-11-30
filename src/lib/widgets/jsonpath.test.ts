import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isValidWidgetAction } from "./actions.ts";
import { resolvePath } from "./jsonpath.ts";

describe("resolvePath reads own keys only", () => {
  const o = { a: { b: [{ c: "x" }] }, n: null, p: 5 };
  const list = { a: [{ c: "x" }] };
  const cases: [object, string, unknown][] = [
    [o, "", o],
    [o, "a.b", [{ c: "x" }]],
    [o, "a.b[0].c", "x"],
    [list, "a.0.c", "x"],
    [o, "a.missing", undefined],
    [o, "n.b", undefined],
    [o, "p.b", undefined],
    [o, "__proto__", undefined],
    [o, "constructor", undefined],
    [o, "a.toString", undefined],
  ];
  for (const [obj, path, want] of cases) {
    it(`"${path}"`, () => assert.deepEqual(resolvePath(obj, path), want));
  }
});

describe("isValidWidgetAction", () => {
  it("accepts a curated type and id", () => {
    assert.equal(isValidWidgetAction("pihole", "pihole-enable"), true);
  });
  it("rejects an unknown type", () => {
    assert.equal(isValidWidgetAction("plex", "rss-sync"), false);
  });
  it("rejects toString and __proto__ as types without throwing", () => {
    for (const t of ["toString", "__proto__"]) {
      assert.equal(isValidWidgetAction(t, "rss-sync"), false, t);
    }
  });
});
