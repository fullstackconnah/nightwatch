import { docker, DOCKER_LOGS_MS, listContainers } from "@/lib/docker";
import { oneShotLogOptions } from "@/lib/log-read-options";
import { createLogDemuxer, type LogDemuxer, type OnLine } from "@/lib/log-demux";
import { streamFailDetail, UNKNOWN_CONTAINER } from "@/lib/log-reconnect";
import { LOG_TAIL_MAX, type LogLine, type LogTrackState } from "@/lib/types/log";

/**
 * Server-only streaming log pipeline: frame demuxing, one-shot scrollback reads,
 * and a ref-counted `docker logs --follow` registry shared across every SSE
 * subscriber for a given container.
 *
 * Volume on this host is tiny (~17 lines/minute across all 26 containers), so
 * nothing here batches, backpressures, or rate-limits — it just has to be
 * correct about frame boundaries, which arrive at arbitrary chunk splits.
 */

async function resolveContainerId(name: string): Promise<string> {
  const containers = await listContainers();
  const match = containers.find((c) => c.name === name);
  if (!match) throw new Error(UNKNOWN_CONTAINER);
  return match.id;
}

/**
 * One-shot scrollback read. dockerode returns a single Buffer for a non-follow
 * call; that Buffer is run through a fresh demuxer and the resulting lines are
 * sorted by ts since stdout/stderr frames are interleaved but not guaranteed
 * ordered relative to each other.
 */
export async function readContainerLogTail(
  name: string,
  tail: number,
  /** Resume mode: only lines newer than this epoch ms (docker `since` is whole seconds, so filtered again below). */
  sinceMs?: number,
  /** Client gone: skip the read, or cut a running one short. */
  signal?: AbortSignal,
): Promise<{ lines: LogLine[]; short: boolean }> {
  const id = await resolveContainerId(name);
  signal?.throwIfAborted();
  const container = docker.getContainer(id);
  // Shares the log-read deadline with containerLogs: a 2000-line read must not get less time than a 200-line one.
  const opts = oneShotLogOptions(tail, sinceMs, LOG_TAIL_MAX, DOCKER_LOGS_MS);
  if (signal) opts.abortSignal = AbortSignal.any([opts.abortSignal, signal]);
  const buf = (await container.logs(opts)) as unknown as Buffer;

  const lines: LogLine[] = [];
  const demuxer = createLogDemuxer(name, (line) => lines.push(line), sinceMs === undefined ? "s" : "r");
  demuxer.push(buf);
  demuxer.flush();
  lines.sort((a, b) => a.ts - b.ts);
  if (sinceMs !== undefined) {
    // shortcut: a different line sharing the exact last ms is dropped; negligible at this volume.
    return { lines: lines.filter((l) => l.ts > sinceMs), short: false };
  }

  return { lines, short: lines.length < tail };
}

/** Minimal shape used off a dockerode follow-stream — Node's ReadableStream type omits destroy(). */
interface DockerLogStream {
  on(event: "data", listener: (chunk: Buffer) => void): this;
  on(event: "end" | "close", listener: () => void): this;
  on(event: "error", listener: (err: Error) => void): this;
  destroy?: (error?: Error) => void;
}

interface Feed {
  subscribers: Set<{ onLine: OnLine; onState: (state: LogTrackState) => void }>;
  stream: DockerLogStream | null;
  live: boolean;
  destroyed: boolean;
}

// Cached on globalThis exactly like docker.ts's globalForDocker / telemetry.ts's
// globalForTelemetry, so Next dev HMR reloads of this module reuse running feeds
// instead of leaking a second `docker logs --follow` per container.
const globalForLogs = globalThis as unknown as {
  __logFeeds?: Map<string, Feed>;
};

function feeds(): Map<string, Feed> {
  if (!globalForLogs.__logFeeds) globalForLogs.__logFeeds = new Map();
  return globalForLogs.__logFeeds;
}

