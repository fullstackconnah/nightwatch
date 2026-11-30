import Docker from "dockerode";
import { containerCpuShare } from "@/lib/cpu-share";
import { getHostVitals, HOST_ROOTFS } from "@/lib/host-metrics";
import { Memo } from "@/lib/cache";
import { createInspectCache, hasLiveStats, type InspectKey } from "@/lib/inspect-cache";
import { REMOVE_OPTIONS } from "@/lib/container-remove";
import { classifyImages } from "@/lib/image-reclaim";
import { isOrphanVolume, orphanVolumeNames, pruneFailure, removeVolumes, usedVolumeNames, volumesToPrune } from "@/lib/orphan-volumes";
import { createSwr, mapWithin, withTimeout, type Swr } from "@/lib/single-flight";
import { buildMounts, buildPortBindings, checkCreateSpecHost, createNetwork, validateCreateSpec } from "@/lib/create-spec";
import { guardPullIdle, PULL_IDLE_MS } from "@/lib/pull-idle";
import { startOrRemove } from "@/lib/docker-create-error";
import { removeImageTags, removeTagOptions, type RemoveEntry } from "@/lib/docker-images";

/** Deadline for a one-shot Docker call (list, inspect, create, start). Not a client-wide timeout: docker-modem would apply that to the quiet follow streams too. */
export const DOCKER_CALL_MS = 10_000;
/** GET /system/df takes 20-70 s on a big host, so it gets its own deadline. */
const DOCKER_DF_MS = 90_000;
/** Lifecycle and remove calls: stop and restart give the container 15 s to exit before Docker starts it again, so 45 s leaves room. */
const DOCKER_ACTION_MS = 45_000;
// dockerode types df() and info() without an options argument, but both forward abortSignal like the rest.
const dockerRead = () => docker as unknown as { df(o: object): Promise<unknown>; info(o: object): Promise<{ DockerRootDir?: string }> };
/** Log tail reads (containerLogs and the scrollback read) move up to ~2000 lines through the proxy, so they get a longer bound. */
export const DOCKER_LOGS_MS = 20_000;

/**
 * Docker Engine access. In production this points at the tecnativa
 * docker-socket-proxy sidecar (DOCKER_HOST=tcp://socket-proxy:2375) so the app
 * never touches the raw socket. In dev, point DOCKER_HOST at an SSH tunnel to
 * the homelab's socket, or leave unset for the local engine.
 */
