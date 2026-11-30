import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

// Source scans: these routes import the "@/" alias, which node:test cannot load (hunt 6 polish 2).
const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const catchOf = (src: string) => src.slice(src.indexOf("catch (e)"));

describe("hunt 6 polish 2: fixed error text", () => {
  it("openrouter-models never echoes e.message", () => {
    const c = catchOf(read("../app/api/hermes/openrouter-models/route.ts"));
    assert.ok(!c.includes("e.message"));
    assert.equal(c.split('detail: "openrouter unreachable"').length - 1, 2);
    assert.ok(c.includes('console.error("openrouter-models", e)'));
  });
  for (const dir of ["", "hermes-daemon/", "integrations/", "password/", "system/"]) {
    it(`settings/${dir}route save catch sends "save failed" only`, () => {
      const c = catchOf(read(`../app/api/settings/${dir}route.ts`));
      assert.ok(!c.includes("e.message"));
      // hunt 32: saveErrorText(e) is "save failed" unless the data folder is unwritable
      if (dir === "password/") {
        // the epoch bump and save moved into bumpSessionEpoch (hunt 186): the route forwards its error text
        assert.ok(read("../app/api/settings/password/route.ts").includes("{ error: bump.error }"));
        const h = read("./config.ts");
        const b = h.slice(h.indexOf("export function bumpSessionEpoch"));
        assert.ok(b.slice(0, b.indexOf("\n}\n")).includes("error: saveErrorText(e)"));
        return;
      }
      assert.ok(c.includes('{ error: "save failed" }') || c.includes("{ error: saveErrorText(e) }"));
      assert.ok(c.includes("console.error("));
    });
  }
  it("widgets/action keeps WidgetError text, hides the rest", () => {
    const c = catchOf(read("../app/api/widgets/action/route.ts"));
    assert.equal(c.split("e.message").length - 1, 1);
    assert.ok(c.includes("e instanceof WidgetError ? e.message"));
    assert.ok(c.includes('"action failed"'));
    assert.ok(c.includes('console.error("widgets/action", e)'));
  });
});
