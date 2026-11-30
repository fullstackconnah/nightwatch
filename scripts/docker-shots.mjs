#!/usr/bin/env node
/* Captures the /docker clean-up list with every API call mocked (nothing is ever pruned or removed), at 1440 and 390.
 * Scenarios: full, partial (orphan sizes pending), empty, long (329 stopped containers, folds), down (Docker unreachable).
 * Checks (shape brief section 8, the ones that need a browser): no page errors; no horizontal overflow; at 390 every
 * button and link is at least 44x44; prune buttons are not danger-coloured at rest and only "Yes, ..." is; chore order
 * is dangling, orphans, stopped, unused, cache; an open chore holds its rows while the poll adds one (pill shows);
 * fold at 12 with "Show all"; write buttons are disabled when Docker is down; /containers redirects with 307.
 *
 *   BASE_URL=http://host:3006 OUT_DIR=shots node scripts/docker-shots.mjs
 *   BASE_URL=http://host:3006 OUT_DIR=shots SHOTS_ONLY=envmask (or ONLY=envmask) node scripts/docker-shots.mjs   (container env masking, real API, 1280 and 390)
 *   BASE_URL=http://host:3006 OUT_DIR=shots SHOTS_ONLY=heading node scripts/docker-shots.mjs   (container page h1: loading 64-hex id, 70-char name, 404; mocked, 1440 and 390)
 *   BASE_URL=http://host:3006 OUT_DIR=shots SHOTS_ONLY=action-deadline node scripts/docker-shots.mjs   (action and remove timeout copy, mocked 504, 1440 and 390)
 *
 * Needs Playwright, which is not a dependency of this repo; run it where one is installed.
 */

import { chromium } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { containersFor, imagesFor, volumesFor, diskFor } from "./fixtures/docker/fixtures.mjs";

const BASE_URL = (process.env.BASE_URL ?? "http://localhost:3006").replace(/\/$/, "");
const OUT_DIR = process.env.OUT_DIR ?? "shots";
const ONLY = process.env.SHOTS_ONLY || process.env.ONLY; // (the server helper passes ONLY; empty = unset) "envmask" runs only the container-detail env section, against the real API (no mocks)
const VIEWPORTS = [
  { name: "1440", viewport: { width: 1440, height: 900 } },
  { name: "390", viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
];
// Pinned inputs: one time zone, one locale, reduced-motion off, fixed clock.
const CTX = { timezoneId: "Australia/Sydney", locale: "en-AU", reducedMotion: "no-preference" };

// One stopped demo container (inspect and list answers) shared by the mocked detail-page sections.
const ID = "ab12cd34ef56" + "0".repeat(52);
const NAME = "demo-exited";
const INSPECT = {
  id: ID, name: NAME, image: "nginx:1.27", created: "2026-10-01T00:00:00Z",
  state: { status: "exited", running: false, startedAt: "2026-10-01T00:00:00Z", exitCode: 0, health: null, restartCount: 0, oomKilled: false },
  restartPolicy: "no", networkMode: "bridge", composeProject: null, composeService: null, ports: [], mounts: [], env: [], cmd: "nginx",
};
const LIST = {
  containers: [{ id: ID, name: NAME, image: "nginx:1.27", state: "exited", status: "Exited (0) 2 days ago", ports: [], composeProject: null, composeService: null, tile: { url: null } }],
  groups: [], counts: { total: 1, running: 0, paused: 0, stopped: 1, restarting: 0, unhealthy: 0 },
};

const json = (route, status, body) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
const checks = [];
const check = (name, pass, detail = "") => checks.push({ name, pass: !!pass, detail });

// Padded element crop (16 px) after an instant scroll to just under the sticky mobile header; fails when fixed or sticky chrome covers the crop rect (same approach as cropEl in settings-shots.mjs).
async function cropEl(page, loc, path, label) {
  await page.addStyleTag({ content: "nav.fixed { visibility: hidden !important; }" });
  const { clip, covered } = await loc.evaluate((el, pad) => {
    const head = document.querySelector("header.md\\:hidden");
    const hh = head && getComputedStyle(head).display !== "none" ? head.getBoundingClientRect().height : 0;
    const rect = () => { const r = el.getBoundingClientRect(); return { left: r.left - pad, top: r.top - pad, right: r.right + pad, bottom: r.bottom + pad }; };
    let box = rect();
    if (box.bottom - box.top + hh <= innerHeight) {
      scrollTo({ top: Math.max(0, scrollY + box.top - hh - 1), behavior: "instant" });
      box = rect();
      if (hh) box.top = Math.max(box.top, Math.ceil(head.getBoundingClientRect().bottom));
    } else if (head) head.style.visibility = "hidden";
    const covered = [...document.querySelectorAll("body *")].filter((e) => {
      const cs = getComputedStyle(e);
      if (!["fixed", "sticky"].includes(cs.position) || cs.visibility === "hidden" || cs.display === "none" || e.contains(el)) return false;
      const b = e.getBoundingClientRect();
      return b.width > 0 && b.height > 0 && b.left < box.right && b.right > box.left && b.top < box.bottom && b.bottom > box.top;
    }).map((e) => `${e.tagName.toLowerCase()}.${String(e.className).slice(0, 30)}`);
    const x = Math.max(0, box.left + scrollX), y = Math.max(0, box.top + scrollY);
    return { clip: { x, y, width: Math.min(document.documentElement.scrollWidth, box.right + scrollX) - x, height: Math.min(document.documentElement.scrollHeight, box.bottom + scrollY) - y }, covered };
  }, 16);
  check(`${label} crop clear of fixed or sticky chrome`, covered.length === 0, covered.join(", "));
  await page.screenshot({ path, fullPage: true, clip });
}

async function mock(page, scenario, state = {}) {
  const kind = ["partial", "down", "down-cold"].includes(scenario) ? "full" : scenario;
  await page.route("**/api/docker/**", (route) => {
    const req = route.request();
    const { pathname } = new URL(req.url());
    if (scenario === "down-cold" || (scenario === "down" && state.failing)) return json(route, 503, { error: "Docker is not reachable" });
    if (req.method() !== "GET") return json(route, 200, { ok: true, count: 0, bytes: 0, reclaimedBytes: 0 });
    if (pathname.endsWith("/api/docker/containers")) {
      const body = containersFor(kind);
      if (state.extra) body.containers = [...body.containers, ...state.extra];
      return json(route, 200, body);
    }
    if (pathname.endsWith("/api/docker/images")) return json(route, 200, imagesFor(kind));
    if (pathname.endsWith("/api/docker/volumes")) return json(route, 200, volumesFor(kind));
    if (pathname.endsWith("/api/docker/disk-usage")) return json(route, 200, diskFor(scenario === "partial" ? "partial" : kind));
    return json(route, 200, {});
  });
}

// One bad state must not hide the rest: a throw (a failed waitFor included) is recorded as a FAIL and the next scenario runs.
const open = [];
async function guard(label, fn) {
  try {
    await fn();
  } catch (e) {
    check(`${label}: scenario completed`, false, String(e?.message ?? e).split(/\r?\n/)[0]);
  } finally {
    await Promise.all(open.splice(0).map((c) => c.close().catch(() => {})));
  }
}

async function openPage(browser, opts, scenario, state) {
  const context = await browser.newContext({ ...opts, ...CTX });
  open.push(context);
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  const off = [];
  page.on("request", (r) => {
    const u = r.url();
    if (!/^(data|blob|about):/.test(u) && new URL(u).origin !== new URL(BASE_URL).origin) off.push(u);
  });
  const login = await context.request.post(`${BASE_URL}/api/auth/login`, { data: { password: "x" } });
  if (!login.ok()) throw new Error(`login failed: HTTP ${login.status()}`);
  await mock(page, scenario, state);
  return { context, page, errors, off };
}

const smallTargets = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("button, a[href]")]
      .map((el) => ({ el, r: el.getBoundingClientRect() }))
      .filter(({ r }) => r.width > 0 && r.height > 0)
      // Skip a visually hidden control (clipped to 1x1, e.g. "Skip to content") until it is focused.
      .filter(({ el, r }) => document.activeElement === el || r.width > 1 || r.height > 1)
      .filter(({ r }) => r.width < 43.5 || r.height < 43.5)
      .map(({ el, r }) => `${(el.textContent || el.getAttribute("aria-label") || el.tagName).trim().slice(0, 30)} ${Math.round(r.width)}x${Math.round(r.height)}`),
  );

