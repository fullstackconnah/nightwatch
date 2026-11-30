import fsp from "node:fs/promises";
import { classifyScope, decodeSocketTableIPv4Hex, formatIPv6, unmapSocketHex } from "./socket-addr.ts";
import type { ListeningSocket, SocketOwner, SocketProtocol, SocketScope } from "./types/network.ts";

// Alias-free leaf (network.ts imports "@/") so node:test can load the pure parts of the
// socket collector: table parsing, grouping, owner attribution, the /sys interface listing.

const TCP_LISTEN = "0A";
const UDP_UNCONNECTED = "07";

const SOCKET_SCOPE_RANK: Record<SocketScope, number> = { loopback: 0, specific: 1, "all-interfaces": 2 };

export interface RawSocketRow {
  protocol: SocketProtocol;
  family: "v4" | "v6";
  address: string;
  port: number;
  uid: number;
}

/**
 * /proc/net/tcp6 and udp6 print each __be32 word of the address as a
 * native-endian integer, which on this (little-endian) host byte-swaps each
 * 4-byte word relative to network order — the opposite transform from
 * if_inet6's %pi6-formatted addresses (see decodeIfInet6Hex in network.ts).
 * Getting this backwards silently produces a different-but-plausible address.
 */
function decodeSocketTableIPv6Hex(hex: string): string {
  if (!/^[0-9a-fA-F]{32}$/.test(hex)) return hex; // doesn't decode cleanly — emit raw hex, never drop the row
  let networkOrder = "";
  for (let w = 0; w < 4; w++) {
    const word = hex.slice(w * 8, w * 8 + 8);
    for (let i = 6; i >= 0; i -= 2) networkOrder += word.slice(i, i + 2);
  }
  return formatIPv6(networkOrder.toLowerCase());
}

/** A tcp6/udp6 address column. An IPv4-mapped address (::ffff:a.b.c.d) is decoded to dotted
 *  v4 with family "v4": it IS a v4 peer on a dual-stack socket, so loopback, scope, public
 *  and the group key all see the same form as the tcp table. */
export function decodeSocketAddress(family: "v4" | "v6", hex: string): { family: "v4" | "v6"; address: string } {
  if (family === "v4") return { family, address: decodeSocketTableIPv4Hex(hex) ?? hex };
  const mapped = unmapSocketHex(hex);
  return mapped ? { family: "v4", address: mapped } : { family, address: decodeSocketTableIPv6Hex(hex) };
}

/**
 * Parses the text of one /proc/net/{tcp,tcp6,udp,udp6}-style table. Columns (whitespace-
 * separated, header line skipped): sl local_address rem_address st
 * tx_queue:rx_queue tr:tm->when retrnsmt uid timeout inode ... — tx_queue and
 * rx_queue are ':'-joined into ONE whitespace column, likewise tr/tm->when,
 * which is why uid lands at index 7, not further right.
 */
export function parseSocketTableText(content: string, protocol: SocketProtocol, family: "v4" | "v6"): RawSocketRow[] {
  const out: RawSocketRow[] = [];
  for (const line of content.split("\n").slice(1)) {
    const cols = line.trim().split(/\s+/);
    if (cols.length < 8) continue;
    const [localAddr, remAddr, st] = [cols[1], cols[2], cols[3]];
    const uidStr = cols[7];
    const [localHex, localPortHex] = localAddr.split(":");
    if (!localHex || !localPortHex) continue;

    if (protocol === "tcp") {
      if (st !== TCP_LISTEN) continue;
    } else {
      if (st !== UDP_UNCONNECTED) continue;
      const remHex = remAddr.split(":")[0];
      if (!remHex || !/^0+$/.test(remHex)) continue; // must be bound-and-unconnected, not a peer
    }

    const port = parseInt(localPortHex, 16);
    if (!Number.isFinite(port)) continue;

    const { family: rowFamily, address } = decodeSocketAddress(family, localHex);
    const uid = Number(uidStr);

    out.push({ protocol, family: rowFamily, address, port, uid: Number.isFinite(uid) ? uid : -1 });
  }
  return out;
}

