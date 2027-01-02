/** What a wild clock face draws from (WILD-SHAPE section 4). Pure: node tests load this. */
import { formatWallClock } from "./format.ts";
import { sunAt } from "./kiosk/sunroom-sun.ts";
import type { KioskWeatherOk } from "./kiosk-client.ts";
import { conditionWord } from "./kiosk-weather-fx.ts";
import { sunroomIsDark } from "./sunroom-light.ts";

export type SceneSky = "clear" | "partly" | "cloudy" | "rain" | "fog" | "storm" | "snow";

export interface SceneDay {
  h: string;
  m: string;
  per: string;
  date: Date;
  minute: number;
  dark: boolean;
  /** By day 0 sunrise to 1 sunset; by night the share of the night gone (a symbol, not a phase). */
  sun01: number;
  elevation: number;
  sky: SceneSky;
  windy: boolean;
  temp: string | null;
  word: string | null;
}

/** The feed's reading, with the fields the kiosk client type leaves out. */
export type SceneWeather = KioskWeatherOk & { current?: { tempC?: number | null; label?: string } };

const SKY: Record<string, SceneSky> = {
  clear: "clear",
  "partly-cloudy": "partly",
  cloudy: "cloudy",
  fog: "fog",
  drizzle: "rain",
  rain: "rain",
  showers: "rain",
  snow: "snow",
  thunderstorm: "storm",
};
const WINDY_KMH = 30;

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** `minutes` is how long ago the feed's sun was read, from the shared sunroom clock. No weather: cloudy, which claims least. */
export function sceneDay(now: number, ok: SceneWeather | null, minutes: number): SceneDay {
  const date = new Date(now);
  const { time, period } = formatWallClock(date);
  const [h, m] = time.split(":");
  const minute = date.getHours() * 60 + date.getMinutes();
  const current = ok?.current;
  const tempC = current?.tempC;
  const byClock = clamp01((minute - 360) / 750);
  let dark = minute < 360 || minute > 1110;
  let sun01 = byClock;
  let elevation = dark ? -10 : Math.sin(byClock * Math.PI) * 74;
  if (ok?.sun) {
    const at = sunAt(ok.sun, minutes);
    dark = sunroomIsDark(at);
    elevation = at.elevationDeg;
    sun01 = dark ? clamp01(((at.hourAngleDeg + 360) % 360 - 100) / 160) : Math.round(ok.sun.progress01 * 60) / 60;
  }
  return {
    h,
    m,
    per: period,
    date,
    minute,
    dark,
    sun01,
    elevation,
    sky: SKY[current?.code ?? ""] ?? "cloudy",
    windy: (current?.windKmh ?? 0) >= WINDY_KMH,
    // + 0 turns -0 into 0.
    temp: tempC == null ? null : `${String(Math.round(tempC) + 0).replace("-", "\u2212")}°`,
    word: current?.label ? conditionWord(current.label) : null,
  };
}

/** Landscape and at least 900 x 600; anything smaller keeps Upright. */
export const sceneFits = (vw: number, vh: number) => vw >= 900 && vh >= 600 && vw > vh;

const LONG = new Intl.DateTimeFormat("en-AU", { weekday: "long", day: "numeric", month: "long" });

/** The first of the three lengths that fits at full size; never shrunk or cut. */
export function pickDate(date: Date, fits: (text: string) => boolean): string {
  const parts = LONG.formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  const [week, day, month] = [get("weekday"), get("day"), get("month")];
  const forms = [`${week} ${day} ${month}`, `${week.slice(0, 3)} ${day} ${month}`, `${week.slice(0, 3)} ${day} ${month.slice(0, 3)}`];
  return forms.find(fits) ?? forms[2];
}

type Feed = "loading" | "ready" | "ready-stale" | "unreachable-empty" | "unconfigured";

/** A dead feed reads "loading" again on every retry: that is not an answer, so the last one stands. */
export const settled = <T extends string>(last: T, next: T): T => (next === "loading" ? last : next);

export type NoteKind = "server" | "bins" | "weather" | "briefing" | "headline";

/** The ledge's one line, first match wins: server trouble, bins tonight, old weather, briefing, headline; the two serious
 *  ones join. A feed past its max age turns "unreachable-empty", which must still be said: a dead feed never looks healthy. */
export function noteFor(s: { server: Feed; weather: Feed; bins: string | null; briefing: string | null; headline: string | null }): { text: string; trouble: boolean; kind: NoteKind } | null {
  const server = s.server === "unreachable-empty" ? "Server unreachable" : s.server === "ready-stale" ? "Server status is old" : null;
  const weather = s.weather === "unreachable-empty" ? "Weather unreachable" : s.weather === "ready-stale" ? "Weather is old" : null;
  // Only "Weather is old" is short enough to join: "Weather unreachable" overruns the 448 px note at 20 px.
  if (server) return { text: weather === "Weather is old" ? `${server} · ${weather}` : server, trouble: true, kind: "server" };
  const [kind, text] = ([["bins", s.bins], ["weather", weather], ["briefing", s.briefing], ["headline", s.headline]] as const).find(([, t]) => t) ?? [];
  return kind && text ? { text, trouble: false, kind } : null;
}

/** The note's insets: equal, so it centres on the screen, when that leaves its 448 px; otherwise between the clusters. */
export function noteInsets(from: number, right: number, width: number): { left: number; right: number } {
  const both = Math.max(from, right) + 12;
  return width - 2 * both >= 448 ? { left: both, right: both } : { left: from + 12, right: right + 12 };
}
