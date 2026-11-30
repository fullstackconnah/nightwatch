// Hunt 197 voice states: the Hermes Ask mic (idle, recording, auth error, timeout, unsupported) and the kiosk voice control's auth error.
// Never run on the PC: the lead runs it on the test stack (playwright container on the server).
// Run: SHOTS_ONLY=voice-h197 BASE_URL=http://localhost:3006 OUT_DIR=shots node scripts/voice-h197-shots.mjs  (empty SHOTS_ONLY runs it too)
// Playwright >= 1.45 (page.clock). Chromium fakes the microphone (as voice-shots.mjs); /api/voice/status and /transcribe are answered by page.route.
// No cropElement helper exists in this repo (voice-shots.mjs says the same), so the crop is a padded clip plus an explicit fixed/sticky chrome check.
import { chromium } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PINNED_ISO, QUIET, ROUTES, ZONE } from "./fixtures/kiosk/fixtures.mjs";
import { FIXTURES, NOW } from "./fixtures/hermes/fixtures.mjs";

const BASE_URL = (process.env.BASE_URL ?? "http://localhost:3006").replace(/\/$/, "");
const OUT_DIR = process.env.OUT_DIR ?? "shots";
const ONLY = process.env.SHOTS_ONLY || process.env.ONLY || "voice-h197";
const AUTH_COPY = "Sign in again to use voice.";
const KIOSK_COPY = "The kiosk is locked: enter the PIN again.";
const TIMEOUT_COPY = "The transcription service took too long. Try again.";
const WIDTHS = [
  { name: "1440", viewport: { width: 1440, height: 900 }, extra: {} },
  { name: "390", viewport: { width: 390, height: 844 }, extra: { hasTouch: true, isMobile: true } },
];
const KIOSK_VIEWPORT = { width: 1024, height: 768 }; // as voice-shots.mjs (SIZES[1] in kiosk-shots.mjs)
const KIOSK_URL = `${BASE_URL}/kiosk?theme=sunroom&wx=overcast&wxsun=day&layout=standard`;
const PAD = 16;
const STEP_MS = 15_000;

mkdirSync(OUT_DIR, { recursive: true });
const results = { checks: {}, failed: [], errors: [], notes: {} };
const tally = {}; // state -> [pass, total]
const rec = (state, key, ok, value) => {
  const k = `${state}: ${key}`;
  results.checks[k] = { ok, value };
  tally[state] ??= [0, 0];
  tally[state][1] += 1;
  if (ok) tally[state][0] += 1;
  else results.failed.push(k);
  console.log(`${ok ? "ok  " : "FAIL"} ${k}: ${JSON.stringify(value)}`);
};
let curPage = null;
async function step(name, fn) {
  try {
    return await fn();
  } catch (e) {
    const slug = name.replace(/[^a-z0-9]+/gi, "-");
    if (curPage) await curPage.screenshot({ path: join(OUT_DIR, `voice-h197-FAILED-${slug}.png`), fullPage: true }).catch(() => {});
    const msg = String(e?.message ?? e).split(/\r?\n/)[0];
    console.log(`STEP FAILED ${name}: ${msg}`);
    throw new Error(`step "${name}": ${msg}`);
  }
}