function ended(name: string, feed: Feed, registry: Map<string, Feed>, demuxer: LogDemuxer) {
  if (feed.destroyed) return;
  demuxer.flush();
  feed.destroyed = true;
  for (const sub of feed.subscribers) {
    sub.onState({
      container: name,
      status: "ended",
      detail: "stream closed — the container is no longer running",
    });
  }
  if (registry.get(name) === feed) registry.delete(name);
}

/**
 * Ref-counted shared feed: the first subscriber for a container name creates the
 * `docker logs --follow` stream; every later subscriber for the same name rides
 * the same demuxed line fan-out. The last unsubscribe tears the docker stream down.
 *
 * `tail: 0` is deliberate — scrollback comes from `readContainerLogTail`, and
 * requesting it again here would duplicate lines already delivered as a seed.
 */
export function subscribeContainerLogs(
  name: string,
  onLine: OnLine,
  onState: (state: LogTrackState) => void,
): () => void {
  const registry = feeds();
  const subscriber = { onLine, onState };

  const unsubscribe = (): void => {
    const feed = registry.get(name);
    if (!feed || !feed.subscribers.has(subscriber)) return; // already torn down / no-op
    feed.subscribers.delete(subscriber);
    if (feed.subscribers.size === 0) {
      feed.destroyed = true;
      feed.stream?.destroy?.();
      if (registry.get(name) === feed) registry.delete(name);
    }
  };
  // Idempotent: a second call finds the subscriber already removed and no-ops.
  let unsubscribed = false;
  const idempotentUnsubscribe = () => {
    if (unsubscribed) return;
    unsubscribed = true;
    unsubscribe();
  };

  const existing = registry.get(name);
  if (existing) {
    existing.subscribers.add(subscriber);
    if (existing.live) {
      onState({ container: name, status: "live", detail: null });
    }
    // else: still attaching — the attach below will broadcast live/error to every
    // subscriber present at that time, including this one.
    return idempotentUnsubscribe;
  }

  const feed: Feed = { subscribers: new Set([subscriber]), stream: null, live: false, destroyed: false };
  registry.set(name, feed);

  // Wrapped in try/catch so a failed attach (unknown container, daemon hiccup) is
  // reported through onState and never thrown back at the caller.
  void (async () => {
    try {
      const id = await resolveContainerId(name);
      if (feed.destroyed) return; // every subscriber left before we finished attaching

      const dockerStream = (await docker.getContainer(id).logs({
        follow: true,
        stdout: true,
        stderr: true,
        timestamps: true,
        tail: 0,
      })) as unknown as DockerLogStream;

      if (feed.destroyed) {
        dockerStream.destroy?.();
        return;
      }
      feed.stream = dockerStream;

      const demuxer = createLogDemuxer(
        name,
        (line) => {
          for (const sub of feed.subscribers) sub.onLine(line);
        },
        "l",
      );

      dockerStream.on("data", (chunk) => demuxer.push(chunk));
      dockerStream.on("end", () => ended(name, feed, registry, demuxer));
      dockerStream.on("close", () => ended(name, feed, registry, demuxer));
      dockerStream.on("error", (err) => {
        if (feed.destroyed) return;
        feed.destroyed = true;
        console.error("log stream failed", name, err);
        for (const sub of feed.subscribers) {
          sub.onState({ container: name, status: "error", detail: "Log stream failed." });
        }
        dockerStream.destroy?.();
        if (registry.get(name) === feed) registry.delete(name);
      });

      feed.live = true;
      for (const sub of feed.subscribers) {
        sub.onState({ container: name, status: "live", detail: null });
      }
    } catch (err) {
      console.error("log stream failed to start", name, err);
      feed.destroyed = true;
      for (const sub of feed.subscribers) {
        sub.onState({ container: name, status: "error", detail: streamFailDetail(err) });
      }
      if (registry.get(name) === feed) registry.delete(name);
    }
  })();

  return idempotentUnsubscribe;
}
