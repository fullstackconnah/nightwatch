// Relative `.ts` imports (not "@/…") so the node test runner can load this module.
import { loadConfig, unconfiguredDetail } from "./config.ts";
import { cachedByKey } from "./weather-cache.ts";
import { readJsonCapped } from "./read-capped.ts";
import { isTimeout } from "./integration-client.ts";
import { localDateString } from "./local-time.ts";

/**
 * Server-only Open-Meteo client for the public /kiosk weather card.
 * Open-Meteo is free and keyless, so there is no "unauthorized" status in
 * this module's vocabulary — only the "unconfigured" (no `display` block in
 * config.json) / "unreachable" (transport failure or non-2xx) / "ok" split
 * that ha.ts also uses. Coordinates are read from config and
 * NEVER echoed back in the response (see WeatherResponse) — the LAN-facing
 * kiosk only needs the place name, not the owner's exact lat/lon.
 */

const TIMEOUT_MS = 6000;
const CACHE_MS = 10 * 60 * 1000;

export type WeatherIconKey =
  | "clear"
  | "partly-cloudy"
  | "cloudy"
  | "fog"
  | "drizzle"
  | "rain"
  | "snow"
  | "showers"
  | "thunderstorm";

export interface WeatherNow {
  tempC: number | null;
  feelsC: number | null;
  humidityPct: number | null;
  windKmh: number | null;
  precipMm: number | null;
  cloudCoverPct: number;
  code: WeatherIconKey;
  label: string;
}

export interface WeatherDay {
  date: string;
  code: WeatherIconKey;
  label: string;
  maxC: number | null;
  minC: number | null;
  rainPct: number | null;
  sunrise: string | null;
  sunset: string | null;
}

/** Sun position for the kiosk's day/night chrome — a real solar-elevation
 *  read rather than a sunrise/sunset lookup, so "is it dawn right now" stays
 *  correct through the seasons without a second network round trip.
 *  `progress01` is 0 at sunrise and 1 at sunset (clamped outside daylight),
 *  computed from the same day's Open-Meteo sunrise/sunset when available. */
export interface WeatherSun {
  elevationDeg: number;
  phase: "night" | "dawn" | "day" | "dusk";
  progress01: number;
  /** Degrees of Earth rotation since solar noon at the configured lon,
   *  range -180..180: negative before solar noon (sun to the east),
   *  positive after (sun to the west). Advances a uniform 15°/hour, so a
   *  client can extrapolate the sun's position between this module's
   *  15-minute weather fetches without another round trip. */
  hourAngleDeg: number;
  /** True compass bearing of the sun, 0..360: 0 = north, 90 = east,
   *  180 = south, 270 = west. Optional — mirrors `hourAngleDeg`'s own
   *  cache-compat story on the client (a response cached from before this
   *  field existed arrives without it), even though this server always
   *  computes it now. Unlike `hourAngleDeg`, azimuth's rate of change isn't
   *  constant (it depends on latitude, declination and hour angle together,
   *  and swings fastest near solar noon), so callers must not extrapolate
   *  it like the hour angle: interpolate toward `next`. */
  azimuthDeg?: number;
  /** The same position 15 min ahead, so the client can interpolate between fetches. */
  next?: { elevationDeg: number; azimuthDeg: number };
}

/** 15-minute precipitation nowcast (next ~90 min) plus a 12-hour probability
 *  outlook, both server-computed from Open-Meteo's minutely_15/hourly blocks
 *  so the kiosk only ever renders pre-shaped data. `summary` is short
 *  Melbourne-style microcopy derived from the nowcast ("rain in 20 min, done
 *  by 3:40") — null when there isn't enough data to say anything useful. */
export interface WeatherRain {
  nowcast: Array<{ minutesFromNow: number; precipMmHr: number }>;
  hours: Array<{ hourIso: string; probabilityPct: number; precipMm: number }>;
  summary: string | null;
}

/** Peak UV for `day` (today until sunset, then tomorrow). `peakAt` is solar noon
 *  rounded to 15 min, en-AU 12-hour ("12:30 pm"), null without sunrise or sunset. */
export interface WeatherUv {
  day: "today" | "tomorrow";
  peak: number;
  peakAt: string | null;
}

/** European AQI, rounded. */
export interface WeatherAir {
  index: number;
}

