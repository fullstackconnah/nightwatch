"use client";

import { useCallback, useEffect, useMemo, useReducer, useRef } from "react";
import type { LogLine, LogSeedEvent, LogTrackState } from "@/lib/types/log";
import { LOG_BUFFER_CAP, LOG_TAIL_DEFAULT } from "@/lib/types/log";
import { afterClosedProbe, attemptsSoFar, reconnectDelay, shouldRetry, UNKNOWN_CONTAINER, UNKNOWN_CONTAINER_NOTICE } from "@/lib/log-reconnect";
import { mergeSeed } from "@/lib/log-arrival";

export type LogConnection = "idle" | "connecting" | "live" | "lost" | "unauthorized";

/**
 * Consecutive `onerror` events tolerated before probing whether the session
 * itself has expired. `EventSource` retries transient network blips on its
 * own and fires `open` again when they clear, so this is deliberately not 1
 * — the probe only fires once loss starts to look like something more
 * permanent than a blip.
 */
const UNAUTHORIZED_PROBE_THRESHOLD = 3;

export interface LogStreamResult {
  /** Per-container ring buffers, oldest first, capped at LOG_BUFFER_CAP. */
  lines: Record<string, LogLine[]>;
  tracks: Record<string, LogTrackState>;
  connection: LogConnection;
  /**
   * Per-container count of lines delivered by the `line` SSE event so far
   * this session — a monotonic counter, NOT a timestamp. `seed` events never
   * increment it, so a container just added to the floor reads 0 (or is
   * absent) until something genuinely arrives live, rather than "flashing"
   * for scrollback that may be hours old.
   *
   * It's a counter rather than a timestamp specifically so a consumer can
   * key a one-shot animation off it (e.g. `key={arrivals[name]}`) and get
   * exactly one replay per line — including two lines landing in the same
   * millisecond, a real burst pattern on this host (stack traces, Postgres
   * `DETAIL:` runs) that a timestamp-keyed remount would silently collapse
   * into a single flash.
   */
  arrivals: Record<string, number>;
  /**
   * Per-container `short` flag from its `seed` event: true when the
   * container had fewer lines than the requested tail, i.e. the seeded
   * scrollback IS its entire history, not a truncated window into more.
   * Worth surfacing on a host this quiet (~17 lines/min across the fleet) —
   * "you're looking at everything this container has ever logged" is a
   * real, useful answer, not an edge case.
   *
   * Set once from `seed` and then left alone: it describes the seeded
   * history at connect time, not the live stream, so a `line` event must
   * NEVER touch it. A container seeded with 37 lines (fewer than the tail,
   * so `short: true`) that later receives live lines still HAD only 37 lines
   * of history when it joined — that fact doesn't become false just because
   * something new arrived. Resist "fixing" this to flip false on first
   * arrival; that would answer a different question than the one this field
   * exists to answer.
   */
  short: Record<string, boolean>;
  /**
   * How many lines the `seed` event carried, per container. Two jobs, both of
   * which the live buffer cannot do:
   *
   * 1. It is the number to quote when saying "only N lines exist" — `lines.length`
   *    grows with every live arrival, so a container seeded with 37 would soon be
   *    claiming 42, contradicting the `short` flag beside it.
   * 2. Its PRESENCE (`name in seedCount`) is how a consumer knows the seed has
   *    landed, distinct from "the buffer is non-empty". A container with no
   *    scrollback at all seeds with zero lines, and without this a consumer
   *    cannot tell that case from "nothing has arrived yet" — which is exactly
   *    the container whose first live line matters most.
   */
  seedCount: Record<string, number>;
  /**
   * Subscribe to lines as they arrive, independent of rendering.
   *
   * Everything above is render state, handed over through a notify that is
   * deliberately deferred while the tab is hidden (see the hook's doc comment).
   * That is right for anything that draws and wrong for anything that must not
   * miss content: a consumer reading `lines` alone never sees lines that
   * arrived in a tab that was hidden and then closed, because the render that
   * would have delivered them never happened.
   *
   * This channel fires from inside the SSE handlers, on every seed and every
   * live line, hidden or not. `useLogArchive` uses it so persistence doesn't
   * depend on paint. Returns an unsubscribe; callers must call it on unmount.
   *
   * Keep subscribers cheap — they run on the arrival path, ahead of the
   * coalescing frame. Parsing, formatting and React work belong downstream of
   * the render state, not here.
   */
  subscribe: (fn: (lines: LogLine[]) => void) => () => void;
}

