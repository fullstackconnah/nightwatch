import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../../components/settings/settings-widgets.tsx", import.meta.url), "utf8");

test("pol216: Save widget is disabled while the PUT is pending and re-enabled in finally", () => {
  assert.match(src, /const \[saving, setSaving\] = useState\(false\)/);
  assert.match(src, /<Button disabled=\{saving \|\| !w\.container \|\| !w\.url\}/);
  assert.match(src, /setSaving\(true\);[\s\S]*?await onSave\(w\)[\s\S]*?finally \{\s*setSaving\(false\)/);
});

test("pol216 S1: Clear and Save share the saving guard", () => {
  assert.match(src, /<ClearAction[\s\S]*?disabled=\{saving\}/);
  assert.match(src, /run=\{async \(\) => \{\s*setSaving\(true\);\s*try \{[\s\S]*?await onClear\([\s\S]*?\} finally \{\s*setSaving\(false\)/);
});