export interface WeatherOk {
  status: "ok";
  place: string;
  current: WeatherNow;
  days: WeatherDay[];
  sun: WeatherSun;
  rain: WeatherRain;
  /** Optional: a payload cached before these fields existed lacks them (null and undefined mean the same). */
  uv?: WeatherUv | null;
  air?: WeatherAir | null;
  /** True when a failed refresh is covered by the last good forecast (under 2 h old). */
  stale?: true;
}

export interface WeatherProblem {
  status: "unconfigured" | "unreachable";
  detail: string;
}

export type WeatherResponse = WeatherOk | WeatherProblem;

export const WEATHER_UNCONFIGURED_DETAIL =
  'No display config. Add a "display" block to data/config.json on the server: ' +
  '{ "display": { "lat": <num>, "lon": <num>, "place": "<name>", "timezone": "<IANA tz>" } }';

// --- WMO weather_code -> icon key / label ------------------------------------
// https://open-meteo.com/en/docs — the full WW table collapses to these nine
// buckets; any code not listed here (a future Open-Meteo addition) falls back
// to "cloudy" rather than rendering an unrecognized icon.
const WMO_LOOKUP: Record<number, { code: WeatherIconKey; label: string }> = {
  0: { code: "clear", label: "Clear" },
  1: { code: "clear", label: "Mainly clear" },
  2: { code: "partly-cloudy", label: "Partly cloudy" },
  3: { code: "cloudy", label: "Overcast" },
  45: { code: "fog", label: "Fog" },
  48: { code: "fog", label: "Rime fog" },
  51: { code: "drizzle", label: "Light drizzle" },
  53: { code: "drizzle", label: "Drizzle" },
  55: { code: "drizzle", label: "Dense drizzle" },
  56: { code: "drizzle", label: "Freezing drizzle" },
  57: { code: "drizzle", label: "Freezing drizzle" },
  61: { code: "rain", label: "Light rain" },
  63: { code: "rain", label: "Rain" },
  65: { code: "rain", label: "Heavy rain" },
  66: { code: "rain", label: "Freezing rain" },
  67: { code: "rain", label: "Freezing rain" },
  71: { code: "snow", label: "Light snow" },
  73: { code: "snow", label: "Snow" },
  75: { code: "snow", label: "Heavy snow" },
  77: { code: "snow", label: "Snow grains" },
  80: { code: "showers", label: "Light showers" },
  81: { code: "showers", label: "Showers" },
  82: { code: "showers", label: "Heavy showers" },
  85: { code: "snow", label: "Snow showers" },
  86: { code: "snow", label: "Heavy snow showers" },
  95: { code: "thunderstorm", label: "Thunderstorm" },
  96: { code: "thunderstorm", label: "Thunderstorm, hail" },
  99: { code: "thunderstorm", label: "Thunderstorm, heavy hail" },
};

export function wmo(codeRaw: unknown): { code: WeatherIconKey; label: string } {
  const code = typeof codeRaw === "number" ? codeRaw : Number(codeRaw);
  return WMO_LOOKUP[code] ?? { code: "cloudy", label: "Cloudy" };
}

