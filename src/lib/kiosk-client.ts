"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import useSWR from "swr";
import { fetcher } from "@/lib/client";
import type { SunAirAir, SunAirUv } from "@/lib/kiosk-sun-air";
import type { KioskVitalsData } from "@/lib/kiosk-vitals-view";
import type { NowPlayingSnapshot } from "@/lib/types/nowplaying";
import { applyWxPreview } from "@/lib/kiosk-weather-fx";

export type FreshnessStatus = "loading" | "unreachable-empty" | "ready" | "ready-stale";

export interface Freshness<T> {
  status: FreshnessStatus;
  data: T | null;
}

/** Wraps a `useSWR({ keepPreviousData: true })` result so a revalidation that
 *  fails after a prior success reads as "old data, marked" instead of
 *  silently painting minutes-old numbers as current — the bug this exists to
 *  close: `error` and stale `data` can both be truthy at once, and a caller
 *  that only checks `data` can't tell the difference from a fresh read.
 *
 *  No extra `lastOk` tracking is needed here: SWR already keeps the last
 *  successful `data` across a failed revalidation on an unchanged key (that
 *  behavior predates and doesn't depend on `keepPreviousData`), so `data` IS
 *  the last known good. Contrast `useWeatherView` (kiosk-display.tsx), whose
 *  "stale" comes from the *payload* reporting a different status on an
 *  otherwise-successful 200 — a shape SWR has no way to distinguish from a
 *  fresh read, so that hook tracks `lastOk` itself. */
export function useFreshness<T>({
  data,
  error,
  isLoading,
}: {
  data: T | undefined;
  error: unknown;
  isLoading: boolean;
}): Freshness<T> {
  if (data === undefined) {
    return isLoading ? { status: "loading", data: null } : { status: "unreachable-empty", data: null };
  }
  return { status: error ? "ready-stale" : "ready", data };
}

export interface KioskHealthCounts {
  total: number;
  running: number;
  paused: number;
  restarting: number;
  stopped: number;
  unhealthy: number;
  dead: number;
}

/** Ambient host vitals — hits the public /kiosk/api/vitals route, not the
 *  authenticated /api/host one (see that route's own comment). */
export function useKioskVitals(refreshMs = 5000) {
  return useSWR<KioskVitalsData>("/kiosk/api/vitals", fetcher, {
    refreshInterval: refreshMs,
    keepPreviousData: true,
  });
}

export interface KioskVitalsSample {
  ts: number;
  cpu: number;
  mem: number;
  rx: number;
  tx: number;
}

/** Samples kept in useKioskVitalsHistory's ring buffer. At the hook's 5s
 *  default poll interval, 48 * 5s = 240s = 4 minutes: long enough that a
 *  spike someone noticed walking past is still on screen by the time they
 *  reach the wall tablet to look at it, short enough that the buffer stays
 *  bounded on a kiosk screen that can stay open for days without a reload. */
const HISTORY_CAPACITY = 48;

/**
 * Wraps useKioskVitals in a client-side ring buffer, for kiosk-spark.tsx's
 * trend charts. /kiosk/api/vitals returns HostVitals — ONE instant per field,
 * no history — and there is no time-series store anywhere else in the kiosk
 * data path: useTelemetryStream's ring (src/lib/client.ts) is SSE-backed and
 * authenticated-dashboard-only, and /kiosk is deliberately unauthenticated,
 * so it cannot be wired to that instead. This buffers independently,
 * client-side, from whatever useKioskVitals already polls.
 *
 * Deliberately calls useKioskVitals rather than opening a second
 * useSWR("/kiosk/api/vitals") key — same route, same refreshMs, so sharing
 * the one call keeps this from doubling the poll rate against the host
 * metrics route.
 */
