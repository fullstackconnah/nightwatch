#!/usr/bin/env node
/* Contrast gate for the sunroom solar ramp (src/lib/sunroom-light.ts).
 *
 * Enforces gates 1 and 2 of docs/kiosk-analysis/sunroom-01-living-light.md:
 *
 *   Gate 1 — every foreground token clears WCAG AA 4.5:1 against bg, panel
 *            and panel-2 at all six named stops.
 *   Gate 2 — and at every sampled point BETWEEN adjacent stops, including the
 *            5→0 wrap through the small hours.
 *
 * Gate 2 is the one that earns its keep. Linear RGB interpolation between two
 * colours that both pass can dip below the line partway across, because
 * relative luminance is not linear in sRGB channels — so a ramp built only
 * from spot-checked keyframes can ship a theme that is legible at 9am and at
 * noon and illegible at 10:30. Nothing here samples only the stops.
 *
 * The ramp is TypeScript and this is a plain script, so it is compiled with
 * the repo's own tsc into a temp dir and imported from there. That is
 * deliberately not a duplicated copy of the stop table: a second copy is a
 * second thing to forget to update, and the whole point of this file is to be
 * the thing that cannot silently disagree with what ships. (Node here is
 * v22.15, which does support `--experimental-strip-types` — a real check
 * with `node --version` confirmed that, unlike an earlier draft of this
 * comment, which compared "22.15" to "22.6" as strings rather than numbers
 * and concluded the flag was unavailable. The tsc route was kept anyway: it
 * runs the project's actual compiler rather than a still-experimental type
 * stripper, so a real type error here fails loudly instead of silently
 * passing through, and it produces no ExperimentalWarning noise in front of
 * the gate's own PASS/FAIL output.)
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadRamp } from "./sunroom-ramp.mjs";

const AA = 4.5;
/** Samples strictly between each adjacent stop pair. 19 gives a reading every
 *  5% of the way across, which is well below the width of any dip a linear
 *  blend of two near-neighbour colours can produce. */
const STEPS_BETWEEN = 19;

const FOREGROUNDS = ["ink", "inkDim", "inkFaint", "accent", "accentDim", "ok", "warn", "bad"];
const SURFACES = ["bg", "panel", "panel2"];

