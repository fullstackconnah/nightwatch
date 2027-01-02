// W1a: the wild clocks' day (ids, data and fallbacks, fit, date).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { KIOSK_CLOCK_FACES, WILD_FACES, wildFaceOverride } from "./kiosk-clock-face.ts";
import { pickDate, noteFor, noteInsets, settled, sceneDay, sceneFits } from "./kiosk-scene-day.ts";
import type { KioskWeatherOk } from "./kiosk-client.ts";

const at = (h: number, m = 0) => new Date(2027, 0, 2, h, m).getTime();
const sun = (over = {}) => ({ progress01: 0.5, elevationDeg: 60, hourAngleDeg: 0, ...over });
const weather = (over: Record<string, unknown> = {}, s: Record<string, unknown> = {}) =>
  ({ status: "ok", current: { tempC: 31.4, code: "clear", label: "Clear", windKmh: 10, ...over }, sun: sun(s) }) as unknown as KioskWeatherOk;

describe("ids (A)", () => {
  it("puts every shipped wild face in the picker's one list", () => {
    assert.deepEqual([...WILD_FACES], ["blinds", "heron", "cursor", "ripe", "tailwind", "lastlight", "phase", "track08"]);
    for (const id of WILD_FACES) assert.ok((KIOSK_CLOCK_FACES as readonly string[]).includes(id));
  });
  it("reads ?face= as a page override for wild ids only", () => {
    assert.equal(wildFaceOverride("?theme=sunroom&face=blinds"), "blinds");
    for (const s of ["", "?face=lean", "?face=nope"]) assert.equal(wildFaceOverride(s), null);
  });
});

describe("sceneDay (B)", () => {
  it("reads time, sun, sky, temperature and word", () => {
    const d = sceneDay(at(10, 8), weather(), 0);
    assert.deepEqual([d.h, d.m, d.per, d.minute], ["10", "08", "AM", 608]);
    assert.deepEqual([d.sky, d.windy, d.temp, d.word, d.dark], ["clear", false, "31°", "clear", false]);
    assert.equal(d.sun01, 0.5);
  });
  it("is windy from 30 km/h", () => {
    assert.equal(sceneDay(at(10), weather({ windKmh: 29 }), 0).windy, false);
    assert.equal(sceneDay(at(10), weather({ windKmh: 30 }), 0).windy, true);
    assert.equal(sceneDay(at(10), weather({ windKmh: null }), 0).windy, false);
  });
  it("maps every weather code to a sky", () => {
    const map = { clear: "clear", "partly-cloudy": "partly", cloudy: "cloudy", fog: "fog", drizzle: "rain", rain: "rain", showers: "rain", snow: "snow", thunderstorm: "storm" };
    for (const [code, sky] of Object.entries(map)) assert.equal(sceneDay(at(10), weather({ code }), 0).sky, sky, code);
  });
  it("with no weather is cloudy, blank and lit by the clock", () => {
    const d = sceneDay(at(12, 15), null, 0);
    assert.deepEqual([d.sky, d.temp, d.word, d.windy, d.dark], ["cloudy", null, null, false, false]);
    assert.equal(d.sun01, (735 - 360) / 750);
    assert.equal(sceneDay(at(5, 59), null, 0).dark, true);
    assert.equal(sceneDay(at(18, 31), null, 0).dark, true);
  });
  it("leaves out a missing temperature and writes a true minus", () => {
    assert.equal(sceneDay(at(10), weather({ tempC: null }), 0).temp, null);
    assert.equal(sceneDay(at(10), weather({ tempC: -11.6 }), 0).temp, "\u221212°");
    assert.equal(sceneDay(at(10), weather({ tempC: -0.2 }), 0).temp, "0°");
  });
  it("steps the sun to sixtieths of the day", () => {
    assert.equal(sceneDay(at(10), weather({}, { progress01: 0.5061 }), 0).sun01, 30 / 60);
  });
  it("walks the night share across midnight from the hour angle", () => {
    const night = (hourAngleDeg: number) => sceneDay(at(23), weather({}, { elevationDeg: -40, hourAngleDeg }), 0);
    assert.equal(night(100).dark, true);
    assert.equal(night(100).sun01, 0);
    assert.equal(night(180).sun01, 0.5);
    assert.equal(night(-180).sun01, 0.5);
    assert.equal(night(-100).sun01, 1);
  });
});