export function useKioskVitalsHistory(refreshMs = 5000): {
  data: KioskVitalsData | undefined;
  error: unknown;
  isLoading: boolean;
  history: KioskVitalsSample[];
} {
  const { data, error, isLoading } = useKioskVitals(refreshMs);
  const [history, setHistory] = useState<KioskVitalsSample[]>([]);
  // The ts of the last sample actually appended — compared against
  // `data.ts`, not against the previous `data` reference, so a revalidation
  // that hands back the identical object (see below) is caught by value, not
  // by luck of reference equality.
  const lastTsRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    // No data yet (first paint) — nothing to buffer.
    if (!data) return;
    // SWR's `keepPreviousData` hands back the SAME `data` object across a
    // failed revalidation (see useFreshness's doc comment above), and this
    // effect's dependency array can't tell that apart from a render caused
    // by something else re-rendering the tree — either way `data` here is
    // the exact reference from last time, same `ts` and all. Appending on
    // every one of those renders would fill the 48-slot buffer with copies
    // of one reading in seconds; comparing `ts` instead of trusting "the
    // effect ran" means a failed poll silently stops growing the buffer
    // without any extra failure-detection logic of its own.
    if (data.ts === lastTsRef.current) return;
    lastTsRef.current = data.ts;
    setHistory((prev) => {
      // Unmeasured network (first sample after a server start): skip the point, not a false zero dip.
      if (!data.network) return prev;
      // Functional updater + immutable append: a ref alone would survive
      // re-renders but never trigger one, and the chart needs a re-render
      // every time the buffer actually grows.
      const next = [
        ...prev,
        {
          ts: data.ts,
          cpu: data.cpu.percent,
          mem: data.memory.percent,
          rx: data.network.rxPerSec,
          tx: data.network.txPerSec,
        },
      ];
      return next.length > HISTORY_CAPACITY ? next.slice(next.length - HISTORY_CAPACITY) : next;
    });
  }, [data]);

  return { data, error, isLoading, history };
}

/** Ambient container health counts — hits the public /kiosk/api/health route. */
export function useKioskHealth(refreshMs = 5000) {
  return useSWR<KioskHealthCounts>("/kiosk/api/health", fetcher, {
    refreshInterval: refreshMs,
    keepPreviousData: true,
  });
}

export type KioskSunPhase = "night" | "dawn" | "day" | "dusk";

/**
 * The /kiosk/api/weather payload, declared once.
 *
 * Five components subscribe to this endpoint — the three backdrops
 * (kiosk-sky, kiosk-sunroom, kiosk-sunroom-weather), kiosk-glass-weather, and
 * kiosk-display's useWeatherView — and each used to declare its own narrower
 * view of the same JSON plus its own copy of WEATHER_REFRESH_MS. SWR dedupes
 * the network by key, so the duplication never cost a request; it cost the
 * guarantee that all five agreed, since the dedupe only holds while every
 * copy of the interval stays identical.
 *
 * Fields are optional where the SERVER may genuinely omit them, not where a
 * particular consumer happens not to read them.
 */
export interface KioskWeatherOk {
  status: "ok";
  current?: { cloudCoverPct?: number; precipMm?: number; windKmh?: number; code?: string };
  rain?: { nowcast?: Array<{ minutesFromNow: number; precipMmHr: number }> };
  sun?: {
    elevationDeg: number;
    phase: KioskSunPhase;
    progress01: number;
    /** Optional at runtime even though the server always sends it now: a
     *  response cached from before that field existed would arrive without
     *  it, and the theme must not break on a stale cache. */
    hourAngleDeg?: number;
    /** Same cache-compat story as `hourAngleDeg`. When present, redirects the
     *  sunroom shadow's DIRECTION to true sun geometry; when absent (stale
     *  cache), the stop ramp's own hand-tuned direction is left untouched. */
    azimuthDeg?: number;
    /** The position 15 min ahead; absent on an older cached reply. */
    next?: { elevationDeg: number; azimuthDeg: number };
  };
  /** UV and air, read by kiosk-sun-air.ts; absent on a payload cached before they existed. */
  uv?: SunAirUv | null;
  air?: SunAirAir | null;
}

export type KioskWeatherResponse =
  | KioskWeatherOk
  | { status: "unconfigured" | "unreachable"; detail?: string };

/**
 * 15 minutes. The single source of truth for this cadence — SWR's dedupe
 * across the five subscribers only holds while they all agree, and they now
 * agree by construction rather than by five constants staying in sync.
 */
export const WEATHER_REFRESH_MS = 15 * 60_000;

/** One time for every subscriber: SWR reports a deduped fetch to the instance that started it only,
 *  so a per-hook stamp goes stale or stays null. Stamped by the fetcher on every fresh answer (not a server-stale one). */
let weatherLastOkAt: number | null = null;
export const weatherFetcher = async (url: string) => {
  const res = await fetcher(url); // any, as before: each caller types its own slice
  if (res && typeof res === "object" && res.status === "ok" && !res.stale) weatherLastOkAt = Date.now();
  return res;
};
export const getWeatherLastOkAt = (): number | null => weatherLastOkAt;