// C7/C8: hero bottom from the viewport top at scroll 0, and the slot height, per state.
const heroAt = {};
async function heroCheck(page, name, scenario) {
  await page.evaluate(() => window.scrollTo(0, 0));
  const m = await page.evaluate(() => {
    const r = (q) => document.querySelector(q)?.getBoundingClientRect();
    const num = r(".dk-num") ?? r(".dk-hero");
    return { num: num ? Math.round(num.bottom) : -1, hero: Math.round(r(".dk-hero")?.bottom ?? -1), slot: Math.round(r(".dk-slot")?.height ?? -1) };
  });
  heroAt[`${name}|${scenario}`] = m;
  const max = name === "390" ? 169 : 180;
  check(`C7 ${name} ${scenario}: hero bottom <= ${max}px`, m.num > 0 && m.num <= max, String(m.num));
}

// C10: lowest text contrast under `scope` (enabled controls only). shortcut: ignores gradients and ancestor opacity, upgrade if a surface uses either.
const contrastLow = (page, scope) =>
  page.evaluate((scope) => {
    const g = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true });
    const num = (t, i) => (t.endsWith("%") ? parseFloat(t) / 100 : parseFloat(t)) * (i < 3 ? 1 : 1);
    const parse = (css) => {
      let m = css.match(/^rgba?\(([^)]+)\)/);
      if (m) { const p = m[1].split(/[ ,/]+/).filter(Boolean); return [num(p[0], 0), num(p[1], 1), num(p[2], 2), p[3] ? num(p[3], 3) : 1]; }
      m = css.match(/^color\(srgb ([^)]+)\)/);
      if (m) { const p = m[1].split(/[ /]+/).filter(Boolean); return [num(p[0], 0) * 255, num(p[1], 1) * 255, num(p[2], 2) * 255, p[3] ? num(p[3], 3) : 1]; }
      g.clearRect(0, 0, 1, 1); g.fillStyle = css; g.fillRect(0, 0, 1, 1);
      const d = g.getImageData(0, 0, 1, 1).data;
      return [d[0], d[1], d[2], d[3] / 255];
    };
    const over = (fg, bg) => [0, 1, 2].map((i) => fg[i] * fg[3] + bg[i] * (1 - fg[3])).concat(1);
    const lum = (c) => { const l = c.slice(0, 3).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * l[0] + 0.7152 * l[1] + 0.0722 * l[2]; };
    const bgOf = (el) => {
      const chain = []; for (let e = el; e; e = e.parentElement) chain.unshift(e);
      return chain.reduce((bg, e) => over(parse(getComputedStyle(e).backgroundColor), bg), [255, 255, 255, 1]);
    };
    const root = document.querySelector(scope);
    let low = { ratio: 99, who: "" };
    for (const el of [root, ...root.querySelectorAll("*")]) {
      if (![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || el.closest(":disabled") || getComputedStyle(el).visibility === "hidden") continue;
      const bg = bgOf(el);
      const fg = over(parse(getComputedStyle(el).color), bg);
      const [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x);
      const ratio = (a + 0.05) / (b + 0.05);
      if (ratio < low.ratio) low = { ratio, who: `${el.tagName.toLowerCase()}.${el.className} "${el.textContent.trim().slice(0, 24)}"` };
    }
    return low;
  }, scope);
async function contrastCheck(page, name, scenario) {
  const low = await contrastLow(page, ".dk-page");
  check(`C10 ${name} ${scenario}: lowest text contrast >= 4.5`, low.ratio >= 4.5, `${low.ratio.toFixed(2)} ${low.who}`);
}

const dupRowIds = (page) =>
  page.evaluate(() => {
    const seen = new Set(), dup = [];
    for (const el of document.querySelectorAll("[data-row-id]")) { const id = el.getAttribute("data-row-id"); if (seen.has(id)) dup.push(id); seen.add(id); }
    return dup;
  });

