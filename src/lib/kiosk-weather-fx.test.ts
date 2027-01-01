import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  conditionWord,
  isNightGlyph,
  FLASH_PEAK_ALPHA,
  PUDDLE,
  RAIN_ZONE_SLOT,
  cloudTexel,
  easeFade,
  easeWet,
  fillStep,
  nearZone,
  pickBirth,
  rainDrained,
  splashEdges,
  WX_PRESETS,
  applyWxPreview,
  effectiveMmHr,
  flashEnvelope,
  flashPeakDeltaL,
  leanAt,
  PULSE2_OFFSET_MS,
  puddleParams,
  rainBand,
  stepStrikes,
  rainParams,
  sampleStreak,
  hasGlanceZones,
  ringSpawnOk,
  zoneMask,
  type RainBand,
  type WetBand,
} from "./kiosk-weather-fx.ts";
import { SUNROOM_STOPS, sunroomStateAt } from "./sunroom-light.ts";
import { AUTO_OFF, HA_STATES, ROUTES } from "../../scripts/fixtures/kiosk/fixtures.mjs";

/** Small seeded PRNG so the sampled tests are reproducible. */
function mulberry32(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const BANDS: WetBand[] = ["drizzle", "light", "moderate", "heavy"];

function rgb(hex: string): [number, number, number] {
  const n = parseInt(hex.replace("#", ""), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
const lin = (c: number) => {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const lum = ([r, g, b]: number[]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
const contrast = (a: number[], b: number[]) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
/** Alpha blend in sRGB space, which is what the framebuffer does. */
const over = (ground: number[], hex: string, a: number) => {
  const c = rgb(hex);
  return ground.map((g, i) => g * (1 - a) + c[i] * a) as [number, number, number];
};

const GLOW = "#ecf2fc";
const STREAK = { dark: "#ecf2fc", light: "#283448" };

/** Every ground the sunroom can show: the six stops, then a sweep of the
 *  weathered ramp at full cloud and full rain. Mid-crossing states are skipped
 *  because no ink clears AA there at all (sunroomStateAt documents the band). */
function grounds() {
  const out: Array<{ name: string; bg: string; ink: string; inkDim: string; dark: boolean }> = [];
  SUNROOM_STOPS.forEach((s, i) => {
    out.push({ name: s.name, bg: s.palette.bg, ink: s.palette.ink, inkDim: s.palette.inkDim, dark: !!s.dark });
    for (const k of [0, 0.5]) {
      const st = sunroomStateAt(i + k, { cloud01: 1, rain01: 1 });
      if (!st.crossing) out.push({ name: `${s.name}+${k}/wet`, bg: st.palette.bg, ink: st.palette.ink, inkDim: st.palette.inkDim, dark: st.isDark });
    }
  });
  return out;
}

describe("rainBand", () => {
  it("maps rates and the condition-code floor", () => {
    assert.equal(rainBand(0, "clear"), "none");
    assert.equal(rainBand(0.3, "clear"), "drizzle");
    assert.equal(rainBand(1.2, "clear"), "light");
    assert.equal(rainBand(4, "clear"), "moderate");
    assert.equal(rainBand(12, "clear"), "heavy");
    assert.equal(rainBand(0, "rain"), "light");
    assert.equal(rainBand(0, "showers"), "light");
    assert.equal(rainBand(0, "thunderstorm"), "moderate");
    assert.equal(rainBand(0, "drizzle"), "drizzle");
    assert.equal(rainBand(0, "snow"), "none");
    assert.equal(rainBand(1.2, "snow"), "none");
    assert.equal(rainBand(12, "snow"), "none");
    assert.equal(rainBand(NaN, "clear"), "none");
  });
  it("never lowers a band the rate already earned", () => {
    assert.equal(rainBand(12, "drizzle"), "heavy");
    assert.equal(rainBand(4, "rain"), "moderate");
  });
});

describe("rainParams", () => {
  it("counts per band at the reference size, capped at 400", () => {
    const counts = BANDS.map((b) => rainParams(b, 0, 1180, 820).count);
    assert.deepEqual(counts, [70, 140, 240, 380]);
    for (const b of BANDS) assert.equal(rainParams(b, 0, 2732, 2048).count <= 400, true);
    assert.equal(rainParams("heavy", 0, 2732, 2048).count, 400);
  });
  it("day streaks are dark enough to read across a room (about 6% dip)", () => {
    assert.deepEqual(BANDS.map((b) => rainParams(b, 0, 1180, 820).alphaNear.light), [0.11, 0.15, 0.17, 0.19]);
    assert.deepEqual(BANDS.map((b) => rainParams(b, 0, 1180, 820).alphaNear.dark), [0.08, 0.11, 0.13, 0.14]);
  });
  it("base length covers one frame step", () => {
    for (const b of BANDS) {
      const p = rainParams(b, 0, 1180, 820);
      assert.ok(p.lengthNear >= p.speedNear / 30);
    }
  });
  it("every sampled streak is at least one 30fps step long, after jitter", () => {
    const rng = mulberry32(7);
    for (const b of BANDS) {
      const p = rainParams(b, 20, 1180, 820);
      for (let i = 0; i < 1000; i++) {
        const s = sampleStreak(p, b, rng);
        assert.ok(s.length >= s.speed / 30, `${b}: len ${s.length} < speed/30 ${s.speed / 30}`);
      }
    }
  });
  it("drizzle has only far and mid streaks, half each", () => {
    const rng = mulberry32(3);
    const p = rainParams("drizzle", 0, 1180, 820);
    const seen = new Set<string>();
    for (let i = 0; i < 400; i++) seen.add(sampleStreak(p, "drizzle", rng).depth);
    assert.deepEqual([...seen].sort(), ["far", "mid"]);
  });
  it("drizzle's row is the mid band and far is that row x the far factors", () => {
    const rng = mulberry32(5);
    const p = rainParams("drizzle", 0, 1180, 820);
    for (let i = 0; i < 400; i++) {
      const s = sampleStreak(p, "drizzle", rng);
      const base = s.depth === "mid" ? 420 : 420 * 0.55;
      assert.ok(s.speed >= base * 0.85 - 1e-9 && s.speed <= base * 1.15 + 1e-9, `${s.depth} speed ${s.speed}`);
      assert.equal(s.aMult, s.depth === "mid" ? 1 : 0.45);
      assert.equal(s.width, 1);
    }
  });
});

describe("lean", () => {
  it("scales with wind and caps at 25 degrees", () => {
    assert.equal(rainParams("light", 0, 1180, 820).leanDeg, 0);
    assert.equal(rainParams("light", 50, 1180, 820).leanDeg, 25);
    assert.equal(rainParams("light", 120, 1180, 820).leanDeg, 25);
  });
  it("lean plus wobble never exceeds 29 degrees, at any time", () => {
    const p = rainParams("heavy", 120, 1180, 820);
    assert.ok(p.leanDeg + p.wobbleDeg <= 29);
    for (let t = 0; t < 120; t += 0.37) assert.ok(leanAt(p, t) <= 29 && leanAt(p, t) >= 21);
  });
});

/** Drives the renderer's strike scheduler at 30 fps, toggling the storm off for
 *  a while mid-run, and returns every strike it started. */
function runStrikes(seed: number, durationMs: number, firstAt?: number) {
  const rng = mulberry32(seed);
  const clock = { nextAt: Infinity, firstUsed: false };
  const out: Array<{ at: number; hold: number; double: boolean }> = [];
  for (let now = 0; now < durationMs; now += 33) {
    const storm = !(now > 100_000 && now < 130_000);
    const s = stepStrikes(clock, now, storm, rng, firstAt);
    if (s) out.push(s);
  }
  return out;
}
describe("lightning", () => {
  it("keeps strikes 8s apart and at most 2 pulses in any second", () => {
    for (const firstAt of [undefined, 1500]) {
      const strikes = runStrikes(42, 600_000, firstAt);
      assert.ok(strikes.length > 10);
      for (let i = 1; i < strikes.length; i++) assert.ok(strikes[i].at - strikes[i - 1].at >= 8000);
      const starts = strikes.flatMap((s) => (s.double ? [s.at, s.at + PULSE2_OFFSET_MS] : [s.at]));
      for (const t of starts) assert.ok(starts.filter((u) => u >= t && u < t + 1000).length <= 2);
    }
  });
  it("fires the preview's first strike once, at its time, as a single long pulse", () => {
    const strikes = runStrikes(1, 600_000, 1500);
    assert.ok(strikes[0].at >= 1500 && strikes[0].at < 1500 + 33);
    assert.deepEqual([strikes[0].hold, strikes[0].double], [500, false]);
    assert.equal(strikes.filter((s) => s.hold === 500).length, 1);
    assert.ok(strikes.slice(1).every((s) => s.hold === 60));
  });
  it("starts nothing while the storm is off", () => {
    const clock = { nextAt: Infinity, firstUsed: false };
    for (let now = 0; now < 60_000; now += 33) assert.equal(stepStrikes(clock, now, false, mulberry32(3), 0), null);
    assert.equal(clock.nextAt, Infinity);
  });
  it("envelope stays in 0..1 and ends", () => {
    for (const opts of [{}, { double: true }, { hold: 500 }]) {
      for (let t = 0; t < 3000; t += 10) {
        const v = flashEnvelope(t, opts);
        assert.ok(v >= 0 && v <= 1);
      }
      assert.equal(flashEnvelope(3000, opts), 0);
    }
    assert.equal(flashEnvelope(400, { hold: 500 }), 1);
  });
});

describe("photosensitivity and contrast", () => {
  it("peak flash luminance change is at most 0.05 on every ground", () => {
    for (const g of grounds()) {
      const a = g.dark ? FLASH_PEAK_ALPHA.dark : FLASH_PEAK_ALPHA.light;
      const d = flashPeakDeltaL(g.bg, a);
      assert.ok(d <= 0.05, `${g.name}: dL ${d.toFixed(4)}`);
    }
  });
  it("night faint ink keeps 4.5:1 on the even floor, sheen plus streak, outside the flash", () => {
    for (const g of SUNROOM_STOPS.filter((s) => s.dark).map((s) => s.palette)) {
      if (contrast(rgb(g.inkFaint), rgb(g.bg)) < 4.5) continue;
      for (const band of BANDS) {
        const pp = puddleParams(band, false, true, 1280, 800);
        const px = over(over(rgb(g.bg), GLOW, pp.sheenAlpha * pp.sheenFloor), STREAK.dark, rainParams(band, 0, 1280, 800).alphaNear.dark * pp.streakFloor);
        const c = contrast(rgb(g.inkFaint), px);
        assert.ok(c >= 4.5, `night inkFaint ${band}: ${c.toFixed(2)}`);
      }
    }
  });
  it("ink and inkDim keep 4.5:1 under the stacked worst case, every band including storm", () => {
    let checked = 0;
    let worst = Infinity;
    for (const g of grounds()) {
      const mode = g.dark ? "dark" : "light";
      for (const inkName of ["ink", "inkDim"] as const) {
        const base = contrast(rgb(g[inkName]), rgb(g.bg));
        for (const band of [...BANDS, "storm"] as const) {
          const storm = band === "storm";
          const wet: WetBand = storm ? "heavy" : band;
          const pp = puddleParams(wet, storm, g.dark, 1280, 800);
          // Darkening marks go in at their maximum. The white day rings, sheen and flash only lighten, and
          // these flat grounds have no y, so leaving them out is the strict reading. The night floor is even (W7), so floorCells adds its sheen.
          const streak = rainParams(wet, 0, 1280, 800).alphaNear[mode] * pp.streakFloor;
          const at = (flash: number, sheen: number) => {
            let px = rgb(g.bg);
            if (flash) px = over(px, GLOW, flash);
            if (sheen) px = over(px, GLOW, sheen);
            return contrast(rgb(g[inkName]), over(px, STREAK[mode], streak));
          };
          const cells = [at(storm && g.dark ? FLASH_PEAK_ALPHA.dark : 0, 0)];
          if (g.dark) cells.push(...floorCells(at, storm, pp.sheenAlpha * pp.sheenFloor));
          const c = Math.min(...cells);
          // Only layers we add may fail; a ground that is already under AA is not ours.
          if (base >= 4.5) {
            assert.ok(c >= 4.5, `${g.name} ${inkName} ${band}: ${c.toFixed(2)} (base ${base.toFixed(2)})`);
            checked++;
            worst = Math.min(worst, c);
          }
        }
      }
    }
    // Not vacuous: every one of the six dry stops clears AA on its own, for both inks and all 5 bands.
    assert.ok(checked >= SUNROOM_STOPS.length * 2 * 5, `only ${checked} cells checked`);
    if (process.env.WX_REPORT) console.log(`contrast: ${checked} cells, worst ${worst.toFixed(2)}`);
  });
});

/** The night floor band (y/H 0.7 to 1) with and without a strike. The sheen ramps 0 to full down the
 *  band; the lowest strike is centred at 0.4 H and its texture (0.8, 0.25, 0) is spent at 1.0 H. */
function floorCells(at: (flash: number, sheen: number) => number, storm: boolean, sheenMax: number): number[] {
  const out: number[] = [];
  for (let i = 0; i <= 30; i++) {
    const y = 0.7 + i / 100;
    const sheen = (sheenMax * i) / 30;
    const d = Math.min(1, (y - 0.4) / 0.6);
    const tex = d < 0.5 ? 0.8 - 1.1 * d : 0.5 - 0.5 * d;
    out.push(at(0, sheen));
    if (storm) out.push(at(FLASH_PEAK_ALPHA.dark * tex, sheen));
  }
  return out;
}

/** The lab's glance rects at 1280 x 800: clock, sentence, light tiles, Admin. */
const LAB_ZONES = new Float32Array([380, 96, 900, 286, 352, 492, 928, 596, 20, 724, 430, 788, 1150, 724, 1262, 788]);

describe("puddle line", () => {
  it("puddleParams returns the table values at 1280 x 800", () => {
    const get = (b: WetBand, storm: boolean, dark: boolean) => puddleParams(b, storm, dark, 1280, 800);
    assert.deepEqual(BANDS.map((b) => get(b, false, false).streakCount), [44, 89, 152, 240]);
    assert.equal(get("heavy", true, false).streakCount, 240);
    assert.deepEqual([...BANDS.map((b) => get(b, false, false).ringRate), get("heavy", true, false).ringRate], [12, 20, 26, 40, 48]);
    assert.deepEqual([...BANDS.map((b) => get(b, false, true).ringRate), get("heavy", true, true).ringRate], [8, 16, 26, 40, 48]);
    assert.deepEqual([...BANDS.map((b) => get(b, false, true).crownRate), get("heavy", true, true).crownRate], [2, 5, 9, 14, 18]);
    assert.equal(get("heavy", false, false).ringLife, 0.9);
    assert.equal(get("heavy", false, true).ringLife, 1.4);
    assert.equal(get("heavy", true, true).streakFloor, 0.3);
    assert.equal(get("heavy", true, false).streakFloor, 0.3);
    assert.equal(get("heavy", false, true).streakFloor, 0.5);
    assert.deepEqual([get("light", false, false).sheenAlpha, get("light", false, false).sheenFloor], [0.1, 1]);
    assert.deepEqual([get("light", false, true).sheenAlpha, get("light", false, true).sheenFloor], [0.06, 1]);
    assert.equal(get("heavy", true, true).ringKind, 2.2);
    assert.equal(get("heavy", false, false).ringKind, 2.2);
  });
  it("day rings are slate at 0.45 with a white crest; night has none", () => {
    const day = puddleParams("light", false, false, 1280, 800);
    const night = puddleParams("light", false, true, 1280, 800);
    assert.equal(day.ringAlpha, 0.55);
    assert.equal(night.ringAlpha, 0.5);
    assert.deepEqual([day.ringCrest, day.ringCrestAlpha], [true, 0.35]);
    assert.equal(night.ringCrest, false);
    assert.equal(PUDDLE.ringCrestDy, -1.2);
  });
  it("the reduced-motion still is a slate sheen at 0.12 by day, the dark sheen at night", () => {
    const day = puddleParams("light", false, false, 1280, 800);
    const night = puddleParams("light", false, true, 1280, 800);
    assert.deepEqual([day.stillSheenAlpha, day.stillSheenFloor], [0.12, 1]);
    assert.deepEqual([night.stillSheenAlpha, night.stillSheenFloor], [0.06, 1]);
  });
  it("storm rings alive fit the pool", () => {
    const p = puddleParams("heavy", true, true, 1280, 800);
    assert.ok(p.ringRate * p.ringLife <= PUDDLE.poolRings);
  });
  it("zoneMask is 0 inside each rect, 1 at 40 px, and monotonic in between", () => {
    for (let i = 0; i < 4; i++) {
      const [x0, y0, x1, y1] = [...LAB_ZONES.slice(i * 4, i * 4 + 4)];
      const cx = (x0 + x1) / 2;
      const cy = (y0 + y1) / 2;
      assert.equal(zoneMask(cx, cy, LAB_ZONES, 4), 0);
      assert.equal(zoneMask(x0, cy, LAB_ZONES, 4), 0);
      // Walk left out of the rect's mid-height edge: the other zones are far enough not to interfere there.
      let prev = 0;
      for (let d = 0; d <= 40; d += 2) {
        const m = zoneMask(x0 - d, cy, LAB_ZONES, 4);
        assert.ok(m >= prev - 1e-9, `zone ${i} d ${d}`);
        prev = m;
      }
      assert.equal(zoneMask(x0 - 40, cy, LAB_ZONES, 4), 1);
    }
    assert.equal(zoneMask(640, 400, LAB_ZONES, 4), 1);
  });
  it("ringSpawnOk rejects every sampled ring that would reach a zone grown by 12 px", () => {
    const rng = mulberry32(11);
    let rejected = 0;
    for (let k = 0; k < 10_000; k++) {
      const x = rng() * 1280;
      const y = 600 + rng() * 200;
      const r = 6 + rng() * 38;
      // Independent check: walk the grown ellipse's outline and its centre against every rect.
      let reaches = false;
      for (let a = 0; a < 64 && !reaches; a++) {
        const px = x + (r + 12) * Math.cos((a / 64) * 2 * Math.PI);
        const py = y + (0.3 * r + 13) * Math.sin((a / 64) * 2 * Math.PI);
        for (let i = 0; i < 4; i++) {
          const z = LAB_ZONES.subarray(i * 4, i * 4 + 4);
          if (px >= z[0] && px <= z[2] && py >= z[1] && py <= z[3]) reaches = true;
        }
      }
      const ok = ringSpawnOk(x, y, r, LAB_ZONES, 4);
      if (reaches) {
        assert.equal(ok, false, `ring at ${x.toFixed(0)},${y.toFixed(0)} r${r.toFixed(0)}`);
        rejected++;
      }
    }
    assert.ok(rejected > 500, `only ${rejected} sampled rings reached a zone`);
    assert.equal(ringSpawnOk(640, 700, 30, LAB_ZONES, 4), true);
  });
});

describe("applyWxPreview", () => {
  it("returns the same reference for unknown or missing presets", () => {
    const data = { status: "unreachable" as const };
    assert.equal(applyWxPreview(data, "nope", null), data);
    assert.equal(applyWxPreview(data, null, null), data);
  });
  it("builds a complete ok payload over an unreachable response", () => {
    const out = applyWxPreview({ status: "unreachable" }, "storm", null, new Date(2026, 10, 2));
    assert.equal(out?.status, "ok");
    assert.ok(out && out.status === "ok" && out.sun && out.sun.phase === "day");
    // Every field the header, forecast rail and radar read (kiosk-display WeatherOk).
    const full = out as unknown as {
      place: string;
      current: { tempC: number; feelsC: number; humidityPct: number; label: string; code: string };
      days: Array<{ date: string; code: string; label: string; maxC: number; minC: number; rainPct: number; sunrise: string; sunset: string }>;
      rain: { hours: unknown[]; summary: string | null };
    };
    assert.equal(typeof full.place, "string");
    assert.equal(full.current.label, "Thunderstorm");
    assert.equal(full.current.code, "thunderstorm");
    for (const k of ["tempC", "feelsC", "humidityPct"] as const) assert.ok(Number.isFinite(full.current[k]), k);
    assert.equal(full.days.length, 5);
    assert.deepEqual(full.days.map((d) => d.date), ["2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06"]);
    for (const d of full.days) {
      assert.ok(!Number.isNaN(new Date(`${d.date}T00:00:00`).getTime()));
      assert.match(d.sunrise, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
      assert.match(d.sunset, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
      assert.equal(d.code, "thunderstorm");
    }
    assert.deepEqual(full.rain.hours, []);
    assert.equal(full.rain.summary, null);
  });
  it("wxsun and clear-night set the sun", () => {
    const night = applyWxPreview(undefined, "rain", "night");
    assert.ok(night && night.status === "ok" && night.sun?.elevationDeg === -25);
    const cn = applyWxPreview(undefined, "clear-night", null);
    assert.ok(cn && cn.status === "ok" && cn.sun?.elevationDeg === -25);
    const dusk = applyWxPreview(undefined, "rain", "dusk");
    assert.ok(dusk && dusk.status === "ok" && dusk.sun?.elevationDeg === -2);
  });
  it("keeps the real sun when no wxsun is given", () => {
    const real = { elevationDeg: 10, phase: "day" as const, progress01: 0.2, hourAngleDeg: -40 };
    const out = applyWxPreview({ status: "ok", sun: real }, "rain", null);
    assert.ok(out && out.status === "ok" && out.sun === real);
  });
  it("every preset lands on its table band", () => {
    const expected: Record<string, RainBand> = {
      off: "none", overcast: "none", drizzle: "drizzle", "rain-light": "light", rain: "moderate",
      "rain-heavy": "heavy", storm: "heavy", wind: "none", fog: "none", "clear-night": "none",
    };
    assert.deepEqual(Object.keys(WX_PRESETS).sort(), Object.keys(expected).sort());
    for (const [wx, band] of Object.entries(expected)) {
      const out = applyWxPreview(undefined, wx, null);
      assert.ok(out && out.status === "ok");
      assert.equal(rainBand(effectiveMmHr(out), out.current?.code), band, wx);
    }
  });
  it("effectiveMmHr prefers the nowcast and scales the 15-minute fallback by 4", () => {
    assert.equal(effectiveMmHr({ status: "ok", current: { precipMm: 0.5 }, rain: { nowcast: [{ minutesFromNow: 0, precipMmHr: 3 }] } }), 3);
    assert.equal(effectiveMmHr({ status: "ok", current: { precipMm: 0.5 } }), 2);
    assert.equal(effectiveMmHr({ status: "ok" }), 0);
  });
});

describe("zones in one y-down space (1280x800 lab rects)", () => {
  it("rejects a ring over the tiles, accepts one between zones, and the mask is 0 in the tiles", () => {
    assert.equal(ringSpawnOk(200, 756, 20, LAB_ZONES, 4), false);
    assert.equal(ringSpawnOk(700, 756, 20, LAB_ZONES, 4), true);
    assert.equal(zoneMask(200, 756, LAB_ZONES, 4), 0);
    assert.equal(zoneMask(700, 756, LAB_ZONES, 4), 1);
  });
  it("hasGlanceZones is false only when both the sentence and tiles slots are absent", () => {
    const none = new Float32Array(16).fill(-1e5);
    const clockOnly = new Float32Array(none);
    clockOnly.set([480, 84, 800, 284], 0); // the hub's clock
    assert.equal(hasGlanceZones(none), false);
    assert.equal(hasGlanceZones(clockOnly), false);
    assert.equal(hasGlanceZones(LAB_ZONES), true);
    const tilesOnly = new Float32Array(clockOnly);
    tilesOnly.set([20, 724, 430, 788], 8);
    assert.equal(hasGlanceZones(tilesOnly), true);
  });
});

describe("kiosk-shots fixtures", () => {
  // every /kiosk/api GET the glance and standard layouts fetch; a path without a real-shaped fixture answers QUIET and crashes render
  const FETCHED = [
    "/kiosk/api/vitals", // kiosk-client.ts useKioskVitals (status strip, vitals history)
    "/kiosk/api/health", // kiosk-client.ts useKioskHealth (kiosk-surface.tsx:340)
    "/kiosk/api/doorbell", // kiosk-doorbell.tsx useDoorbellSnapshot
    "/kiosk/api/nowplaying", // kiosk-client.ts useKioskNowPlaying
    "/kiosk/api/downloads", // kiosk-downloads.tsx
    "/kiosk/api/briefing", // kiosk-display.tsx useKioskBriefing
    "/kiosk/api/bins", // kiosk-bins.tsx useBinNight (evening only)
    "/kiosk/api/weather/radar", // kiosk-radar.tsx:251
  ];
  it("has a fixture for every fetched path", () => {
    for (const p of FETCHED) assert.ok(p in ROUTES, p);
    // answered inline by visit(): weather and attention always, ha/states and climate-auto-off (kiosk-hub.tsx:56, use-climate-auto-off.ts:27) with ha:true
    assert.ok(HA_STATES.entities.climates.length && AUTO_OFF.enabled);
  });
});

describe("isNightGlyph", () => {
  it("is the moon only for a clear sky with the sun down", () => {
    const night = applyWxPreview(undefined, "clear-night", null) as { sun?: { elevationDeg: number }; current?: { code?: string } };
    assert.equal(isNightGlyph("clear", night.sun), true);
    assert.equal(isNightGlyph("clear", { elevationDeg: 35 }), false);
    assert.equal(isNightGlyph("clear", undefined), false);
    assert.equal(isNightGlyph("rain", { elevationDeg: -30 }), false);
  });
});

describe("conditionWord", () => {
  it("is lowercase in every period, night included", () => {
    assert.equal(conditionWord(WX_PRESETS["clear-night"].label), "clear");
    assert.equal(conditionWord(WX_PRESETS.off.label), "clear");
    assert.equal(conditionWord("Partly cloudy"), "partly cloudy");
  });
});

describe("rain arriving and leaving", () => {
  it("a page opened in rain starts full; rain that arrives fills from the top over 3 s", () => {
    assert.deepEqual(fillStep(0, 140, 0, 1 / 30, false), { spawn: 140, scatter: true, acc: 0 });
    let live = 0;
    let acc = 0;
    for (let i = 1; i <= 90; i++) {
      const f = fillStep(live, 140, acc, 1 / 30, true);
      assert.equal(f.scatter, false);
      live += f.spawn;
      acc = f.acc;
      if (i === 45) assert.ok(live >= 68 && live <= 70, `half way: ${live}`);
    }
    assert.ok(live >= 139 && live <= 140, `after 3 s: ${live}`);
  });
  it("leaving spawns nothing, and a refill tops up from what is still falling", () => {
    assert.deepEqual(fillStep(60, 0, 2.5, 1 / 30, true), { spawn: 0, scatter: false, acc: 0 });
    assert.deepEqual(fillStep(0, 0, 0, 1 / 30, false), { spawn: 0, scatter: false, acc: 0 });
    const f = fillStep(60, 140, 0, 0.1, true);
    assert.deepEqual([f.spawn, f.scatter], [4, false]);
  });
  it("wetness eases in over 3 s and out over 1.5 s, reaching its ends exactly", () => {
    assert.equal(easeWet(0, true, 1.5), 0.5);
    assert.equal(easeWet(0.9, true, 1), 1);
    assert.equal(easeWet(1, false, 0.75), 0.5);
    assert.equal(easeWet(0.1, false, 1), 0);
  });
  it("drops left falling fade out and are gone within 3 s; rain again eases them back", () => {
    assert.equal(easeFade(1, 1, 1 / 30), 1);
    assert.equal(easeFade(1, 2.5, 1 / 30).toFixed(2), "0.50");
    assert.equal(easeFade(0.5, 2.8, 1 / 30), 0);
    const back = easeFade(0.5, 0, 0.15);
    assert.equal(back.toFixed(2), "0.75");
  });
  it("drained only when streaks, rings, crowns and the sheen are all gone", () => {
    assert.equal(rainDrained(0, 0, 0, 0), true);
    const leftovers: [number, number, number, number][] = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 0.1]];
    for (const left of leftovers) {
      assert.equal(rainDrained(...left), false, left.join());
    }
  });
});

describe("splash surfaces", () => {
  const S = (x0: number, y0: number, x1: number, y1: number, r = 999) => ({ x0, y0, x1, y1, r });
  const pill = S(390, 730, 790, 786);
  const buttons = [S(20, 740, 150, 796), S(162, 740, 300, 796), S(312, 740, 368, 796)];
  const panels = [S(20, 20, 580, 300, 12), S(592, 20, 1160, 300, 12), S(20, 900, 580, 1000, 12)];
  const forecast = S(700, 40, 1150, 220, 20);
  const none = { pill: [], buttons: [], panels: [], forecast: null };

  it("pill and buttons take the splashes, full strength, each skipping only its own zone", () => {
    const e = splashEdges({ ...none, pill: [pill], buttons, forecast }, true, 820);
    assert.equal(e.length, 4);
    assert.ok(e.every((x) => x.floor === 1));
    assert.deepEqual(e.map((x) => x.zone), [RAIN_ZONE_SLOT.playing, RAIN_ZONE_SLOT.tiles, RAIN_ZONE_SLOT.tiles, RAIN_ZONE_SLOT.tiles]);
    assert.ok(!e.some((x) => x.y === forecast.y0), "forecast crowns move to the real edges");
    // A round end is not a top edge: the span stays on the flat part.
    assert.deepEqual([e[0].x0, e[0].x1, e[0].y], [418, 762, 730]);
    // The round "+n" chip keeps a few px at its crest.
    assert.deepEqual([e[3].x0, e[3].x1], [336, 344]);
  });
  it("the board's drawn cards take them, off-screen ones do not", () => {
    const e = splashEdges({ ...none, panels }, false, 820);
    assert.deepEqual(e.map((x) => [x.x0, x.x1, x.y, x.zone]), [[32, 568, 20, -1], [604, 1148, 20, -1]]);
  });
  it("the forecast keeps them only with no pill and no buttons, on Glance, at the dim floor", () => {
    const e = splashEdges({ ...none, forecast }, true, 820);
    assert.deepEqual(e, [{ x0: 720, x1: 1130, y: 40, zone: -1, floor: PUDDLE.crownFloor }]);
    assert.deepEqual(splashEdges({ ...none, forecast }, false, 820), []);
  });
  it("a splash is never born in the gap between buttons", () => {
    const e = splashEdges({ ...none, buttons }, true, 820);
    const seen = new Set<number>();
    for (let i = 0; i < 1000; i++) {
      const b = pickBirth(e, i / 1000)!;
      seen.add(b.edge);
      assert.ok(buttons.some((s) => b.x >= s.x0 && b.x <= s.x1), `born at ${b.x}`);
    }
    assert.equal(seen.size, 3);
    assert.equal(pickBirth([], 0.5), null);
  });
  it("nearZone skips only the zone the splash was born on", () => {
    const z = new Float32Array([0, 0, 100, 100, 104, 0, 200, 100]);
    assert.equal(nearZone(50, -1, z, 2, 8, -1), true);
    assert.equal(nearZone(50, -1, z, 2, 8, 0), false);
    assert.equal(nearZone(99, -1, z, 2, 8, 0), true);
  });
});

describe("cloud texture", () => {
  it("peaks in the middle, is clear from 72 % out, and the noise breaks up the steps", () => {
    assert.ok(cloudTexel(0, 0.5) === 255);
    assert.equal(cloudTexel(0.36, 0.5), 128);
    for (const d of [0.72, 0.9, 1.4]) assert.equal(cloudTexel(d, 0.99), 0);
    assert.ok(cloudTexel(0.36, 0.99) - cloudTexel(0.36, 0) >= 16);
    assert.ok(cloudTexel(0.715, 0.99) <= 3, "the edge stays clean");
  });
});
