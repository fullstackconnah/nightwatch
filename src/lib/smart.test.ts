import test from "node:test";
import assert from "node:assert/strict";
import { type SectorState, advanceBaseline, computeDriveVerdict, sectorCount, smartHits } from "./smart-verdict.ts";
import { smartLost, smartStale, smartUnreadable } from "./attention-copy.ts";
import { driveHeadline } from "./drive-health-headline.ts";
import { SMART_COLLECTOR_STALE_MS, SMART_JSON_MISSING } from "./types/smart.ts";
import type { AtaAttribute, DriveHealth, HealthVerdict, SmartSnapshot } from "./types/smart.ts";

const attr = (id: number, name: string, rawValue: number, extra: Partial<AtaAttribute> = {}): AtaAttribute => ({
  id, name, value: 100, worst: 100, thresh: 0, headroomPct: null, prefailure: false,
  failingNow: false, failedBefore: false, raw: String(rawValue), rawValue, critical: [5, 187, 188, 197, 198].includes(id), ...extra,
});

const drive = (over: Partial<DriveHealth> = {}): DriveHealth => ({
  device: "/dev/sda", name: "sda", model: "M", serial: null, firmware: null, bus: "sata", rotational: true, rpm: 7200,
  capacityBytes: null, interfaceSpeed: null, smartPassed: true, smartAvailable: true, unavailableReason: null, standby: false,
  verdict: "ok", reasons: [], temps: [], wearPct: null, availableSparePct: null, availableSpareThresholdPct: null,
  powerOnHours: null, powerCycles: null, unsafeShutdowns: null, mediaErrors: null, errorLogEntries: null, criticalWarning: null,
  bytesWritten: null, bytesRead: null, projectedHoursRemaining: null, ata: [], ...over,
}) as DriveHealth;

const snap = (over: Partial<SmartSnapshot> = {}, drives: DriveHealth[] = []): SmartSnapshot => ({
  ts: 0, collectorTs: 1, collectorAgeMs: 60_000, smartctlVersion: null, drives,
  integrity: { verdict: "ok", reasons: [] } as unknown as SmartSnapshot["integrity"], overall: "ok", error: null, ...over,
});

const OLD = SMART_COLLECTOR_STALE_MS + 1;

// --- verdict table ---
test("computeDriveVerdict: no SMART support is unknown", () => {
  assert.equal(computeDriveVerdict(drive({ smartAvailable: false })).verdict, "unknown");
});
test("computeDriveVerdict: a healthy SATA drive is ok, a failed self-assessment is bad", () => {
  assert.equal(computeDriveVerdict(drive()).verdict, "ok");
  assert.equal(computeDriveVerdict(drive({ smartPassed: false })).verdict, "bad");
});
test("computeDriveVerdict: NVMe media errors are bad, a warning bitfield of 0 is ok", () => {
  assert.equal(computeDriveVerdict(drive({ bus: "nvme", rotational: false, mediaErrors: 2 })).verdict, "bad");
  assert.equal(computeDriveVerdict(drive({ bus: "nvme", rotational: false, criticalWarning: 0 })).verdict, "ok");
});
test("computeDriveVerdict: pending sectors give warn, and sectorCount counts ids 5, 197, 198 only", () => {
  const d = drive({ ata: [attr(197, "Current_Pending_Sector", 3)] });
  const v = computeDriveVerdict(d);
  assert.equal(v.verdict, "warn");
  assert.deepEqual(v.reasons, ["3 current pending sector"]);
  assert.equal(sectorCount(d), 3);
  assert.equal(sectorCount(drive({ ata: [attr(197, "Current_Pending_Sector", 0)] })), 0);
  assert.equal(sectorCount(drive({ ata: [attr(187, "Reported_Uncorrect", 4)] })), 0);
});
test("computeDriveVerdict: a standby drive reads unknown, not ok", () => {
  assert.equal(computeDriveVerdict(drive({ smartAvailable: false, standby: true })).verdict, "unknown");
});

