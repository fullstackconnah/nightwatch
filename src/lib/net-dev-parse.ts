export interface NetDevFullCounters {
  rxBytes: number | null;
  rxPackets: number;
  rxErrors: number;
  rxDropped: number;
  txBytes: number | null;
  txPackets: number;
  txErrors: number;
  txDropped: number;
}

/**
 * Shared column layout with host-metrics.ts's parseNetDevSamples: after
 * "iface:", receive is 8 columns (bytes packets errs drop fifo frame
 * compressed multicast, indices 0-7), then transmit is 8 more (bytes packets
 * errs drop fifo colls carrier compressed, indices 8-15). Receive bytes/
 * packets/errs/drop are cols 0-3; transmit bytes/packets/errs/drop are cols
 * 8-11 (the first four transmit columns).
 */
export function parseNetDevFull(content: string): Map<string, NetDevFullCounters> {
  const lines = content.split("\n").slice(2); // first two lines are headers
  const out = new Map<string, NetDevFullCounters>();
  for (const line of lines) {
    const [ifacePart, rest] = line.split(":");
    if (!rest) continue;
    const iface = ifacePart.trim();
    const cols = rest.trim().split(/\s+/);
    const rxBytes = Number(cols[0]);
    const txBytes = Number(cols[8]);
    out.set(iface, {
      rxBytes: Number.isFinite(rxBytes) ? rxBytes : null, // unreadable counters are unknown, not 0 B
      rxPackets: Number(cols[1]) || 0,
      rxErrors: Number(cols[2]) || 0,
      rxDropped: Number(cols[3]) || 0,
      txBytes: Number.isFinite(txBytes) ? txBytes : null,
      txPackets: Number(cols[9]) || 0,
      txErrors: Number(cols[10]) || 0,
      txDropped: Number(cols[11]) || 0,
    });
  }
  return out;
}