type PortOwnerMap = Map<string, { container: string; containerPort: number }>;

/** Shared by listening-socket and established-connection attribution: docker's
 *  binding wins (names the container *holding* the port — see SocketOwner's
 *  doc comment for the gluetun case), else the uid resolves through passwd,
 *  else null. Never a well-known-ports guess. */
export function attributeOwner(
  protocol: SocketProtocol,
  port: number,
  uid: number,
  portOwner: PortOwnerMap,
  uidToUser: Map<number, string>,
): SocketOwner | null {
  const bound = portOwner.get(`${protocol}:${port}`);
  if (bound) return { kind: "container", container: bound.container, containerPort: bound.containerPort };
  if (uid >= 0) return { kind: "host", uid, user: uidToUser.get(uid) ?? null };
  return null;
}

/** Folds rows into one ListeningSocket per protocol:port. The first row's uid owns the port
 *  as before; any other distinct uid is listed in `otherOwners` (user name, else "uid N"). */
export function groupListeningSockets(
  rows: RawSocketRow[],
  portOwner: PortOwnerMap,
  uidToUser: Map<number, string>,
): ListeningSocket[] {
  const groups = new Map<
    string,
    { protocol: SocketProtocol; port: number; addresses: Set<string>; families: Set<"v4" | "v6">; scopes: Set<SocketScope>; uids: Set<number> }
  >();
  for (const row of rows) {
    const key = `${row.protocol}:${row.port}`;
    const g = groups.get(key) ?? {
      protocol: row.protocol,
      port: row.port,
      addresses: new Set<string>(),
      families: new Set<"v4" | "v6">(),
      scopes: new Set<SocketScope>(),
      uids: new Set<number>(),
    };
    g.addresses.add(row.address);
    g.families.add(row.family);
    g.scopes.add(classifyScope(row.address));
    g.uids.add(row.uid);
    groups.set(key, g);
  }

  const sockets: ListeningSocket[] = [];
  for (const g of groups.values()) {
    let widest: SocketScope = "loopback";
    for (const s of g.scopes) if (SOCKET_SCOPE_RANK[s] > SOCKET_SCOPE_RANK[widest]) widest = s;

    const [firstUid, ...restUids] = g.uids;
    const owner = attributeOwner(g.protocol, g.port, firstUid, portOwner, uidToUser);
    const primary = owner?.kind === "container" ? owner.container : owner ? (owner.user ?? `uid ${owner.uid}`) : null;
    // Two uids can share a user name; "+N" counts distinct names other than the one shown.
    const others = [...new Set(restUids.filter((u) => u >= 0).map((u) => uidToUser.get(u) ?? `uid ${u}`))].filter((n) => n !== primary);
    sockets.push({
      protocol: g.protocol,
      port: g.port,
      addresses: [...g.addresses],
      scope: widest,
      families: [...g.families],
      owner,
      ...(others.length ? { otherOwners: others } : {}),
    });
  }

  sockets.sort((a, b) => {
    const rank = (s: SocketScope) => (s === "all-interfaces" ? 0 : s === "specific" ? 1 : 2);
    return rank(a.scope) - rank(b.scope) || a.port - b.port;
  });
  return sockets;
}

/** Interface names under `${HOST_SYS}/class/net`. Entries are normally symlinks to a device
 *  directory, but `bonding_masters` is a plain control file (not a real interface) that
 *  appears whenever the bonding module is loaded — verified live on this host. Left in, it
 *  would report as a garbage "other"-role interface with every field null. stat() follows
 *  the symlink, so this only excludes stray flat files, never a real device. Throws when
 *  the directory itself cannot be listed; the caller decides what that costs. */
export async function listInterfaceNames(dir: string): Promise<string[]> {
  const entries = await fsp.readdir(dir);
  const names: string[] = [];
  for (const name of entries) {
    try {
      if ((await fsp.stat(`${dir}/${name}`)).isDirectory()) names.push(name);
    } catch {
      // unreadable entry — skip rather than fail the whole listing
    }
  }
  return names;
}