// --- probe transitions ---
test("H208-1: an old collector raises one warn smart-collector hit; a fresh one raises none", () => {
  const hits = smartHits(snap({ collectorAgeMs: OLD }), new Map(), "3h ago");
  assert.deepEqual(hits.map((h) => [h.subject, h.severity]), [["smart-collector", "warn"]]);
  assert.match(hits[0].copy.detail ?? "", /3h ago/);
  assert.deepEqual(smartHits(snap({ collectorAgeMs: SMART_COLLECTOR_STALE_MS }), new Map(), "x"), []);
});
test("H208-3: a snapshot error raises the smart-collector hit without echoing the error text", () => {
  const hits = smartHits(snap({ collectorAgeMs: null, collectorTs: null, error: "ENOENT /secret/path" }), new Map(), null);
  assert.deepEqual(hits.map((h) => h.subject), ["smart-collector"]);
  assert.doesNotMatch(JSON.stringify(hits), /ENOENT|secret/);
});
test("H208-2: a sleeping drive going unknown raises nothing and keeps its baseline; a real loss still reports", () => {
  const verdicts = new Map<string, HealthVerdict>([["/dev/sda", "ok"]]);
  const asleep = snap({}, [drive({ verdict: "unknown", smartAvailable: false, standby: true })]);
  assert.deepEqual(smartHits(asleep, verdicts, null), []);
  advanceBaseline(asleep, verdicts);
  assert.equal(verdicts.get("/dev/sda"), "ok");
  const gone = snap({}, [drive({ verdict: "unknown", smartAvailable: false })]);
  assert.deepEqual(smartHits(gone, verdicts, null).map((h) => h.subject), ["drive:/dev/sda"]);
});
test("H210-3: a lost awake drive is flagged on two probes in a row, until it reports again", () => {
  const verdicts = new Map<string, HealthVerdict>();
  const gone = snap({}, [drive({ verdict: "unknown", smartAvailable: false })]);
  advanceBaseline(snap({}, [drive()]), verdicts);
  assert.equal(smartHits(gone, verdicts, null).length, 1);
  advanceBaseline(gone, verdicts);
  assert.equal(verdicts.get("/dev/sda"), "ok");
  assert.equal(smartHits(gone, verdicts, null).length, 1);
  advanceBaseline(snap({}, [drive()]), verdicts);
  assert.deepEqual(smartHits(snap({}, [drive()]), verdicts, null), []);
});
test("H208-4: a warn drive with pending sectors raises a warn hit; other warns stay silent", () => {
  const d = drive({ verdict: "warn", reasons: ["3 current pending sector"], ata: [attr(197, "Current_Pending_Sector", 3)] });
  const hits = smartHits(snap({}, [d]), new Map(), null);
  assert.deepEqual(hits.map((h) => [h.subject, h.severity]), [["drive:/dev/sda", "warn"]]);
  assert.match(hits[0].copy.headline, /sda/);
  assert.deepEqual(smartHits(snap({}, [drive({ verdict: "warn", reasons: ["wear at 85%"] })]), new Map(), null), []);
});
test("a bad drive still raises one bad hit, not two", () => {
  const d = drive({ verdict: "bad", reasons: ["SMART overall self-assessment failed"], ata: [attr(5, "Reallocated_Sector_Ct", 9)] });
  assert.deepEqual(smartHits(snap({}, [d]), new Map(), null).map((h) => h.severity), ["bad"]);
});
test("a bad array integrity raises the array hit", () => {
  const integrity = { verdict: "bad", reasons: ["RAID array md0 degraded (1/2)"] } as unknown as SmartSnapshot["integrity"];
  assert.deepEqual(smartHits(snap({ integrity }), new Map(), null).map((h) => h.subject), ["array"]);
});

test("H208-fix1: a skewed or bad timestamp shows the no-reading copy, not 'ahead' text", () => {
  for (const ago of ["ahead of this server", "—"]) assert.match(smartStale(ago).detail ?? "", /^No reading has come in./);
  assert.match(smartStale("3h ago").detail ?? "", /^The last reading was 3h ago./);
});
test("H208-fix1: a missing collector age with no snapshot error raises no smart-collector hit", () => {
  assert.deepEqual(smartHits(snap({ collectorAgeMs: null, collectorTs: null }), new Map(), null).filter((h) => h.subject === "smart-collector"), []);
});

