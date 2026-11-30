import { driveAlert, driveUnreadable, integrityAlert, smartLost, smartStale, smartUnreadable, type AlertCopy } from "./attention-copy.ts";
import { SMART_COLLECTOR_STALE_MS, SMART_JSON_MISSING } from "./types/smart.ts";
import type { DriveHealth, HealthVerdict, SmartSnapshot } from "./types/smart.ts";

// Pure drive-verdict and attention rules. Split from smart.ts so tests can import them
// (smart.ts pulls in "@/" modules, which node --test cannot resolve).

// --- verdict rules --------------------------------------------------------
//
// Implemented exactly per the drive-health brief, kept in this one block so
// the bad/warn thresholds are all visible together instead of scattered.

export function computeDriveVerdict(d: DriveHealth): { verdict: HealthVerdict; reasons: string[] } {
  if (!d.smartAvailable) return { verdict: "unknown", reasons: [] };

  const reasons: string[] = [];
  let bad = false;
  let warn = false;

  if (d.smartPassed === false) {
    bad = true;
    reasons.push("SMART overall self-assessment failed");
  }

  if (d.criticalWarning !== null && d.criticalWarning !== 0) {
    bad = true;
    reasons.push(`NVMe critical warning bitfield 0x${d.criticalWarning.toString(16)}`);
  }

  if (d.mediaErrors !== null && d.mediaErrors > 0) {
    bad = true;
    reasons.push(`${d.mediaErrors} media error${d.mediaErrors === 1 ? "" : "s"}`);
  }

  if (d.availableSparePct !== null && d.availableSpareThresholdPct !== null) {
    if (d.availableSparePct < d.availableSpareThresholdPct) {
      bad = true;
      reasons.push(`available spare ${d.availableSparePct}% below threshold ${d.availableSpareThresholdPct}%`);
    } else if (d.availableSparePct <= d.availableSpareThresholdPct + 10) {
      warn = true;
      reasons.push(`available spare ${d.availableSparePct}% approaching threshold ${d.availableSpareThresholdPct}%`);
    }
  }

  for (const attr of d.ata) {
    if (attr.failingNow && attr.prefailure) {
      bad = true;
      reasons.push(`${attr.name} failing now (pre-fail attribute at/below threshold)`);
    } else if (attr.prefailure && attr.failedBefore) {
      warn = true;
      reasons.push(`${attr.name} failed its threshold previously`);
    }
    if (attr.critical && attr.rawValue > 0) {
      warn = true;
      reasons.push(`${attr.rawValue} ${attr.name.toLowerCase().replace(/_/g, " ")}`);
    }
  }

  // Default to the non-rotational (SSD/NVMe) threshold when rotational is
  // unknown (null) — the fleet this dashboard watches is mostly flash.
  const isRotational = d.rotational === true;
  for (const t of d.temps) {
    const criticalC = t.criticalC ?? (isRotational ? 60 : 75);
    const warnC = t.criticalC !== null ? t.criticalC - 15 : isRotational ? 50 : 65;
    if (t.celsius >= criticalC) {
      bad = true;
      reasons.push(`${t.label} at ${t.celsius.toFixed(0)} °C, at/above critical`);
    } else if (t.celsius >= warnC) {
      warn = true;
      reasons.push(`${t.label} ${t.celsius.toFixed(0)} °C, ${(criticalC - t.celsius).toFixed(0)} °C from critical`);
    }
  }

  if (d.wearPct !== null && d.wearPct >= 80) {
    warn = true;
    reasons.push(`wear at ${d.wearPct}%`);
  }

  return { verdict: bad ? "bad" : warn ? "warn" : "ok", reasons };
}

/** Reallocated (5), pending (197) or uncorrectable (198) sectors with a raw count above zero. 187 and 188 pack several counters into raw, so they stay out. */
const SECTOR_IDS = new Set([5, 197, 198]);
export function sectorCount(d: DriveHealth): number {
  return d.ata.reduce((n, a) => (SECTOR_IDS.has(a.id) && a.rawValue > 0 ? n + a.rawValue : n), 0);
}

