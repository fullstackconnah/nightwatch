#!/usr/bin/env node
/* Hunt 198: the upload-pack form's file hint states on /minecraft (Pack strip), at 375 and 1280.
 * Never run on the PC: the lead runs it on the test stack (playwright container on the server).
 *   BASE_URL=http://localhost:3006 OUT_DIR=shots node scripts/mc-h198-shots.mjs
 * The Minecraft manager is not on the test stack, so status, backups and search are answered by page.route from
 * scripts/fixtures/minecraft/fixtures.mjs (the "calm" fixture), as minecraft-shots.mjs does. No theme switch exists on /minecraft.
 * No cropElement/fullPage helper exists in this repo, so the crop is voice-h197-shots.mjs's padded clip plus its fixed/sticky chrome
 * check, and the layout check is a small local one (page overflow, hint text clipped). The over-2 GB state cannot be captured (no 2 GB buffer).
 */
import { chromium } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FIXTURES, NOW, SEARCH } from "./fixtures/minecraft/fixtures.mjs";

const BASE_URL = (process.env.BASE_URL ?? "http://localhost:3006").replace(/\/$/, "");
const OUT_DIR = process.env.OUT_DIR ?? "shots";
const WIDTHS = [
  { name: "375", viewport: { width: 375, height: 812 }, extra: { hasTouch: true, isMobile: true } },
  { name: "1280", viewport: { width: 1280, height: 800 }, extra: {} },
];
const PAD = 16;
const SLOW = 40_000;
const STATES = [
  { key: "no-file", file: null },
  { key: "not-zip", file: { name: "pack.txt", mimeType: "text/plain", buffer: Buffer.from("0123456789") }, expect: "Choose a .zip modpack file." },
  { key: "empty-zip", file: { name: "empty.zip", mimeType: "application/zip", buffer: Buffer.alloc(0) }, expect: "This file is empty." },
  { key: "valid-zip", file: { name: "pack.zip", mimeType: "application/zip", buffer: Buffer.alloc(1024, 1) }, fill: true },
];

mkdirSync(OUT_DIR, { recursive: true });
const rows = [];
const failures = [];
const errors = [];

async function mockRoutes(page) {
  const json = (route, body) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  const fx = FIXTURES.calm;
  await page.route("**/api/minecraft/status", (route) => json(route, fx.status));
  await page.route("**/api/minecraft/backups", (route) => json(route, route.request().method() === "GET" ? { backups: fx.backups } : { ok: true }));
  await page.route("**/api/minecraft/packs/search*", (route) => json(route, SEARCH));
  await page.route("**/api/docker/containers/*/logs*", (route) => json(route, { logs: fx.logs }));
  await page.route("**/api/docker/containers", async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    const list = (body.containers ?? []).filter((c) => c.name !== "minecraft");
    if (fx.container) list.push({ ...(list[0] ?? {}), id: "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90", name: "minecraft", finishedAt: null, restartCount: 0, ...fx.container });
    return json(route, { ...body, containers: list });
  });
}

