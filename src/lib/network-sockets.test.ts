import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { groupListeningSockets, listInterfaceNames, parseSocketTableText } from "./network-sockets.ts";

const HEADER = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n";
const ANY6 = "00000000000000000000000000000000";
const row = (local: string, rem: string, st: string, uid: number) =>
  `   0: ${local} ${rem} ${st} 00000000:00000000 00:00000000 00000000  ${String(uid).padStart(5)}        0 12345 1 0000000000000000 100 0 0 10 0\n`;

describe("parseSocketTableText", () => {
  it("keeps tcp LISTEN, drops other tcp states", () => {
    const t = HEADER + row("0100007F:0050", "00000000:0000", "0A", 33) + row("0100007F:1F90", "0201A8C0:C350", "01", 33);
    assert.deepEqual(parseSocketTableText(t, "tcp", "v4"), [
      { protocol: "tcp", family: "v4", address: "127.0.0.1", port: 80, uid: 33 },
    ]);
  });
  it("keeps udp 07 with a zero remote, drops udp with a peer", () => {
    const t = HEADER + row("00000000:0035", "00000000:0000", "07", 0) + row("00000000:0044", "0201A8C0:0043", "07", 0);
    const rows = parseSocketTableText(t, "udp", "v4");
    assert.equal(rows.length, 1);
    assert.equal(rows[0].port, 53);
  });
  it("skips a short line", () => {
    assert.deepEqual(parseSocketTableText(HEADER + "   0: 0100007F:0050 00000000:0000 0A\n", "tcp", "v4"), []);
  });
  it("decodes a tcp6 row with the word byte order", () => {
    const rows = parseSocketTableText(HEADER + row("00000000000000000000000001000000:0016", `${ANY6}:0000`, "0A", 0), "tcp", "v6");
    assert.deepEqual(rows[0], { protocol: "tcp", family: "v6", address: "::1", port: 22, uid: 0 });
  });
});

describe("groupListeningSockets", () => {
  const rows = (uids: number[]) =>
    uids.map((uid) => ({ protocol: "tcp" as const, family: "v4" as const, address: "0.0.0.0", port: 8080, uid }));
  const users = new Map([[0, "root"], [1000, "connah"]]);

  it("one uid: owner only, no otherOwners key", () => {
    const [s] = groupListeningSockets(rows([1000, 1000]), new Map(), users);
    assert.deepEqual(s.owner, { kind: "host", uid: 1000, user: "connah" });
    assert.equal("otherOwners" in s, false);
  });
  it("two uids on one port: first owns, the rest are listed by name or uid", () => {
    const [s] = groupListeningSockets(rows([1000, 0, 4242, 0]), new Map(), users);
    assert.deepEqual(s.owner, { kind: "host", uid: 1000, user: "connah" });
    assert.deepEqual(s.otherOwners, ["root", "uid 4242"]);
  });
  it("otherOwners are de-duplicated and never repeat the primary owner's name", () => {
    const u = new Map([[1000, "connah"], [1001, "connah"], [1002, "postgres"]]);
    const [s] = groupListeningSockets(rows([1000, 1001, 1002]), new Map(), u);
    assert.deepEqual(s.owner, { kind: "host", uid: 1000, user: "connah" });
    assert.deepEqual(s.otherOwners, ["postgres"]);
  });
  it("a docker-published port still wins as owner", () => {
    const [s] = groupListeningSockets(rows([0, 1000]), new Map([["tcp:8080", { container: "web", containerPort: 80 }]]), users);
    assert.deepEqual(s.owner, { kind: "container", container: "web", containerPort: 80 });
    assert.deepEqual(s.otherOwners, ["connah"]);
  });
});

describe("partial snapshot when /sys/class/net cannot be listed", () => {
  it("listInterfaceNames keeps directories only and throws on a missing dir", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "net-"));
    fs.mkdirSync(path.join(dir, "eth0"));
    fs.writeFileSync(path.join(dir, "bonding_masters"), "");
    assert.deepEqual(await listInterfaceNames(dir), ["eth0"]);
    await assert.rejects(listInterfaceNames(path.join(dir, "missing")));
    fs.rmSync(dir, { recursive: true });
  });
  it("collectNetworkSnapshot's /sys catch carries on instead of returning empty sockets", () => {
    const src = fs.readFileSync(new URL("./network.ts", import.meta.url), "utf8");
    const m = src.match(/names = await listInterfaceNames[\s\S]*?\n\s{4}}\r?\n/);
    assert.ok(m, "listInterfaceNames call with its catch");
    assert.doesNotMatch(m[0], /return\s*\{/);
    assert.doesNotMatch(m[0], /\breturn\b/);
    assert.match(m[0], /Could not list the network interfaces/);
  });
});

describe("OwnerCell source", () => {
  const src = fs.readFileSync(new URL("../components/resources/listening-ports.tsx", import.meta.url), "utf8");
  const cell = src.slice(src.indexOf("function OwnerCell"), src.indexOf("function PortRow"));
  it("+N is hidden from the accessibility tree and replaced by sr-only text", () => {
    assert.match(cell, /aria-hidden="true"[^>]*title=/);
    assert.match(cell, /className="sr-only">, also held by/);
  });
  it("the unattributed branch keeps +N, and no branch uses inline-flex", () => {
    assert.match(cell, /unattributed<\/span>\s*\{more\}/);
    assert.doesNotMatch(cell, /inline-flex/);
  });
});