function numOrNull(v: unknown): number | null {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function strOrNull(v: unknown): string | null {
  return typeof v === "string" && v ? v : null;
}

interface DisplayConfig {
  lat: number;
  lon: number;
  place: string;
  timezone: string;
}

function displayConfig(): DisplayConfig | null {
  const d = loadConfig().display;
  if (!d || typeof d.lat !== "number" || typeof d.lon !== "number" || !d.timezone) return null;
  return { lat: d.lat, lon: d.lon, place: d.place?.trim() || "Home", timezone: d.timezone };
}

// --- 10-minute module-level cache --------------------------------------------
// Long-lived Node server (not serverless), so a plain module variable is a
// valid cache — one Open-Meteo call feeds every kiosk tab/poll for 10 minutes
// rather than one call per request.
// Keyed on location and timezone, one shared in-flight fetch; a failed fetch is remembered for 30 s so a dead network is not hammered.
// The air call has its own cache so a failure there is retried after 30 s without touching the forecast.
let clock = Date.now;
/** Test seam: both caches read time through this. */
export function setWeatherClock(fn: () => number) {
  clock = fn;
}
// A stale stand-in retries after 30 s like a failure, not after the full TTL.
const cachedWeather = cachedByKey<WeatherResponse>((w) => (w.status === "ok" && !w.stale ? CACHE_MS : 30_000), () => clock());
const cachedAir = cachedByKey<WeatherAir | null>((a) => (a ? CACHE_MS : 30_000), () => clock());
const AIR_STALE_MS = 2 * 3_600_000;
let lastAir: { key: string; at: number; air: WeatherAir } | null = null;
// nowIso and points are the fetch-time inputs a stale serve needs to bring sun and nowcast up to date.
let lastForecast: { key: string; at: number; w: WeatherOk; nowIso: string | null; points: NowcastPoint[] } | null = null;

interface RawCurrent {
  time?: unknown;
  temperature_2m?: unknown;
  apparent_temperature?: unknown;
  relative_humidity_2m?: unknown;
  weather_code?: unknown;
  precipitation?: unknown;
  wind_speed_10m?: unknown;
  cloud_cover?: unknown;
}

interface RawDaily {
  time?: unknown[];
  weather_code?: unknown[];
  temperature_2m_max?: unknown[];
  temperature_2m_min?: unknown[];
  precipitation_probability_max?: unknown[];
  sunrise?: unknown[];
  sunset?: unknown[];
  uv_index_max?: unknown[];
}

interface RawMinutely15 {
  time?: unknown[];
  precipitation?: unknown[];
}

interface RawHourly {
  time?: unknown[];
  precipitation_probability?: unknown[];
  precipitation?: unknown[];
}

function mapCurrent(raw: RawCurrent): WeatherNow {
  const w = wmo(raw.weather_code);
  return {
    tempC: numOrNull(raw.temperature_2m),
    feelsC: numOrNull(raw.apparent_temperature),
    humidityPct: numOrNull(raw.relative_humidity_2m),
    windKmh: numOrNull(raw.wind_speed_10m),
    precipMm: numOrNull(raw.precipitation),
    cloudCoverPct: numOrNull(raw.cloud_cover) ?? 0,
    code: w.code,
    label: w.label,
  };
}

function mapDaily(raw: RawDaily): WeatherDay[] {
  const time = Array.isArray(raw.time) ? raw.time : [];
  return time.map((t, i) => {
    const w = wmo(raw.weather_code?.[i]);
    return {
      date: strOrNull(t) ?? "",
      code: w.code,
      label: w.label,
      maxC: numOrNull(raw.temperature_2m_max?.[i]),
      minC: numOrNull(raw.temperature_2m_min?.[i]),
      rainPct: numOrNull(raw.precipitation_probability_max?.[i]),
      sunrise: strOrNull(raw.sunrise?.[i]),
      sunset: strOrNull(raw.sunset?.[i]),
    };
  });
}

// --- sun position (NOAA solar-position algorithm) ----------------------------
// Pure trig from lat/lon + an absolute instant — the same math behind NOAA's
// published solar calculator. `Date` objects are always a true UTC instant
// internally (independent of the server process's own configured timezone),
// so `new Date()` here is safe to feed straight into the formula.

function degToRad(d: number): number {
  return (d * Math.PI) / 180;
}

function radToDeg(r: number): number {
  return (r * 180) / Math.PI;
}

function solarPosition(
  date: Date,
  latDeg: number,
  lonDeg: number,
): { elevationDeg: number; hourAngleDeg: number; azimuthDeg: number } {
  const jd = date.getTime() / 86400000 + 2440587.5;
  const T = (jd - 2451545.0) / 36525;
  const L0 = (280.46646 + T * (36000.76983 + T * 0.0003032)) % 360;
  const M = 357.52911 + T * (35999.05029 - 0.0001537 * T);
  const Mrad = degToRad(M);
  const e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T);
  const C =
    Math.sin(Mrad) * (1.914602 - T * (0.004817 + 0.000014 * T)) +
    Math.sin(2 * Mrad) * (0.019993 - 0.000101 * T) +
    Math.sin(3 * Mrad) * 0.000289;
  const trueLong = L0 + C;
  const omega = 125.04 - 1934.136 * T;
  const apparentLong = trueLong - 0.00569 - 0.00478 * Math.sin(degToRad(omega));
  const meanObliq = 23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60;
  const obliqCorr = meanObliq + 0.00256 * Math.cos(degToRad(omega));
  const declRad = Math.asin(Math.sin(degToRad(obliqCorr)) * Math.sin(degToRad(apparentLong)));

  const y = Math.tan(degToRad(obliqCorr / 2)) ** 2;
  const eqTimeMin =
    4 *
    radToDeg(
      y * Math.sin(2 * degToRad(L0)) -
        2 * e * Math.sin(Mrad) +
        4 * e * y * Math.sin(Mrad) * Math.cos(2 * degToRad(L0)) -
        0.5 * y * y * Math.sin(4 * degToRad(L0)) -
        1.25 * e * e * Math.sin(2 * Mrad),
    );

  const utcMinutes = date.getUTCHours() * 60 + date.getUTCMinutes() + date.getUTCSeconds() / 60;
  const trueSolarTime = (utcMinutes + eqTimeMin + 4 * lonDeg + 1440) % 1440;
  let hourAngleDeg = trueSolarTime / 4 - 180;
  if (hourAngleDeg < -180) hourAngleDeg += 360;

  const latRad = degToRad(latDeg);
  const zenithRad = Math.acos(
    Math.sin(latRad) * Math.sin(declRad) + Math.cos(latRad) * Math.cos(declRad) * Math.cos(degToRad(hourAngleDeg)),
  );

  // True compass azimuth, via the standard atan2 form (avoids the acos
  // branch-by-hour-angle-sign the older NOAA spreadsheet formula needs, and
  // is well-behaved at the zenith where that acos form divides by ~0).
  // `azFromSouthRad` is measured from solar SOUTH, positive turning WEST —
  // 0 at solar noon (H=0), +90° at H=+90° (mid-afternoon, sun in the west),
  // -90° at H=-90° (mid-morning, sun in the east). Rotating by +180° turns
  // that into a standard compass bearing: 0 = north, 90 = east, 180 = south,
  // 270 = west.
  const hourAngleRad = degToRad(hourAngleDeg);
  const azFromSouthRad = Math.atan2(
    Math.sin(hourAngleRad),
    Math.cos(hourAngleRad) * Math.sin(latRad) - Math.tan(declRad) * Math.cos(latRad),
  );
  const azimuthDeg = (radToDeg(azFromSouthRad) + 180 + 360) % 360;

  return { elevationDeg: 90 - radToDeg(zenithRad), hourAngleDeg, azimuthDeg };
}

