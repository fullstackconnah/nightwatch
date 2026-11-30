import fs from "node:fs";
import path from "node:path";
import { dataDir, writeJsonAtomic } from "./config.ts";
import type { SectorState } from "./smart-verdict.ts";
import type { HealthVerdict } from "./types/smart.ts";

/** The drive-health baseline, saved so a restart keeps "collector lost" and sector-growth state. */
export type DriveBaseline = { verdicts: Map<string, HealthVerdict>; sectors: Map<string, SectorState> };

const MAX_BYTES = 64 * 1024;
const MAX_ENTRIES = 200;
const VERDICTS = new Set<string>(["ok", "warn", "bad", "unknown"]);
const defaultFile = (): string => path.join(dataDir(), "attention-drive-baseline.json");
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const empty = (): DriveBaseline => ({ verdicts: new Map(), sectors: new Map() });

export function serializeBaseline(b: DriveBaseline): string {
  return JSON.stringify({ verdicts: Object.fromEntries(b.verdicts), sectors: Object.fromEntries(b.sectors) });
}

/** Never throws: bad JSON or a wrong shape gives empty maps, bad entries are dropped. */
export function parseBaseline(text: string): DriveBaseline {
  const out = empty();
  try {
    const raw: unknown = JSON.parse(text);
    if (!isObj(raw)) return out;
    if (isObj(raw.verdicts)) {
      for (const [k, v] of Object.entries(raw.verdicts)) {
        if (out.verdicts.size < MAX_ENTRIES && k && typeof v === "string" && VERDICTS.has(v)) out.verdicts.set(k, v as HealthVerdict);
      }
    }
    if (isObj(raw.sectors)) {
      for (const [k, v] of Object.entries(raw.sectors)) {
        if (out.sectors.size >= MAX_ENTRIES || !k || !isObj(v)) continue;
        const { count, grewAt } = v;
        if (typeof count === "number" && Number.isFinite(count) && count >= 0 && typeof grewAt === "number" && Number.isFinite(grewAt) && grewAt >= 0) {
          out.sectors.set(k, { count, grewAt });
        }
      }
    }
  } catch {
    return empty();
  }
  return out;
}

// One flag per failure kind, so a read failure at boot does not silence a later write failure.
const warned = { read: false, write: false };
const warnOnce = (kind: "read" | "write", msg: string, e: unknown): void => {
  if (warned[kind]) return;
  warned[kind] = true;
  console.warn(msg, (e as Error).message);
};

export function loadBaseline(file: string = defaultFile()): DriveBaseline {
  try {
    if (fs.statSync(file).size > MAX_BYTES) throw new Error("file too large");
    return parseBaseline(fs.readFileSync(file, "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") warnOnce("read", "[attention] could not read the drive baseline, starting empty:", e);
    return empty();
  }
}

export function saveBaseline(b: DriveBaseline, file: string = defaultFile()): boolean {
  try {
    writeJsonAtomic(file, { verdicts: Object.fromEntries(b.verdicts), sectors: Object.fromEntries(b.sectors) });
    return true;
  } catch (e) {
    warnOnce("write", "[attention] could not save the drive baseline, keeping it in memory:", e);
    return false;
  }
}