function channelLuminance(c8) {
  const c = c8 / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function relativeLuminance(hex) {
  const h = hex.replace("#", "");
  const r = channelLuminance(parseInt(h.slice(0, 2), 16));
  const g = channelLuminance(parseInt(h.slice(2, 4), 16));
  const b = channelLuminance(parseInt(h.slice(4, 6), 16));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(fg, bg) {
  const a = relativeLuminance(fg);
  const b = relativeLuminance(bg);
  const [hi, lo] = a > b ? [a, b] : [b, a];
  return (hi + 0.05) / (lo + 0.05);
}

/** Every foreground x surface pair for one palette, worst first. */
function auditPalette(palette) {
  const rows = [];
  for (const fg of FOREGROUNDS) {
    for (const surface of SURFACES) {
      rows.push({ fg, surface, ratio: contrast(palette[fg], palette[surface]) });
    }
  }
  return rows.sort((x, y) => x.ratio - y.ratio);
}

/* The ramp is compiled and imported by scripts/sunroom-ramp.mjs (shared with gen-sunroom-css.mjs): one compile path,
 * no second copy of the stop table. */
let ramp;
try {
  ramp = await loadRamp();
} catch (err) {
  console.error("Failed to compile src/lib/sunroom-light.ts:\n");
  console.error(err.stdout?.toString() || err.message);
  process.exit(1);
}

const { SUNROOM_STOPS, sunroomStateAt, sunroomT, sunroomShadows, sunroomCssVars, lampLight } = ramp.mod;

const failures = [];

console.log("\nGATE 1 — the six named stops\n");
console.log("  stop      worst pair                     ratio");
console.log("  --------  -----------------------------  -----");
for (const stop of SUNROOM_STOPS) {
  const rows = auditPalette(stop.palette);
  const worst = rows[0];
  const bad = rows.filter((r) => r.ratio < AA);
  const mark = bad.length ? "FAIL" : "ok";
  console.log(
    `  ${stop.name.padEnd(8)}  ${`${worst.fg} on ${worst.surface}`.padEnd(29)}  ${worst.ratio.toFixed(2)}  ${mark}`,
  );
  for (const r of bad) {
    failures.push(`stop ${stop.name}: ${r.fg} on ${r.surface} = ${r.ratio.toFixed(2)} (need ${AA})`);
  }
}

console.log(`\nGATE 2 — ${STEPS_BETWEEN} samples between every adjacent pair, including the 5→0 wrap\n`);
console.log("  span               worst pair                     ratio");
console.log("  -----------------  -----------------------------  -----");
for (let i = 0; i < SUNROOM_STOPS.length; i++) {
  const from = SUNROOM_STOPS[i];
  const to = SUNROOM_STOPS[(i + 1) % SUNROOM_STOPS.length];
  let spanWorst = null;
  for (let s = 1; s <= STEPS_BETWEEN; s++) {
    const k = s / (STEPS_BETWEEN + 1);
    const state = sunroomStateAt(i + k);
    const rows = auditPalette(state.palette);
    if (!spanWorst || rows[0].ratio < spanWorst.ratio) spanWorst = { ...rows[0], k };
    for (const r of rows.filter((r) => r.ratio < AA)) {
      failures.push(
        `between ${from.name}→${to.name} at ${(k * 100).toFixed(0)}%: ${r.fg} on ${r.surface} = ${r.ratio.toFixed(2)}`,
      );
    }
  }
  const mark = spanWorst.ratio < AA ? "FAIL" : "ok";
  console.log(
    `  ${`${from.name}→${to.name}`.padEnd(17)}  ${`${spanWorst.fg} on ${spanWorst.surface}`.padEnd(29)}  ${spanWorst.ratio.toFixed(2)}  ${mark}`,
  );
}

/* GATE 3 — the weather cube.
 *
 * Cloud greys the ground and rain darkens it, which means both move the exact
 * quantity every contrast ratio is measured against. A ramp verified only
 * along the solar axis is verified for clear weather and nothing else — and
 * the heaviest rain is precisely when someone is most likely to be squinting
 * at this thing from across a room. So the whole t x cloud x rain cube gets
 * swept, not the three axes independently. */
console.log("\nGATE 3 — t x cloud x rain\n");
console.log("  cloud  rain   worst pair                     ratio");
console.log("  -----  -----  -----------------------------  -----");
const T_SAMPLES = 48;
let cubeChecked = 0;
for (const cloud01 of [0, 0.35, 0.7, 1]) {
  for (const rain01 of [0, 0.5, 1]) {
    let worst = null;
    for (let s = 0; s < T_SAMPLES; s++) {
      const t = (s / T_SAMPLES) * SUNROOM_STOPS.length;
      const state = sunroomStateAt(t, { cloud01, rain01 });
      cubeChecked++;
      const rows = auditPalette(state.palette);
      if (!worst || rows[0].ratio < worst.ratio) worst = { ...rows[0], t };
      for (const r of rows.filter((r) => r.ratio < AA)) {
        failures.push(
          `cloud=${cloud01} rain=${rain01} t=${t.toFixed(2)}: ${r.fg} on ${r.surface} = ${r.ratio.toFixed(2)}`,
        );
      }
    }
    const mark = !worst ? "····" : worst.ratio < AA ? "FAIL" : "ok";
    console.log(
      `  ${String(cloud01).padEnd(5)}  ${String(rain01).padEnd(5)}  ${(worst ? `${worst.fg} on ${worst.surface}` : "—").padEnd(29)}  ${worst ? worst.ratio.toFixed(2) : "—"}  ${mark}`,
    );
  }
}
console.log(`\n  ${cubeChecked} samples checked`);

/* GATE 6 — the accent swatches (src/lib/kiosk-accent.ts).
 *
 * A chosen swatch replaces `accent` and `accentDim` with its light or dark half,
 * picked by the same `nearer` vote as the ink. So gates 1, 2 and 3 run again once
 * per swatch, with only those two foregrounds, against the real grounds at every
 * stop, every interpolated point and the whole cloud x rain cube (rain darkens the
 * ground, which is what a light half must still read on). Then the on-accent pass: the filled-control
 * label is #f7f9fd on a light half and #0d1425 on a dark half. The numbers come
 * from the shipped kiosk-accent.ts, read in a child node with type stripping. */
console.log("\nGATE 6 — accent swatches: gates 1, 2, 3 once per swatch, plus on-accent\n");
const swatches = JSON.parse(
  execFileSync(
    process.execPath,
    ["--experimental-strip-types", "--no-warnings", "--input-type=module", "-e",
      `import { KIOSK_ACCENTS } from "./src/lib/kiosk-accent.ts"; console.log(JSON.stringify(KIOSK_ACCENTS));`],
    { cwd: process.cwd() },
  ).toString(),
);
if (swatches.length !== 6) failures.push(`accent pass is vacuous: ${swatches.length} swatches`);
const ACCENT_FGS = ["accent", "accentDim"];
const ON_LIGHT = "#f7f9fd";
const ON_DARK = "#0d1425";
console.log("  swatch    samples  worst pair                       ratio  on-accent (light / dark)");
console.log("  --------  -------  -------------------------------  -----  ------------------------");
for (const sw of swatches) {
  let samples = 0;
  let worst = null;
  const check = (state, label) => {
    samples++;
    for (const fg of ACCENT_FGS) {
      for (const surface of SURFACES) {
        const r = contrast(state.palette[fg], state.palette[surface]);
        if (!worst || r < worst.ratio) worst = { ratio: r, label: `${fg} on ${surface}`, at: label };
        if (r < AA) failures.push(`swatch ${sw.id} ${label}: ${fg} on ${surface} = ${r.toFixed(2)}`);
      }
    }
  };
  for (let i = 0; i < SUNROOM_STOPS.length; i++) {
    check(sunroomStateAt(i, { accent: sw }), `stop ${SUNROOM_STOPS[i].name}`);
    for (let s = 1; s <= STEPS_BETWEEN; s++) {
      check(sunroomStateAt(i + s / (STEPS_BETWEEN + 1), { accent: sw }), `${SUNROOM_STOPS[i].name}+${s}`);
    }
  }
  for (const cloud01 of [0, 0.35, 0.7, 1]) {
    for (const rain01 of [0, 0.5, 1]) {
      for (let s = 0; s < T_SAMPLES; s++) {
        check(sunroomStateAt((s / T_SAMPLES) * SUNROOM_STOPS.length, { cloud01, rain01, accent: sw }), `cloud=${cloud01} rain=${rain01} t=${s}`);
      }
    }
  }
  const onLight = contrast(ON_LIGHT, sw.light.accent);
  const onDark = contrast(ON_DARK, sw.dark.accent);
  if (onLight < AA) failures.push(`swatch ${sw.id}: ${ON_LIGHT} on light half ${sw.light.accent} = ${onLight.toFixed(2)}`);
  if (onDark < AA) failures.push(`swatch ${sw.id}: ${ON_DARK} on dark half ${sw.dark.accent} = ${onDark.toFixed(2)}`);
  console.log(
    `  ${sw.id.padEnd(8)}  ${String(samples).padStart(7)}  ${`${worst.label} @ ${worst.at}`.padEnd(31).slice(0, 31)}  ${worst.ratio.toFixed(2)}  ${onLight.toFixed(2)} / ${onDark.toFixed(2)}`,
  );
}
for (const [name, stop] of [["day", SUNROOM_STOPS.find((s) => !s.dark)], ["night", SUNROOM_STOPS.find((s) => s.dark)]]) {
  const want = name === "day" ? ON_LIGHT : ON_DARK;
  if (stop.palette.onAccent !== want) failures.push(`on-accent pair drifted: ${name} stop has ${stop.palette.onAccent}, gate expects ${want}`);
}

/* GATE 4 — rain marks over the wet grounds.
 *
 * The puddle-line rain keeps its loud marks (rings, crowns) out of the glance
 * text zones by a mask, so what can reach text there is one streak at its
 * zone floor, plus the storm flash at peak. Darkening marks go in at their
 * maximum: by day the streak is the slate mark (dayStreak) and the storm flash
 * is counted on dark grounds only. Rings and crowns are masked out of the text
 * zones and the dark sheen is masked to 0, so they are left out. Both inks are checked: inkDim is the stricter.
 * The numbers come from the shipped kiosk-weather-fx.ts, read in a child node
 * with type stripping so this file never holds a second copy. */
console.log("\nGATE 4 — rain marks over the wet grounds\n");
const fx = JSON.parse(
  execFileSync(
    process.execPath,
    [
      "--experimental-strip-types",
      "--no-warnings",
      "--input-type=module",
      "-e",
      `import * as f from "./src/lib/kiosk-weather-fx.ts";
const out = { flash: f.FLASH_PEAK_ALPHA, glow: f.FLASH_GLOW_HEX, bands: {} };
for (const [name, band, storm] of [["drizzle","drizzle",false],["light","light",false],["moderate","moderate",false],["heavy","heavy",false],["storm","heavy",true]]) {
  const r = f.rainParams(band, 0, 1280, 800);
  const n = f.puddleParams(band, storm, true, 1280, 800);
  out.bands[name] = { alpha: r.alphaNear, sheen: n.sheenAlpha * n.sheenFloor, floor: { day: f.puddleParams(band, storm, false, 1280, 800).streakFloor, dark: f.puddleParams(band, storm, true, 1280, 800).streakFloor }, storm,
    still: Object.fromEntries([["day", false], ["dark", true]].map(([m, d]) => { const q = f.puddleParams(band, storm, d, 1280, 800); return [m, [q.stillSheenAlpha, q.stillSheenFloor]]; })) };
}
console.log(JSON.stringify(out));`,
    ],
    { cwd: process.cwd() },
  ).toString(),
);
const hexRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const lumRgb = (c) => 0.2126 * channelLuminance(c[0]) + 0.7152 * channelLuminance(c[1]) + 0.0722 * channelLuminance(c[2]);
const blend = (g, c, a) => g.map((v, i) => v * (1 - a) + c[i] * a);
const contrastRgb = (a, b) => {
  const [hi, lo] = [lumRgb(a), lumRgb(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
const glowRgb = hexRgb(fx.glow);
const dayStreak = hexRgb("#283448");
let rainChecked = 0;
let rainWorst = null;
let maxFlashStep = 0;
/* T1's own inks join the rain, flash and still checks: the sky tint at both ends and under cloud, and the temperature hues. */
const addedInks = (state) => {
  const out = [];
  for (const [elevationDeg, cloud01] of [[3, 0], [18, 0], [3, 1]]) {
    const v = sunroomCssVars(state, state.light, { elevationDeg, cloud01 });
    for (const [name, need] of [["clock-ink", 3], ["key-ink", AA], ["night-clock-ink", 3], ["temp-cold", 3], ["temp-warm", 3], ["temp-hot", 3]])
      out.push([name, v[`--sr-${name}`], need]);
  }
  return out;
};
const addedWorst = {};
const noteAdded = (name, c, need, at) => {
  if (need && (!addedWorst[name] || c < addedWorst[name].c)) addedWorst[name] = { c, at };
};
/* The dry dark stop is added as its own palette, beside the wet ones. */
const rainGrounds = [{ label: "night stop", st: { palette: SUNROOM_STOPS[0].palette, isDark: true, light: sunroomStateAt(0).light } }];
for (let i = 0; i < SUNROOM_STOPS.length; i++) {
  for (const k of [0, 0.5]) {
    const st = sunroomStateAt(i + k, { cloud01: 1, rain01: 1 });
    rainGrounds.push({ label: `${SUNROOM_STOPS[i].name}+${k}`, st });
  }
}
let darkChecked = 0;
let faintChecked = 0;
let nightWorst = {};
let nightFlash = Infinity;
{
  for (const { label, st } of rainGrounds) {
    const mode = st.isDark ? "dark" : "light";
    const bg = hexRgb(st.palette.bg);
    maxFlashStep = Math.max(maxFlashStep, Math.abs(lumRgb(blend(bg, glowRgb, fx.flash[mode])) - lumRgb(bg)));
    const own = ["ink", "inkDim", "inkFaint"].map((name) => [name, st.palette[name], AA]);
    for (const [ink, hex, need] of [...own, ...addedInks(st)]) {
      const base = contrastRgb(hexRgb(hex), bg);
      if (base < need) continue; // only layers we add may fail (GATE 9 holds the added inks' own floor)
      for (const [name, b] of Object.entries(fx.bands)) {
        // faint is checked outside the flash only, and on the night floor, where the even sheen (W7) is new.
        if (ink === "inkFaint" && !st.isDark) continue;
        // The 10 pm clock is checked outside the flash only: a bedroom clock stays dim, and the flash is momentary.
        const bedside = ink === "night-clock-ink";
        const flashOn = b.storm && st.isDark && ink !== "inkFaint" && !bedside;
        if (bedside && b.storm && st.isDark)
          nightFlash = Math.min(nightFlash, contrastRgb(hexRgb(hex), blend(blend(bg, glowRgb, fx.flash.dark), glowRgb, b.alpha.dark * b.floor.dark)));
        const streakA = b.alpha[mode] * (st.isDark ? b.floor.dark : b.floor.day);
        const at = (flash, sheen) => {
          let px = flash ? blend(bg, glowRgb, flash) : bg;
          if (sheen) px = blend(px, glowRgb, sheen);
          return contrastRgb(hexRgb(hex), blend(px, st.isDark ? glowRgb : dayStreak, streakA));
        };
        let c = at(flashOn ? fx.flash.dark : 0, 0);
        /* The night floor band, y/H 0.7 to 1: the sheen ramps 0 to full down it, and the lowest strike
         * (centred at 0.4 H, texture 0.8, 0.25, 0) is spent at 1.0 H, so the two maxima never share a pixel. */
        for (let i = 0; st.isDark && i <= 30; i++) {
          const sheen = (b.sheen * i) / 30;
          const d = Math.min(1, (0.7 + i / 100 - 0.4) / 0.6);
          c = Math.min(c, at(0, sheen));
          if (flashOn) c = Math.min(c, at(fx.flash.dark * (d < 0.5 ? 0.8 - 1.1 * d : 0.5 - 0.5 * d), sheen));
        }
        rainChecked++;
        if (st.isDark) {
          darkChecked++;
          if (ink === "inkFaint") faintChecked++;
          nightWorst[ink] = Math.min(nightWorst[ink] ?? Infinity, c);
        }
        if (!rainWorst || c < rainWorst.c) rainWorst = { c, label: `${label} ${ink} ${name}` };
        if (ink.includes("-")) noteAdded(`${ink} ${mode}`, c, need, `rain ${label} ${name}`);
        if (c < need) failures.push(`rain marks: ${label} wet ${ink} ${name} = ${c.toFixed(2)}`);
      }
    }
  }
}
console.log(`  info: 10 pm clock ink at the flash peak ${nightFlash.toFixed(2)} (not a gate)`);
console.log(`  ${rainChecked} cells checked, worst ${rainWorst.c.toFixed(2)} (${rainWorst.label}); largest flash step ${maxFlashStep.toFixed(3)}`);
console.log(`  night: ${darkChecked} dark cells (${faintChecked} faint), worst ${Object.entries(nightWorst).map(([n, c]) => `${n} ${c.toFixed(2)}`).join(", ")}`);
if (!darkChecked || !faintChecked) failures.push("rain marks: no night cell was checked");
if (maxFlashStep > 0.05) failures.push(`flash luminance step ${maxFlashStep.toFixed(3)} is over 0.05`);

/* Reduced motion: the still frame is the sheen alone (no streak, no flash, no rings). By day it is a slate
 * darkening, unmasked (floor 1), so it is counted here; at dusk and night it is the dark sheen, even too (W7). */
let stillChecked = 0;
let stillWorst = null;
for (let i = 0; i < SUNROOM_STOPS.length; i++) {
  for (const k of [0, 0.5]) {
    const st = sunroomStateAt(i + k, { cloud01: 1, rain01: 1 });
    const mode = st.isDark ? "dark" : "day";
    const bg = hexRgb(st.palette.bg);
    const own = ["ink", "inkDim"].map((name) => [name, st.palette[name], AA]);
    for (const [ink, hex, need] of [...own, ...addedInks(st)]) {
      if (contrastRgb(hexRgb(hex), bg) < need) continue;
      for (const [name, b] of Object.entries(fx.bands)) {
        const [a, fl] = b.still[mode];
        const px = blend(bg, st.isDark ? glowRgb : dayStreak, a * fl);
        const c = contrastRgb(hexRgb(hex), px);
        if (ink.includes("-")) noteAdded(`${ink} ${mode === "day" ? "light" : mode}`, c, need, `still ${SUNROOM_STOPS[i].name}+${k} ${name}`);
        stillChecked++;
        if (!stillWorst || c < stillWorst.c) stillWorst = { c, label: `${SUNROOM_STOPS[i].name}+${k} ${ink} ${name}` };
        if (c < need) failures.push(`rain still: ${SUNROOM_STOPS[i].name}+${k} wet ${ink} ${name} = ${c.toFixed(2)}`);
      }
    }
  }
}
for (const [name, w] of Object.entries(addedWorst)) console.log(`  T1 ${name.padEnd(24)} worst ${w.c.toFixed(2)} (${w.at})`);
console.log(`  ${stillChecked} still cells checked, worst ${stillWorst.c.toFixed(2)} (${stillWorst.label})`);
if (stillChecked < 6 * 2 * 5) failures.push(`rain still pass is vacuous: ${stillChecked} cells`);

/* Not a contrast gate, but a cheap guard on the thing the whole design rests
 * on: if the shadow's horizontal offset does not actually change sign across
 * the day, the light is not travelling and this is just a recoloured static
 * theme. Cheaper to catch here than in a browser. */
console.log("\nLIGHT TRAVEL — shadow x-offset across the day\n");
const travel = [
  ["deep night", { elevationDeg: -40, hourAngleDeg: -150 }],
  ["dawn", { elevationDeg: 0, hourAngleDeg: -85 }],
  ["mid-morning", { elevationDeg: 22, hourAngleDeg: -45 }],
  ["solar noon", { elevationDeg: 48, hourAngleDeg: -1 }],
  ["afternoon", { elevationDeg: 22, hourAngleDeg: 45 }],
  ["golden", { elevationDeg: 9, hourAngleDeg: 75 }],
  ["dusk", { elevationDeg: 0, hourAngleDeg: 88 }],
];
const offsets = {};
for (const [label, sun] of travel) {
  const t = sunroomT(sun);
  const { light } = sunroomStateAt(t);
  offsets[label] = light.lightX;
  console.log(
    `  ${label.padEnd(12)} t=${t.toFixed(2)}  shadowX=${light.lightX.toFixed(1).padStart(6)}px  ` +
      `blur=${light.blur.toFixed(0).padStart(2)}px  warmth=${light.warmth.toFixed(2)}`,
  );
}
if (!(offsets["mid-morning"] > 0 && offsets["afternoon"] < 0)) {
  failures.push(
    `light does not travel: mid-morning shadowX=${offsets["mid-morning"].toFixed(1)}, ` +
      `afternoon shadowX=${offsets["afternoon"].toFixed(1)} — expected positive then negative`,
  );
}
if (Math.abs(offsets["solar noon"]) > 2.5) {
  failures.push(`solar noon shadowX=${offsets["solar noon"].toFixed(1)} — expected near zero (overhead light)`);
}

/* GATE 5 — the Sill design-system pairs (shape brief checks N1 to N4).
 *
 * src/lib/sunroom-tokens.json is the DS contract. Each colour token's usage note names the grounds it must
 * read on ("Reads on `bg`, `panel` ..." / "Holds 3:1 on ..."; "`a` over `b`" composites a over b), and its
 * prefix sets the floor: Text 4.5, Figure and Mark 3. They are swept at the six stops, the between-stop
 * steps and 48 t samples, (ported from SR/checks.mjs:70-168).
 * Also: N2 the ink ramp steps down on panel, N3 the on face differs from the off face and `handle` holds 3:1,
 * N4 the pane edge and crease clear the per-stop floor (SR/checks.mjs:170-209, Gaussian model). */
console.log("\nGATE 5 — DS pairs, ink ramp, on/off, pane edge\n");
const tokensJson = JSON.parse(readFileSync(join(process.cwd(), "src/lib/sunroom-tokens.json"), "utf8"));
const camel = (n) => n.replace(/-([a-z0-9])/g, (_, c) => c.toUpperCase());
const tokByName = Object.fromEntries(tokensJson.color.tokens.map((t) => [t.name, t]));
const hexRgba = (h) => {
  let s = h.slice(1);
  if (s.length <= 4) s = [...s].map((c) => c + c).join("");
  const n = (i) => parseInt(s.slice(i, i + 2), 16);
  return { r: n(0), g: n(2), b: n(4), a: s.length === 8 ? n(6) / 255 : 1 };
};
const over = (top, under) => ({ r: top.r * top.a + under.r * (1 - top.a), g: top.g * top.a + under.g * (1 - top.a), b: top.b * top.a + under.b * (1 - top.a), a: 1 });
const linC = (c) => channelLuminance(c);
const lumC = (c) => 0.2126 * linC(c.r) + 0.7152 * linC(c.g) + 0.0722 * linC(c.b);
const ratioC = (a, b) => { const x = lumC(a), y = lumC(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
const paletteColor = (palette, name) => {
  let t = tokByName[name];
  while (t && typeof t.value === "string") t = tokByName[t.value.slice(1, -1)]; // alias chain (stale, meter)
  const key = camel(t ? t.name : name);
  const v = palette[key];
  if (v === undefined) throw new Error(`palette has no "${key}" for token ${name}`);
  return hexRgba(v);
};
const NEED = { "Text:": 4.5, "Figure:": 3, "Mark:": 3 };
const pairTokens = tokensJson.color.tokens
  .map((t) => ({ t, need: NEED[Object.keys(NEED).find((k) => t.usage.startsWith(k))] }))
  .filter((x) => x.need);
const groundsOf = (usage) => {
  const m = /(Reads on|Holds 3:1 on) ([^.]*)\./.exec(usage);
  if (!m) return [];
  const out = [];
  const re = /`([^`]+)`( over `([^`]+)`)?/g;
  let g;
  while ((g = re.exec(m[2]))) out.push({ top: g[1], under: g[3] || null });
  return out;
};
const pairs = pairTokens.map((x) => ({ ...x, grounds: groundsOf(x.t.usage) }));
for (const p of pairs) if (!p.grounds.length) failures.push(`DS token ${p.t.name}: its usage note names no ground`);
const groundColor = (palette, g) => {
  const top = paletteColor(palette, g.top);
  return g.under ? over(top, paletteColor(palette, g.under)) : top;
};
function auditDs(palette) {
  const rows = [];
  for (const p of pairs) {
    const fg = paletteColor(palette, p.t.name);
    for (const g of p.grounds) {
      rows.push({ token: p.t.name, ground: g.under ? `${g.top}/${g.under}` : g.top, need: p.need, ratio: ratioC(fg, groundColor(palette, g)) });
    }
  }
  return rows;
}
let dsChecked = 0;
let dsWorst = null;
const dsSample = (state, label) => {
  for (const r of auditDs(state.palette)) {
    dsChecked++;
    const slack = r.ratio / r.need;
    if (!dsWorst || slack < dsWorst.slack) dsWorst = { ...r, slack, label };
    if (r.ratio < r.need) failures.push(`DS ${label}: ${r.token} on ${r.ground} = ${r.ratio.toFixed(2)} (need ${r.need})`);
  }
};
for (let i = 0; i < SUNROOM_STOPS.length; i++) dsSample(sunroomStateAt(i, { elev01: 0.5 }), `stop ${SUNROOM_STOPS[i].name}`);
for (let i = 0; i < SUNROOM_STOPS.length; i++) {
  for (let s = 1; s <= STEPS_BETWEEN; s++) {
    const state = sunroomStateAt(i + s / (STEPS_BETWEEN + 1), { elev01: 0.5 });
    dsSample(state, `${SUNROOM_STOPS[i].name}+${(s / (STEPS_BETWEEN + 1)).toFixed(2)}`);
  }
}
for (let s = 0; s < 48; s++) {
  const state = sunroomStateAt((s / 48) * SUNROOM_STOPS.length, { elev01: 0.5 });
  dsSample(state, `t${((s / 48) * SUNROOM_STOPS.length).toFixed(2)}`);
}
console.log(`  N1  ${dsChecked} pairs checked (${pairs.length} tokens); closest to its floor: ${dsWorst.token} on ${dsWorst.ground} ${dsWorst.ratio.toFixed(2)} vs ${dsWorst.need} at ${dsWorst.label}`);

// N2 ink ramp on panel, N3 handle/on-off, at every stop, step and t sample
let rampChecked = 0;
let onOffMin = Infinity;
const rampSample = (state, label) => {
  const panel = hexRgba(state.palette.panel);
  const [a, b, c] = ["ink", "inkDim", "inkFaint"].map((n) => ratioC(hexRgba(state.palette[n]), panel));
  rampChecked++;
  if (!(a > b && b > c)) failures.push(`N2 ink ramp not ordered at ${label}: ${a.toFixed(2)} / ${b.toFixed(2)} / ${c.toFixed(2)}`);
  const onOff = ratioC(hexRgba(state.palette.sunlit), panel);
  onOffMin = Math.min(onOffMin, onOff);
  if (!(onOff > 1.02)) failures.push(`N3 on face (sunlit) is not distinct from off (panel) at ${label}: ${onOff.toFixed(3)}`);
};
for (let i = 0; i < SUNROOM_STOPS.length; i++) {
  rampSample(sunroomStateAt(i, { elev01: 0.5 }), SUNROOM_STOPS[i].name);
  for (let s = 1; s <= STEPS_BETWEEN; s++) rampSample(sunroomStateAt(i + s / (STEPS_BETWEEN + 1), { elev01: 0.5 }), `${SUNROOM_STOPS[i].name}+${s}`);
}
for (let s = 0; s < 48; s++) rampSample(sunroomStateAt((s / 48) * SUNROOM_STOPS.length, { elev01: 0.5 }), `t${s}`);
console.log(`  N2  ink > ink-dim > ink-faint on panel: ${rampChecked} samples, all ordered`);
console.log(`  N3  on face vs off face lightness ratio, lowest ${onOffMin.toFixed(3)}; handle holds 3:1 on panel (in N1 pairs)`);
if (!pairs.some((p) => p.t.name === "handle" && p.grounds.some((g) => g.top === "panel" && !g.under))) failures.push("N3 `handle` is not checked as a 3:1 mark on `panel`");

// N4 pane edge and crease
const EDGE_FLOOR = { morning: 1.107, dawn: 1.121, midday: 1.132, golden: 1.109, dusk: 1.127, night: 1.080 };
const parseLayers = (s) => s.split(/,(?![^(]*\))/).map((p) => {
  const m = /^(inset )?(-?[\d.]+)(?:px)? (-?[\d.]+)(?:px)? (-?[\d.]+)(?:px)?(?: (-?[\d.]+)(?:px)?)? rgba\((\d+),(\d+),(\d+),([\d.]+)\)$/.exec(p.trim());
  if (!m) throw new Error(`cannot parse shadow layer "${p}"`);
  return { inset: !!m[1], x: +m[2], y: +m[3], b: +m[4], s: +(m[5] || 0), c: { r: +m[6], g: +m[7], b: +m[8], a: +m[9] } };
});
const erf = (x) => { const s = Math.sign(x); x = Math.abs(x); const t = 1 / (1 + 0.3275911 * x); return s * (1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x)); };
const Phi = (z) => 0.5 * (1 + erf(z / Math.SQRT2));
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const cover = (l, n, d) => { const on = l.x * n[0] + l.y * n[1]; const w = l.inset ? l.s - on : l.s + on; return l.b > 0 ? Phi((w - d) / (l.b / 2)) : w > d ? 1 : 0; };
const paintC = (base, ls, n, d) => ls.slice().reverse().reduce((g, l) => over({ ...l.c, a: l.c.a * cover(l, n, d) }, g), base);
for (const stop of SUNROOM_STOPS) {
  const state = sunroomStateAt(SUNROOM_STOPS.indexOf(stop), { elev01: 0.5 });
  const sh = sunroomShadows(state.light);
  const ls = parseLayers(`${sh.bevel}, ${sh.pane}`);
  const inn = ls.filter((l) => l.inset);
  const out = ls.filter((l) => !l.inset);
  const panel = hexRgba(state.palette.panel);
  const bg = hexRgba(state.palette.bg);
  const edge = Math.min(...SIDES.map((n) => ratioC(paintC(panel, inn, n, 0.5), paintC(bg, out, n, 0.5))));
  console.log(`  N4  ${stop.name.padEnd(8)} pane edge ${edge.toFixed(3)} (floor ${EDGE_FLOOR[stop.name]})`);
  if (edge < EDGE_FLOOR[stop.name]) failures.push(`N4 ${stop.name}: pane edge ${edge.toFixed(3)} < ${EDGE_FLOOR[stop.name]}`);
}

/* GATE 7 — continuous light and the one changeover (C1, C2, C4, C7b, C8). No sample is exempt. */
console.log("\nGATE 7 — elevation sweep, weather, per-tick ground, changeover fade, lit pill\n");
{
  const worstOf = (state) => auditPalette(state.palette)[0];
  for (const [id, has, combos] of [
    ["C1", [-150, -90, -30, 30, 90, 150], [[0, 0]]],
    ["C2", [-90, 90], [0, 0.5, 1].flatMap((c) => [0, 0.5, 1].map((r) => [c, r]))],
  ]) {
    let worst = { ratio: Infinity };
    let n = 0;
    for (const hourAngleDeg of has) {
      for (const [cloud01, rain01] of combos) {
        for (let i = 0; i <= 10800; i++) {
          const elevationDeg = 90 - i / 100;
          const w = worstOf(sunroomStateAt(sunroomT({ elevationDeg, hourAngleDeg }), { cloud01, rain01 }));
          n++;
          if (w.ratio < worst.ratio) worst = { ...w, at: `el ${elevationDeg.toFixed(2)} ha ${hourAngleDeg} cloud ${cloud01} rain ${rain01}` };
        }
      }
    }
    console.log(`  ${id}  ${n} samples, worst ${worst.fg} on ${worst.surface} ${worst.ratio.toFixed(2)} at ${worst.at}`);
    if (worst.ratio < AA) failures.push(`${id}: ${worst.fg} on ${worst.surface} = ${worst.ratio.toFixed(2)} at ${worst.at}`);
  }

  /* C4: a simulated day at 45° through the shipped sunAt and easing, one tick a minute. A reply lands every 15 min
   * carrying a sun `age` minutes old. The server recomputes the sun on every reply, so 0 (and up to 1, a slow fetch)
   * is what ships and is gated; 0..10, its old cache, is printed only. Cloud swings 0..100% every 3 h and rain
   * 0..4 mm/h every 5 h. The flip tick itself is the changeover, not a step. */
  const days = JSON.parse(execFileSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "--input-type=module", "-e",
    `import { sunAt, easeToward } from "./src/lib/kiosk/sunroom-sun.ts";
const R = Math.PI / 180;
const at = (m, dec) => { const hourAngleDeg = ((((m / 4) % 360) + 360) % 360) - 180;
  return { elevationDeg: Math.asin(Math.sin(45 * R) * Math.sin(dec * R) + Math.cos(45 * R) * Math.cos(dec * R) * Math.cos(hourAngleDeg * R)) / R, hourAngleDeg }; };
const out = [];
for (const dec of [-23.44, 0, 23.44]) for (const [name, age] of [["0", () => 0], ["0..1", (k) => k % 2], ["0..10 (old cache)", (k) => (k * 7) % 11]]) {
  let cloud = null, rain = null, reply, landed = 0; const ticks = [];
  for (let m = 0; m <= 1440; m++) {
    if (m % 15 === 0) { const t = m - age(m / 15); const a = at(t, dec); reply = { ...a, progress01: 0, next: { elevationDeg: at(t + 15, dec).elevationDeg } }; landed = m; }
    cloud = easeToward(cloud, Math.floor(m / 180) % 2, 60000); rain = easeToward(rain, Math.floor(m / 300) % 2, 60000);
    const s = sunAt(reply, m - landed);
    ticks.push([s.elevationDeg, s.hourAngleDeg, cloud, rain]);
  }
  out.push({ label: "dec " + dec + " age " + name, ticks });
}
console.log(JSON.stringify(out));`], { cwd: process.cwd(), maxBuffer: 32 * 1024 * 1024 }).toString());
  let step = { d: 0 };
  let oldStep = 0;
  for (const { label, ticks } of days) {
    let prev = null;
    ticks.forEach(([elevationDeg, hourAngleDeg, cloud01, rain01], m) => {
      const state = sunroomStateAt(sunroomT({ elevationDeg, hourAngleDeg }), { cloud01, rain01 });
      const lum = relativeLuminance(state.palette.bg);
      const d = prev && prev.isDark === state.isDark ? Math.abs(lum - prev.lum) : 0;
      if (label.includes("old cache")) oldStep = Math.max(oldStep, d);
      else if (d > step.d) step = { d, at: `${label} minute ${m}` };
      prev = { lum, isDark: state.isDark };
    });
  }
  console.log(`  C4  ${days.length} simulated days, largest ground step ${step.d.toFixed(4)} (${step.at}); with the old 0..10 min cache ages ${oldStep.toFixed(4)}`);
  if (!(step.d <= 0.02)) failures.push(`C4: ground luminance steps ${step.d.toFixed(4)} in one tick (${step.at})`);

  /* C7b: the old look fading over the new one, with the shipped curve and duration from tokens.css. */
  const css = readFileSync(join(process.cwd(), "src/app/kiosk/sunroom/tokens.css"), "utf8");
  const [x1, y1, x2, y2] = /--sr-m-ease-cross: cubic-bezier\(([^)]+)\)/.exec(css)[1].split(",").map(Number);
  const seconds = Number(/--sr-m-stop: ([\d.]+)s/.exec(css)[1]);
  const bez = (u, a, b) => 3 * (1 - u) ** 2 * u * a + 3 * (1 - u) * u * u * b + u ** 3;
  const eased = (x) => {
    let lo = 0, hi = 1;
    for (let i = 0; i < 40; i++) { const mid = (lo + hi) / 2; if (bez(mid, x1, x2) < x) lo = mid; else hi = mid; }
    return bez(lo, y1, y2);
  };
  const rgbOf = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const lumOf = (c) => 0.2126 * channelLuminance(c[0]) + 0.7152 * channelLuminance(c[1]) + 0.0722 * channelLuminance(c[2]);
  const mix = (a, b, k) => a.map((v, i) => v * k + b[i] * (1 - k));
  for (const hourAngleDeg of [-90, 90]) {
    const above = sunroomStateAt(sunroomT({ elevationDeg: -1.35, hourAngleDeg }));
    const below = sunroomStateAt(sunroomT({ elevationDeg: -1.37, hourAngleDeg }));
    const [from, to] = hourAngleDeg < 0 ? [below, above] : [above, below];
    const label = hourAngleDeg < 0 ? "night to day" : "day to night";
    if (from.isDark === to.isDark) failures.push(`C7b ${label}: no switch between -1.35 and -1.37`);
    let under = 0;
    for (let i = 0; i < 2000; i++) {
      const old = 1 - eased((i + 0.5) / 2000);
      const [hi, lo] = ["ink", "panel"].map((n) => lumOf(mix(rgbOf(from.palette[n]), rgbOf(to.palette[n]), old))).sort((a, b) => b - a);
      if ((hi + 0.05) / (lo + 0.05) < AA) under++;
    }
    const share = under / 2000;
    console.log(`  C7b ${label}: ink on panel under 4.5 for ${(share * 100).toFixed(1)}% of ${seconds}s (${(share * seconds).toFixed(2)}s)`);
    if (share > 0.2 || share * seconds > 0.8) failures.push(`C7b ${label}: under 4.5 for ${(share * 100).toFixed(1)}%, ${(share * seconds).toFixed(2)}s`);
  }

  /* C8: the lit auto-off key's ink (S4: a plain key, no sunlit face). */
  const pill = SUNROOM_STOPS.map((st, i) => {
    const state = sunroomStateAt(i, { elev01: 0.5 });
    return { name: st.name, ratio: contrast(state.palette.ink, sunroomCssVars(state, state.light)["--sr-key"]) };
  });
  console.log(`  C8  ink on key: ${pill.map((p) => `${p.name} ${p.ratio.toFixed(2)}`).join(", ")}`);
  for (const p of pill) if (p.ratio < AA) failures.push(`C8: ink on key at ${p.name} = ${p.ratio.toFixed(2)}`);
}

/* GATE 8 (S4): text and dot on the tray, the key and the lit key, over the stops, the steps between and the weather cube.
 * Slab is --sr-panel and disabled / unavailable is ink-faint on panel-2: both are gate 1. */
{
  console.log("\nGATE 8 — trays and keys\n");
  const hex2 = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const over = (top, base, a) => `#${hex2(base).map((c, i) => Math.round(c + (hex2(top)[i] - c) * a).toString(16).padStart(2, "0")).join("")}`;
  const worst = {};
  const sample = (state, label) => {
    const p = state.palette;
    const v = sunroomCssVars(state, state.light);
    const grounds = { tray: v["--sr-tray"], key: v["--sr-key"] };
    const pairs = [];
    for (const [g, bg] of Object.entries(grounds)) for (const fg of ["ink", "inkDim", "inkFaint", "accent", "ok", "warn", "bad"]) pairs.push([`${fg} on ${g}`, p[fg], bg, AA]);
    const lit = over(p.sunlit, grounds.key, Number(p.onRest));
    pairs.push(["ink on lit key", p.ink, lit, AA], ["dot on lit key", p.ink, lit, 3], ["bad on lit key", p.bad, lit, AA]);
    // Lamp keys: name and level sit on the fill (any hue, or sunlit when unknown); the grip is ink at 0.7 over it.
    // Their unfilled face, the value card (ink on key) and the flat unavailable key (tray) are the pairs above.
    const fills = [["sunlit", p.sunlit]];
    for (let h = 0; h < 360; h += 5) for (const s of [0, 50, 100]) fills.push(["any hue", lampLight(h, s, state.isDark)]);
    for (const [kind, fill] of fills) pairs.push([`ink on lamp fill, ${kind}`, p.ink, fill, AA], [`grip on lamp fill, ${kind}`, over(p.ink, fill, 0.7), fill, 3]);
    // The lamp sheet's dimmer: the ink thumb marks where the fill ends (fill on empty track is not a pair: lamp light is pinned too near it),
    // so the thumb clears 3 on both sides and the track's edge clears 3 on the sheet. Sheet text is ink, inkDim and bad on panel: gate 1.
    for (const [kind, fill] of fills) pairs.push([`dimmer thumb on fill, ${kind}`, p.ink, fill, 3]);
    pairs.push(["dimmer thumb on empty track", p.ink, v["--sr-panel-2"], 3], ["dimmer edge on sheet", v["--sr-edge"], p.panel, 3]);
    for (const [name, fg, bg, need] of pairs) {
      const ratio = contrast(fg, bg);
      if (!worst[name] || ratio < worst[name].ratio) worst[name] = { ratio, need, label };
    }
  };
  for (let i = 0; i < SUNROOM_STOPS.length; i++)
    for (let s = 0; s <= STEPS_BETWEEN; s++) sample(sunroomStateAt(i + s / (STEPS_BETWEEN + 1), { elev01: 0.5 }), `${SUNROOM_STOPS[i].name}+${(s / (STEPS_BETWEEN + 1)).toFixed(2)}`);
  for (const cloud01 of [0, 0.35, 0.7, 1])
    for (const rain01 of [0, 0.5, 1]) for (let s = 0; s < T_SAMPLES; s++) sample(sunroomStateAt((s / T_SAMPLES) * SUNROOM_STOPS.length, { cloud01, rain01 }), `c${cloud01} r${rain01} s${s}`);
  for (const [name, w] of Object.entries(worst)) {
    console.log(`  ${name.padEnd(20)} worst ${w.ratio.toFixed(2)} (need ${w.need}) at ${w.label}`);
    if (w.ratio < w.need) failures.push(`S4 ${name} = ${w.ratio.toFixed(2)} (need ${w.need}) at ${w.label}`);
  }
  for (const name of ["midday", "dusk", "night"]) {
    const i = SUNROOM_STOPS.findIndex((st) => st.name === name);
    if (i < 0) continue;
    const state = sunroomStateAt(i, { elev01: 0.5 });
    const v = sunroomCssVars(state, state.light);
    console.log(`  key/tray luminance step at ${name}: ${(relativeLuminance(v["--sr-key"]) - relativeLuminance(v["--sr-tray"])).toFixed(3)} (key ${v["--sr-key"]}, tray ${v["--sr-tray"]}, ratio ${contrast(v["--sr-key"], v["--sr-tray"]).toFixed(2)})`);
  }
}
ramp.cleanup();

console.log("");
/* GATE 8 — T1 glance type: the sky-tinted inks and the temperature hues on the three grounds, every weather, each 1 degree of
 * elevation from -20 to 60 (so all of 5..18), morning and evening. The date is under 24 px on a phone, so the inks need 4.5;
 * the hues and the 10 pm clock's figures are only ever large text (3). */
console.log("\nGATE 9 — glance type inks and temperature hues\n");
{
  const NEED = { "clock-ink": 3, "key-ink": AA, "board-clock-ink": AA, "night-clock-ink": 3, "temp-cold": 3, "temp-warm": 3, "temp-hot": 3 };
  const worst = {};
  let n = 0;
  for (let elevationDeg = -20; elevationDeg <= 60; elevationDeg++)
    for (const hourAngleDeg of [-150, -90, -30, 30, 90, 150])
      for (const cloud01 of [0, 0.25, 0.5, 0.75, 1])
        for (const rain01 of [0, 0.5, 1]) {
          const state = sunroomStateAt(sunroomT({ elevationDeg, hourAngleDeg }), { cloud01, rain01 });
          const vars = sunroomCssVars(state, state.light, { elevationDeg, cloud01 });
          n++;
          for (const name of Object.keys(NEED))
            for (const surface of SURFACES) {
              const ratio = contrast(vars[`--sr-${name}`], state.palette[surface]);
              const key = `${name} ${state.isDark ? "dark" : "light"}`;
              if (!(ratio >= (worst[key]?.ratio ?? 99))) worst[key] = { name, ratio, at: `${surface} el ${elevationDeg} ha ${hourAngleDeg} cloud ${cloud01} rain ${rain01}` };
            }
        }
  console.log(`  ${n} skies`);
  for (const [key, w] of Object.entries(worst)) {
    console.log(`  ${key.padEnd(24)} ${w.ratio.toFixed(2)} (need ${NEED[w.name]}) ${w.at}`);
    if (w.ratio < NEED[w.name]) failures.push(`G9 ${key} = ${w.ratio.toFixed(2)} at ${w.at}`);
  }
}

if (failures.length) {
  console.log(`${failures.length} FAILURE(S):\n`);
  for (const f of failures) console.log(`  - ${f}`);
  console.log("");
  process.exit(1);
}
console.log("ALL PASS — every stop and every sampled midpoint clears AA 4.5:1, the DS pairs hold, and the light travels.\n");
