#!/usr/bin/env node
/* Captures for the Hermes UI removal (nw-hrm1): the settings page, the side nav, the kiosk elevated stack and the assistant widget.
 * Prints the numeric checks as one JSON object on the last line (FAIL lines before it). Opens no images itself.
 * Never run on the PC: the lead runs it on the test stack (playwright is not a dependency of this repo).
 *
 *   BASE_URL=http://host:3006 OUT_DIR=shots node scripts/hrm1-shots.mjs
 *   SHOTS_ONLY=settings|nav|kiosk   (an empty value runs every state)
 *
 * States: settings-1440 (full page), nav-1440 (crop of the side nav), kiosk-1280x800 (full page, ?theme=sunroom&wx=overcast&wxsun=day,
 * clock pinned to PINNED_ISO), kiosk-elevated-stack (crop where the voice panel was), kiosk-assistant (crop of the assistant widget).
 * Checks: no "Hermes" or "Voice" text on /settings or in the nav; the elevated stack holds Appearance then Admin (2 children, no voice panel);
 * the assistant copy no longer names Hermes.
 */
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { cropElement } from "./lib/crop.mjs";
import { FIXTURES } from "./fixtures/settings/fixtures.mjs";
import { PINNED_ISO, QUIET, ROUTES, ZONE } from "./fixtures/kiosk/fixtures.mjs";

const BASE_URL = (process.env.BASE_URL ?? "http://localhost:3006").replace(/\/$/, "");
const OUT_DIR = process.env.OUT_DIR ?? "shots";
const ONLY = process.env.SHOTS_ONLY || process.env.ONLY || "";
const SLOW = 40_000;
const results = {};
let failed = 0;
const check = (key, ok, value) => {
  results[key] = ok ? value : `FAIL: ${JSON.stringify(value)}`;
  if (!ok) {
    failed++;
    console.log(`FAIL ${key}: ${JSON.stringify(value)}`);
  }
};
mkdirSync(OUT_DIR, { recursive: true });
const want = (n) => !ONLY || ONLY.split(",").includes(n);
const json = (route, body) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });

async function crop(page, locator, name) {
  const r = await cropElement(page, locator, join(OUT_DIR, `${name}.png`));
  check(`${name} crop`, r.ok, r);
}

async function settingsAndNav() {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.request.post(`${BASE_URL}/api/auth/login`, { data: { password: "x" } });
    const page = await context.newPage();
    await page.route("**/api/settings", (route) => (route.request().method() === "GET" ? json(route, FIXTURES.calm.get) : route.fallback()));
    await page.goto(`${BASE_URL}/settings`, { waitUntil: "domcontentloaded", timeout: 90_000 });
    await page.addStyleTag({ content: "nextjs-portal{display:none!important}" });
    await page.locator("[data-feature=chip]").waitFor({ timeout: SLOW });
    await page.waitForFunction(() => document.querySelector("[data-feature=chip]")?.textContent?.trim() !== "Loading", null, { timeout: SLOW });
    await page.waitForTimeout(500);
    if (want("settings")) {
      const body = await page.locator("main").first().innerText();
      check("settings: no Hermes or Voice text", !/hermes|voice/i.test(body), body.match(/.{0,30}(hermes|voice).{0,30}/i)?.[0] ?? null);
      check("settings: eleven strips", (await page.locator('[data-k^="open-"]').count()) === 11, await page.locator('[data-k^="open-"]').count());
      await page.screenshot({ path: join(OUT_DIR, "settings-1440.png"), fullPage: true });
    }
    if (want("nav")) {
      const nav = page.locator("nav").first();
      const labels = await nav.locator("a").allInnerTexts();
      check("nav: no Hermes item", !labels.some((l) => /hermes/i.test(l)), labels);
      check("nav: AI lanes follows Git", labels.findIndex((l) => /AI lanes/.test(l)) === labels.findIndex((l) => /^Git$/.test(l.trim())) + 1, labels);
      await crop(page, nav, "nav-1440");
    }
    await context.close();
  } finally {
    await browser.close();
  }
}

async function kiosk() {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, timezoneId: ZONE });
    await context.clock.install({ time: new Date(PINNED_ISO) }); // daytime: a night run gets the overlay and the PIN pad never opens
    const page = await context.newPage();
    page.setDefaultTimeout(SLOW);
    let elevated = false;
    const until = Date.parse(PINNED_ISO) + 3_600_000;
    await page.route("**/kiosk/api/**", (route) => json(route, ROUTES[new URL(route.request().url()).pathname] ?? QUIET));
    await page.route("**/api/auth/kiosk", (route) => (route.request().method() === "POST" ? ((elevated = true), json(route, { ok: true, expiresAt: until })) : route.fallback()));
    await page.route("**/api/auth/kiosk/refresh", (route) => json(route, elevated ? { elevated: true, expiresAt: until } : { elevated: false }));
    await page.goto(`${BASE_URL}/kiosk?theme=sunroom&wx=overcast&wxsun=day`, { waitUntil: "domcontentloaded", timeout: 90_000 });
    await page.addStyleTag({ content: "nextjs-portal{display:none!important}" });
    await page.locator('[data-kiosk-theme="sunroom"]').first().waitFor({ state: "attached" });
    await page.waitForTimeout(1200);
    await page.getByRole("button", { name: /^Admin/ }).first().click();
    await page.getByRole("button", { name: "digit 0" }).waitFor();
    for (const dg of "0000") await page.getByRole("button", { name: `digit ${dg}` }).click();
    await page.getByText("elevated", { exact: true }).first().waitFor();
    await page.waitForTimeout(800);
    await page.screenshot({ path: join(OUT_DIR, "kiosk-1280x800.png"), fullPage: true });
    // The elevated stack is the flex-col Rise that held the voice panel, the appearance picker and the admin panel.
    const stack = page.locator("div.col-span-12.flex.flex-col.items-center.gap-4").first();
    await stack.waitFor();
    const kids = await stack.evaluate((el) => ({ n: el.children.length, gap: getComputedStyle(el).rowGap, text: el.innerText }));
    check("kiosk stack: two children, gap-4 (16px)", kids.n === 2 && kids.gap === "16px", { n: kids.n, gap: kids.gap });
    check("kiosk stack: no voice or Hermes text", !/hermes|ask by voice|tap to ask/i.test(kids.text), kids.text.slice(0, 200));
    await crop(page, stack, "kiosk-elevated-stack");
    const assistant = page.locator("form", { has: page.getByLabel("Send to the assistant") }).first();
    await assistant.waitFor({ timeout: 5000 }).catch(() => {
      throw new Error("the assistant widget is not on this kiosk view: enable it in the fixture layout before shooting");
    });
    check("kiosk assistant: no Hermes text", !/hermes/i.test(await assistant.evaluate((el) => el.parentElement?.innerText ?? el.innerText)), null);
    await crop(page, assistant, "kiosk-assistant");
    await context.close();
  } finally {
    await browser.close();
  }
}

try {
  if (want("settings") || want("nav")) await settingsAndNav();
  if (want("kiosk")) await kiosk();
} catch (e) {
  failed++;
  results.script = `FAIL: ${String(e?.message ?? e)}`;
  console.log(`FAIL script: ${String(e?.message ?? e)}`);
}
console.log(JSON.stringify({ failed, checks: results }));
process.exit(failed ? 1 : 0);
