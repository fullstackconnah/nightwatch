/* hrm2a: the kiosk Morning Briefing card is headlines only (Hermes digest and summary removed).
 *
 *   BASE_URL=http://localhost:3006 OUT_DIR=shots node scripts/hrm2a-shots.mjs
 *
 * One crop per state (headlines, loading placeholder; ok with no news renders no card, so no crop) at 1180x820, plus the numeric checks:
 * the headlines state has no summary element and at least 1 headline row and no digest text; loading shows 'Headlines are being prepared…'; empty (ok, no news) renders no briefing card.
 * Setup copied from kiosk-shots.mjs: the sunroom theme pinned to overcast / day, a fixed 07:30 morning clock,
 * and every /kiosk/api/* mocked from the shared fixtures. Exits 1 when a check fails.
 */
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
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
const STATES = [
  { name: "headlines", briefing: HEADLINES },
  { name: "empty", briefing: { status: "ok", date: "2026-06-15" } },
  { name: "loading", briefing: null }, // the route never answers: first load
];

mkdirSync(OUT_DIR, { recursive: true });
const browser = await chromium.launch({ headless: true });
let failed = 0;
const results = {};
const check = (name, ok, detail = "") => {
  results[name] = !!ok;
  if (!ok) { failed++; console.log(`FAIL ${name} ${detail}`); }
};

for (const { name, briefing } of STATES) {
  const context = await browser.newContext({ viewport: VIEWPORT, timezoneId: ZONE });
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
  const text = await card.innerText();
  if (name === "headlines") {
    check("headlines: at least 1 headline row", rows >= 1, `rows=${rows}`);
    check("headlines: at most 4 rows", rows <= 4, `rows=${rows}`);
    check("headlines: no summary element", (await card.locator("[data-briefing-summary], .briefing-summary").count()) === 0);
    check("headlines: no digest text", !/Action needed|Overnight/i.test(text));
    check("headlines: source label shown", /ABC News/i.test(text));
  } else {
    check("loading: no headline rows", rows === 0, `rows=${rows}`);
    check("loading: placeholder copy is 'Headlines are being prepared…'", text.includes("Headlines are being prepared…"));
  }
  const res = await cropElement(page, card, join(OUT_DIR, `hrm2a-briefing-${name}.png`));
  check(`${name}: crop is clear of chrome`, res.ok, res.ok ? "" : JSON.stringify(res));
  await context.close();
}

await browser.close();
console.log(JSON.stringify({ failed, checks: results }));
process.exit(failed ? 1 : 0);