/** `currentIso`/`sunriseIso`/`sunsetIso` are all Open-Meteo-issued naive
 *  local timestamps in the config display timezone — diffing them directly
 *  (rather than converting through the server's own local clock) is what
 *  keeps `progress01` correct without a timezone library. */
function buildSun(cfg: DisplayConfig, currentIso: string | null, sunriseIso: string | null, sunsetIso: string | null, now = new Date(clock()), elapsedMs = 0): WeatherSun {
  const { elevationDeg, hourAngleDeg, azimuthDeg } = solarPosition(now, cfg.lat, cfg.lon);
  const ahead = solarPosition(new Date(now.getTime() + 15 * 60_000), cfg.lat, cfg.lon);
  const rising = hourAngleDeg < 0;

  let phase: WeatherSun["phase"];
  if (elevationDeg > 6) phase = "day";
  else if (elevationDeg < -6) phase = "night";
  else phase = rising ? "dawn" : "dusk";

  // Fallback when today's sunrise/sunset didn't come back: pin to the
  // daylight-elapsed extreme implied by the elevation reading alone.
  let progress01 = phase === "night" ? (rising ? 0 : 1) : 0.5;
  if (currentIso && sunriseIso && sunsetIso) {
    const nowMs = Date.parse(currentIso) + elapsedMs;
    const sunriseMs = Date.parse(sunriseIso);
    const sunsetMs = Date.parse(sunsetIso);
    if (Number.isFinite(nowMs) && Number.isFinite(sunriseMs) && Number.isFinite(sunsetMs) && sunsetMs > sunriseMs) {
      progress01 = Math.min(1, Math.max(0, (nowMs - sunriseMs) / (sunsetMs - sunriseMs)));
    }
  }

  return { elevationDeg, phase, progress01, hourAngleDeg, azimuthDeg, next: { elevationDeg: ahead.elevationDeg, azimuthDeg: ahead.azimuthDeg } };
}