/** A sector warning stays up this long after the count last grew (hits are not stored, the report is recomputed every 30 s). */
export const SECTOR_WARN_MS = 7 * 24 * 3_600_000;
/** Per drive: the last sector count seen and when it last grew. */
export type SectorState = { count: number; grewAt: number };

function sectorWarns(d: DriveHealth, prev: SectorState | undefined, now: number): boolean {
  const count = sectorCount(d);
  // shortcut: the map is in memory, so a restart re-warns any nonzero count for 7 days; persist it if that gets noisy.
  return count > 0 && (count > (prev?.count ?? 0) || now - (prev?.grewAt ?? 0) < SECTOR_WARN_MS);
}

export type SmartHit = { subject: string; severity: "warn" | "bad"; copy: AlertCopy };

/**
 * The Home attention hits for one snapshot. Deliberately silent on ordinary "warn" verdicts
 * (wear, heat), with two exceptions: sector counts that grew since the last probe (the first
 * sighting counts as growth; `sectors` holds the last count per drive), and a collector that is
 * stale or unreadable (every drive would otherwise stay "ok" forever). A collector that was never
 * installed (smart.json missing, no drive seen before) raises nothing; one that was running and then
 * lost its file warns. "unknown" only speaks after a drive was ok or warn and is not asleep; a
 * sleeping disk reads unknown by design.
 * `ago` is the collector age as text ("3h ago"), null when there is no timestamp.
 */
export function smartHits(snapshot: SmartSnapshot, verdicts: Map<string, HealthVerdict>, ago: string | null, sectors: Map<string, SectorState> = new Map(), now: number = Date.now()): SmartHit[] {
  const hits: SmartHit[] = [];
  // smart.json missing = never installed (no card) unless drives were seen before: then the collector was lost.
  // shortcut: the baseline is memory only, so a collector lost before a restart stays silent after it; persist the baseline if that matters.
  if (snapshot.error === SMART_JSON_MISSING) {
    if (verdicts.size > 0) hits.push({ subject: "smart-collector", severity: "warn", copy: smartLost() });
  } else if (snapshot.error) hits.push({ subject: "smart-collector", severity: "warn", copy: smartUnreadable() });
  else if (!snapshot.error && snapshot.collectorAgeMs != null && snapshot.collectorAgeMs > SMART_COLLECTOR_STALE_MS) {
    hits.push({ subject: "smart-collector", severity: "warn", copy: smartStale(ago) });
  }
  if (snapshot.integrity.verdict === "bad") {
    hits.push({ subject: "array", severity: "bad", copy: integrityAlert(snapshot.integrity.reasons) });
  }
  for (const drive of snapshot.drives) {
    const subject = `drive:${drive.device}`;
    if (drive.verdict === "bad") hits.push({ subject, severity: "bad", copy: driveAlert(drive.name, drive.reasons) });
    else if (drive.verdict === "unknown") {
      const prev = verdicts.get(drive.device);
      if (!drive.standby && (prev === "ok" || prev === "warn")) hits.push({ subject, severity: "warn", copy: driveUnreadable(drive.name) });
    } else if (sectorWarns(drive, sectors.get(drive.device), now)) hits.push({ subject, severity: "warn", copy: driveAlert(drive.name, drive.reasons) });
  }
  return hits;
}

/**
 * Record each drive's verdict and sector count for the next probe. A sleeping drive keeps its last awake
 * verdict so a later real loss still reports; an awake drive that stopped reporting ("unknown") keeps its
 * last ok/warn verdict and sector count, so the "stopped reporting" hit holds until it reports again.
 */
export function advanceBaseline(snapshot: SmartSnapshot, verdicts: Map<string, HealthVerdict>, sectors: Map<string, SectorState> = new Map(), now: number = Date.now()): void {
  for (const drive of snapshot.drives) {
    if (drive.standby || drive.verdict === "unknown") continue;
    verdicts.set(drive.device, drive.verdict);
    const count = sectorCount(drive);
    const prev = sectors.get(drive.device);
    sectors.set(drive.device, { count, grewAt: count > (prev?.count ?? 0) ? now : prev?.grewAt ?? 0 });
  }
}