/** Same idea for the briefing: the time of the last answer of any status (a throw does not stamp),
 *  module-level so every component on the key reads one time. */
let briefingAnsweredAt: number | null = null;
export const briefingFetcher = async (url: string) => {
  const res = await fetcher(url);
  briefingAnsweredAt = Date.now();
  return res;
};
export const getBriefingAnsweredAt = (): number | null => briefingAnsweredAt;

/** `?wx=<preset>&wxsun=day|dusk|night`: a weather preview for this session.
 *  Read in an effect and never persisted, the same way `?theme=` is
 *  (kiosk-theme.tsx); see WX_PRESETS for the values. */
export function useWxParams(): { wx: string | null; wxsun: string | null } {
  const [params, setParams] = useState<{ wx: string | null; wxsun: string | null }>({ wx: null, wxsun: null });
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    if (q.get("wx")) setParams({ wx: q.get("wx"), wxsun: q.get("wxsun") });
  }, []);
  return params;
}

/** The shared weather subscription. Callers read the slice they need. A
 *  `?wx=` preview replaces `data` for every subscriber, so the backdrops and
 *  the header always describe the same weather. */
export function useKioskWeather() {
  const swr = useSWR<KioskWeatherResponse>("/kiosk/api/weather", weatherFetcher, {
    refreshInterval: WEATHER_REFRESH_MS,
    keepPreviousData: true,
  });
  const { wx, wxsun } = useWxParams();
  // Memoised: a fresh object every render would re-run every [data] effect.
  const data = useMemo(() => applyWxPreview(swr.data, wx, wxsun), [swr.data, wx, wxsun]);
  return data === swr.data ? swr : { ...swr, data };
}

/** "Now playing" pill data — hits the public /kiosk/api/nowplaying route.
 *  15s, not vitals' 5s: media state (what's playing, play/pause) doesn't
 *  drift fast enough to need a faster poll, and this is one more request a
 *  wall tablet makes for the rest of its uptime. keepPreviousData only
 *  covers a key change; a poll error hides the pill until a poll succeeds. */
export function useKioskNowPlaying(refreshMs = 15000) {
  return useSWR<NowPlayingSnapshot>("/kiosk/api/nowplaying", fetcher, {
    refreshInterval: refreshMs,
    keepPreviousData: true,
  });
}

// Discriminated so a wifi blip or a restarting container can't be confused
// with the server actually saying "no": callers must check `reachable`
// before trusting `elevated`. See page.tsx's slideExpiry for why that
// distinction matters — collapsing both into `elevated: false` used to kick
// an elevated kiosk back to the PIN pad on a single dropped request.
export type KioskElevationStatus =
  | { reachable: true; elevated: boolean; expiresAt?: number }
  | { reachable: false };

/**
 * Checks (and, if a valid elevation cookie is present, slides) the kiosk PIN
 * elevation. Called once on mount to recover an elevation that survived a
 * reload, and again on interaction while elevated to keep the window alive —
 * see /api/auth/kiosk/refresh/route.ts for why one endpoint does both jobs.
 */
export async function refreshKioskElevation(): Promise<KioskElevationStatus> {
  try {
    const res = await fetch("/api/auth/kiosk/refresh", { method: "POST" });
    // A non-OK status (e.g. a 502 while the container restarts) means we
    // couldn't ask the server, not that it denied us — same treatment as a
    // network-level failure below.
    if (!res.ok) return { reachable: false };
    const data = await res.json().catch(() => null);
    if (!data || typeof data.elevated !== "boolean") return { reachable: false };
    return { reachable: true, elevated: data.elevated, expiresAt: data.expiresAt };
  } catch {
    return { reachable: false };
  }
}

export interface KioskPinResult {
  ok: boolean;
  error?: string;
  lockedUntil?: number;
  expiresAt?: number;
}

export async function submitKioskPin(pin: string): Promise<KioskPinResult> {
  try {
    const res = await fetch("/api/auth/kiosk", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pin }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, error: data.error || "PIN check failed", lockedUntil: data.lockedUntil };
    }
    return { ok: true, expiresAt: data.expiresAt };
  } catch {
    return { ok: false, error: "Couldn't reach the server" };
  }
}

/** True when the server accepted the lock. */
export async function lockKiosk(): Promise<boolean> {
  const res = await fetch("/api/auth/kiosk/lock", { method: "POST" }).catch(() => null);
  return res?.ok ?? false;
}
