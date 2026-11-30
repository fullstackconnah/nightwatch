import type { SocketScope } from "./types/network.ts";

// Alias-free leaf so node:test can load it (network.ts imports "@/").

/** "0100007F" (4 bytes, little-endian) -> "127.0.0.1". */
export function decodeSocketTableIPv4Hex(hex: string): string | null {
  if (!/^[0-9a-fA-F]{8}$/.test(hex)) return null;
  const bytes: number[] = [];
  for (let i = 6; i >= 0; i -= 2) bytes.push(parseInt(hex.slice(i, i + 2), 16));
  return bytes.join(".");
}

/** A /proc/net/tcp6 address that is IPv4-mapped (::ffff:a.b.c.d) -> its dotted v4, else null.
 *  Words 0-1 are zero, word 2 is 0000FFFF (printed "FFFF0000"), word 3 is the v4 address. */
export function unmapSocketHex(hex: string): string | null {
  if (!/^0{16}[fF]{4}0{4}[0-9a-fA-F]{8}$/.test(hex)) return null;
  return decodeSocketTableIPv4Hex(hex.slice(24));
}

export function classifyScope(address: string): SocketScope {
  if (address === "0.0.0.0" || address === "::") return "all-interfaces";
  if (address.startsWith("127.") || address === "::1") return "loopback";
  return "specific";
}

export function isLoopbackAddress(address: string, family: "v4" | "v6"): boolean {
  return family === "v4" ? address.startsWith("127.") : address.toLowerCase() === "::1";
}

/**
 * Formats a 32-hex-char address (already in correct network byte order: if_inet6 is, a
 * tcp6 column needs a per-word byte swap first) into canonical IPv6 notation, collapsing
 * the single longest run of two-or-more all-zero groups into "::". This naturally gives
 * "::" for an all-zero address and "::1" for loopback with no special-casing.
 */
export function formatIPv6(bytesHex32: string): string {
  const groups: string[] = [];
  for (let i = 0; i < 32; i += 4) {
    const g = bytesHex32.slice(i, i + 4).replace(/^0+(?=.)/, "");
    groups.push(g.length ? g : "0");
  }
  let bestStart = -1;
  let bestLen = 0;
  let curStart = -1;
  let curLen = 0;
  for (let i = 0; i < groups.length; i++) {
    if (groups[i] === "0") {
      if (curStart === -1) curStart = i;
      curLen++;
      if (curLen > bestLen) {
        bestLen = curLen;
        bestStart = curStart;
      }
    } else {
      curStart = -1;
      curLen = 0;
    }
  }
  if (bestLen < 2) return groups.join(":");
  const head = groups.slice(0, bestStart).join(":");
  const tail = groups.slice(bestStart + bestLen).join(":");
  return `${head}::${tail}`;
}