// --- H210 ---
const MISSING = SMART_JSON_MISSING;
test("H210-1: a missing smart.json raises no hit; an unreadable one still warns", () => {
  const none = { collectorAgeMs: null, collectorTs: null };
  assert.deepEqual(smartHits(snap({ ...none, error: MISSING }), new Map(), null), []);
  assert.deepEqual(smartHits(snap({ ...none, error: "smart.json could not be read" }), new Map(), null).map((h) => h.subject), ["smart-collector"]);
});
const DAY = 24 * 3_600_000;
test("H210-2: a sector warning stays 7 days after the last growth, then clears until new growth", () => {
  const sectors = new Map<string, SectorState>();
  const at = (n: number) => snap({}, [drive({ verdict: "warn", reasons: [`${n} reallocated sector ct`], ata: [attr(5, "Reallocated_Sector_Ct", n)] })]);
  const probe = (n: number, day: number) => { const s = at(n); const h = smartHits(s, new Map(), null, sectors, day * DAY); advanceBaseline(s, new Map(), sectors, day * DAY); return h.length; };
  assert.equal(probe(0, 0), 0);
  assert.equal(probe(4, 1), 1);
  assert.equal(probe(4, 2), 1);
  assert.equal(probe(4, 7.9), 1);
  assert.equal(probe(4, 9), 0);
  assert.equal(probe(6, 9.5), 1);
  assert.equal(probe(6, 12), 1);
});
test("H210-2: sectors sum across ids 5, 197 and 198, and a lost drive keeps its count", () => {
  const sectors = new Map<string, SectorState>();
  const d = drive({ verdict: "warn", reasons: ["2 reallocated sector ct"], ata: [attr(5, "Reallocated_Sector_Ct", 2), attr(197, "Current_Pending_Sector", 1)] });
  advanceBaseline(snap({}, [d]), new Map(), sectors, 0);
  assert.equal(sectors.get("/dev/sda")?.count, 3);
  assert.deepEqual(smartHits(snap({}, [d]), new Map(), null, sectors, 8 * DAY), []);
  advanceBaseline(snap({}, [drive({ verdict: "unknown", smartAvailable: false })]), new Map(), sectors);
  assert.equal(sectors.get("/dev/sda")?.count, 3);
});
test("H210-3: standby keeps the baseline and raises nothing", () => {
  const verdicts = new Map<string, HealthVerdict>([["/dev/sda", "warn"]]);
  const sectors = new Map<string, SectorState>([["/dev/sda", { count: 3, grewAt: 0 }]]);
  const asleep = snap({}, [drive({ verdict: "unknown", smartAvailable: false, standby: true })]);
  assert.deepEqual(smartHits(asleep, verdicts, null, sectors), []);
  advanceBaseline(asleep, verdicts, sectors);
  assert.equal(verdicts.get("/dev/sda"), "warn");
  assert.equal(sectors.get("/dev/sda")?.count, 3);
});

// --- H211 ---
test("H211-1: a collector lost after drives were seen warns once; never installed stays silent", () => {
  const none = { collectorAgeMs: null, collectorTs: null, error: MISSING };
  const seen = new Map<string, HealthVerdict>([["/dev/sda", "ok"]]);
  const lost = smartHits(snap(none), seen, null).filter((h) => h.subject === "smart-collector");
  assert.equal(lost.length, 1);
  assert.equal(lost[0].severity, "warn");
  assert.equal(lost[0].copy.headline, smartLost().headline);
  assert.notEqual(lost[0].copy.headline, smartUnreadable().headline);
  assert.deepEqual(smartHits(snap(none), new Map(), null), []);
  const unreadable = smartHits(snap({ ...none, error: "smart.json could not be read" }), seen, null);
  assert.equal(unreadable[0].copy.headline, smartUnreadable().headline);
});

test("H211-2: the Drive Health headline never claims health over a snapshot error", () => {
  assert.notEqual(driveHeadline([], "ok", MISSING).text, "ALL HEALTHY");
  assert.notEqual(driveHeadline([], "ok", MISSING).tone, "ok");
  assert.deepEqual(driveHeadline([drive()], "ok", null), { text: "ALL HEALTHY", tone: "ok" });
  assert.deepEqual(driveHeadline([drive({ verdict: "bad" })], "bad", null), { text: "ACTION NEEDED", tone: "bad" });
  // a bad or warn array still wins over a snapshot error (emptySnapshot keeps the integrity verdict)
  assert.deepEqual(driveHeadline([], "bad", MISSING), { text: "ACTION NEEDED", tone: "bad" });
  assert.deepEqual(driveHeadline([], "warn", MISSING), { text: "NEEDS ATTENTION", tone: "warn" });
});
