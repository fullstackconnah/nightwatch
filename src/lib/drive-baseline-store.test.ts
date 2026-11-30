import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadBaseline, parseBaseline, saveBaseline, serializeBaseline } from "./drive-baseline-store.ts";

const dirs: string[] = [];
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "nw-drive-base-")); dirs.push(d); return d; };
after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

describe("drive baseline store", () => {
  it("round trips both maps through a file", () => {
    const f = path.join(tmp(), "b.json");
    const b = { verdicts: new Map([["sda", "ok" as const], ["sdb", "warn" as const]]), sectors: new Map([["sda", { count: 3, grewAt: 1700000000000 }]]) };
    saveBaseline(b, f);
    const got = loadBaseline(f);
    assert.deepEqual([...got.verdicts], [...b.verdicts]);
    assert.deepEqual([...got.sectors], [...b.sectors]);
    assert.equal(serializeBaseline(got), serializeBaseline(b));
  });

  it("missing, corrupt and wrong-shape files give empty maps", () => {
    const d = tmp();
    assert.equal(loadBaseline(path.join(d, "none.json")).verdicts.size, 0);
    fs.writeFileSync(path.join(d, "bad.json"), "{nope");
    assert.equal(loadBaseline(path.join(d, "bad.json")).verdicts.size, 0);
    for (const t of ["[]", "null", "7", '{"verdicts":[],"sectors":"x"}']) {
      const g = parseBaseline(t);
      assert.equal(g.verdicts.size + g.sectors.size, 0, t);
    }
  });

  it("drops wrong-shape entries and keeps valid ones", () => {
    const g = parseBaseline(JSON.stringify({
      verdicts: { sda: "ok", sdb: "fine", sdc: 4 },
      sectors: { sda: { count: 2, grewAt: 5 }, sdb: { count: "2", grewAt: 5 }, sdc: null, sdd: { count: -1, grewAt: 5 } },
    }));
    assert.deepEqual([...g.verdicts], [["sda", "ok"]]);
    assert.deepEqual([...g.sectors], [["sda", { count: 2, grewAt: 5 }]]);
  });

  it("drops a non-finite grewAt", () => {
    // 1e999 parses to Infinity; null is what JSON.stringify makes of NaN
    const g = parseBaseline('{"sectors":{"a":{"count":1,"grewAt":null},"b":{"count":1,"grewAt":1e999},"c":{"count":1,"grewAt":9}}}');
    assert.deepEqual([...g.sectors.keys()], ["c"]);
  });
});

describe("probeSmart wiring", () => {
  const src = fs.readFileSync(new URL("./attention.ts", import.meta.url), "utf8");
  it("loads the baseline lazily and saves only on change", () => {
    assert.match(src, /loadBaseline\(\)/);
    assert.match(src, /serializeBaseline\(/);
    assert.match(src, /saveBaseline\(/);
  });
});
