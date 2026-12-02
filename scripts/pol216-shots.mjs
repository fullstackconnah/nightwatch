/* pol216: (1) kiosk briefing headline rows are leading-snug; (2) the Save widget button is disabled while its PUT is pending.
 *
 *   BASE_URL=http://localhost:3006 OUT_DIR=shots node scripts/pol216-shots.mjs
 *
 * Headlines state copied from hrm2a-shots.mjs (stubbed /kiosk/api/briefing). Settings part: GET /api/settings from the calm fixture,
 * the PUT never answers; two clicks must send exactly one PUT and Save must be disabled meanwhile. Exits 1 when a check fails.
 */
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { CONTAINERS, FIXTURES, NOW } from "./fixtures/settings/fixtures.mjs";
import { writeFileSync } from "node:fs";
import { QUIET, ROUTES, ZONE, calInstant, calWeatherFor } from "./fixtures/kiosk/fixtures.mjs";
import { cropElement } from "./lib/crop.mjs";

const BASE_URL = (process.env.BASE_URL ?? "http://localhost:3006").replace(/\/$/, "");
const OUT_DIR = process.env.OUT_DIR ?? "shots";
const URL_ = `${BASE_URL}/kiosk?theme=sunroom&wx=overcast&wxsun=day&layout=standard`;
const VIEWPORT = { width: 1180, height: 820 };

const HEADLINES = {
  status: "ok",
  date: "2026-06-15",
  news: {
    headlines: [
      "Grid operator warns of a cold snap this week",
      "Council approves the new tram extension",
      "Local team wins the cup final in extra time",
      "Port reports a record month for exports",
    ],
    source: "ABC News",
  },
};
const STATES = [{ name: "headlines", briefing: HEADLINES }];

mkdirSync(OUT_DIR, { recursive: true });
const browser = await chromium.launch({ headless: true });
let failed = 0;
const results = {};
const check = (name, ok, detail = "") => {
  results[name] = !!ok;
  if (!ok) { failed++; console.log(`FAIL ${name} ${detail}`); }
};

for (const { name, briefing } of STATES) {
  let context;
  try {
  context = await browser.newContext({ viewport: VIEWPORT, timezoneId: ZONE });
  await context.clock.setFixedTime(new Date(calInstant("07:30")));
  const page = await context.newPage();
  await page.route("**/kiosk/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/briefing") && briefing === null) return new Promise(() => {}); // hang: no data yet
    const json = path.endsWith("/weather") ? calWeatherFor("ordinary") : path.endsWith("/briefing") ? briefing : (ROUTES[path] ?? QUIET);
    return route.fulfill({ json });
  });
  await page.goto(URL_, { waitUntil: "domcontentloaded" });
  await page.addStyleTag({ content: "nextjs-portal{display:none!important}" });
  const card = page.locator('[data-kiosk-card="briefing"]');
  if (name === "empty") await page.waitForTimeout(4000); // nothing to wait on: let the briefing answer land
  else await card.waitFor({ state: "attached", timeout: 30_000 });
  await page.waitForTimeout(1500);

  if (name === "empty") {
    check("empty: no briefing card rendered", (await card.count()) === 0);
    await context.close();
    continue;
  }

  const rows = await card.locator("ul > li").count();
  check("headlines: at least 1 headline row", rows >= 1, `rows=${rows}`);
  const bad = await card.locator("ul > li").evaluateAll((els) =>
    els.map((e) => { const cs = getComputedStyle(e); return { lh: parseFloat(cs.lineHeight), fs: parseFloat(cs.fontSize) }; }).filter((m) => !(Math.abs(m.lh - 1.375 * m.fs) <= 0.5)));
  check("headlines: line-height = 1.375 x font-size within 0.5px on every row", bad.length === 0, JSON.stringify(bad));
  const res = await cropElement(page, card, join(OUT_DIR, "pol216-briefing-headlines.png"));
  check(`${name}: crop is clear of chrome`, res.ok, res.ok ? "" : JSON.stringify(res));
  } catch (e) { check(`${name}: kiosk section ran`, false, String(e.message).slice(0, 300)); }
  await context?.close();
}

// ---- Save widget pending state (1440x900) ----
{
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, timezoneId: ZONE });
  try {
  // The test stack's dev login takes any password (as settings-shots.mjs).
  const login = await context.request.post(`${BASE_URL}/api/auth/login`, { data: { password: "x" } });
  if (!login.ok()) throw new Error(`login failed: HTTP ${login.status()}`);
  const page = await context.newPage();
  const puts = [];
  page.on("request", (r) => r.method() === "PUT" && new URL(r.url()).pathname === "/api/settings" && puts.push(1));
  await page.route("**/api/docker/containers", (route) => route.fulfill({ json: CONTAINERS }));
  await page.route("**/api/settings", (route) => (route.request().method() === "GET" ? route.fulfill({ json: FIXTURES.calm.get }) : new Promise(() => {}))); // PUT never answers
  await page.clock.install({ time: NOW });
  await page.goto(`${BASE_URL}/settings`, { waitUntil: "domcontentloaded" });
  const strip = page.locator('[data-k="open-dashboard"]'); // the Dashboard strip holds the widget list (settings-shots.mjs openStrip)
  await strip.waitFor({ timeout: 30_000 });
  if ((await strip.getAttribute("aria-expanded")) !== "true") await strip.click();
  const edit = page.getByRole("button", { name: "edit", exact: true }).filter({ visible: true }).first();
  await edit.waitFor({ timeout: 30_000 });
  await edit.click();
  const save = page.getByRole("button", { name: "Save widget" }).filter({ visible: true });
  await save.waitFor({ timeout: 10_000 });
  check("widget: Save enabled before the click", await save.isEnabled());
  await save.click();
  await save.click({ force: true, timeout: 2000 }).catch(() => {});
  await page.waitForTimeout(800);
  check("widget: Save disabled while the PUT is pending", (await save.evaluate((b) => b.disabled)) === true);
  const clears = page.getByRole("button", { name: /^Clear/ }).filter({ visible: true }); // w1 has keySet, so its Clear renders
  const nClear = await clears.count();
  check("widget: Clear buttons are disabled while the PUT is pending", nClear > 0 && (await clears.evaluateAll((bs) => bs.every((b) => b.disabled))), `clears=${nClear}`);
  check("widget: exactly one PUT after two clicks", puts.length === 1, `puts=${puts.length}`);
  const res = await cropElement(page, save.locator("xpath=../.."), join(OUT_DIR, "pol216-widget-saving.png"));
  check("widget: crop is clear of chrome", res.ok, res.ok ? "" : JSON.stringify(res));
  } catch (e) { check("widget: settings section ran", false, String(e.message).slice(0, 300)); }
  await context.close();
}

await browser.close();
writeFileSync(join(OUT_DIR, "checks.json"), JSON.stringify({ failed, checks: results }, null, 2));
console.log(JSON.stringify({ failed, checks: results }));
process.exit(failed ? 1 : 0);
