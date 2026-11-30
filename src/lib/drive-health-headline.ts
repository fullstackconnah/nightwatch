import type { DriveHealth, HealthVerdict } from "./types/smart.ts";

/**
 * Drive Health panel headline. `unknown` deliberately does NOT become an alarm: this host has a
 * USB stick whose bridge cannot pass SMART commands through, so a naive worst-of roll-up would
 * pin the panel to "PARTIAL DATA" permanently, a non-green state nobody can ever resolve, which
 * is how people learn to ignore a status line. Count instead, and let the drive's own row say it
 * is unknowable. A snapshot error is not health either: no drives and overall "ok" must not read
 * ALL HEALTHY. A bad or warn array still wins over a snapshot error, since the integrity verdict
 * survives a missing smart.json.
 */
export function driveHeadline(drives: DriveHealth[], overall: HealthVerdict, error: string | null): { text: string; tone: HealthVerdict } {
  if (overall === "bad") return { text: "ACTION NEEDED", tone: "bad" };
  if (overall === "warn") return { text: "NEEDS ATTENTION", tone: "warn" };
  if (error) return { text: "DATA UNAVAILABLE", tone: "unknown" };
  const assessable = drives.filter((d) => d.verdict !== "unknown");
  if (assessable.length < drives.length) {
    return { text: `${assessable.length} OF ${drives.length} ASSESSABLE`, tone: "unknown" };
  }
  return { text: "ALL HEALTHY", tone: "ok" };
}