function createClient(): Docker {
  const host = process.env.DOCKER_HOST;
  if (!host || host.startsWith("unix://") || host.startsWith("npipe://")) {
    return new Docker();
  }
  const url = new URL(host.replace(/^tcp:\/\//, "http://"));
  return new Docker({
    host: url.hostname,
    port: Number(url.port || 2375),
    protocol: "http",
  });
}

interface DockerRootCacheEntry {
  data: string | null;
  ts: number;
  ttl: number;
}
const globalForDocker = globalThis as unknown as {
  __docker?: Docker;
  __dfSwr?: Swr<DfSnapshot>;
  __dockerRootCache?: DockerRootCacheEntry;
  // Next bundles instrumentation.ts apart from the routes; plain module state would give each bundle its own inspect pass.
  __inspectCache?: ReturnType<typeof createInspectCache<ContainerRuntime>>;
  __requestedRuntimeKeys?: { keys: InspectKey[] };
};
export const docker: Docker = globalForDocker.__docker ?? createClient();
globalForDocker.__docker = docker;

export interface ContainerSummary {
  id: string;
  name: string;
  image: string;
  state: string; // running | exited | created | restarting | paused | dead
  status: string; // human string, includes (healthy)/(unhealthy)
  health: "healthy" | "unhealthy" | "starting" | null;
  composeProject: string | null;
  composeService: string | null;
  ports: { private: number; public: number | null; type: string }[];
  labels: Record<string, string>;
  created: number;
  networkMode?: string;
}

async function collectContainers(): Promise<ContainerSummary[]> {
  const raw = await docker.listContainers({ all: true, abortSignal: AbortSignal.timeout(DOCKER_CALL_MS) });
  return raw.map((c) => {
    const status = c.Status || "";
    const health = status.includes("(healthy)")
      ? "healthy"
      : status.includes("(unhealthy)")
        ? "unhealthy"
        : status.includes("(health: starting)")
          ? "starting"
          : null;
    const seen = new Set<string>();
    const ports = (c.Ports || [])
      .map((p) => ({
        private: p.PrivatePort,
        public: p.PublicPort ?? null,
        type: p.Type,
      }))
      .filter((p) => {
        const k = `${p.private}/${p.type}/${p.public}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      })
      .sort((a, b) => (a.public ?? 99999) - (b.public ?? 99999));
    return {
      id: c.Id,
      name: (c.Names?.[0] || c.Id.slice(0, 12)).replace(/^\//, ""),
      image: c.Image,
      state: c.State,
      status,
      health,
      composeProject: c.Labels?.["com.docker.compose.project"] ?? null,
      composeService: c.Labels?.["com.docker.compose.service"] ?? null,
      ports,
      labels: c.Labels || {},
      created: c.Created,
      networkMode: (c.HostConfig as { NetworkMode?: string })?.NetworkMode,
    };
  });
}

/**
 * The container inventory, collected at most once every LIST_TTL_MS.
 *
 * This is the most-called Docker operation in the app — /api/docker/containers
 * and /kiosk/api/health both poll it at 5s, and processes.ts, gpu.ts,
 * network.ts, the widgets collector and log-stream.ts all reach for it too.
 * It was the one hot docker call with no cache at all, so a desk browser and a
 * wall tablet each drove their own full `GET /containers/json?all=1` past the
 * socket proxy, several times over per poll window.
 *
 * 2s, matching host.vitals: below every caller's poll interval, so nobody
 * receives an inventory older than the cadence they asked for. The in-flight
 * dedup matters more than the TTL here — the point is that six collectors
 * mounting at once share one round-trip.
 *
 * Invalidated by performContainerAction(), like containerRuntimes (uptime
 * restarting from zero is the thing someone is watching for in that moment).
 */
const LIST_TTL_MS = 2_000;

const containersMemo = new Memo<ContainerSummary[]>({
  key: "docker.containers",
  ttlMs: LIST_TTL_MS,
  load: collectContainers,
});

export function listContainers(force = false): Promise<ContainerSummary[]> {
  return containersMemo.get({ force });
}

/**
 * The per-container facts that only /containers/{id}/json carries. The list
 * endpoint's `Status` ("Up 2 hours", "Exited (137) 3 days ago") is Docker's own
 * prose rendering of exactly these fields — coarse, localised to whole units,
 * and impossible to tick a live counter from. Inspect gives the timestamps.
 */
export interface ContainerRuntime {
  /** ms epoch of the current run, or null if this container has never started. */
  startedAt: number | null;
  /** ms epoch the last run ended, or null while running / if it never ran. */
  finishedAt: number | null;
  /** Exit status of the last completed run; null while running or never run. */
  exitCode: number | null;
  restartCount: number;
}

export type RuntimeContainer = ContainerSummary & ContainerRuntime;

const RUNTIME_TTL_MS = 3_000;
/** Safety TTL for a cached inspect result; see inspectCache. */
const INSPECT_TTL_MS = 60_000;
/** How long a failed inspect is remembered before the id is tried again. */
const INSPECT_FAIL_TTL_MS = 10_000;

/** Docker writes this sentinel rather than a null when a timestamp is unset. */
const ZERO_TIME = "0001-01-01T00:00:00Z";

function parseDockerTime(value: string | undefined): number | null {
  if (!value || value === ZERO_TIME) return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

/**
 * Inspect every container in one fan-out, cached briefly.
 *
 * The cache is deliberately short: it exists to collapse the burst that happens
 * when the overview page and the containers page are both mounted and their
 * 5s polls interleave, not to serve stale timestamps. It is also invalidated by
 * *membership*, not just age — a container created since the last pass would
 * otherwise show no uptime until the TTL expired, which is precisely the moment
 * someone is watching it.
 *
 * Inspect is cheap (in-memory daemon state, no container involvement), unlike
 * `stats`, which blocks ~1s per call to fill precpu. Fanning it out across ~26
 * containers costs a few milliseconds.
 */
async function inspectRuntime(id: string): Promise<ContainerRuntime> {
  const info = await docker.getContainer(id).inspect({ abortSignal: AbortSignal.timeout(DOCKER_CALL_MS) });
  return {
    startedAt: parseDockerTime(info.State?.StartedAt),
    finishedAt: info.State?.Running ? null : parseDockerTime(info.State?.FinishedAt),
    exitCode: info.State?.Running ? null : (info.State?.ExitCode ?? null),
    restartCount: info.RestartCount ?? 0,
  };
}

/**
 * Only new, state-changed or 60 s-old containers are inspected (inspect-cache.ts).
 * Accepted: restartCount can be up to 60 s old for a container that restarts
 * without leaving "running" between two polls.
 * A container removed between the list and the inspect simply drops out; its
 * caller renders the same "unknown" branch as a never-started one.
 */
const inspectCache = (globalForDocker.__inspectCache ??= createInspectCache<ContainerRuntime>(INSPECT_TTL_MS, INSPECT_FAIL_TTL_MS));

function collectRuntimes(keys: InspectKey[]): Promise<Record<string, ContainerRuntime>> {
  return inspectCache.resolve(keys, inspectRuntime);
}

/**
 * The ids the next runtime load/validity check applies to.
 *
 * containerRuntimes() is parameterised by id list but Memo's `load` takes no
 * arguments, so the requested set is handed over here immediately before
 * `.get()`. Module scope is safe because every caller passes the SAME set —
 * "every container in the current inventory" — via listContainersWithRuntime,
 * the only entry point. If a second caller with a genuinely different id set
 * is ever added, give it its own Memo rather than widening this.
 */
const requestedRuntimeKeys = (globalForDocker.__requestedRuntimeKeys ??= { keys: [] });

const runtimesMemo = new Memo<Record<string, ContainerRuntime>>({
  key: "docker.runtimes",
  ttlMs: RUNTIME_TTL_MS,
  load: () => collectRuntimes(requestedRuntimeKeys.keys),
  // Membership, not just age — see collectRuntimes' doc comment. A container
  // created since the last pass would otherwise show no uptime until the TTL
  // expired, which is exactly when someone is watching it.
  // A recently failed inspect counts as answered, or the id would be re-inspected every poll.
  isValid: (cached) => requestedRuntimeKeys.keys.every((k) => k.id in cached || inspectCache.isFailed(k.id)),
});

function containerRuntimes(keys: InspectKey[]): Promise<Record<string, ContainerRuntime>> {
  requestedRuntimeKeys.keys = keys;
  return runtimesMemo.get();
}

const UNKNOWN_RUNTIME: ContainerRuntime = {
  startedAt: null,
  finishedAt: null,
  exitCode: null,
  restartCount: 0,
};

/**
 * listContainers() plus start/exit timestamps. Kept separate from
 * listContainers() on purpose: gpu, processes, network, widgets and the log
 * stream all call that one for names and labels, and none of them should pay
 * for a 26-way inspect fan-out they have no use for.
 */
export async function listContainersWithRuntime(): Promise<RuntimeContainer[]> {
  const containers = await listContainers();
  const runtimes = await containerRuntimes(containers.map((c) => ({ id: c.id, state: c.state, created: c.created, status: c.status }))).catch(
    () => ({}) as Record<string, ContainerRuntime>,
  );
  return containers.map((c) => ({ ...c, ...(runtimes[c.id] ?? UNKNOWN_RUNTIME) }));
}

/**
 * rxBytes, txBytes, blkReadBytes and blkWriteBytes are cumulative counters
 * since container start, not rates — a caller holding two consecutive
 * samples must derive a rate as delta/elapsed itself.
 */
export interface ContainerStatsSnapshot {
  cpuPercent: number;
  memUsage: number;
  memLimit: number;
  memPercent: number;
  rxBytes: number;
  txBytes: number;
  blkReadBytes: number;
  blkWriteBytes: number;
  pids: number;
  ts: number;
}

/** One-shot stats sample. Docker waits ~1s internally to fill precpu. */
export async function containerStats(id: string): Promise<ContainerStatsSnapshot> {
  const container = docker.getContainer(id);
  const s = (await container.stats({ stream: false, abortSignal: AbortSignal.timeout(STATS_CALL_MS) } as never)) as unknown as {
    cpu_stats: {
      cpu_usage: { total_usage: number };
      system_cpu_usage?: number;
      online_cpus?: number;
    };
    precpu_stats: {
      cpu_usage: { total_usage: number };
      system_cpu_usage?: number;
    };
    memory_stats: {
      usage?: number;
      limit?: number;
      stats?: { inactive_file?: number; cache?: number };
    };
    networks?: Record<string, { rx_bytes: number; tx_bytes: number }>;
    pids_stats?: { current?: number };
    blkio_stats?: {
      io_service_bytes_recursive?:
        | { major: number; minor: number; op: string; value: number }[]
        | null;
    };
  };

  const cpuDelta =
    s.cpu_stats.cpu_usage.total_usage - (s.precpu_stats?.cpu_usage?.total_usage ?? 0);
  const sysDelta =
    (s.cpu_stats.system_cpu_usage ?? 0) - (s.precpu_stats?.system_cpu_usage ?? 0);
  const cpuPercent = containerCpuShare(cpuDelta, sysDelta); // share of the whole box, 0-100

  const rawUsage = s.memory_stats?.usage ?? 0;
  const cache =
    s.memory_stats?.stats?.inactive_file ?? s.memory_stats?.stats?.cache ?? 0;
  const memUsage = Math.max(0, rawUsage - cache);
  const memLimit = s.memory_stats?.limit ?? 0;

  let rx = 0;
  let tx = 0;
  for (const net of Object.values(s.networks || {})) {
    rx += net.rx_bytes;
    tx += net.tx_bytes;
  }

  let blkRead = 0;
  let blkWrite = 0;
  // Docker capitalises op inconsistently ("Read"/"read") across API versions.
  for (const entry of s.blkio_stats?.io_service_bytes_recursive || []) {
    const op = entry.op.toLowerCase();
    if (op === "read") blkRead += entry.value;
    else if (op === "write") blkWrite += entry.value;
  }

  return {
    cpuPercent,
    memUsage,
    memLimit,
    memPercent: memLimit > 0 ? (memUsage / memLimit) * 100 : 0,
    rxBytes: rx,
    txBytes: tx,
    blkReadBytes: blkRead,
    blkWriteBytes: blkWrite,
    pids: s.pids_stats?.current ?? 0,
    ts: Date.now(),
  };
}

const STATS_TTL_MS = 5_000;

/** Bound for each one-shot call a telemetry tick awaits: above Docker's ~1s stats wait, below the 5s memo TTL, so a stuck call cannot wedge the 1Hz loop. */
export const TELEMETRY_CALL_MS = 3_000;
// Docker samples precpu for ~1 s, plus queueing on a busy host, so per-container stats get a longer bound.
const STATS_CALL_MS = 4_500;

/** Per-container row returned by allContainerStats/cached — mirrors ContainerStatsSnapshot minus the id. */
export interface ContainerStatsRow {
  cpuPct: number;
  memBytes: number;
  memLimit: number;
  rxBytes: number;
  txBytes: number;
  blkReadBytes: number;
  blkWriteBytes: number;
  pids: number;
  ts: number;
}

/**
 * Fan out one-shot stats to every running container; skip any that fail (mid-restart, etc).
 * Pass force=true to bypass the cache read (still writes the cache afterwards) — needed by
 * 1Hz streaming consumers that would otherwise see the same sample ~4 ticks out of 5.
 */
async function collectAllContainerStats(): Promise<Record<string, ContainerStatsRow>> {
  // The shared 2 s list memo, not a raw call: same running set, one fewer GET /containers/json per tick.
  const all = await withTimeout(listContainers(), TELEMETRY_CALL_MS, () => null);
  if (!all) throw new Error("listContainers timed out");
  const running = all.filter((c) => hasLiveStats(c.state));
  const settled = await mapWithin(
    running,
    async (c) => {
      const s = await containerStats(c.id);
      const row: ContainerStatsRow = {
        cpuPct: s.cpuPercent,
        memBytes: s.memUsage,
        memLimit: s.memLimit,
        rxBytes: s.rxBytes,
        txBytes: s.txBytes,
        blkReadBytes: s.blkReadBytes,
        blkWriteBytes: s.blkWriteBytes,
        pids: s.pids,
        ts: s.ts,
      };
      return row;
    },
    STATS_CALL_MS,
  );
  return Object.fromEntries(settled.map(([c, row]) => [c.id, row]));
}

const statsMemo = new Memo<Record<string, ContainerStatsRow>>({
  key: "docker.stats",
  ttlMs: STATS_TTL_MS,
  load: collectAllContainerStats,
});

/**
 * Fan out one-shot stats to every running container; skip any that fail
 * (mid-restart, etc). Pass force=true to bypass the cache read — needed by 1Hz
 * streaming consumers that would otherwise see the same sample ~4 ticks out
 * of 5.
 *
 * `force` no longer means "always start a new fan-out": it skips the cached
 * value but still joins a load already in flight, because a collection that
 * started microseconds ago is as fresh as one started now, and 26 more
 * concurrent socket round-trips is the opposite of what any caller wants.
 */
export function allContainerStats(force = false): Promise<Record<string, ContainerStatsRow>> {
  return statsMemo.get({ force });
}

export interface DfSnapshot {
  containers: { id: string; name: string; sizeRw: number | null; sizeRootFs: number | null }[];
  volumes: { name: string; sizeBytes: number | null; refCount: number }[];
  layersSize: number | null;
  buildCacheBytes: number | null;
}

const DF_TTL_MS = 60_000;

const DF_WAIT_MS = 2500;

/** GET /system/df — 20-70 s on a big host. Single flight, stale-while-revalidate, 60 s TTL. */
export function systemDf(): Promise<DfSnapshot> {
  return dfSwr.get();
}

async function fetchDf(): Promise<DfSnapshot> {
  const raw = (await dockerRead().df({ abortSignal: AbortSignal.timeout(DOCKER_DF_MS) })) as {
    LayersSize?: number;
    BuildCacheUsage?: number;
    BuildCache?: { Size?: number }[];
    Containers?: { Id: string; Names?: string[]; SizeRw?: number; SizeRootFs?: number }[];
    Volumes?: { Name: string; UsageData?: { Size: number; RefCount: number } | null }[];
  };
  const containers = (raw.Containers || []).map((c) => ({
    id: c.Id,
    name: (c.Names?.[0] || c.Id.slice(0, 12)).replace(/^\//, ""),
    sizeRw: c.SizeRw ?? null,
    sizeRootFs: c.SizeRootFs ?? null,
  }));
  const volumes = (raw.Volumes || []).map((v) => ({
    name: v.Name,
    sizeBytes: v.UsageData && v.UsageData.Size >= 0 ? v.UsageData.Size : null,
    refCount: v.UsageData?.RefCount ?? 0,
  }));
  const layersSize = typeof raw.LayersSize === "number" ? raw.LayersSize : null;
  let buildCacheBytes: number | null;
  if (typeof raw.BuildCacheUsage === "number") {
    buildCacheBytes = raw.BuildCacheUsage;
  } else if (Array.isArray(raw.BuildCache)) {
    buildCacheBytes = raw.BuildCache.reduce(
      (a, b) => a + (b.Size != null && b.Size >= 0 ? b.Size : 0),
      0,
    );
  } else {
    buildCacheBytes = null;
  }
  return { containers, volumes, layersSize, buildCacheBytes };
}

const dfSwr = (globalForDocker.__dfSwr ??= createSwr(fetchDf, DF_TTL_MS));

// Start one df at boot so the first Resources load usually finds a cache.
if (process.env.NEXT_PHASE !== "phase-production-build") dfSwr.get().catch(() => {});

export interface DanglingImage {
  id: string;
  tags: string[];
  size: number;
  created: number; // epoch seconds, per Docker's own Image.Created
}

export interface OrphanVolume {
  name: string;
  size: number | null; // null when the proxy hasn't reported UsageData for it
  created: string | null; // ISO string; Docker omits it on some daemon versions
}

export interface DiskReclaimSnapshot {
  images: {
    /** Untagged images no container uses — exactly what `docker image prune`
     *  (and this app's "Prune dangling images" action) removes. */
    dangling: DanglingImage[];
    danglingBytes: number;
    /**
     * Broader than danglingBytes: every image (tagged or not) with zero
     * running-or-stopped containers referencing it. Informational only — the
     * prune action never touches a tagged image, since removing something with
     * a name a person chose is a more deliberate act than this dashboard
     * offers. Always >= danglingBytes.
     */
    unusedBytes: number;
  };
  volumes: {
    /** Anonymous volumes (label com.docker.volume.anonymous) that no running
     *  or stopped container references. Named unused volumes are never listed:
     *  they may hold a stopped stack's data. This is exactly the set
     *  pruneReclaimable("volumes") removes, by name. */
    orphans: OrphanVolume[];
    orphanBytes: number;
  };
  /** Read-only: the socket-proxy's BUILD scope is deliberately 0 (see the
   *  disk-reclaimer design note), so this figure can be shown but never acted
   *  on from this dashboard. Null if the proxy didn't report it at all. */
  buildCacheBytes: number | null;
  totals: {
    /** danglingBytes + orphanBytes — the space the two prune actions on this
     *  page can actually recover. Deliberately excludes buildCacheBytes and
     *  the broader unusedBytes figure, neither of which a click here can free. */
    reclaimableBytes: number;
  };
}

/**
 * Feeds the /images and /volumes "Reclaimable" panels. Reuses listImages,
 * listContainers and systemDf() — all already cached/cheap elsewhere in this
 * module — rather than re-parsing /system/df's own Images array, so this
 * shares the same 60s df cache the Resources page already pays for.
 */
export async function getDiskReclaimSnapshot(): Promise<DiskReclaimSnapshot> {
  const [images, containers, volumeList, df] = await Promise.all([
    docker.listImages({ all: false, abortSignal: AbortSignal.timeout(DOCKER_CALL_MS) }),
    docker.listContainers({ all: true, abortSignal: AbortSignal.timeout(DOCKER_CALL_MS) }),
    docker.listVolumes({ abortSignal: AbortSignal.timeout(DOCKER_CALL_MS) }),
    systemDf(),
  ]);

  const { dangling, danglingBytes, unusedBytes } = classifyImages(images, new Set(containers.map((c) => c.ImageID)));
  dangling.sort((a, b) => b.size - a.size);

  const usedNames = usedVolumeNames(containers);
  const sizeByVolumeName = new Map(df.volumes.map((v) => [v.name, v.sizeBytes] as const));
  const orphans: OrphanVolume[] = [];
  let orphanBytes = 0;
  for (const v of volumeList.Volumes || []) {
    if (!isOrphanVolume(v, usedNames)) continue;
    const size = sizeByVolumeName.get(v.Name) ?? null;
    if (size) orphanBytes += size;
    // CreatedAt isn't in dockerode's VolumeInspectInfo type but the daemon does
    // send it — same cast the volumes page already relies on.
    orphans.push({ name: v.Name, size, created: (v as { CreatedAt?: string }).CreatedAt ?? null });
  }
  orphans.sort((a, b) => (b.size ?? 0) - (a.size ?? 0));

  return {
    images: { dangling, danglingBytes, unusedBytes },
    volumes: { orphans, orphanBytes },
    buildCacheBytes: df.buildCacheBytes,
    totals: { reclaimableBytes: danglingBytes + orphanBytes },
  };
}

export const PRUNE_TARGETS = ["images", "volumes"] as const;
export type PruneTarget = (typeof PRUNE_TARGETS)[number];

export interface PruneResult {
  reclaimedBytes: number;
  deleted: string[];
  /** Volumes not removed because they stopped being orphans or Docker refused as in use. */
  skipped?: string[];
}

/**
 * Prunes the scope the Reclaimable panel showed — dangling (untagged) images,
 * or the volumes the caller names that are STILL orphans (zero container
 * references) now — never Docker's broader defaults. A name that was never sent
 * is never removed; a sent name that stopped being an orphan is skipped. Container pruning and build-cache pruning are both out of scope
 * for this app (BUILD=0 on the socket-proxy makes the latter impossible
 * without a new, deliberate scope grant — see DiskReclaimSnapshot's own doc
 * above). The df cache is dropped afterwards so the next read reflects
 * reality instead of a stale minute-old snapshot.
 */
export async function pruneReclaimable(target: PruneTarget, shown: readonly string[] = []): Promise<PruneResult> {
  if (target === "images") {
    const result = await docker.pruneImages({ filters: { dangling: ["true"] }, abortSignal: AbortSignal.timeout(DOCKER_ACTION_MS) });
    dfSwr.clear();
    const deleted = (result.ImagesDeleted ?? [])
      .map((d) => d.Deleted || d.Untagged)
      .filter((v): v is string => !!v);
    return { reclaimedBytes: result.SpaceReclaimed ?? 0, deleted };
  }
  // Not docker.pruneVolumes(): its scope depends on the daemon version (23+
  // removes anonymous only), so remove the listed orphans by name instead.
  // Not getDiskReclaimSnapshot(): it awaits a 20-70 s df that can fail, and Clear needs no sizes.
  const [volumeList, containers] = await Promise.all([docker.listVolumes({ abortSignal: AbortSignal.timeout(DOCKER_CALL_MS) }), docker.listContainers({ all: true, abortSignal: AbortSignal.timeout(DOCKER_CALL_MS) })]).catch((e) => {
    throw Object.assign(e as object, { phase: "list" }); // tells the route nothing was removed yet
  });
  const { remove: names, skipped } = volumesToPrune(shown, orphanVolumeNames(volumeList.Volumes, containers));
  const res = await removeVolumes(names, (name) => docker.getVolume(name).remove({ abortSignal: AbortSignal.timeout(DOCKER_ACTION_MS) }));
  const { removed } = res;
  dfSwr.clear();
  if (res.failed.length > 0) throw pruneFailure(res, names.length);
  // shortcut: sizes come from df, which Clear no longer waits on, so reclaimedBytes is 0 (no UI reads it); upgrade if one needs it.
  return { reclaimedBytes: 0, deleted: removed, skipped: [...skipped, ...res.skipped] };
}

export interface ImageRemoveResult {
  /** Untagged/Deleted entries Docker itself reports, normalised to one string
   *  each — the same shape pruneReclaimable() already returns for prune. */
  deleted: string[];
}

/**
 * Removes one image by ID (tag by tag when it has several, see removeImageTags), no force flag — mirrors the deliberate restraint of
 * pruneReclaimable(): this dashboard never forces past a container still using
 * an image, it only offers the deletion once nothing depends on it. The route
 * calling this already re-checks in-use itself (defence in depth against a
 * stale poll), so a 409 reaching here is Docker's own last word on it.
 * The df cache is dropped afterwards, same as pruneReclaimable, so the next
 * Reclaimable read reflects the removal rather than a stale minute-old figure.
 */
export async function removeImage(id: string): Promise<ImageRemoveResult> {
  const img = docker.getImage(id);
  // dockerode's Image.inspect takes no abortSignal, so the bound is a race against a timer.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error("image inspect timed out")), DOCKER_CALL_MS); });
  const info = await Promise.race([img.inspect(), timeout]).finally(() => clearTimeout(timer));
  const tags: string[] = (info.RepoTags ?? []).filter((t: string) => t !== "<none>:<none>");
  // More than one tag: Docker 409s a removal by id, so go tag by tag (still never forced).
  let result: RemoveEntry[] | undefined;
  try {
    result =
      tags.length > 1
        ? await removeImageTags(tags, (ref) => docker.getImage(ref).remove(removeTagOptions))
        : ((await img.remove({})) as RemoveEntry[] | undefined);
  } finally {
    dfSwr.clear(); // a part-way failure still untagged something
  }
  const deleted = (result ?? [])
    .map((d) => d.Deleted || d.Untagged)
    .filter((v): v is string => !!v);
  return { deleted };
}

const DOCKER_ROOT_TTL_MS = 60 * 60 * 1000; // never changes without a daemon restart

/** A failed lookup (timeout, socket error) is retried after this, so one bad call doesn't hide the answer for an hour. */
const DOCKER_ROOT_FAIL_TTL_MS = 60 * 1000;

/** GET /info, just for DockerRootDir — cached for an hour since it's effectively static, 60 s when the lookup failed. */
export async function getDockerRootDir(now = Date.now()): Promise<string | null> {
  const c = globalForDocker.__dockerRootCache;
  if (c && now - c.ts < c.ttl) return c.data;
  let ttl = DOCKER_ROOT_TTL_MS;
  const data = await dockerRead()
    .info({ abortSignal: AbortSignal.timeout(DOCKER_CALL_MS) })
    .then((info: { DockerRootDir?: string }) => info.DockerRootDir ?? null)
    .catch(() => ((ttl = DOCKER_ROOT_FAIL_TTL_MS), null));
  globalForDocker.__dockerRootCache = { data, ts: now, ttl };
  return data;
}

export interface ResourceContainer {
  id: string;
  name: string;
  state: string;
  image: string;
  cpuPct: number;
  memBytes: number;
  memLimit: number;
  rxBytes: number;
  txBytes: number;
  blkReadBytes: number;
  blkWriteBytes: number;
  pids: number;
  sizeRw: number | null;
  sizeRootFs: number | null;
}

export interface ResourceSnapshot {
  updatedAt: number;
  containers: ResourceContainer[];
  volumes: { name: string; sizeBytes: number | null; refCount: number }[] | null;
  hostDisks: { mount: string; total: number; used: number; percent: number; mounts?: string[] }[] | null;
  dockerRootDir: string | null;
  totals: {
    cpuPct: number;
    memBytes: number;
    memTotal: number;
    containerDisk: number;
    volumeDisk: number;
    layersSize: number;
    buildCacheBytes: number;
    rxBytes: number;
    txBytes: number;
    blkReadBytes: number;
    blkWriteBytes: number;
  };
}

/**
 * Joined view for the Resources page: running-container stats + df (disk usage) +
 * the full container list, so stopped containers still show up with real disk sizes.
 * df is allowed to fail independently (proxy may not have SYSTEM=1 yet) — the rest
 * of the snapshot still renders, just without disk numbers.
 */
export async function getResourceSnapshot(force = false): Promise<ResourceSnapshot> {
  const [list, stats, df, host, dockerRootDir] = await Promise.all([
    listContainers(),
    allContainerStats(force),
    // Never let the slow df hold the page: after DF_WAIT_MS use the cache (or null); df keeps running.
    withTimeout(systemDf(), DF_WAIT_MS, () => dfSwr.peek() ?? null).catch(() => null),
    getHostVitals().catch(() => null),
    getDockerRootDir(),
  ]);

  const dfById = new Map((df?.containers ?? []).map((c) => [c.id, c]));
  const dfByName = new Map((df?.containers ?? []).map((c) => [c.name, c]));

  const containers: ResourceContainer[] = list.map((c) => {
    const stat = stats[c.id];
    const dfEntry = dfById.get(c.id) ?? dfByName.get(c.name);
    return {
      id: c.id,
      name: c.name,
      state: c.state,
      image: c.image,
      cpuPct: stat?.cpuPct ?? 0,
      memBytes: stat?.memBytes ?? 0,
      memLimit: stat?.memLimit ?? 0,
      rxBytes: stat?.rxBytes ?? 0,
      txBytes: stat?.txBytes ?? 0,
      blkReadBytes: stat?.blkReadBytes ?? 0,
      blkWriteBytes: stat?.blkWriteBytes ?? 0,
      pids: stat?.pids ?? 0,
      sizeRw: dfEntry?.sizeRw ?? null,
      sizeRootFs: dfEntry?.sizeRootFs ?? null,
    };
  });

  return {
    updatedAt: Date.now(),
    containers,
    volumes: df?.volumes ?? null,
    hostDisks: host?.disk ?? null,
    dockerRootDir,
    totals: {
      cpuPct: containers.reduce((a, c) => a + c.cpuPct, 0),
      memBytes: containers.reduce((a, c) => a + c.memBytes, 0),
      memTotal: host?.memory.total ?? 0,
      containerDisk: containers.reduce((a, c) => a + (c.sizeRootFs ?? 0), 0),
      volumeDisk: (df?.volumes ?? []).reduce((a, v) => a + (v.sizeBytes ?? 0), 0),
      layersSize: df?.layersSize ?? 0,
      buildCacheBytes: df?.buildCacheBytes ?? 0,
      rxBytes: containers.reduce((a, c) => a + c.rxBytes, 0),
      txBytes: containers.reduce((a, c) => a + c.txBytes, 0),
      blkReadBytes: containers.reduce((a, c) => a + c.blkReadBytes, 0),
      blkWriteBytes: containers.reduce((a, c) => a + c.blkWriteBytes, 0),
    },
  };
}

/** Docker multiplexes stdout/stderr into 8-byte-framed chunks unless the container has a TTY. */
function demuxLogs(buf: Buffer): string {
  let out = "";
  let i = 0;
  while (i + 8 <= buf.length) {
    const type = buf[i];
    if (type > 2 || buf[i + 1] !== 0 || buf[i + 2] !== 0 || buf[i + 3] !== 0) {
      // Not a framed stream (TTY container) — return raw.
      return buf.toString("utf8");
    }
    const len = buf.readUInt32BE(i + 4);
    out += buf.subarray(i + 8, i + 8 + len).toString("utf8");
    i += 8 + len;
  }
  return out || buf.toString("utf8");
}

export async function containerLogs(id: string, tail = 200): Promise<string> {
  const container = docker.getContainer(id);
  const buf = (await container.logs({
    stdout: true,
    stderr: true,
    tail,
    timestamps: true,
    follow: false,
    abortSignal: AbortSignal.timeout(DOCKER_LOGS_MS),
  })) as unknown as Buffer;
  // Strip ANSI escape codes for clean display.
  // eslint-disable-next-line no-control-regex
  return demuxLogs(buf).replace(/\x1b\[[0-9;]*m/g, "");
}

export const CONTAINER_ACTIONS = ["start", "stop", "restart", "pause", "unpause"] as const;
export type ContainerAction = (typeof CONTAINER_ACTIONS)[number];

/**
 * pause/unpause need no extra socket-proxy scope: the proxy's generic
 * `^/containers` allow rule sits after the granular ALLOW_START/ALLOW_STOP ones,
 * so CONTAINERS=1 + POST=1 — which start/stop/restart/create already require —
 * covers every write under that prefix. Verified against the running proxy's
 * haproxy.cfg.template, 2026-08-01.
 */
export async function containerAction(id: string, action: ContainerAction): Promise<void> {
  const container = docker.getContainer(id);
  switch (action) {
    case "start":
      return void (await container.start({ abortSignal: AbortSignal.timeout(DOCKER_ACTION_MS) }));
    case "stop":
      return void (await container.stop({ t: 15, abortSignal: AbortSignal.timeout(DOCKER_ACTION_MS) }));
    case "restart":
      return void (await container.restart({ t: 15, abortSignal: AbortSignal.timeout(DOCKER_ACTION_MS) }));
    case "pause":
      return void (await container.pause({ abortSignal: AbortSignal.timeout(DOCKER_ACTION_MS) }));
    case "unpause":
      return void (await container.unpause({ abortSignal: AbortSignal.timeout(DOCKER_ACTION_MS) }));
  }
}

/**
 * Every lifecycle verb changes exactly what containerRuntimes() caches, and the
 * poll that follows one is the poll someone is actually watching — so the
 * snapshot is dropped here rather than left to age out over RUNTIME_TTL_MS.
 * Wrapped so a caller can't perform an action and forget.
 */
export async function performContainerAction(id: string, action: ContainerAction): Promise<void> {
  try {
    await containerAction(id, action);
  } finally {
    runtimesMemo.invalidate();
    containersMemo.invalidate();
    inspectCache.clear(); // a restart keeps state "running" but resets startedAt
  }
}

/** Deletes a stopped container. The caller has already run removeDecision; the three caches that mention it are dropped even on failure. */
export async function removeContainer(id: string): Promise<void> {
  try {
    await docker.getContainer(id).remove({ ...REMOVE_OPTIONS, abortSignal: AbortSignal.timeout(DOCKER_ACTION_MS) });
  } finally {
    containersMemo.invalidate();
    runtimesMemo.invalidate();
    inspectCache.clear();
    dfSwr.clear();
  }
}

export interface CreateContainerSpec {
  name?: string;
  image: string;
  ports: { host: number; container: number; protocol?: "tcp" | "udp" }[];
  env: { key: string; value: string }[];
  volumes: { host: string; container: string; readonly?: boolean }[];
  network?: string;
  restartPolicy?: "no" | "always" | "unless-stopped" | "on-failure";
}

export async function createAndStartContainer(spec: CreateContainerSpec): Promise<string> {
  // Defence in depth: the route checks too, but this is the one place that mounts.
  const refusal = validateCreateSpec(spec);
  if (refusal) throw new Error(refusal);

  // Pull the image first (no-op if present). Requires IMAGES=1 + POST=1 on the proxy.
  await new Promise<void>((resolve, reject) => {
    // Deadline for the request headers only: cleared when the stream arrives, so a long healthy pull is never aborted
    // (docker-modem also ties the signal to the response stream, hence not AbortSignal.timeout).
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), DOCKER_CALL_MS);
    docker.pull(spec.image, { abortSignal: ac.signal }, ((err: Error | null, stream: NodeJS.ReadableStream & { destroy(): void }) => {
      clearTimeout(t);
      if (err) return reject(err);
      // A stalled registry sends no events; destroy the stream and reject rather than hang the request.
      const stop = guardPullIdle(stream, PULL_IDLE_MS, reject);
      docker.modem.followProgress(stream, (doneErr: Error | null) => {
        stop();
        doneErr ? reject(doneErr) : resolve();
      });
    }) as never);
  });

  const { exposedPorts, portBindings } = buildPortBindings(spec.ports);

  const container = await docker.createContainer({
    abortSignal: AbortSignal.timeout(DOCKER_CALL_MS),
    name: spec.name || undefined,
    Image: spec.image,
    Env: spec.env.filter((e) => e.key).map((e) => `${e.key}=${e.value}`),
    ExposedPorts: exposedPorts,
    HostConfig: {
      PortBindings: portBindings,
      Mounts: buildMounts(spec.volumes) as never, // @types/dockerode lacks BindOptions.ReadOnlyForceRecursive
      RestartPolicy: { Name: spec.restartPolicy || "unless-stopped" },
      NetworkMode: createNetwork(spec),
    },
  });
  await startOrRemove(container, DOCKER_CALL_MS);
  return container.id;
}

// Full create policy: the pure rules, then the checks that need the host rootfs and Docker.
export async function refuseCreate(spec: CreateContainerSpec): Promise<string | null> {
  return (
    validateCreateSpec(spec) ??
    (await checkCreateSpecHost(spec, {
      rootfs: HOST_ROOTFS,
      inspectVolume: (n) => docker.getVolume(n).inspect({ abortSignal: AbortSignal.timeout(DOCKER_CALL_MS) }),
    }))
  );
}