/** Mutable backing store for the hook. Lives in a ref (not state) because
 * lines/tracks/arrivals/short are written far more often than the console
 * needs to re-render — re-renders are driven separately, coalesced via rAF
 * below. */
interface LogStore {
  lines: Record<string, LogLine[]>;
  tracks: Record<string, LogTrackState>;
  arrivals: Record<string, number>;
  short: Record<string, boolean>;
  seedCount: Record<string, number>;
}

function sortedKey(selection: string[]): string {
  return [...selection].sort().join(",");
}

/**
 * Subscribes to the multiplexed container log SSE stream and accumulates
 * per-container ring buffers client-side.
 *
 * The hard problem here isn't volume (the host emits ~17 lines/min across 26
 * containers — a firehose this is not) but that `selection` changes over the
 * session and buffers for containers that stay selected must survive that
 * change untouched, so switching tabs back and forth doesn't re-fetch or
 * duplicate scrollback that's already in memory.
 *
 * Background-tab handling: unlike `useTelemetryStream` (a 1Hz sampled gauge
 * where only the latest value matters), every log line is content a reader
 * may need, so nothing about the SSE handling itself changes while hidden —
 * the connection stays open and every `seed`/`line`/`state` event still
 * mutates `storeRef` and grows the per-container ring exactly as it would in
 * the foreground, capped at `LOG_BUFFER_CAP` either way. What's deferred is
 * only the render notify (`bumpVersion`, gated in `scheduleRender` below):
 * while `document.visibilityState === "hidden"` it is skipped in favour of a
 * `dirty` flag, so a backgrounded `/logs` tab stops paying for LogTrack's
 * per-line React nodes and ANSI re-parsing on every arrival. A single flush
 * on return to the foreground (see the `visibilitychange` effect below)
 * hands consumers the fully-accumulated store in one render — every line
 * that arrived while hidden, not a "N lines while you were away" summary.
 * `useLogArchive` does NOT read `lines` for ingestion (a downstream-of-render
 * design was tried and dropped — see `subscribe`'s own doc comment above for
 * why it can't guarantee a backgrounded tab's lines survive it being closed
 * without ever returning to the foreground). It reads `subscribe` instead,
 * which is exactly this file's escape hatch from the paragraph above: a
 * channel that fires on every `seed`/`line` event regardless of
 * `document.visibilityState`, so persistence doesn't wait on the deferred
 * render notify. `bumpVersion`, `dirtyRef`, and the visibility gate in
 * `scheduleRender` are unchanged by this — `subscribe` is additive, not a
 * second trigger for them.
 */