// --- rain nowcast + summary microcopy ----------------------------------------

const RAIN_THRESHOLD_MM_HR = 0.2; // Open-Meteo's own light-drizzle floor

interface NowcastPoint {
  minutesFromNow: number;
  precipMmHr: number;
  iso: string;
}

/** Every 15-min bucket within [-7, 90] minutes of `nowIso`, capped at 7
 *  points (0..90 in 15-min steps). Bucket precipitation from Open-Meteo's
 *  minutely_15 block is an mm total *for that 15-min window*, so ×4 turns it
 *  into the mm/hr rate the UI actually wants to show. */
function buildNowcastPoints(raw: RawMinutely15, nowIso: string | null): NowcastPoint[] {
  const times = Array.isArray(raw.time) ? raw.time : [];
  const precip = Array.isArray(raw.precipitation) ? raw.precipitation : [];
  const nowMs = nowIso ? Date.parse(nowIso) : NaN;
  if (!Number.isFinite(nowMs) || times.length === 0) return [];

  const out: NowcastPoint[] = [];
  for (let i = 0; i < times.length; i++) {
    const tIso = strOrNull(times[i]);
    if (!tIso) continue;
    const tMs = Date.parse(tIso);
    if (!Number.isFinite(tMs)) continue;
    const minutesFromNow = Math.round((tMs - nowMs) / 60000);
    if (minutesFromNow < -7 || minutesFromNow > 90) continue;
    const mmPer15 = numOrNull(precip[i]) ?? 0;
    out.push({ minutesFromNow: Math.max(0, minutesFromNow), precipMmHr: mmPer15 * 4, iso: tIso });
    if (out.length >= 7) break;
  }
  return out;
}

function buildHours(raw: RawHourly, nowIso: string | null): WeatherRain["hours"] {
  const times = Array.isArray(raw.time) ? raw.time : [];
  const prob = Array.isArray(raw.precipitation_probability) ? raw.precipitation_probability : [];
  const precip = Array.isArray(raw.precipitation) ? raw.precipitation : [];
  const nowMs = nowIso ? Date.parse(nowIso) : NaN;

  const out: WeatherRain["hours"] = [];
  for (let i = 0; i < times.length; i++) {
    const tIso = strOrNull(times[i]);
    if (!tIso) continue;
    const tMs = Date.parse(tIso);
    // Allow up to 30 min of slack before "now" so the in-progress hour bucket
    // isn't dropped just because it started a little earlier.
    if (Number.isFinite(nowMs) && Number.isFinite(tMs) && tMs < nowMs - 30 * 60000) continue;
    out.push({
      hourIso: tIso,
      probabilityPct: numOrNull(prob[i]) ?? 0,
      precipMm: numOrNull(precip[i]) ?? 0,
    });
    if (out.length >= 12) break;
  }
  return out;
}

/** "3:40" from an Open-Meteo local ISO datetime — 12-hour, no leading zero,
 *  no AM/PM (every summary is about the next 90 minutes, so it's unambiguous). */
function formatClock12(isoLocal: string): string {
  const t = isoLocal.indexOf("T");
  const timePart = t >= 0 ? isoLocal.slice(t + 1) : isoLocal;
  const [hStr, mStr] = timePart.split(":");
  let h = parseInt(hStr, 10);
  if (!Number.isFinite(h)) return timePart;
  h = h % 12;
  if (h === 0) h = 12;
  return `${h}:${mStr ?? "00"}`;
}

/** Melbourne-microcopy summary of the nowcast: "rain in 20 min, done by
 *  3:40", "rain easing in 25 min", "dry for the next 90 min". Null when
 *  there isn't a usable nowcast to summarize. */
