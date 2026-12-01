import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Hooks and pages cannot be imported under node:test (React, "@/" alias), so these pin the source.
const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8").replace(/\r\n/g, "\n");
const page = () => read("../app/(dash)/networks/page.tsx");
const between = (src: string, from: string, to: string) => {
  const a = src.indexOf(from);
  assert.ok(a >= 0, `missing ${from}`);
  const b = src.indexOf(to, a);
  return src.slice(a, b < 0 ? undefined : b);
};

test("BridgeRow: below md the text block and the readout each take the full row, md keeps one column", () => {
  const row = between(page(), "function BridgeRow(", "interface FootprintRow");
  assert.match(row, /<div className="min-w-0 col-span-2 md:col-span-1">\s*\n\s*<div className="flex items-baseline/);
  assert.match(row, /<div className="col-span-2 md:col-span-1 text-right shrink-0">/);
});

test("ContainerFootprint: both sides compare a mean rate; a row with no samples falls back to its own current rx + tx", () => {
  const src = page();
  const foot = between(src, "return [...groups.values()]", "const total = rows.reduce");
  assert.match(foot, /windowMean\(b\.id\) \|\| b\.rx \+ b\.tx/);
  assert.match(foot, /windowMean\(a\.id\) \|\| a\.rx \+ a\.tx/);
  assert.match(foot, /localeCompare/);
  // the window value is a sum divided by the id's OWN sample count, so it is the same unit as one rate
  const mean = between(src, "const windowMean", "return [...groups.values()]");
  assert.match(mean, /samples\.filter\(\(s\) => s\.containers\[id\]\)/);
  assert.match(mean, /\/ \(own\.length \|\| 1\)/);
  assert.doesNotMatch(mean, /samples\.length/);
});
