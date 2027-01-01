import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, it } from "node:test";
import { getWeather, setWeatherClock, type WeatherOk } from "./weather.ts";

// H201-1: a failed forecast fetch serves the last good forecast for under 2 h, marked stale.
const realFetch = globalThis.fetch;
let dir = "";
let forecastDown = false;
const baseDaily = { time: ["2026-11-15"], sunrise: ["2026-11-15T05:55"], sunset: ["2026-11-15T19:25"] };
let fixtureDaily: object = baseDaily;
let fixtureNow = "2026-11-15T18:30";

before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "nw-fc-stale-"));
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ display: { lat: -31, lon: 151, place: "Staleville", timezone: "Australia/Sydney" } }));
  process.env.DATA_DIR = dir;
  globalThis.fetch = (async (input: unknown) => {
    if (String(input).startsWith("https://air-quality-api.open-meteo.com/")) return new Response("{}", { status: 500 });
    if (forecastDown) return new Response("nope", { status: 503 });
    return new Response(JSON.stringify({ current: { time: fixtureNow, temperature_2m: 18 }, daily: fixtureDaily, minutely_15: { time: ["2026-11-15T18:30", "2026-11-15T18:45", "2026-11-15T19:00", "2026-11-15T19:15", "2026-11-15T19:30"], precipitation: [0.5, 0.5, 0, 0, 0.3] }, hourly: {} }));
  }) as typeof fetch;
});
after(() => {
  globalThis.fetch = realFetch;
  fs.rmSync(dir, { recursive: true, force: true });
});

it("serves the last good forecast as stale after the TTL, then unreachable past 2 h", async () => {
  let t = 10 * 3_600_000;
  setWeatherClock(() => t);
  const first = (await getWeather()) as WeatherOk;
  assert.equal(first.status, "ok");
  assert.equal(first.stale, undefined);

  forecastDown = true;
  t += 11 * 60_000; // past the 10 min TTL
  const stale = (await getWeather()) as WeatherOk;
  assert.equal(stale.status, "ok");
  assert.equal(stale.stale, true);
  assert.equal(stale.place, "Staleville");

  t += 2 * 3_600_000; // the last good forecast is now over 2 h old
  assert.equal((await getWeather()).status, "unreachable");
});

it("the 2 h limit counts from the last good fetch; a stale serve does not move it", async () => {
  forecastDown = false;
  let t = 100 * 3_600_000;
  setWeatherClock(() => t);
  assert.equal((await getWeather() as WeatherOk).stale, undefined); // good fetch at t0
  forecastDown = true;
  t += 119 * 60_000; // 1 h 59 m
  const s = (await getWeather()) as WeatherOk;
  assert.equal(s.status, "ok");
  assert.equal(s.stale, true);
  t += 2 * 60_000; // 2 h 01 m after the ORIGINAL good fetch
  assert.equal((await getWeather()).status, "unreachable");
});

// H205-1: the stale payload's sun and nowcast move on with the clock instead of freezing at the fetch.
it("a stale serve 90 min on has the sun for the new time and no past nowcast", async () => {
  forecastDown = false;
  let t = Date.UTC(2026, 10, 15, 7, 30); // 18:30 AEDT, before sunset
  setWeatherClock(() => t);
  const fresh = (await getWeather()) as WeatherOk;
  assert.equal(fresh.sun.phase, "day");
  assert.ok(fresh.rain.nowcast.length > 0);
  forecastDown = true;
  t += 90 * 60_000;
  const stale = (await getWeather()) as WeatherOk;
  assert.equal(stale.stale, true);
  forecastDown = false;
  t += 60_000; // a fresh fetch a minute later is the reference sun
  const ref = (await getWeather()) as WeatherOk;
  assert.notEqual(stale.sun.phase, fresh.sun.phase);
  assert.ok(Math.abs(stale.sun.elevationDeg - ref.sun.elevationDeg) < 0.5);
  assert.ok(stale.sun.progress01 > fresh.sun.progress01);
  assert.deepEqual(stale.rain.nowcast, []);
  assert.equal(stale.rain.summary, null);
});

it("a stale serve 20 min on keeps the buckets still ahead, re-based to now", async () => {
  forecastDown = false;
  let t = Date.UTC(2026, 10, 16, 7, 30);
  setWeatherClock(() => t);
  await getWeather();
  forecastDown = true;
  t += 20 * 60_000;
  const stale = (await getWeather()) as WeatherOk;
  assert.equal(stale.stale, true);
  assert.deepEqual(stale.rain.nowcast.map((n) => n.minutesFromNow), [0, 10, 25, 40]); // the 18:45 bucket still covers 18:50, so it stays as 0 (the fresh path does the same)
  assert.ok(stale.rain.nowcast[0].precipMmHr > 0);
});

// H205 fix 1: after midnight the stale sun uses the day dated today, not days[0] (yesterday).
it("a stale serve past midnight rebuilds the sun from the new day", async () => {
  forecastDown = false;
  fixtureNow = "2026-11-17T23:50";
  fixtureDaily = { time: ["2026-11-17", "2026-11-18"], sunrise: ["2026-11-17T05:55", "2026-11-18T05:54"], sunset: ["2026-11-17T19:25", "2026-11-18T19:26"] };
  let t = Date.UTC(2026, 10, 17, 12, 50); // 23:50 AEDT on the 17th
  setWeatherClock(() => t);
  try {
    await getWeather();
    forecastDown = true;
    t += 30 * 60_000; // 00:20 on the 18th
    const stale = (await getWeather()) as WeatherOk;
    assert.equal(stale.stale, true);
    assert.equal(stale.sun.progress01, 0); // the 18th's sunrise is still ahead; yesterday's sunset would clamp this to 1
  } finally {
    fixtureNow = "2026-11-15T18:30";
    fixtureDaily = baseDaily;
  }
});

it("C: a cached reply carries the sun for now, with next 15 min ahead", async () => {
  forecastDown = false;
  let t = Date.UTC(2027, 0, 5, 7);
  setWeatherClock(() => t);
  const first = (await getWeather()) as WeatherOk;
  assert.equal(first.stale, undefined, "fresh at start");
  t += 9 * 60_000; // inside the 10 min TTL: same cached forecast
  const cached = (await getWeather()) as WeatherOk;
  assert.equal(cached.stale, undefined);
  assert.ok(Math.abs(cached.sun.hourAngleDeg - first.sun.hourAngleDeg - 2.25) < 0.05, `sun is ${cached.sun.hourAngleDeg - first.sun.hourAngleDeg} deg on`);
  t += 15 * 60_000;
  const later = (await getWeather()) as WeatherOk;
  assert.ok(first.sun.next && Number.isFinite(first.sun.next.elevationDeg) && Number.isFinite(first.sun.next.azimuthDeg), "next missing");
  t = Date.UTC(2027, 0, 5, 7) + 15 * 60_000;
  const ahead = (await getWeather()) as WeatherOk;
  assert.ok(Math.abs(first.sun.next.elevationDeg - ahead.sun.elevationDeg) < 0.01);
  assert.ok(later.sun);
});
