#!/usr/bin/env node
/* Hunt 199 / PR 437: the /docker header when the images or volumes call failed ("images unavailable"), the all-OK
 * baseline, and the image-delete confirm, at 375 and 1280.
 * Never run on the PC: the lead runs it on the test stack (playwright container on the server).
 *   BASE_URL=http://127.0.0.1:3006 OUT_DIR=shots node scripts/img-h199-shots.mjs
 * Stubbed: /api/docker/images (500 in two states; in the confirm state the real list plus ONE fixture unused image, so
 * the confirm has a row to open on) and /api/docker/volumes (500 in one state). The final delete is never pressed.
 * No cropElement/fullPage helper exists in this repo: padded clip plus a fixed/sticky chrome check as mc-h198-shots.mjs,
 * and a local layout check (page overflow, clipped text in the target).
 */
import { chromium } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const BASE_URL = (process.env.BASE_URL ?? "http://localhost:3006").replace(/\/$/, "");
const OUT_DIR = process.env.OUT_DIR ?? "shots";
const WIDTHS = [
  { name: "375", viewport: { width: 375, height: 812 }, extra: { hasTouch: true, isMobile: true } },
  { name: "1280", viewport: { width: 1280, height: 800 }, extra: {} },
];
const PAD = 16;
const SLOW = 40_000;
const FIXTURE_LABEL = "nw-shots/unused:1.0";
const FIXTURE = { id: "sha256:" + "ab12".repeat(16), tags: [FIXTURE_LABEL], size: 50 * 1024 ** 3, created: Math.floor(Date.now() / 1000) - 86400 * 40, inUse: false, usedBy: [], stack: null };
const fail500 = (route) => route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "stubbed failure" }) });
const STATES = [
  { key: "images-failed", setup: (p) => p.route("**/api/docker/images", fail500), target: "header", expect: /images unavailable/ },
  { key: "volumes-failed", setup: (p) => p.route("**/api/docker/volumes", fail500), target: "header", expect: /volumes unavailable/ },
  // r2: images answer ~6 s late (margin over the ~1.5 s the crops take), so the shot lands before it answers
  { key: "images-loading", noSettle: true, setup: (p) => p.route("**/api/docker/images", async (route) => { await new Promise((ok) => setTimeout(ok, 6000)); await route.continue(); }), target: "header", expect: /^\d+ containers · reading images… · / },
  { key: "all-ok", setup: async () => {}, target: "header", expect: /^\d+ containers · \d+ images · \d+ volumes$/ },
  {
    key: "delete-confirm",
    path: "/docker?find=images",
    target: "confirm",
    setup: (p) =>
      p.route("**/api/docker/images", async (route) => {
        const res = await route.fetch();
        const body = await res.json();
        await route.fulfill({ response: res, json: { ...body, images: [FIXTURE, ...(body.images ?? []).filter((i) => i.id !== FIXTURE.id)] } });
      }),
    expect: /^Delete nw-shots\/unused:1\.0\? Frees up to 50\.0 GiB\. Can't be undone\./,
  },
];

mkdirSync(OUT_DIR, { recursive: true });
const rows = [];
const failures = [];
const errors = [];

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
    await st.setup(page);
    await page.goto(`${BASE_URL}${st.path ?? "/docker"}`, { waitUntil: "domcontentloaded" });
    await page.addStyleTag({ content: "nextjs-portal{display:none!important}" });
    const counts = page.locator(".dk-counts");
    await counts.waitFor({ state: "attached", timeout: SLOW }); // display:none at phone width (globals.css .dk-counts)
    await page.waitForFunction(() => /containers/.test(document.querySelector(".dk-counts")?.textContent ?? ""), null, { timeout: SLOW });
    // SWR settles: the failed call reports its error, the good ones load. Until then the header reads "0 images" (count() with no data and no error).
    const initial = await counts.textContent();
    if (!st.noSettle) await page
      .waitForFunction(() => { const t = document.querySelector(".dk-counts")?.textContent ?? ""; return !/ 0 (images|volumes)|reading/.test(t); }, null, { timeout: 20_000 })
      .catch(() => {});
    await page.waitForTimeout(500);

    let target;
    if (st.target === "confirm") {
      const trigger = page.locator(`[data-feature="delete-image"][aria-label="Delete ${FIXTURE_LABEL}"]`);
      await trigger.waitFor({ timeout: SLOW });
      await trigger.click();
      target = page.locator(".nw-confirm", { hasText: "Frees up to" }).first();
      await target.waitFor();
    } else {
      target = page.locator(".dk-head");
    }
    await page.waitForTimeout(400);

    const info = await target.evaluate((el) => {
      const clippedKids = [el, ...el.querySelectorAll("*")]
        .filter((n) => n.scrollWidth > n.clientWidth + 1 && getComputedStyle(n).overflowX !== "visible" && n.clientWidth > 0)
        .map((n) => n.tagName + "." + String(n.className).slice(0, 30));
      const counts = document.querySelector(".dk-counts");
      return {
        right: Math.round(el.getBoundingClientRect().right),
        text: el.innerText.replace(/\s+/g, " ").trim(),
        counts: counts ? counts.textContent.trim() : null,
        countsVisible: counts ? getComputedStyle(counts).display !== "none" : null,
        clipped: clippedKids,
        pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        wide: [...document.querySelectorAll("body *")]
          .filter((n) => n.getBoundingClientRect().right > document.documentElement.clientWidth + 1 && n.getBoundingClientRect().width > 0 && getComputedStyle(n).position !== "fixed" && !n.closest("nav"))
          .sort((a, b) => b.getBoundingClientRect().right - a.getBoundingClientRect().right)
          .slice(0, 6)
          .map((n) => `${n.tagName}.${String(n.className).slice(0, 40)} right=${Math.round(n.getBoundingClientRect().right)} text="${(n.innerText ?? "").slice(0, 30).replace(/\s+/g, " ")}"`),
      };
    });
    const check = (ok, what) => { if (!ok) failures.push(`${tag}: ${what}`); };
    if (st.target === "confirm") check(info.right <= w.viewport.width, `confirm right edge ${info.right} > ${w.viewport.width}`);
    check(info.pageOverflow <= 0, `page overflows sideways by ${info.pageOverflow}px`);
    check(info.clipped.length === 0, `clipped text in ${info.clipped.join(", ")}`);
    check(st.expect.test(st.target === "header" ? info.counts ?? "" : info.text), `text "${st.target === "header" ? info.counts : info.text}" does not match ${st.expect}`);

    const crop = `${st.key}-${w.name}-r2.png`;
    const full = `${st.key}-${w.name}-r2-full.png`;
    // a tall viewport keeps the fixed header and bottom bar off a target near the viewport edge
    const tall = { width: w.viewport.width, height: 1800 };
    await page.setViewportSize(tall);
    await page.waitForTimeout(300);
    const { covered, chrome } = await paddedCrop(target, page, crop, tall);
    if (covered) failures.push(`${tag}: chrome ${JSON.stringify(chrome)}`);
    await page.screenshot({ path: join(OUT_DIR, full), fullPage: true });
    rows.push({ state: st.key, width: w.name, crop, full, initial: initial.trim(), ...info, covered });
    console.log(JSON.stringify({ tag, ...info, covered }));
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
writeFileSync(join(OUT_DIR, "img-h199-results-r2.json"), JSON.stringify({ rows, failures, errors }, null, 2));
console.log(JSON.stringify({ failures, errors }));
process.exit(failures.length + errors.length ? 1 : 0);
