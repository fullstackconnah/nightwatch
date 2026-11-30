import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const SRC = new URL("../../", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const DIRS = ["components/settings", "app/(dash)/settings"];
const walk = (d: string): string[] =>
  readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : /\.tsx?$/.test(n) ? [join(d, n)] : []));
const files = DIRS.flatMap((d) => walk(join(SRC, d)));
const text = files.map((f) => readFileSync(f, "utf8")).join("\n");

test("C2s: the page keeps its 16 write call sites and 7 URLs", () => {
  const calls = [...text.matchAll(/\b(?:postJson|putJson)\(\s*(["`])([^"`]+)\1/g)];
  // 16 = 15 + the "Sign out everywhere" site (/api/auth/logout, hunt 186)
  assert.equal(calls.length, 16);
  assert.deepEqual([...new Set(calls.map((c) => c[2]))].sort(), [
    "/api/auth/logout",
    "/api/hermes/model",
    "/api/settings",
    "/api/settings/hermes-daemon",
    "/api/settings/integrations",
    "/api/settings/password",
    "/api/settings/system",
  ]);
});

test("C13: the data path is never shown (meta.dataDir is not read)", () => {
  assert.doesNotMatch(text, /\bdataDir\b(?!: string)/);
});

test("C11: nothing points at the removed #integrations section", () => {
  const all = walk(SRC).filter((f) => !/\.test\.ts$/.test(f)).map((f) => readFileSync(f, "utf8")).join("\n");
  assert.doesNotMatch(all, /settings#integrations/);
});

test("S1/S2: a save or clear reloads the fields from the stored values", () => {
  const integ = readFileSync(join(SRC, "components/settings/settings-integrations.tsx"), "utf8");
  assert.equal([...integ.matchAll(/useIntegrationWrite\(mutate, \(\) => setSeeded\(false\)\)/g)].length, 5);
  assert.match(integ, /await mutate\(\);\s*reseed\?\.\(\);[\s\S]*await mutate\(\);\s*reseed\?\.\(\);/);
  const access = readFileSync(join(SRC, "components/settings/settings-access.tsx"), "utf8");
  // The Orchestra save refreshes through `mutate().then(...)` so a failed refresh is not a failed save (H179-4).
  assert.equal([...access.matchAll(/await mutate\(\);\s*setSeeded\(false\);/g)].length, 2);
});

test("an unreachable server reads as such in every integrations save, not as fetch's own words", () => {
  const integ = readFileSync(join(SRC, "components/settings/settings-integrations.tsx"), "utf8");
  assert.match(integ, /e instanceof TypeError \? "Couldn't reach the server\. Nothing was saved\."/);
});

test("N3: the confirm sentences are the spec's words", () => {
  const access = readFileSync(join(SRC, "components/settings/settings-access.tsx"), "utf8");
  assert.match(access, /Makes a new MCP token\. Clients using the old one stop working until you give them the new one\./);
  assert.match(access, /Removes the saved Orchestra token\. The AI lanes page can't reach it until you enter one again\./);
});

test("icon-only delete buttons carry an accessible name", () => {
  const w = readFileSync(join(SRC, "components/settings/settings-widgets.tsx"), "utf8");
  assert.match(w, /ariaLabel=\{`Delete \$\{w\.container\} widget`\}/);
  assert.match(w, /aria-label=\{`Remove field \$\{f\.label \|\| f\.path\}`\}/);
});

test("O1 polish: Clear saves the stored widget, not the editor draft", () => {
  const w = readFileSync(join(SRC, "components/settings/settings-widgets.tsx"), "utf8");
  assert.match(w, /onClear\(\{ \.\.\.widget, \[clear\]: true \}\)/);
  // Clear must not go through the wrapper that closes the editor (and drops the draft).
  assert.match(w, /onClear=\{onSave\}/);
  assert.doesNotMatch(w, /onSave\(\{ \.\.\.w, \[f\]: undefined/);
});

test("the Calendar card shows the server's fixed error copy whole, and no other panel opts out of the 80-character cut", () => {
  const integ = readFileSync(join(SRC, "components/settings/settings-integrations.tsx"), "utf8");
  assert.match(integ, /verbatim \? e\.message : plainReason\(e\.message\)/);
  assert.deepEqual([...integ.matchAll(/useIntegrationWrite\([^)]*true\)/g)].map((m) => m[0]), ["useIntegrationWrite(mutate, undefined, true)"]);
});
