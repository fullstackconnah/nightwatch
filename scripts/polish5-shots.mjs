// nw-polish5 captures: Home heading with a partly unreadable change log (home-partial, home-full).
// Never run on the PC: the lead runs it on the test stack. Run: BASE_URL=http://localhost:3006 OUT_DIR=shots node --experimental-strip-types scripts/polish5-shots.mjs
// ONLY (or SHOTS_ONLY) = home-partial | home-full; empty runs all. Playwright >= 1.45.
// Clock and theme pinned as the source scripts do: Home on WK_NOW (a Thursday, Australia/Sydney, en-AU).
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { ZONE } from "./fixtures/kiosk/fixtures.mjs";
import { backupOk, build, buildWeek, CONTAINERS, WIDGETS } from "./fixtures/home/fixtures.ts";

const BASE_URL = (process.env.BASE_URL ?? "http://localhost:3006").replace(/\/$/, "");
const OUT_DIR = process.env.OUT_DIR ?? "shots";
const ONLY = process.env.SHOTS_ONLY || process.env.ONLY || "";
const PAD = 16;
const WEEK_MS = 7 * 86_400_000;
const WK_NOW = Date.parse("2026-11-12T09:00:00+11:00");
const HEADING = "Last 7 days · log partly unreadable";

mkdirSync(OUT_DIR, { recursive: true });
const results = { failed: 0, checks: [] };
const rec = (key, ok, value) => {
  results.checks.push({ key, ok, value });
  if (!ok) results.failed += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${key}: ${JSON.stringify(value)}`);
};
let curPage = null;
async function step(name, fn) {
  try {
    return await fn();
  } catch (e) {
    const slug = name.replace(/[^a-z0-9]+/gi, "-");
    if (curPage) await curPage.screenshot({ path: join(OUT_DIR, `polish5-FAILED-${slug}.png`), fullPage: true }).catch(() => {});
    const msg = String(e?.message ?? e).split(/\r?\n/)[0];
    console.log(`STEP FAILED ${name}: ${msg}`);
    throw new Error(`step "${name}": ${msg}`);
  }
}

/** Padded clip of a box; fixed or sticky chrome that only overlaps the padding trims the clip, chrome over the box itself fails the check (same as ask-deadline-shots.mjs). */
async function paddedCrop(page, locator, file, viewport) {
  await locator.scrollIntoViewIfNeeded();
  const bb = await locator.boundingBox();
  if (!bb) throw new Error("crop target has no box");
  const x = Math.max(0, bb.x - PAD), y = Math.max(0, bb.y - PAD);
  const clip = { x, y, width: Math.min(viewport.width - x, bb.width + PAD * 2), height: Math.min(viewport.height - y, bb.height + PAD * 2) };
  const chrome = await locator.evaluate((el, c) => {
    const hits = [];
    const round = (v) => Math.round(v * 10) / 10;
    for (const n of document.querySelectorAll("body *")) {
      const cs = getComputedStyle(n);
      const pos = cs.position;
      // shortcut: pointer-events:none layers (the kiosk sky and light-leak backdrops) are decoration behind the content, not chrome; revisit if one ever paints over it
      if ((pos !== "fixed" && pos !== "sticky") || n.contains(el) || cs.pointerEvents === "none") continue;
      const r = n.getBoundingClientRect();
      if (r.width && r.height && r.left < c.x + c.width && r.right > c.x && r.top < c.y + c.height && r.bottom > c.y) {
        hits.push({ el: n.tagName + "." + String(n.className).slice(0, 40), left: round(r.left), top: round(r.top), right: round(r.right), bottom: round(r.bottom) });
      }
    }
    return hits;
  }, clip);
  let covered = false;
  for (const r of chrome) {
    if (r.left < bb.x + bb.width && r.right > bb.x && r.top < bb.y + bb.height && r.bottom > bb.y) { covered = true; continue; }
    if (r.bottom <= bb.y) { const ny = Math.max(clip.y, r.bottom); clip.height -= ny - clip.y; clip.y = ny; }
    else if (r.top >= bb.y + bb.height) clip.height = Math.min(clip.height, r.top - clip.y);
    else if (r.right <= bb.x) { const nx = Math.max(clip.x, r.right); clip.width -= nx - clip.x; clip.x = nx; }
    else clip.width = Math.min(clip.width, r.left - clip.x);
  }
  rec(`${file}: crop not covered by fixed or sticky chrome`, !covered, { box: bb, clip, chrome });
  await page.screenshot({ path: join(OUT_DIR, file), clip });
}

/** Home with the 7-day range answered by the weekCovered fixture cut to three events; partial adds `changes.partial: true`. */
async function homeState(name, partial, widths) {
  const browser = await chromium.launch({ headless: true });
  try {
    const fixW = buildWeek(WK_NOW).weekCovered;
    // weekCovered is a whole report: loggedFrom older than since, four events; cut to three.
    const week = { ...fixW, changes: { ...fixW.changes, events: fixW.changes.events.slice(0, 3), ...(partial ? { partial: true } : {}) } };
    for (const vp of widths) {
      const viewport = { width: vp, height: vp === 390 ? 844 : 900 };
      const context = await browser.newContext({ viewport, timezoneId: ZONE, locale: "en-AU", ...(vp === 390 ? { hasTouch: true, isMobile: true } : {}) });
      const login = await context.request.post(`${BASE_URL}/api/auth/login`, { data: { password: "x" } });
      if (!login.ok()) throw new Error(`login failed: HTTP ${login.status()}`);
      await context.addInitScript((t) => { try { window.localStorage.setItem("home-last-looked", String(t)); } catch {} }, WK_NOW - 8 * 3600_000);
      const page = await context.newPage();
      curPage = page;
      page.setDefaultTimeout(30_000);
      const attReqs = [];
      page.on("request", (r) => { if (r.url().includes("/api/attention")) attReqs.push(r.url()); });
      await page.clock.setFixedTime(WK_NOW);
      await page.route("**/api/attention*", (route) => {
        const since = Number(new URL(route.request().url()).searchParams.get("since"));
        return route.fulfill({ json: Math.abs(since - (WK_NOW - WEEK_MS)) < 60_000 ? week : build(WK_NOW).quiet });
      });
      await page.route("**/api/docker/containers", (route) => route.fulfill({ json: CONTAINERS }));
      await page.route("**/api/backup", (route) => route.fulfill({ json: backupOk(WK_NOW) }));
      await page.route("**/api/widgets", (route) => route.fulfill({ json: WIDGETS }));
      await page.goto(`${BASE_URL}/`, { waitUntil: "domcontentloaded" });
      await page.addStyleTag({ content: "nextjs-portal{display:none!important}" });
      await page.locator(".hm-answer").waitFor({ timeout: 30_000 });
      const h2 = page.locator('[data-feature="changes"] h2');
      // A click before hydration is a no-op and the heading stays "Since you last looked": wait for its time (last look read), click, then wait for the 7-day heading.
      await step(`${name}@${vp}: pick 7 days`, async () => {
        await page.waitForFunction(() => /^Since you last looked · [0-9]/.test(document.querySelector('[data-feature="changes"] h2')?.textContent ?? ""), null, { timeout: 15_000 });
        await page.getByRole("button", { name: "Last 7 days" }).click();
        await page.waitForFunction(() => /^Last 7 days/.test(document.querySelector('[data-feature="changes"] h2')?.textContent ?? ""), null, { timeout: 15_000 })
          .catch(async (e) => { throw new Error(`heading "${await h2.textContent()}", /api/attention requests: ${attReqs.join(" | ")}; ${e.message}`); });
      });
      const m = await h2.evaluate((el) => {
        const lh = parseFloat(getComputedStyle(el).lineHeight) || parseFloat(getComputedStyle(el).fontSize) * 1.2;
        return { text: el.textContent, sw: el.scrollWidth, cw: el.clientWidth, lines: Math.round(el.getBoundingClientRect().height / lh) };
      });
      const tag = `${name}@${vp}`;
      rec(`${tag}: heading text`, m.text === (partial ? HEADING : "Last 7 days"), m.text);
      rec(`${tag}: heading does not overflow (scrollWidth <= clientWidth)`, m.sw <= m.cw, { scrollWidth: m.sw, clientWidth: m.cw });
      if (partial) rec(`${tag}: heading lines`, vp === 390 ? m.lines <= 2 : m.lines === 1, m.lines);
      await paddedCrop(page, page.locator('[data-feature="changes"]'), `polish5-${name}-${vp}.png`, viewport);
      await page.screenshot({ path: join(OUT_DIR, `polish5-${name}-full-${vp}.png`), fullPage: true });
      await context.close();
    }
  } finally {
    await browser.close();
  }
}

const want = (n) => !ONLY || ONLY.split(",").includes(n);
try {
  if (want("home-partial")) await homeState("home-partial", true, [390, 1280]);
  if (want("home-full")) await homeState("home-full", false, [390]);
} catch (e) {
  rec("script", false, String(e?.message ?? e));
}
console.log(JSON.stringify({ failed: results.failed, checks: results.checks }));
process.exit(results.failed ? 1 : 0);