function buildRainSummary(points: NowcastPoint[]): string | null {
  if (points.length === 0) return null;
  const wet = points.map((p) => p.precipMmHr > RAIN_THRESHOLD_MM_HR);
  if (!wet.some(Boolean)) return "dry for the next 90 min";

  if (wet[0]) {
    const endIdx = wet.findIndex((w, i) => i > 0 && !w);
    if (endIdx === -1) return "rain for the next 90 min";
    return `rain easing in ${points[endIdx].minutesFromNow} min`;
  }

  const startIdx = wet.findIndex(Boolean);
  const startPoint = points[startIdx];
  let endIdx = -1;
  for (let i = startIdx + 1; i < wet.length; i++) {
    if (!wet[i]) {
      endIdx = i;
      break;
    }
  }
  if (endIdx === -1) return `rain in ${startPoint.minutesFromNow} min`;
  return `rain in ${startPoint.minutesFromNow} min, done by ${formatClock12(points[endIdx].iso)}`;
}

function buildRain(points: NowcastPoint[], hourly: RawHourly, nowIso: string | null): WeatherRain {
  return {
    nowcast: points.map(({ minutesFromNow, precipMmHr }) => ({ minutesFromNow, precipMmHr })),
    hours: buildHours(hourly, nowIso),
    summary: buildRainSummary(points),
  };
}

// --- UV and air quality -------------------------------------------------------

/** Minutes after midnight from the clock part of an Open-Meteo naive local timestamp. */
function minutesOf(iso: string | null): number | null {
  const m = iso?.match(/T(\d{2}):(\d{2})/);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** en-AU 12-hour, "12:30 pm". */
function clock12(totalMin: number): string {
  const h24 = Math.floor(totalMin / 60) % 24;
  return `${h24 % 12 || 12}:${String(totalMin % 60).padStart(2, "0")} ${h24 >= 12 ? "pm" : "am"}`;
}

/** Solar noon (sunrise/sunset midpoint) rounded to 15 min: the UV peak, since the hourly block is only a 13-hour window. */
function peakTime(day: WeatherDay | undefined): string | null {
  const rise = minutesOf(day?.sunrise ?? null);
  const set = minutesOf(day?.sunset ?? null);
  return rise === null || set === null || set <= rise ? null : clock12(Math.round((rise + set) / 2 / 15) * 15);
}

/** The peak UV of today until today's sunset, then of tomorrow; null when the value is unusable. */
function buildUv(raw: RawDaily, days: WeatherDay[], nowIso: string | null): WeatherUv | null {
  const sunsetMs = Date.parse(days[0]?.sunset ?? "");
  const nowMs = nowIso ? Date.parse(nowIso) : NaN;
  const i = Number.isFinite(sunsetMs) && Number.isFinite(nowMs) && nowMs >= sunsetMs ? 1 : 0;
  const v = raw.uv_index_max?.[i];
  if (typeof v !== "number" || !(v >= 0 && v <= 25)) return null;
  return { day: i === 1 ? "tomorrow" : "today", peak: Math.round(v), peakAt: peakTime(days[i]) };
}

/** Keyless second call; any failure is null (the forecast never depends on it). */
async function fetchAir(cfg: DisplayConfig): Promise<WeatherAir | null> {
  const url =
    "https://air-quality-api.open-meteo.com/v1/air-quality" +
    `?latitude=${cfg.lat}&longitude=${cfg.lon}&current=european_aqi&timezone=${encodeURIComponent(cfg.timezone)}`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" });
    if (!res.ok) return null;
    const v = (await readJsonCapped<{ current?: { european_aqi?: unknown } }>(res, 64 * 1024))?.current?.european_aqi;
    return typeof v === "number" && Number.isFinite(v) && v >= 0 ? { index: Math.round(v) } : null;
  } catch {
    return null;
  }
}

export async function getWeather(): Promise<WeatherResponse> {
  const cfg = displayConfig();
  if (!cfg) return { status: "unconfigured", detail: unconfiguredDetail(WEATHER_UNCONFIGURED_DETAIL) };
  const key = `${cfg.lat},${cfg.lon},${cfg.timezone}`;
  const airP = cachedAir(key, async () => {
    const a = await fetchAir(cfg);
    if (a) lastAir = { key, at: clock(), air: a };
    return a;
  });
  // A good air value under 2 h old stands in for a failed refresh and spares the request the air wait (the refresh runs on, one at a time, in cachedAir).
  const good = lastAir && lastAir.key === key && clock() - lastAir.at < AIR_STALE_MS ? lastAir.air : null;
  const [w, air] = await Promise.all([cachedWeather(key, async () => {
    const { w: f, nowIso, points } = await fetchWeather(cfg);
    if (f.status === "ok") lastForecast = { key, at: clock(), w: f, nowIso, points };
    else if (lastForecast && lastForecast.key === key && clock() - lastForecast.at < AIR_STALE_MS) return staleForecast(cfg, lastForecast);
    return f;
  }), good ?? airP]);
  if (w.status !== "ok") return w;
  // A cached forecast can be 10 min old; the sun is cheap, so every reply carries the sun for now.
  const sun = lastForecast && lastForecast.key === key ? sunNow(cfg, lastForecast) : w.sun;
  return { ...w, sun, air };
}