/** Padded clip of a box; fixed/sticky chrome over the box itself fails, chrome only over the padding trims the clip. */
async function paddedCrop(locator, page, file, viewport) {
  await locator.scrollIntoViewIfNeeded();
  const bb = await locator.boundingBox();
  if (!bb) throw new Error("crop target has no box");
  const x = Math.max(0, bb.x - PAD), y = Math.max(0, bb.y - PAD);
  const clip = { x, y, width: Math.min(viewport.width - x, bb.width + PAD * 2), height: Math.min(viewport.height - y, bb.height + PAD * 2) };
  const chrome = await locator.evaluate((el, c) => {
    const hits = [];
    for (const n of document.querySelectorAll("body *")) {
      const cs = getComputedStyle(n);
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
  await page.screenshot({ path: join(OUT_DIR, file), clip });
  return { covered, chrome };
}

async function runState(browser, st, w) {
  const tag = `${st.key}@${w.name}`;
  const context = await browser.newContext({ viewport: w.viewport, ...w.extra, timezoneId: "Australia/Sydney" });
  try {
    const login = await context.request.post(`${BASE_URL}/api/auth/login`, { data: { password: "x" } }); // the test stack's dev login takes any password
    if (!login.ok()) throw new Error(`login failed: HTTP ${login.status()}`);
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    await mockRoutes(page);
    await page.clock.install({ time: NOW });
    await page.goto(`${BASE_URL}/minecraft`, { waitUntil: "domcontentloaded" });
    await page.addStyleTag({ content: "nextjs-portal{display:none!important}" });
    await page.locator("[data-feature=chip]").waitFor({ timeout: SLOW });
    await page.waitForFunction(() => document.querySelector("[data-feature=chip]")?.textContent?.trim() !== "Checking", null, { timeout: SLOW });
    await page.locator('[data-k="open-pack"]').click();
    const section = page.locator('section[aria-label="Upload a server pack"]');
    await section.waitFor();
    const input = section.locator('input[type="file"]');
    if (st.file) await input.setInputFiles(st.file);
    if (st.fill) {
      await section.getByLabel("Name").fill("Test pack");
      await section.getByLabel("MC version").fill("1.21.1");
    }
    await page.waitForTimeout(400);

    const info = await section.evaluate((sec) => {
      const inp = sec.querySelector('input[type="file"]');
      const alerts = [...sec.querySelectorAll('[role="alert"]')];
      const a = alerts[0] ?? null;
      const btn = [...sec.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Upload");
      const ids = (inp.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);
      return {
        hint: a ? a.innerText.trim() : "",
        alertCount: alerts.length,
        colour: a ? getComputedStyle(a).color : null,
        role: a?.getAttribute("role") ?? null,
        linked: Boolean(a && a.id && ids.includes(a.id)),
        describedby: inp.getAttribute("aria-describedby"),
        disabled: btn ? btn.disabled : null,
        clipped: a ? a.scrollWidth > a.clientWidth + 1 || a.scrollHeight > a.clientHeight + 1 : false,
        pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };
    });
    const check = (ok, what) => { if (!ok) failures.push(`${tag}: ${what}`); };
    check(info.pageOverflow <= 0, `page overflows sideways by ${info.pageOverflow}px`);
    check(!info.clipped, "hint text clipped");
    if (st.expect) {
      check(info.hint === st.expect, `hint is "${info.hint}", expected "${st.expect}"`);
      check(info.linked, "hint not linked from the input by aria-describedby");
      check(info.disabled === true, "submit not disabled");
    } else {
      check(info.hint === "", `unexpected hint "${info.hint}"`);
      check(info.disabled === (st.key === "no-file"), `submit disabled=${info.disabled}`);
    }
    const crop = `${st.key}-${w.name}.png`;
    const full = `${st.key}-${w.name}-full.png`;
    // a tall viewport keeps the fixed header and bottom bar off a form taller than the phone screen
    const tall = { width: w.viewport.width, height: 1800 };
    await page.setViewportSize(tall);
    await page.waitForTimeout(300);
    const { covered, chrome } = await paddedCrop(section, page, crop, tall);
    if (covered) failures.push(`${tag}: chrome ${JSON.stringify(chrome)}`);
    check(!covered, "crop covered by fixed or sticky chrome");
    await page.screenshot({ path: join(OUT_DIR, full), fullPage: true });
    rows.push({ state: st.key, width: w.name, crop, full, ...info });
    console.log(JSON.stringify({ tag, ...info }));
  } finally {
    await context.close();
  }
}

const browser = await chromium.launch({ headless: true });
try {
  for (const st of STATES) {
    for (const w of WIDTHS) {
      try { await runState(browser, st, w); } catch (e) { errors.push(`${st.key}@${w.name}: ${String(e?.message ?? e).split("\n")[0]}`); console.error(`ERROR ${errors.at(-1)}`); }
    }
  }
} finally {
  await browser.close();
}
writeFileSync(join(OUT_DIR, "mc-h198-results.json"), JSON.stringify({ rows, failures, errors }, null, 2));
console.log(JSON.stringify({ failures, errors }));
process.exit(failures.length + errors.length ? 1 : 0);
