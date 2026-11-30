import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

// Modules behind the "@/" alias cannot load under node:test, so the card is source-scanned.
const access = readFileSync(fileURLToPath(new URL("../components/settings/settings-access.tsx", import.meta.url)), "utf8");
const span = (start: string, end: string) => {
  const s = access.indexOf(start);
  return access.slice(s, access.indexOf(end, s));
};

describe("hunt 179 H179-4: a failed refresh after a saved Orchestra URL is not a failed save", () => {
  // The first handleSave in the file belongs to another card; anchor on the one that posts orchestraUrl.
  const from = access.lastIndexOf("async function handleSave()", access.indexOf("orchestraUrl: url"));
  const save = access.slice(from, access.indexOf("/** Throws on failure so the WriteAction frame shows the reason. */", from));
  it("the refresh sits outside the try whose catch says Couldn't save", () => {
    const tryBlock = save.slice(save.indexOf("try {"), save.indexOf("} catch (e)"));
    assert.ok(tryBlock.includes("postJson("));
    assert.equal(/mutate\(/.test(tryBlock), false);
  });
});

describe("hunt 179 H179-2: the Service URL field says a changed address clears the saved tokens", () => {
  it("the hint under the Service URL field carries the sentence", () => {
    assert.match(span('label="Service URL"', 'label="Service token"'), /Changing the address clears the saved tokens\./);
  });
});