/** The sun for now over a forecast fetched earlier: today's sunrise and sunset, and the feed's clock moved on by the elapsed time. */
function sunNow(cfg: DisplayConfig, last: NonNullable<typeof lastForecast>): WeatherSun {
  const today = localDateString(cfg.timezone, new Date(clock()));
  const day = last.w.days.find((d) => d.date === today) ?? last.w.days[0]; // days[0] is yesterday after midnight
  return buildSun(cfg, last.nowIso, day?.sunrise ?? null, day?.sunset ?? null, new Date(clock()), clock() - last.at);
}

/** The cached forecast for a failed refresh: sun for now, and only the nowcast buckets still ahead (minutesFromNow re-based, summary rebuilt). */
function staleForecast(cfg: DisplayConfig, last: NonNullable<typeof lastForecast>): WeatherOk {
  const elapsedMin = (clock() - last.at) / 60000;
  // A 15-min bucket stays while it still covers now; it re-bases to 0 like the fresh path's current bucket.
  const points = last.points.filter((p) => p.minutesFromNow + 15 > elapsedMin).map((p) => ({ ...p, minutesFromNow: Math.max(0, Math.round(p.minutesFromNow - elapsedMin)) }));
  const { w } = last;
  return {
    ...w,
    sun: sunNow(cfg, last),
    rain: { ...w.rain, nowcast: points.map(({ minutesFromNow, precipMmHr }) => ({ minutesFromNow, precipMmHr })), summary: buildRainSummary(points) },
    stale: true,
  };
}

async function fetchWeather(cfg: DisplayConfig): Promise<{ w: WeatherResponse; nowIso: string | null; points: NowcastPoint[] }> {
  const fail = (w: WeatherResponse) => ({ w, nowIso: null, points: [] });

  const url =
    "https://api.open-meteo.com/v1/forecast" +
    `?latitude=${cfg.lat}&longitude=${cfg.lon}` +
    "&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,precipitation,wind_speed_10m,cloud_cover" +
    "&minutely_15=precipitation" +
    "&hourly=precipitation_probability,precipitation" +
    "&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset,uv_index_max" +
    `&forecast_days=5&forecast_minutely_15=8&forecast_hours=13&timezone=${encodeURIComponent(cfg.timezone)}`;

  let res: Response;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" });
  } catch (e) {
    return fail({ status: "unreachable", detail: isTimeout(e) ? `Open-Meteo did not respond within ${TIMEOUT_MS / 1000}s.` : "Open-Meteo is not reachable." });
  }
  if (!res.ok) return fail({ status: "unreachable", detail: `Open-Meteo returned HTTP ${res.status}.` });

  let body: unknown;
  try {
    body = await readJsonCapped<unknown>(res, 2 * 1024 * 1024);
  } catch {
    return fail({ status: "unreachable", detail: "Open-Meteo returned a non-JSON response." });
  }
  const b = (body ?? {}) as {
    current?: RawCurrent;
    daily?: RawDaily;
    minutely_15?: RawMinutely15;
    hourly?: RawHourly;
  };

  const days = mapDaily(b.daily ?? {});
  const nowIso = strOrNull(b.current?.time);
  const points = buildNowcastPoints(b.minutely_15 ?? {}, nowIso);

  const data: WeatherResponse = {
    status: "ok",
    place: cfg.place,
    current: mapCurrent(b.current ?? {}),
    days,
    sun: buildSun(cfg, nowIso, days[0]?.sunrise ?? null, days[0]?.sunset ?? null),
    rain: buildRain(points, b.hourly ?? {}, nowIso),
    uv: buildUv(b.daily ?? {}, days, nowIso),
  };
  return { w: data, nowIso, points };
}
