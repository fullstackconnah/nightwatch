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

before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "nw-fc-stale-"));
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ display: { lat: -31, lon: 151, place: "Staleville", timezone: "Australia/Sydney" } }));
  process.env.DATA_DIR = dir;
  globalThis.fetch = (async (input: unknown) => {
    if (String(input).startsWith("https://air-quality-api.open-meteo.com/")) return new Response("{}", { status: 500 });
    if (forecastDown) return new Response("nope", { status: 503 });
    return new Response(JSON.stringify({ current: { time: "2026-11-15T10:00", temperature_2m: 18 }, daily: { time: ["2026-11-15"] }, minutely_15: {}, hourly: {} }));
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