export function useLogStream(selection: string[]): LogStreamResult {
  const storeRef = useRef<LogStore>({
    lines: {},
    tracks: {},
    arrivals: {},
    short: {},
    seedCount: {},
  });
  const connectionRef = useRef<LogConnection>("idle");
  const frameRef = useRef<number | null>(null);
  // Render-independent fan-out of newly arrived lines. This exists so a
  // consumer that must not miss content (the IndexedDB archive) can ingest
  // every line as it lands, including while the tab is hidden and the render
  // notify below is deliberately deferred. Subscribers are called from inside
  // the SSE handlers, before scheduleRender, and must stay cheap — anything
  // expensive belongs behind the render path, not here.
  const subscribersRef = useRef<Set<(lines: LogLine[]) => void>>(new Set());
  const emitLines = useCallback((batch: LogLine[]) => {
    if (batch.length === 0) return;
    for (const fn of subscribersRef.current) fn(batch);
  }, []);
  const subscribe = useCallback((fn: (lines: LogLine[]) => void) => {
    const set = subscribersRef.current;
    set.add(fn);
    return () => {
      set.delete(fn);
    };
  }, []);
  // Set whenever the store mutates while hidden — tells the visibilitychange
  // flush below there's an accumulated render to catch consumers up on.
  const dirtyRef = useRef(false);
  const [version, bumpVersion] = useReducer((v: number) => v + 1, 0);
  // Re-subscribe after a container's stream ends (restart/recreate): bumping
  // retryTick re-runs the connect effect, which resumes each buffered
  // container from its last line (or from its seed time when it had none).
  // Attempts reset once a track stayed live a while before it ended.
  const [retryTick, bumpRetry] = useReducer((v: number) => v + 1, 0);
  const attemptsRef = useRef<Record<string, number>>({});
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Reopen attempts after the browser closed the stream; survives the effect re-run, reset on open.
  const closedAttemptRef = useRef(0);
  // When each track first went live, kept across stream re-opens (absent = not live).
  const liveAtRef = useRef<Record<string, number>>({});
  // When each container's seed arrived: the resume point for an empty buffer.
  const seededAtRef = useRef<Record<string, number>>({});
  // Each container's last shown ts when this connection opened: replayed lines at or below it are repeats.
  const replayFloorRef = useRef<Record<string, number | undefined>>({});

  const cancelPendingFrame = useCallback(() => {
    if (frameRef.current !== null) {
      cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
    }
  }, []);

  // A burst of ~200 lines on a container restart would otherwise cause ~200
  // renders; coalescing every store mutation through one rAF collapses that
  // to one render per frame, however many events landed in it. While the tab
  // is hidden, skip scheduling the frame entirely (rAF is throttled/paused in
  // background tabs anyway) and just mark dirty — the store itself has
  // already been mutated by the caller before scheduleRender runs, so no
  // line, state, or arrival count is lost by deferring the render.
  const scheduleRender = useCallback(() => {
    if (typeof document !== "undefined" && document.visibilityState === "hidden") {
      dirtyRef.current = true;
      return;
    }
    if (frameRef.current !== null) return;
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = null;
      dirtyRef.current = false;
      bumpVersion();
    });
  }, []);

  // The one moment a hidden tab is allowed to render: coming back into view.
  // Flushes whatever accumulated in storeRef while backgrounded in a single
  // bumpVersion — one render for the whole hidden stretch, not one per
  // buffered event. Registered once for the hook's lifetime (not re-created
  // per selection change) and torn down on unmount, per the rest of this
  // app's long-session-leak discipline (mirrors useTelemetryStream's
  // equivalent listener in src/lib/client.ts).
  useEffect(() => {
    function onVisibilityChange() {
      if (document.visibilityState !== "visible" || !dirtyRef.current) return;
      dirtyRef.current = false;
      cancelPendingFrame();
      bumpVersion();
    }
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [cancelPendingFrame]);

  const key = useMemo(() => sortedKey(selection), [selection]);

  useEffect(() => {
    const containers = key === "" ? [] : key.split(",");

    if (containers.length === 0) {
      connectionRef.current = "idle";
      scheduleRender();
      return cancelPendingFrame;
    }

    // Drop buffers for containers that fell out of the selection; buffers for
    // containers that are STILL selected are left untouched below.
    const selected = new Set(containers);
    for (const name of Object.keys(storeRef.current.lines)) {
      if (!selected.has(name)) {
        delete storeRef.current.lines[name];
        delete storeRef.current.tracks[name];
        delete storeRef.current.arrivals[name];
        delete storeRef.current.short[name];
        delete storeRef.current.seedCount[name];
        delete seededAtRef.current[name];
        delete liveAtRef.current[name];
        delete replayFloorRef.current[name];
      }
    }
    for (const name of Object.keys(attemptsRef.current)) {
      if (!selected.has(name)) delete attemptsRef.current[name];
    }

    // Only containers with no buffer yet need seeding — re-seeding an already
    // buffered container would duplicate its scrollback on every selection change.
    const seed = containers.filter((c) => !(c in storeRef.current.lines));

    connectionRef.current = "connecting";
    scheduleRender();

    const params = new URLSearchParams();
    params.set("c", containers.join(","));
    if (seed.length > 0) params.set("seed", seed.join(","));
    params.set("tail", String(LOG_TAIL_DEFAULT));
    // Buffered containers resume after their newest line (an empty buffer from
    // its seed time), so a reconnect repeats no line (the server filters on
    // exact ms). Lines logged between the replay read and the live attach can
    // still be lost; see the route.
    const resume = containers
      .filter((c) => !seed.includes(c))
      .flatMap((c) => {
        const buf = storeRef.current.lines[c];
        const since = buf && buf.length > 0 ? buf[buf.length - 1].ts : seededAtRef.current[c];
        return since === undefined ? [] : [`${c}:${since}`];
      });
    if (resume.length > 0) params.set("resume", resume.join(","));

    const es = new EventSource(`/api/logs/stream?${params.toString()}`);

    // `EventSource` cannot see HTTP status codes. The browser retries a dropped
    // connection by itself, but a non-200 reply (a 401 from an expired session,
    // a proxy 502 during a deploy) CLOSES the stream for good. Two cases:
    // - closed stream: `onerror` probes at once; a 401 latches "unauthorized",
    //   anything else re-runs the effect after a backoff (`closedAttemptRef`).
    // - open-but-failing stream: `errorStreak` counts consecutive failures
    //   (reset on `open`); past the threshold one probe tells a 401 from a blip.
    // Once a probe confirms a 401, `probeConfirmedUnauthorized` latches so the
    // state doesn't flicker back to "lost" on every subsequent error.
    let cancelled = false;
    let errorStreak = 0;
    let probeConfirmedUnauthorized = false;

    // The probe's HTTP status, or null when the probe itself failed (offline).
    async function probeSession(): Promise<number | null> {
      try {
        const res = await fetch("/api/host", { credentials: "same-origin" });
        if (cancelled) return null;
        if (res.status === 401) {
          probeConfirmedUnauthorized = true;
          connectionRef.current = "unauthorized";
          scheduleRender();
        }
        return res.status;
      } catch {
        // Inconclusive. The next error streak will try again.
        return null;
      }
    }

    async function reopenAfterClose() {
      const status = await probeSession();
      if (cancelled) return;
      const action = afterClosedProbe(status, closedAttemptRef.current);
      if (action.kind === "signed-out") return;
      closedAttemptRef.current += 1;
      if (retryTimerRef.current === null) {
        retryTimerRef.current = setTimeout(() => {
          retryTimerRef.current = null;
          bumpRetry();
        }, action.delayMs);
      }
    }

    es.addEventListener("open", () => {
      errorStreak = 0;
      closedAttemptRef.current = 0;
      for (const c of containers) replayFloorRef.current[c] = storeRef.current.lines[c]?.at(-1)?.ts;
      connectionRef.current = "live";
      scheduleRender();
    });

    es.addEventListener("seed", (event: MessageEvent<string>) => {
      try {
        const parsed = JSON.parse(event.data) as LogSeedEvent;
        // A browser auto-reconnect re-seeds with the last 200 lines: keep a buffer that already has more.
        const had = storeRef.current.lines[parsed.container]?.length ?? 0;
        storeRef.current.lines[parsed.container] = mergeSeed(storeRef.current.lines[parsed.container] ?? [], parsed.lines, LOG_BUFFER_CAP);
        // A resume read says short=false; keep the first seed's note on a merge.
        if (had === 0) {
          storeRef.current.short[parsed.container] = parsed.short;
          storeRef.current.seedCount[parsed.container] = parsed.lines.length;
        }
        seededAtRef.current[parsed.container] = Date.now();
        // Deliberately NOT touching arrivals here — seeded scrollback is not a
        // live arrival, however recent it looks. See the LogStreamResult doc
        // comment on `arrivals` for why.
        emitLines(parsed.lines);
        scheduleRender();
      } catch {
        // Malformed event: drop it rather than crash the hook.
      }
    });

    es.addEventListener("line", (event: MessageEvent<string>) => {
      try {
        const parsed = JSON.parse(event.data) as LogLine;
        const existing = storeRef.current.lines[parsed.container] ?? [];
        // EventSource reconnects itself to the same resume URL, so a replay can repeat shown lines.
        const replayed = parsed.id.startsWith(`${parsed.container}:r`);
        // Frozen at open, not the moving tail, so same-ms lines in one replay all survive.
        if (replayed && parsed.ts <= (replayFloorRef.current[parsed.container] ?? -Infinity)) return;
        const next = [...existing, parsed];
        storeRef.current.lines[parsed.container] =
          next.length > LOG_BUFFER_CAP ? next.slice(next.length - LOG_BUFFER_CAP) : next;
        storeRef.current.arrivals[parsed.container] =
          (storeRef.current.arrivals[parsed.container] ?? 0) + 1;
        emitLines([parsed]);
        scheduleRender();
      } catch {
        // Malformed event: drop it rather than crash the hook.
      }
    });

    es.addEventListener("state", (event: MessageEvent<string>) => {
      try {
        let parsed = JSON.parse(event.data) as LogTrackState;
        const now = Date.now();
        const liveAt = liveAtRef.current[parsed.container];
        const liveFor = liveAt === undefined ? null : now - liveAt;
        const attempts = attemptsSoFar(attemptsRef.current[parsed.container] ?? 0, liveFor);
        if (parsed.status === "live") liveAtRef.current[parsed.container] ??= now;
        else delete liveAtRef.current[parsed.container];
        if (shouldRetry(parsed.status, parsed.detail, attempts, liveFor)) {
          attemptsRef.current[parsed.container] = attempts + 1;
          parsed = { container: parsed.container, status: "connecting", detail: "reconnecting…" };
          if (retryTimerRef.current === null) {
            retryTimerRef.current = setTimeout(() => {
              retryTimerRef.current = null;
              bumpRetry();
            }, reconnectDelay(attempts));
          }
        }
        // Retries spent: never show the raw "unknown container" token.
        if (parsed.status === "error" && parsed.detail === UNKNOWN_CONTAINER) parsed = { ...parsed, detail: UNKNOWN_CONTAINER_NOTICE };
        storeRef.current.tracks[parsed.container] = parsed;
        scheduleRender();
      } catch {
        // Malformed event: drop it rather than crash the hook.
      }
    });

    // A dropped connection: EventSource reconnects on its own and fires "open"
    // again, so just surface "lost". A CLOSED stream never retries, so reopen it.
    // (Mirrors useTelemetryStream's onerror.)
    es.onerror = () => {
      if (cancelled) return;
      if (!probeConfirmedUnauthorized) {
        connectionRef.current = "lost";
        scheduleRender();
        if (es.readyState === EventSource.CLOSED) {
          errorStreak = 0;
          void reopenAfterClose();
          return;
        }
        errorStreak += 1;
        if (errorStreak >= UNAUTHORIZED_PROBE_THRESHOLD) {
          errorStreak = 0;
          void probeSession();
        }
      }
    };

    return () => {
      cancelled = true;
      es.close();
      cancelPendingFrame();
      // A pending retry belongs to this stream; the next one re-arms its own.
      if (retryTimerRef.current !== null) clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    };
    // Buffered containers resume from their last line on a new stream, but a
    // line logged in the window before the new live feed attaches can be lost:
    // acceptable at ~17 lines/min across the fleet.
  }, [key, retryTick, scheduleRender, cancelPendingFrame]);

  return useMemo<LogStreamResult>(
    () => ({
      lines: { ...storeRef.current.lines },
      tracks: { ...storeRef.current.tracks },
      arrivals: { ...storeRef.current.arrivals },
      short: { ...storeRef.current.short },
      seedCount: { ...storeRef.current.seedCount },
      connection: connectionRef.current,
      // Stable across renders (useCallback with no deps), so a consumer can
      // safely use it as an effect dependency without re-subscribing.
      subscribe,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- version is the render trigger; store/connection are refs.
    [version, subscribe],
  );
}