/** Padded clip of a box; chrome that only overlaps the padding trims the clip, chrome over the box itself fails the check. */
async function paddedCrop(page, locator, file, viewport, state) {
  await locator.scrollIntoViewIfNeeded();
  const bb = await locator.boundingBox();
  if (!bb) throw new Error("crop target has no box");
  const x = Math.max(0, bb.x - PAD), y = Math.max(0, bb.y - PAD);
  const clip = { x, y, width: Math.min(viewport.width - x, bb.width + PAD * 2), height: Math.min(viewport.height - y, bb.height + PAD * 2) };
  const chrome = await locator.evaluate((el, c) => {
    const hits = [];
    for (const n of document.querySelectorAll("body *")) {
      const cs = getComputedStyle(n);
      // shortcut: pointer-events:none layers (kiosk sky backdrops) are decoration behind content, not chrome; revisit if one ever paints over it
      if ((cs.position !== "fixed" && cs.position !== "sticky") || n.contains(el) || cs.pointerEvents === "none") continue;
      const r = n.getBoundingClientRect();
      if (r.width && r.height && r.left < c.x + c.width && r.right > c.x && r.top < c.y + c.height && r.bottom > c.y)
        hits.push({ el: n.tagName + "." + String(n.className).slice(0, 40), left: r.left, top: r.top, right: r.right, bottom: r.bottom });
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
  rec(state, "crop not covered by fixed or sticky chrome", !covered, { box: bb, chrome });
  await page.screenshot({ path: join(OUT_DIR, file), clip });
}

const noSideways = (state, page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth).then((ok) => rec(state, "no horizontal overflow", ok, null));

// One Hermes page per state and width. mode: idle | recording | auth | timeout | unsupported
async function hermesState(browser, mode, w) {
  const state = `mic-${mode === "auth" ? "error-auth" : mode === "timeout" ? "error-timeout" : mode}`;
  const tag = `${state}@${w.name}`;
  const context = await browser.newContext({ viewport: w.viewport, ...w.extra, timezoneId: "Australia/Sydney", permissions: ["microphone"] });
  try {
    const login = await context.request.post(`${BASE_URL}/api/auth/login`, { data: { password: "x" } }); // the test stack's dev login takes any password
    if (!login.ok()) throw new Error(`login failed: HTTP ${login.status()}`);
    if (mode === "unsupported") await context.addInitScript(() => { Object.defineProperty(window, "MediaRecorder", { value: undefined, configurable: true }); });
    const page = await context.newPage();
    curPage = page;
    page.setDefaultTimeout(STEP_MS);
    const fx = FIXTURES.calm;
    await page.route("**/api/hermes-ctl/status", (route) => route.fulfill({ json: fx.status }));
    await page.route("**/api/hermes-ctl/activity", (route) => route.fulfill({ json: fx.activity }));
    await page.route("**/api/voice/status", (route) => route.fulfill({ json: { configured: true } }));
    await page.route("**/api/voice/transcribe", (route) => {
      if (mode === "auth") return route.fulfill({ status: 401, json: { status: "unauthorized" } });
      if (mode === "timeout") return undefined; // never answered
      return route.fulfill({ status: 502, json: { status: "unreachable", detail: "unused" } });
    });
    await page.clock.install({ time: NOW });
    await page.goto(`${BASE_URL}/hermes`, { waitUntil: "domcontentloaded" });
    await page.addStyleTag({ content: "nextjs-portal{display:none!important}" });
    await page.locator("[data-feature=chip]").waitFor();
    await page.waitForFunction(() => document.querySelector("[data-feature=chip]")?.textContent?.trim() !== "Checking");
    const detail = page.locator(".st-pane, .st-body");
    await step(`${tag}: open ask`, async () => {
      const t = page.locator('[data-k="open-ask"]');
      if ((await t.getAttribute("aria-expanded")) !== "true") await t.click();
      await detail.getByRole("textbox", { name: "Ask Hermes" }).waitFor();
    });
    const ta = detail.getByRole("textbox", { name: "Ask Hermes" });
    const row = ta.locator("xpath=..");
    const mic = mode === "unsupported" ? detail.getByRole("button", { name: "Voice input unavailable" }) : detail.getByRole("button", { name: /^(Ask by voice|Stop recording|Transcribing…)$/ });
    await step(`${tag}: mic present`, () => mic.waitFor());

    if (mode === "idle") {
      await ta.focus();
      await page.keyboard.press("Tab");
      const active = await page.evaluate(() => document.activeElement?.getAttribute("aria-label"));
      rec(state, "document.activeElement is the mic button", active === "Ask by voice", active);
      const ring = await mic.evaluate((el) => { const cs = getComputedStyle(el); return { boxShadow: cs.boxShadow, outline: cs.outlineStyle }; });
      results.notes[`${tag} focus ring css`] = ring;
    } else if (mode === "recording") {
      await mic.click();
      await step(`${tag}: recording`, () => detail.getByRole("button", { name: "Stop recording" }).waitFor());
      rec(state, "button is in its recording state", await detail.getByRole("button", { name: "Stop recording" }).count() === 1, null);
    } else if (mode === "auth") {
      await mic.click();
      await step(`${tag}: recording`, () => detail.getByRole("button", { name: "Stop recording" }).waitFor());
      await page.waitForTimeout(800); // the fake device needs a moment of audio or the clip is empty
      await detail.getByRole("button", { name: "Stop recording" }).click();
      await step(`${tag}: error shown`, () => row.locator("xpath=..").getByText(AUTH_COPY, { exact: true }).waitFor());
    } else if (mode === "timeout") {
      await mic.click();
      await step(`${tag}: recording`, () => detail.getByRole("button", { name: "Stop recording" }).waitFor());
      await page.waitForTimeout(800);
      await detail.getByRole("button", { name: "Stop recording" }).click();
      await step(`${tag}: transcribing`, () => detail.getByRole("button", { name: "Transcribing…" }).waitFor());
      await page.clock.fastForward(46_000);
      const err = detail.getByText(TIMEOUT_COPY, { exact: true });
      // AbortSignal.timeout is native and may ignore the fake clock; fall back to the real 45 s
      const shown = await err.waitFor({ timeout: 3000 }).then(() => true, () => false);
      results.notes[`${tag} timeout fired by fastForward`] = shown;
      if (!shown) await step(`${tag}: timeout (real wait)`, () => err.waitFor({ timeout: 60_000 }));
    }
    await page.waitForTimeout(400);

    // checks
    const bodyText = await detail.first().textContent(); // textContent: the microlabel CSS uppercases innerText
    if (mode === "auth") rec(state, "exact copy in DOM", bodyText.includes(AUTH_COPY), AUTH_COPY);
    if (mode === "timeout") {
      rec(state, "exact copy in DOM", bodyText.includes(TIMEOUT_COPY), TIMEOUT_COPY);
      const idle = detail.getByRole("button", { name: "Ask by voice" });
      rec(state, "button back to idle (label Ask by voice)", (await idle.count()) === 1, null);
      results.notes[`${tag} idle button disabled`] = { disabled: await idle.first().isDisabled(), note: (await detail.locator(".st-note").allTextContents()).join(" | ") };
    }
    if (mode === "unsupported") {
      const info = await mic.evaluate((el) => ({ ariaDisabled: el.getAttribute("aria-disabled"), disabled: el.disabled, title: el.getAttribute("title"), reason: document.getElementById(el.getAttribute("aria-describedby") ?? "")?.textContent }));
      results.notes[`${tag} renders`] = info;
      rec(state, "renders an aria-disabled mic with the reason", info.ariaDisabled === "true" && !!info.reason, info);
    }
    if (mode === "auth") {
      const g = await page.evaluate(() => {
        const ta = document.querySelector('textarea[aria-label="Ask Hermes"]');
        const mic = document.querySelector('button[aria-label="Ask by voice"]');
        const p = [...document.querySelectorAll('p[role="status"]')].find((e) => e.textContent?.trim() === "Sign in again to use voice.");
        const t = (e) => e?.getBoundingClientRect();
        return { ta: t(ta)?.top, mic: t(mic)?.top, err: t(p)?.top, taBottom: t(ta)?.bottom, micBottom: t(mic)?.bottom };
      });
      rec(state, "textarea and mic share a top within 4 px", Math.abs(g.ta - g.mic) <= 4, g);
      rec(state, "error line top is below both", g.err >= Math.max(g.taBottom, g.micBottom) - 0.5, g);
    }
    rec(state, "mic button has no aria-pressed", (await mic.getAttribute("aria-pressed")) === null, null);
    rec(state, "no aria-pressed anywhere in the ask row", (await row.locator("[aria-pressed]").count()) === 0, null);
    await noSideways(state, page);
    await paddedCrop(page, row.locator("xpath=.."), `${state}-${w.name}.png`, w.viewport, state);
    await page.screenshot({ path: join(OUT_DIR, `${state}-${w.name}-full.png`), fullPage: true });
  } finally {
    await context.close();
  }
}

async function kioskAuth(browser) {
  const state = "kiosk-auth";
  const context = await browser.newContext({ viewport: KIOSK_VIEWPORT, permissions: ["microphone"], timezoneId: ZONE });
  try {
    await context.clock.install({ time: new Date(PINNED_ISO) }); // daytime: the night overlay would block the PIN pad; time still flows for the recorder
    const page = await context.newPage();
    curPage = page;
    page.setDefaultTimeout(STEP_MS);
    let elevated = false;
    const until = Date.parse(PINNED_ISO) + 600_000;
    await page.route("**/kiosk/api/**", (route) => route.fulfill({ json: ROUTES[new URL(route.request().url()).pathname] ?? QUIET }));
    await page.route("**/api/auth/kiosk", (route) => (route.request().method() === "POST" ? ((elevated = true), route.fulfill({ json: { ok: true, expiresAt: until } })) : route.fallback()));
    await page.route("**/api/auth/kiosk/refresh", (route) => route.fulfill({ json: elevated ? { elevated: true, expiresAt: until } : { elevated: false } }));
    await page.route("**/api/voice/status", (route) => route.fulfill({ json: { configured: true } }));
    await page.route("**/api/voice/transcribe", (route) => route.fulfill({ status: 401, json: { status: "unauthorized" } }));
    await page.goto(KIOSK_URL, { waitUntil: "domcontentloaded", timeout: 90_000 });
    await page.addStyleTag({ content: "nextjs-portal{display:none!important}" });
    await page.locator('[data-kiosk-theme="sunroom"]').first().waitFor({ state: "attached" });
    await page.waitForTimeout(1200);
    await step("kiosk: open admin pad", async () => {
      await page.getByRole("button", { name: /^Admin/ }).first().click();
      await page.getByRole("button", { name: "digit 0" }).waitFor();
    });
    await step("kiosk: type pin", async () => { for (const dg of "0000") await page.getByRole("button", { name: `digit ${dg}` }).click(); });
    await step("kiosk: wait elevated", () => page.getByText("elevated", { exact: true }).first().waitFor());
    const mic = page.getByRole("button", { name: "Tap to ask Hermes" });
    await step("kiosk: mic start", async () => { await mic.waitFor(); await mic.click(); await page.getByRole("button", { name: "Tap to stop" }).waitFor(); });
    await page.waitForTimeout(800);
    await step("kiosk: mic stop", () => page.getByRole("button", { name: "Tap to stop" }).click());
    await step("kiosk: error shown", () => page.getByRole("button", { name: KIOSK_COPY, exact: true }).waitFor());
    await page.waitForTimeout(500);
    const m = await page.evaluate((copy) => {
      const el = [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === copy);
      const b = el.getBoundingClientRect();
      const top = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
      return { text: el.textContent.trim(), sw: el.scrollWidth, cw: el.clientWidth, covered: !(top === el || el.contains(top)), pressed: document.querySelector("[aria-label^='Tap to']")?.getAttribute("aria-pressed") ?? null };
    }, KIOSK_COPY);
    rec(state, "exact copy in DOM", m.text === KIOSK_COPY, m.text);
    rec(state, "error line not clipped", m.sw <= m.cw, { sw: m.sw, cw: m.cw });
    rec(state, "error line not covered", !m.covered, m.covered);
    rec(state, "mic button has no aria-pressed", m.pressed === null, m.pressed);
    await noSideways(state, page);
    const panel = page.locator("span.microlabel", { hasText: /^voice$/ }).first().locator("xpath=..");
    await paddedCrop(page, panel, "kiosk-auth-1024x768.png", KIOSK_VIEWPORT, state);
    await page.screenshot({ path: join(OUT_DIR, "kiosk-auth-1024x768-full.png"), fullPage: true });
  } finally {
    await context.close();
  }
}

const browser = await chromium.launch({ headless: true, args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"] });
try {
  if (ONLY !== "voice-h197") throw new Error(`unknown SHOTS_ONLY "${ONLY}" (only voice-h197)`);
  for (const mode of ["idle", "recording", "auth", "timeout", "unsupported"]) {
    for (const w of WIDTHS) {
      try { await hermesState(browser, mode, w); } catch (e) { results.errors.push(String(e?.message ?? e).split("\n")[0]); console.error(`ERROR ${mode}@${w.name}: ${results.errors.at(-1)}`); }
    }
  }
  try { await kioskAuth(browser); } catch (e) { results.errors.push(String(e?.message ?? e).split("\n")[0]); console.error(`ERROR kiosk-auth: ${results.errors.at(-1)}`); }
} catch (e) {
  results.errors.push(String(e?.message ?? e).split("\n")[0]);
} finally {
  await browser.close();
}
results.tally = tally;
writeFileSync(join(OUT_DIR, "voice-h197-results.json"), JSON.stringify(results, null, 2));
const failed = results.failed.length + results.errors.length;
console.log(JSON.stringify({ failed, tally, errors: results.errors, notes: results.notes }));
process.exit(failed ? 1 : 0);