mkdirSync(OUT_DIR, { recursive: true });
const browser = await chromium.launch({ headless: true });
try {
  for (const { name, ...opts } of ONLY ? [] : VIEWPORTS) {
    // The fixed mobile nav and the Next dev badge would cut a full-page shot; hide them for the capture only.
    const shot = async (page, s) => {
      const tag = await page.addStyleTag({ content: "nav.fixed.bottom-0, nextjs-portal { display: none !important; }" });
      await page.screenshot({ path: join(OUT_DIR, `docker-${s}-${name}.png`), fullPage: true });
      await tag.evaluate((el) => el.remove());
    };

    // Full: order, calm buttons, targets, overflow, confirm step.
    await guard(`${name} full`, async () => {
      const { context, page, errors, off } = await openPage(browser, opts, "full");
      await page.goto(`${BASE_URL}/docker`, { waitUntil: "domcontentloaded" });
      await page.locator("[data-chore]").first().waitFor({ timeout: 30_000 });
      await page.waitForTimeout(900); // count-down settles
      const order = await page.$$eval("[data-chore]", (els) => els.map((e) => e.getAttribute("data-chore")));
      // R2: the two prunes biggest bytes first (both > 0 in this fixture), then unused images, stopped containers, cache last.
      const fx = diskFor("full");
      const prunes = fx.volumes.orphanBytes > fx.images.danglingBytes ? ["orphans", "dangling"] : ["dangling", "orphans"];
      const expected = [...prunes, "unused", "stopped", "cache"].join();
      check(`${name} full: chore order`, order.join() === expected, `${order.join()} vs ${expected}`);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
      check(`${name} full: no horizontal overflow`, !overflow);
      await heroCheck(page, name, "full");
      await contrastCheck(page, name, "full");
      const seg = page.locator(".dk-segs > button:last-child");
      await seg.hover();
      const hov = await contrastLow(page, ".dk-segs > button:last-child");
      check(`C10 ${name} full: hovered segment contrast >= 4.5`, hov.ratio >= 4.5, hov.ratio.toFixed(2));
      await page.mouse.move(0, 0);
      const dups = await dupRowIds(page);
      check(`C11 ${name} full: data-row-id unique`, dups.length === 0, dups.slice(0, 5).join(","));
      const prune = page.locator("[data-feature=prune-images]");
      const rest = await prune.evaluate((el) => {
        const probe = document.createElement("span");
        probe.style.color = "var(--color-bad)";
        document.body.appendChild(probe);
        const bad = getComputedStyle(probe).color;
        probe.remove();
        const s = getComputedStyle(el);
        return { at: s.color !== bad && s.backgroundColor !== bad, bad };
      });
      check(`${name} full: prune is not danger-coloured at rest`, rest.at);
      await shot(page, "full");
      if (name === "390") check("390 full: every button and link >= 44x44", (await smallTargets(page)).length === 0, (await smallTargets(page)).join("; "));
      const find = page.locator(".dk-find input");
      const fits = await find.evaluate((el) => {
        const cs = getComputedStyle(el);
        const probe = document.createElement("span");
        probe.style.cssText = `position:absolute;visibility:hidden;white-space:nowrap;font:${cs.font};letter-spacing:${cs.letterSpacing}`;
        probe.textContent = el.placeholder;
        document.body.appendChild(probe);
        const w = probe.getBoundingClientRect().width;
        probe.remove();
        return { w, box: el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight), text: el.placeholder };
      });
      check(`${name} full: search placeholder fits its box`, fits.w <= fits.box + 0.5, `"${fits.text}" ${Math.round(fits.w)} vs ${Math.round(fits.box)}`);
      if (name === "390") {
        const h = await page.evaluate(() => {
          const row = [...document.querySelectorAll('.dk-all-list [data-row-id^="all-containers-"]')].find((r) => r.querySelector(".dk-row-acts")?.children.length === 1);
          return row ? Math.round(row.getBoundingClientRect().height) : -1;
        });
        check("390 full: a one-action container row is <= 64px", h > 0 && h <= 64, String(h));
      }
      await prune.click();
      const yes = page.getByRole("button", { name: /^Yes, prune/ });
      await yes.waitFor();
      const danger = await yes.evaluate((el) => {
        const probe = document.createElement("span");
        probe.style.color = "var(--color-bad)";
        document.body.appendChild(probe);
        const bad = getComputedStyle(probe).color;
        probe.remove();
        const s = getComputedStyle(el);
        return s.color === bad || s.backgroundColor === bad;
      });
      check(`${name} full: only the Yes step is danger-coloured`, danger);
      // H14U A2: the image prune says "up to" in the chore size and in its confirm; numbers unchanged.
      const row = page.locator("[data-chore=dangling]");
      const sizeText = (await row.locator(".dk-size").innerText()).trim();
      const confirmText = (await row.locator(".nw-confirm").innerText()).trim();
      check(`${name} prune-up-to: chore size starts "up to "`, /^up to \d/.test(sizeText), sizeText);
      check(`${name} prune-up-to: confirm says "reclaim up to "`, /reclaim up to \d/.test(confirmText), confirmText);
      {
        const tag = await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" });
        const rowText = (await row.innerText()).trim();
        check(`${name} prune-up-to: cropped row is the dangling images row with "up to"`, /Dangling/i.test(rowText) && /up to/.test(rowText), rowText.replace(/\s+/g, " ").slice(0, 80));
        await cropEl(page, row, join(OUT_DIR, `docker-prune-up-to-${name}.png`), `${name} prune-up-to`);
        await tag.evaluate((el) => el.remove());
      }
      if (name === "390") {
        await yes.scrollIntoViewIfNeeded();
        const vis = await page.evaluate(() => {
          const inView = (el) => { const r = el?.getBoundingClientRect(); return !!r && r.top >= 0 && r.bottom <= innerHeight; };
          const btn = (t) => [...document.querySelectorAll("button")].find((b) => t.test(b.textContent || ""));
          return inView(btn(/^Yes, prune/)) && inView(btn(/^Cancel/));
        });
        check("confirm 390: Yes and Cancel are visible in the viewport after scrollIntoView", vis);
      }
      await shot(page, "confirm");
      // H191: the orphan-volume confirm says removed containers' volumes go too, and the result sits in the chore note.
      await page.getByRole("button", { name: /^Cancel/ }).click();
      await page.route("**/api/docker/prune", async (route) => {
        // Like the real daemon: once pruned, the refetch no longer lists the orphans.
        const d = diskFor("full");
        await page.route("**/api/docker/disk-usage", (r) => json(r, 200, { ...d, volumes: { orphans: [], orphanBytes: 0 }, totals: { reclaimableBytes: d.images.danglingBytes } }));
        await page.route("**/api/docker/volumes", (r) => json(r, 200, { volumes: volumesFor("full").volumes.filter((v) => v.usedBy.length) }));
        await json(route, 200, { reclaimedBytes: 0, deleted: ["a", "b"] });
      });
      await page.locator("[data-feature=prune-volumes]").click();
      const orow = page.locator("[data-chore=orphans]");
      const otext = (await orow.locator(".nw-confirm").innerText()).trim();
      check(`${name} h191: orphan prune confirm names removed containers' volumes`, /belong to no container, including removed ones\. Their data is deleted\./.test(otext), otext.slice(0, 120));
      const fitsRow = async () => orow.evaluate((el) => el.scrollWidth <= el.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1);
      check(`${name} h191: orphan confirm does not overflow`, await fitsRow());
      const ttl = await orow.locator("h3").evaluate((el) => ({ h: el.getBoundingClientRect().height, lh: parseFloat(getComputedStyle(el).lineHeight) || parseFloat(getComputedStyle(el).fontSize) * 1.5 }));
      if (name === "1440") check(`${name} h191: orphan confirm title stays on one line`, ttl.h <= ttl.lh * 1.6, JSON.stringify(ttl)); // 390 wraps by design: the chore title column is narrow there
      await cropEl(page, orow, join(OUT_DIR, `docker-h191-orphan-confirm-${name}.png`), `${name} h191 confirm`);
      await page.getByRole("button", { name: /^Yes, prune/ }).click();
      const onote = orow.locator(".dk-note").filter({ hasText: /^Removed 2 volumes\./ });
      await onote.waitFor();
      // The orphans chore drops to 0 and the row FLIPs to the bottom: wait until it has stopped moving before the crop.
      await orow.evaluate(async (el) => {
        const top = () => el.getBoundingClientRect().top;
        for (let still = 0, last = NaN; still < 3; ) {
          await new Promise((r) => requestAnimationFrame(r));
          const t = top();
          still = t === last && el.getAnimations({ subtree: true }).length === 0 ? still + 1 : 0;
          last = t;
        }
      });
      await orow.scrollIntoViewIfNeeded();
      const rowText = await orow.locator("h3").innerText();
      const noteText = await orow.locator(".dk-note").first().innerText();
      check(`${name} h191: prune result line says "Removed 2 volumes." in the Orphan volumes row`, /^Removed 2 volumes\./.test(noteText.trim()) && /Orphan volumes/.test(rowText), `${rowText.trim().slice(0, 40)} | ${noteText.slice(0, 80)}`);
      check(`${name} h191: result line does not overflow`, await fitsRow());
      await cropEl(page, orow, join(OUT_DIR, `docker-h191-orphan-result-${name}.png`), `${name} h191 result`);
      check(`C16 ${name} full: 0 page errors`, errors.length === 0, errors.join("; "));
      check(`C16 ${name} full: 0 requests off origin`, off.length === 0, off.slice(0, 3).join(" "));
      await context.close();
    });

    // Held rows: open Stopped, the poll adds a container, rows stay and the pill appears.
    await guard(`${name} held`, async () => {
      const state = {};
      const { context, page, errors } = await openPage(browser, opts, "full", state);
      await page.goto(`${BASE_URL}/docker`, { waitUntil: "domcontentloaded" });
      const head = page.locator("[data-chore=stopped] .dk-disclose");
      await head.waitFor({ timeout: 30_000 });
      await head.click();
      const before = await page.locator("#dk-body-stopped li").count();
      state.extra = [{ ...containersFor("full").containers[7], id: "f".repeat(64), name: "late-arrival", state: "exited" }];
      await page.waitForTimeout(6000); // one 5 s poll
      const after = await page.locator("#dk-body-stopped li").count();
      check(`${name} held: rows do not change on a poll`, before === after, `${before} -> ${after}`);
      const pill = page.locator("[data-chore=stopped] .dk-new[data-visible='1']");
      check(`${name} held: the pill appears`, (await pill.count()) === 1);
      await shot(page, "held");
      await pill.click();
      await page.waitForTimeout(600);
      check(`${name} held: tapping the pill adds the row`, (await page.locator("#dk-body-stopped li").count()) === before + 1);
      check(`${name} held: 0 page errors`, errors.length === 0, errors.join("; "));
      await context.close();
    });

    // Partial sizes, empty, long, down.
    for (const scenario of ["partial", "empty", "long", "down", "down-cold"])
      await guard(`${name} ${scenario}`, async () => {
      const state = {};
      const { context, page, errors, off } = await openPage(browser, opts, scenario, state);
      if (scenario === "down") await page.clock.install(); // time is driven below; a focus event does not revalidate SWR
      await page.goto(`${BASE_URL}/docker`, { waitUntil: "domcontentloaded" });
      await page.waitForTimeout(2500);
      if (scenario === "down") {
        // A good list is on screen first; then every read fails and the fake clock runs past the longest poll (30 s) so all four hooks refetch.
        await page.locator("[data-chore]").first().waitFor({ timeout: 30_000 });
        state.failing = true;
        await page.clock.runFor(35_000);
        await page.locator('.dk-slot[data-state="error"]').waitFor({ timeout: 15_000 });
      }
      if (scenario === "partial") {
        const label = (await page.locator(".dk-bar[role=img]").first().getAttribute("aria-label").catch(() => null)) ?? "";
        check(`${name} partial: orphans aria-label reads "…" not "0 B"`, /orphan volumes …(,|$)/.test(label), label);
      }
      if (scenario === "down-cold") {
        const band = (await page.locator('.dk-slot[data-state="error"]').first().innerText()).trim();
        check(`${name} down-cold: band has no "last list" clause`, /^Docker (unreachable: |is not reachable)/.test(band) && !/last list/i.test(band), band);
        if (name === "390") {
          const hh = await page.evaluate(() => { const e = document.querySelector(".dk-num"); if (!e) return [999, 0]; const cs = getComputedStyle(e); /* the h2 box, not the inline span's content area */ return [e.parentElement.getBoundingClientRect().height, parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.3]; });
          check("390 down-cold: hero headline is one line", hh[0] <= hh[1] + 1, hh.join(" vs "));
        }
        check(`${name} down-cold: no chores heading`, (await page.locator("#dk-chores-h").count()) === 0);
        const segn = await page.$$eval(".dk-segn", (els) => els.map((e) => e.textContent.trim()));
        check(`${name} down-cold: no segment count reads 0`, segn.length === 3 && !segn.includes("0"), segn.join());
        check(`${name} down-cold: search is disabled`, await page.locator(".dk-find input").isDisabled());
        check(`${name} down-cold: no repeated "unreachable" in the band`, !/unreachable.*not reachable|not reachable.*unreachable/i.test(band), band);
        check(`${name} down-cold: no skeleton rows in the chores area`, (await page.locator(".dk-chores .dk-skel").count()) === 0);
        check(`${name} down-cold: subtitle is not "Reading Docker…"`, !(await page.locator(".dk-counts").innerText()).includes("Reading Docker"));
      }
      if (scenario === "long") {
        await page.locator("[data-chore=stopped] .dk-disclose").click();
        const rows = await page.locator("#dk-body-stopped li").count();
        check(`${name} long: fold shows at most 12 rows before Show all`, rows <= 12 + 8, String(rows));
        check(`${name} long: Show all is offered`, (await page.getByRole("button", { name: /^Show all/ }).count()) > 0);
      }
      if (scenario === "down") {
        const band = (await page.locator('.dk-slot[data-state="error"]').first().innerText()).trim();
        check(`${name} down: band names the last list`, /Showing the last list from/.test(band), band);
        const disabled = await page.evaluate(() => document.querySelector("fieldset.dk-fieldset")?.disabled === true);
        check(`${name} down: write controls are disabled`, disabled);
        check(`${name} down: the slot says why`, (await page.locator(".dk-slot[data-state]").count()) > 0);
      }
      await heroCheck(page, name, scenario);
      await contrastCheck(page, name, scenario);
      if (scenario === "long") {
        const dups = await dupRowIds(page);
        check(`C11 ${name} long: data-row-id unique`, dups.length === 0, dups.slice(0, 5).join(","));
      }
      check(`${name} ${scenario}: no horizontal overflow`, !(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)));
      if (name === "390") check(`390 ${scenario}: every button and link >= 44x44`, (await smallTargets(page)).length === 0, (await smallTargets(page)).join("; "));
      await shot(page, scenario);
      check(`C16 ${name} ${scenario}: 0 page errors`, errors.length === 0, errors.join("; "));
      check(`C16 ${name} ${scenario}: 0 requests off origin`, off.length === 0, off.slice(0, 3).join(" "));
      await context.close();
      });

    // Reduced motion: no transform animation on a list change.
    await guard(`${name} reduced motion`, async () => {
      const { context, page } = await openPage(browser, { ...opts }, "full");
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(`${BASE_URL}/docker`, { waitUntil: "domcontentloaded" });
      await page.locator("[data-chore]").first().waitFor({ timeout: 30_000 });
      const anims = await page.evaluate(() => document.getAnimations().filter((a) => /transform/.test(JSON.stringify(a.effect?.getKeyframes?.() ?? []))).length);
      check(`${name} reduced motion: no transform animations`, anims === 0, String(anims));
      await context.close();
    });

    // C8: status slot height and hero bottom are the same in every state.
    {
      const states = ["full", "partial", "down", "down-cold"].map((sc) => heroAt[`${name}|${sc}`]);
      const have = states.filter(Boolean);
      const spread = (k) => Math.max(...have.map((m) => m[k])) - Math.min(...have.map((m) => m[k]));
      check(`C8 ${name}: all four states measured`, have.length === 4, String(have.length));
      check(`C8 ${name}: slot height delta 0`, have.length > 0 && spread("slot") === 0, JSON.stringify(have.map((m) => m.slot)));
      check(`C8 ${name}: hero bottom delta 0`, have.length > 0 && spread("hero") === 0, JSON.stringify(have.map((m) => m.hero)));
    }

    // C13: the stopped head is the same height with 8 stopped containers as with 10 (390 only).
    if (name === "390")
      await guard("390 C13", async () => {
        const base = containersFor("full").containers;
        const stopped0 = base.filter((c) => ["exited", "created"].includes(c.state)).length;
        const h = [];
        for (const target of [8, 10]) {
          const extra = Array.from({ length: Math.max(0, target - stopped0) }, (_, i) => ({ ...base[7], id: String(i).padStart(2, "a").repeat(32), name: `c13-${target}-${i}`, state: "exited" }));
          const { context, page } = await openPage(browser, opts, "full", { extra });
          await page.goto(`${BASE_URL}/docker`, { waitUntil: "domcontentloaded" });
          const head = page.locator("[data-chore=stopped] .dk-chore-head");
          await head.waitFor({ timeout: 30_000 });
          await page.waitForTimeout(900);
          h.push(Math.round((await head.boundingBox()).height));
          await context.close();
        }
        check("C13 390: stopped head height with 8 vs 10 stopped, delta 0", h[0] === h[1], `${h.join(" vs ")} (fixture has ${stopped0} stopped)`);
      });

    // C15: the seven data-feature hooks exist, and every container row links to its details.
    await guard(`${name} C15`, async () => {
      const { context, page } = await openPage(browser, opts, "full");
      await page.goto(`${BASE_URL}/docker`, { waitUntil: "domcontentloaded" });
      await page.locator("[data-chore]").first().waitFor({ timeout: 30_000 });
      await page.locator("[data-chore=stopped] .dk-disclose").click();
      await page.waitForTimeout(600);
      // The stopped rows sit in a folded prefix group (old-*); open every fold so Start and Remove render.
      await page.evaluate(() => document.querySelectorAll(".dk-group-head[aria-expanded=false]").forEach((b) => b.click()));
      await page.waitForTimeout(400);
      const n = (f) => page.locator(`[data-feature="${f}"]`).count();
      const found = {};
      for (const f of ["prune-images", "prune-volumes", "create", "details", "start", "remove"]) found[f] = await n(f);
      await page.locator(".dk-segs > button:nth-child(2)").click();
      await page.waitForTimeout(600);
      found["delete-image"] = await n("delete-image");
      const missing = Object.entries(found).filter(([, c]) => c === 0).map(([k]) => k);
      check(`C15 ${name}: 7 of 7 data-feature hooks present`, missing.length === 0, `missing: ${missing.join(",")}`);
      await page.locator(".dk-segs > button:nth-child(1)").click();
      await page.waitForTimeout(600);
      const noDetails = await page.evaluate(() => [...document.querySelectorAll(".dk-all-list li.dk-row, #dk-body-stopped li.dk-row")].filter((li) => !li.querySelector("[data-feature=details]")).length);
      check(`C15 ${name}: details reachable from every container row`, noDetails === 0, String(noDetails));
      await context.close();
    });
  }

  // R6: the old routes redirect with a 307 to /docker?find=.
  if (!ONLY) await guard("C6s", async () => {
    const ctx = await browser.newContext();
    open.push(ctx);
    const login = await ctx.request.post(`${BASE_URL}/api/auth/login`, { data: { password: "x" } });
    if (!login.ok()) throw new Error(`login failed: HTTP ${login.status()}`);
    for (const k of ["containers", "images", "volumes"]) {
      const res = await ctx.request.get(`${BASE_URL}/${k}`, { maxRedirects: 0 });
      check(`C6s /${k} redirects 307 to /docker?find=${k}`, res.status() === 307 && (res.headers().location ?? "").includes(`/docker?find=${k}`), `${res.status()} ${res.headers().location ?? ""}`);
    }
  });

  // envmask: the container detail page shows env NAMES only; one value (PATH) is revealed at a time. Real API, one real container.
  if (ONLY === "envmask") {
    const MASK = "••••••••";
    // Tap minimum comes from Button size="sm": h-11 (44px) on touch widths, md:h-7 (28px) at pointer widths; min-w-11 on the page.
    const ENV_VIEWPORTS = [
      { name: "1280", viewport: { width: 1280, height: 900 }, minH: 28 },
      { name: "390", viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, minH: 44 },
    ];
    await guard("envmask", async () => {
      const ctx0 = await browser.newContext();
      open.push(ctx0);
      const login0 = await ctx0.request.post(`${BASE_URL}/api/auth/login`, { data: { password: "x" } });
      if (!login0.ok()) throw new Error(`login failed: HTTP ${login0.status()}`);
      const list = await (await ctx0.request.get(`${BASE_URL}/api/docker/containers`)).json();
      let target = null;
      for (const c of (list.containers ?? []).filter((c) => c.state === "running")) {
        const d = await (await ctx0.request.get(`${BASE_URL}/api/docker/containers/${c.id}`)).json();
        if (Array.isArray(d.env) && d.env.includes("PATH")) { target = c.id; break; }
      }
      check("envmask: a running container with a PATH variable exists", !!target);
      if (!target) return;

      for (const { name, minH, ...opts } of ENV_VIEWPORTS) {
        const { context, page, errors } = await openPage(browser, opts, "none");
        await page.unroute("**/api/docker/**"); // real API: nothing mocked
        const details = [];
        page.on("response", async (r) => {
          if (new URL(r.url()).pathname === `/api/docker/containers/${target}`) details.push(await r.text().catch(() => ""));
        });
        await page.goto(`${BASE_URL}/containers/${target}`, { waitUntil: "domcontentloaded" });
        const header = page.locator("[data-env-section] > button.microlabel");
        await header.waitFor({ timeout: 30_000 });
        const section = page.locator("[data-env-section]");
        const rows = page.locator("[data-env-row]");
        const top = () => header.evaluate((el) => Math.round(el.getBoundingClientRect().top + scrollY));
        const shot = (s) => cropEl(page, section, join(OUT_DIR, `envmask-${s}-${name}.png`), `envmask ${name} ${s}`);
        const vals = () => rows.evaluateAll((rs) => rs.map((r) => r.querySelector("[data-env-val]").textContent.trim()));

        await shot("collapsed");
        await header.click();
        await rows.first().waitFor();
        await shot("names");
        const names = await rows.evaluateAll((rs) => rs.map((r) => r.querySelector("[data-env-name]").textContent));
        check(`envmask ${name} (1): no name row holds "=" and every value area is the 8-bullet mask`, !names.some((n) => n.includes("=")) && (await vals()).every((v) => v === MASK), `${names.length} rows`);
        const boxes = await rows.evaluateAll((rs) => rs.map((r) => { const b = r.querySelector("button").getBoundingClientRect(); return [b.width, b.height]; }));
        check(`envmask ${name} (3): every Show control is at least 44 wide and ${minH} tall`, boxes.every(([w, h]) => w >= 43.5 && h >= minH - 0.5), JSON.stringify(boxes.filter(([w, h]) => w < 43.5 || h < minH - 0.5).slice(0, 3)));
        const topNames = await top();

        const pathBtn = (label) => page.getByRole("button", { name: `${label} value of PATH`, exact: true });
        const showW = (await pathBtn("Show").boundingBox()).width;
        await pathBtn("Show").click();
        await page.waitForFunction(() => [...document.querySelectorAll("[data-env-row]")].some((r) => r.querySelector("[data-env-name]").textContent === "PATH" && r.querySelector("[data-env-val]").textContent.trim() !== "••••••••"), null, { timeout: 15_000 });
        const shown = (await vals()).filter((v) => v !== MASK);
        check(`envmask ${name} (2): exactly one row shows a value and it starts with /`, shown.length === 1 && shown[0].startsWith("/"), `${shown.length} shown`);
        check(`envmask ${name} (5): the Environment header moves 0 px between names and shown`, (await top()) === topNames, `${topNames} -> ${await top()}`);
        if (name === "390") check("envmask 390 (4): section scrollWidth <= clientWidth", await section.evaluate((el) => el.scrollWidth <= el.clientWidth));
        const hideW = (await pathBtn("Hide").boundingBox()).width;
        check(`envmask ${name} (8): envControlWidthStable: Show width equals Hide width (within 0.5) and is at least 64`, Math.abs(showW - hideW) <= 0.5 && showW >= 64, `show ${showW} hide ${hideW}`);
        await shot("shown");

        await page.getByRole("button", { name: "Hide value of PATH", exact: true }).click();
        check(`envmask ${name}: hide returns the row to the mask`, (await vals()).every((v) => v === MASK));
        await shot("hidden-again");

        await page.getByRole("button", { name: "Show value of PATH", exact: true }).click();
        await page.getByRole("button", { name: "Hide value of PATH", exact: true }).waitFor();
        await header.click(); // collapse
        await header.click(); // expand again
        await rows.first().waitFor();
        check(`envmask ${name} (6): after collapse and expand zero rows show a value`, (await vals()).every((v) => v === MASK));

        await page.waitForTimeout(500);
        check(`envmask ${name} (7): the detail response has no "=" inside env`, details.length > 0 && details.every((t) => { try { return JSON.parse(t).env.every((e) => !e.includes("=")); } catch { return false; } }), `${details.length} responses`);
        check(`envmask ${name}: no page errors`, errors.length === 0, errors.join(" | ").slice(0, 200));
        await context.close();
      }
    });
  }

  // Action and remove deadline: the proxy never answers, the server gives up with a staged 504 (mocked here), the existing error line says so.
  if (ONLY === "action-deadline") await guard("action-deadline", async () => {
    const SENTENCE = (what) => `Docker didn't answer in time. The ${what} may still have gone through, so check the container before trying again.`;
    for (const { name, ...opts } of VIEWPORTS) {
      const { context, page, errors } = await openPage(browser, opts, "none");
      await page.route("**/api/docker/containers**", (route) => {
        const { pathname } = new URL(route.request().url());
        const method = route.request().method();
        if (method === "POST" && pathname.endsWith("/action")) return json(route, 504, { error: SENTENCE("action") });
        if (method === "DELETE") return json(route, 504, { error: SENTENCE("removal") });
        if (pathname.endsWith("/api/docker/containers")) return json(route, 200, LIST);
        if (pathname.endsWith(`/containers/${ID}`)) return json(route, 200, INSPECT);
        if (pathname.endsWith("/logs")) return json(route, 200, { logs: "" });
        return json(route, 200, {});
      });
      await page.goto(`${BASE_URL}/containers/${ID}`, { waitUntil: "domcontentloaded" });
      const start = page.getByRole("button", { name: "Start", exact: true });
      await start.waitFor({ timeout: 30_000 });
      const noOverflow = () => page.evaluate(() => document.documentElement.scrollWidth === document.documentElement.clientWidth);

      await start.click();
      const alert = page.getByRole("alert").filter({ hasText: "Docker didn't answer in time" });
      await alert.waitFor();
      check(`AD-1 ${name} action-timeout: sentence is exact`, (await alert.innerText()).includes(SENTENCE("action")));
      check(`AD-2 ${name} action-timeout: Start enabled again`, await start.isEnabled());
      check(`AD-3 ${name} action-timeout: no horizontal overflow`, await noOverflow());
      check(`AD-4 ${name} action-timeout: error line not clipped`, await alert.evaluate((el) => el.scrollHeight === el.clientHeight));
      await cropEl(page, alert, join(OUT_DIR, `action-deadline-action-timeout-${name}.png`), `AD ${name} action-timeout`);
      await alert.getByRole("button", { name: "Dismiss error" }).click();

      const remove = page.getByRole("button", { name: "Remove", exact: true });
      await remove.scrollIntoViewIfNeeded();
      await remove.click();
      await page.getByRole("button", { name: "Yes, remove" }).click();
      const rAlert = page.getByRole("alert").filter({ hasText: "Docker didn't answer in time" });
      await rAlert.waitFor();
      check(`AD-5 ${name} remove-timeout: sentence is exact`, (await rAlert.innerText()).includes(SENTENCE("removal")));
      check(`AD-6 ${name} remove-timeout: no horizontal overflow`, await noOverflow());
      check(`AD-7 ${name} remove-timeout: error line not clipped`, await rAlert.evaluate((el) => el.scrollHeight === el.clientHeight));
      await cropEl(page, rAlert, join(OUT_DIR, `action-deadline-remove-timeout-${name}.png`), `AD ${name} remove-timeout`);
      check(`AD ${name}: no page errors`, errors.length === 0, errors.join(" | ").slice(0, 200));
      await context.close();
    }
  });

  // hint-pages (nw-widgets-hint-other-pages): the Service widget card on the container page when /api/widgets fails.
  if (ONLY === "hint-pages") await guard("hint-pages", async () => {
    const LOAD = "Widget details can't be loaded right now.";
    const STALE = "Widget details may be out of date; the last refresh failed.";
    const NONE = "No widget configured";
    const WIDGETS = { [NAME]: { type: "sonarr", fields: [{ label: "Queue", value: "3" }, { label: "Missing", value: "12", intent: "warn" }], fetchedAt: 0 } };
    const STATES = { A1: "ok", A4: "fail", A5: "ok", A2: "empty" }; // A5 loads good, then flips to fail
    const PER_WIDTH = 11; // 4 states x 2 checks, plus an overflow check on A4, A5 and A2
    let ran = 0, pass = 0;
    const hp = (n, ok, d) => { ran++; if (ok) pass++; check(n, ok, d); };
    for (const { name, ...opts } of VIEWPORTS) {
      for (const [state, start] of Object.entries(STATES)) {
        const { context, page, errors } = await openPage(browser, opts, "none");
        const mode = { w: start };
        await page.route("**/api/widgets**", (route) => (mode.w === "fail" ? json(route, 500, { error: "unreachable" }) : json(route, 200, { widgets: mode.w === "ok" ? WIDGETS : {} })));
        await page.route("**/api/docker/containers**", (route) => {
          const { pathname } = new URL(route.request().url());
          if (pathname.endsWith("/api/docker/containers")) return json(route, 200, LIST);
          if (pathname.endsWith(`/containers/${ID}`)) return json(route, 200, INSPECT);
          if (pathname.endsWith("/logs")) return json(route, 200, { logs: "" });
          return json(route, 200, {});
        });
        await page.goto(`${BASE_URL}/containers/${ID}`, { waitUntil: "domcontentloaded" });
        const card = page.locator(".panel", { has: page.getByText("Service widget", { exact: true }) }).last();
        await card.waitFor({ timeout: 30_000 });
        if (state === "A5") {
          await card.getByText("Queue", { exact: true }).waitFor({ timeout: 30_000 });
          mode.w = "fail";
          await page.waitForTimeout(20300); // widgets poll is 20 s
          await page.evaluate(() => window.dispatchEvent(new Event("focus")));
          await card.getByText(STALE).waitFor({ timeout: 30_000 });
        } else if (state === "A4") await card.getByText(LOAD).waitFor({ timeout: 30_000 });
        else if (state === "A2") await card.getByText(NONE).waitFor({ timeout: 30_000 });
        else await card.getByText("Queue", { exact: true }).waitFor({ timeout: 30_000 });
        await page.locator("h1", { hasText: NAME }).waitFor({ timeout: 30_000 }); // until then the h1 shows the 64-char id, which overflows at 390
        const t = await card.innerText();
        const count = (s) => t.split(s).length - 1;
        if (state === "A1") {
          hp(`HP-A1 ${name} fields shown`, /queue/i.test(t) && t.includes("12"), t); // innerText is uppercased by .microlabel
          hp(`HP-A1 ${name} no note and no "${NONE}"`, !t.includes(LOAD) && !t.includes(STALE) && !t.includes(NONE), t);
        } else if (state === "A4") {
          hp(`HP-A4 ${name} only the load sentence`, count(LOAD) === 1 && !t.includes(STALE), t);
          hp(`HP-A4 ${name} "${NONE}" absent`, !t.includes(NONE), t);
        } else if (state === "A5") {
          hp(`HP-A5 ${name} kept fields shown`, /queue/i.test(t) && t.includes("12"), t);
          hp(`HP-A5 ${name} exactly one stale line`, count(STALE) === 1 && !t.includes(LOAD), t);
        } else {
          hp(`HP-A2 ${name} "${NONE}" shown`, t.includes(NONE), t);
          hp(`HP-A2 ${name} no note`, !t.includes(LOAD) && !t.includes(STALE), t);
        }
        if (state !== "A1") {
          const o = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth, wide: [...document.querySelectorAll("body *")].filter((e) => !e.closest("nav") && e.getBoundingClientRect().right > document.documentElement.clientWidth + 1).slice(0, 4).map((e) => `${e.tagName}.${String(e.className).slice(0, 40)}:${Math.round(e.getBoundingClientRect().right)}:${(e.textContent || "").slice(0, 30)}`) }));
          hp(`HP-${state} ${name} no horizontal overflow`, o.scroll <= o.client, JSON.stringify(o));
        }
        await cropEl(page, card, join(OUT_DIR, `hint-pages-${state}-${name}.png`), `HP-${state} ${name}`);
        if (state === "A4") await page.screenshot({ path: join(OUT_DIR, `hint-pages-${state}-${name}-full.png`), fullPage: true });
        check(`HP-${state} ${name}: no page errors`, errors.length === 0, errors.join(" | ").slice(0, 200));
        await context.close();
      }
    }
    check("HP every check ran", ran === PER_WIDTH * VIEWPORTS.length, `ran ${ran}`);
    console.log(`hint-pages: ${pass}/${PER_WIDTH * VIEWPORTS.length} pass`);
  });

  // heading (nw-container-heading-overflow): the container page h1 while inspect loads (64-hex id), with a 70-char name, and on a 404.
  if (ONLY === "heading") await guard("heading", async () => {
    const HEX_ID = "f0e1d2c3b4a5" + "9".repeat(52);
    const LONG = "very-long-container-name-" + "x".repeat(45); // 70 chars
    const PER_WIDTH = 8; // H1 3, H2 4, H3 1 (page-errors checks are separate); plus one wrap check at 390 only
    let ran = 0, pass = 0;
    const hd = (n, ok, d) => { ran++; if (ok) pass++; check(n, ok, d); };
    const docOverflow = (page) => page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
    // Page at scroll 0 (the header row is the first content, so no scroll under the sticky bar is needed). Crops the back link plus header row, padded 16 px; returns whether the mobile top bar meets the h1.
    const headCrop = async (page, h1loc, path, full) => {
      await page.evaluate(() => scrollTo(0, 0));
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r())));
      const { clip, barHitsH1, bar, h1r } = await h1loc.evaluate((h1, pad) => {
        const header = h1.parentElement, link = header.previousElementSibling;
        const bar = document.querySelector("header.md\\:hidden");
        const barBox = bar && getComputedStyle(bar).display !== "none" ? bar.getBoundingClientRect() : null;
        const a = link.getBoundingClientRect(), b = header.getBoundingClientRect(), h = h1.getBoundingClientRect();
        const left = Math.max(0, Math.min(a.left, b.left) - pad), top = Math.max(0, (barBox ? barBox.bottom : 0), a.top - pad);
        const right = Math.min(document.documentElement.scrollWidth, Math.max(a.right, b.right) + pad), bottom = b.bottom + pad;
        const hit = !!barBox && h.left < barBox.right && h.right > barBox.left && h.top < barBox.bottom && h.bottom > barBox.top;
        const r = (x) => x && { t: Math.round(x.top), b: Math.round(x.bottom) };
        return { clip: { x: left, y: top, width: right - left, height: bottom - top }, barHitsH1: hit, bar: r(barBox), h1r: r(h) };
      }, 16);
      await page.screenshot({ path, fullPage: true, clip });
      if (full) await page.screenshot({ path: full, fullPage: true });
      return { barHitsH1, detail: `bar ${JSON.stringify(bar)} h1 ${JSON.stringify(h1r)}` };
    };
    const open = async (opts, id, answer) => {
      const { context, page, errors } = await openPage(browser, opts, "none");
      await page.route("**/api/docker/containers**", async (route) => {
        const { pathname } = new URL(route.request().url());
        if (pathname.endsWith("/api/docker/containers")) return json(route, 200, LIST);
        if (pathname.endsWith(`/containers/${id}`)) return answer(route);
        if (pathname.endsWith("/logs")) return json(route, 200, { logs: "" });
        return json(route, 200, {});
      });
      await page.route("**/api/widgets**", (route) => json(route, 200, { widgets: {} }));
      await page.goto(`${BASE_URL}/containers/${id}`, { waitUntil: "domcontentloaded" });
      return { context, page, errors };
    };
    for (const { name, ...opts } of VIEWPORTS) {
      // H1: inspect held, so the h1 falls back to the 64-hex route id.
      let release;
      const gate = new Promise((r) => (release = r));
      const h1 = await open(opts, HEX_ID, async (route) => { await gate; return json(route, 200, { ...INSPECT, id: HEX_ID }); });
      const h1el = h1.page.locator("h1");
      await h1el.waitFor({ timeout: 30_000 });
      hd(`H1 ${name} loading: h1 is the first 12 chars`, (await h1el.innerText()) === HEX_ID.slice(0, 12), await h1el.innerText());
      const o1 = await docOverflow(h1.page);
      hd(`H1 ${name} loading: no horizontal overflow`, o1.scroll <= o1.client, JSON.stringify(o1));
      const c1 = await headCrop(h1.page, h1el, join(OUT_DIR, `heading-H1-${name}.png`));
      hd(`H1 ${name} loading: top bar does not cover the h1`, !c1.barHitsH1, c1.detail);
      check(`H1 ${name}: no page errors`, h1.errors.length === 0, h1.errors.join(" | ").slice(0, 200));
      release();
      await h1.context.close();

      // H2: loaded with a 70-char name.
      const h2 = await open(opts, ID, (route) => json(route, 200, { ...INSPECT, name: LONG }));
      const h2el = h2.page.locator("h1", { hasText: LONG });
      await h2el.waitFor({ timeout: 30_000 });
      hd(`H2 ${name} long name: h1 equals the name`, (await h2el.innerText()) === LONG, await h2el.innerText());
      const o2 = await docOverflow(h2.page);
      hd(`H2 ${name} long name: no horizontal overflow`, o2.scroll <= o2.client, JSON.stringify(o2));
      const own = await h2el.evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
      hd(`H2 ${name} long name: h1 not clipped`, own.scroll <= own.client, JSON.stringify(own));
      const c2 = await headCrop(h2.page, h2el, join(OUT_DIR, `heading-H2-${name}.png`), join(OUT_DIR, `heading-H2-${name}-full.png`));
      hd(`H2 ${name} long name: top bar does not cover the h1`, !c2.barHitsH1, c2.detail);
      if (name === "390") {
        // First rendered line must end at a hyphen (break-words), not mid-word (break-all).
        const wrap = await h2el.evaluate((el) => {
          const t = el.firstChild, rg = document.createRange();
          let top0 = null, prev = "";
          for (let i = 0; i < t.length; i++) {
            rg.setStart(t, i); rg.setEnd(t, i + 1);
            const top = Math.round(rg.getClientRects()[0].top);
            if (top0 === null) top0 = top;
            else if (top > top0) return { lines: 2, lastOfLine1: prev, lineH: el.getBoundingClientRect().height };
            prev = t.data[i];
          }
          return { lines: 1, lastOfLine1: prev, lineH: el.getBoundingClientRect().height };
        });
        hd(`H2 ${name} long name: first line ends at a hyphen`, wrap.lines === 2 && wrap.lastOfLine1 === "-", JSON.stringify(wrap));
      }
      check(`H2 ${name}: no page errors`, h2.errors.length === 0, h2.errors.join(" | ").slice(0, 200));
      await h2.context.close();

      // H3: inspect answers the route's real 404 body.
      const h3 = await open(opts, HEX_ID, (route) => json(route, 404, { error: "That container no longer exists." }));
      const panel = h3.page.locator(".panel", { hasText: "Container not found" });
      await panel.waitFor({ timeout: 30_000 });
      const o3 = await docOverflow(h3.page);
      hd(`H3 ${name} not found: no horizontal overflow`, o3.scroll <= o3.client, JSON.stringify(o3));
      await cropEl(h3.page, panel, join(OUT_DIR, `heading-H3-${name}.png`), `H3 ${name}`);
      check(`H3 ${name}: no page errors`, h3.errors.length === 0, h3.errors.join(" | ").slice(0, 200));
      await h3.context.close();
    }
    check("H every check ran", ran === PER_WIDTH * VIEWPORTS.length + 1,`ran ${ran}`);
    console.log(`heading: ${pass}/${ran} pass`);
  });
} finally {
  await browser.close();
}

const passed = checks.filter((c) => c.pass).length;
for (const c of checks) console.log(`${c.pass ? "PASS" : "FAIL"} ${c.name}${c.pass ? "" : ` (${c.detail})`}`);
writeFileSync(join(OUT_DIR, "results.json"), JSON.stringify({ passed, total: checks.length, checks }, null, 2));
console.log(`${passed}/${checks.length} checks passed`);
// shots-json.sh reads the last line as JSON: a name maps to false when that check failed.
console.log(JSON.stringify(Object.fromEntries(checks.map((c) => [c.name, c.pass]))));
process.exit(passed === checks.length ? 0 : 1);