describe("fit and date (B)", () => {
  it("shows a scene on a landscape of 900 x 600 or more", () => {
    assert.equal(sceneFits(1180, 820), true);
    assert.equal(sceneFits(1024, 768), true);
    assert.equal(sceneFits(899, 700), false);
    assert.equal(sceneFits(1000, 599), false);
    assert.equal(sceneFits(900, 900), false);
  });
  it("steps the date down and never cuts it", () => {
    const date = new Date(2026, 8, 30);
    const max = (n: number) => (s: string) => s.length <= n;
    assert.equal(pickDate(date, max(99)), "Wednesday 30 September");
    assert.equal(pickDate(date, max(20)), "Wed 30 September");
    assert.equal(pickDate(date, max(10)), "Wed 30 Sep");
    assert.equal(pickDate(date, max(1)), "Wed 30 Sep");
  });
});

describe("noteFor: the one line on the ledge", () => {
  const all = { server: "ready", weather: "ready", bins: "Bins out", briefing: "Brief", headline: "Head" } as const;
  const text = (over: object) => noteFor({ ...all, ...over })?.text ?? null;
  it("takes the first of server, bins, weather, briefing, headline", () => {
    assert.equal(text({ server: "unreachable-empty" }), "Server unreachable");
    assert.equal(text({ server: "ready-stale" }), "Server status is old");
    assert.equal(text({ weather: "ready-stale" }), "Bins out");
    assert.equal(text({ weather: "ready-stale", bins: null }), "Weather is old");
    assert.equal(text({ bins: null }), "Brief");
    assert.equal(text({ bins: null, briefing: null }), "Head");
  });
  it("joins the two serious ones, and counts a weather feed that died altogether", () => {
    assert.equal(text({ server: "ready-stale", weather: "ready-stale" }), "Server status is old · Weather is old");
    assert.equal(text({ bins: null, weather: "unreachable-empty" }), "Weather unreachable");
    assert.equal(text({ server: "unreachable-empty", weather: "ready-stale" }), "Server unreachable · Weather is old");
    // too long for the 448 px note at 20 px: the server part alone
    assert.equal(text({ server: "ready-stale", weather: "unreachable-empty" }), "Server status is old");
    assert.equal(text({ server: "unreachable-empty", weather: "unreachable-empty" }), "Server unreachable");
  });
  it("says nothing with nothing to say, and nothing for a feed still loading or never set up", () => {
    assert.equal(noteFor({ server: "loading", weather: "unconfigured", bins: null, briefing: null, headline: null }), null);
    assert.equal(noteFor({ server: "ready", weather: "loading", bins: null, briefing: "", headline: null }), null);
  });
  it("names the kind, for the icon", () => {
    const kind = (over: object) => noteFor({ ...all, ...over })?.kind;
    assert.equal(kind({ server: "ready-stale" }), "server");
    assert.equal(kind({}), "bins");
    assert.equal(kind({ bins: null, weather: "ready-stale" }), "weather");
    assert.equal(kind({ bins: null }), "briefing");
    assert.equal(kind({ bins: null, briefing: null }), "headline");
  });
  it("marks only server trouble for the announcement", () => {
    assert.equal(noteFor({ ...all, server: "ready-stale" })?.trouble, true);
    assert.equal(noteFor({ ...all, bins: null, weather: "ready-stale" })?.trouble, false);
  });
});

describe("noteInsets: on the screen's centre when 448 px are free there", () => {
  it("takes the larger cluster on both sides, else sits between the two", () => {
    for (const [from, right, width, want] of [
      [200, 0, 1180, { left: 212, right: 212 }],
      [200, 300, 1180, { left: 312, right: 312 }],
      [354, 354, 1180, { left: 366, right: 366 }], // exactly 448 left
      [355, 100, 1180, { left: 367, right: 112 }],
      [300, 0, 1024, { left: 312, right: 12 }],
    ] as const) assert.deepEqual(noteInsets(from, right, width), want, `${from} ${right} ${width}`);
  });
});

describe("settled: a retry is not an answer", () => {
  it("holds the last one through loading, and lets the first load read as loading", () => {
    assert.equal(settled("loading", "loading"), "loading");
    assert.equal(settled("unreachable-empty", "loading"), "unreachable-empty");
    assert.equal(settled("unreachable-empty", "ready"), "ready");
  });
});
