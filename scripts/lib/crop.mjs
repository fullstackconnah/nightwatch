// Padded element crop that never ships a shot with fixed or sticky chrome over the element.
// Scrolls the element into view, retries once with the element clear of the chrome, and
// returns { ok: false, coveredBy, reason? } (no screenshot) when it is still covered or cannot fit whole. Chrome is never hidden.
// Everything is in viewport coordinates and shot without fullPage (a full-page shot re-lays out fixed chrome away from where it was measured).
// Chrome over the padding only is allowed.
const measure = (el, pad) => {
  const b = el.getBoundingClientRect();
  const x = Math.max(0, b.left - pad), y = Math.max(0, b.top - pad);
  const w = Math.min(b.width + 2 * pad, innerWidth - x), h = Math.min(b.top + b.height + pad, innerHeight) - y;
  const hit = [...document.querySelectorAll("body *")].map((e) => {
    if (e.contains(el) || el.contains(e)) return null;
    const cs = getComputedStyle(e);
    if (cs.position !== "fixed" && cs.position !== "sticky") return null;
    const q = e.getBoundingClientRect();
    // A click-through layer filling the viewport is a backdrop (kiosk sky, weather, leaks), not chrome: nothing can be moved clear of it.
    if (cs.pointerEvents === "none" && q.width >= innerWidth && q.height >= innerHeight) return null;
    if (!(q.width > 0 && q.height > 0 && q.left < x + w && q.right > x && q.top < y + h && q.bottom > y)) return null;
    const covers = q.left < b.right && q.right > b.left && q.top < b.bottom && q.bottom > b.top;
    return { name: e.tagName.toLowerCase() + "." + String(e.className).slice(0, 30), covers, top: q.top, bottom: q.bottom };
  }).filter(Boolean);
  return { clip: { x, y, width: w, height: h }, cut: b.top < 0 || b.bottom > innerHeight, hit, box: { top: b.top, bottom: b.bottom }, vh: innerHeight };
};

export async function cropElement(page, locator, path, { pad = 16 } = {}) {
  await locator.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
  let r = await locator.evaluate(measure, pad);
  if (r.hit.some((h) => h.covers)) {
    // Move the element clear of the chrome: below top chrome, or above bottom chrome.
    const top = r.hit.filter((h) => h.covers && h.top < r.vh / 2);
    const bottom = r.hit.filter((h) => h.covers && h.top >= r.vh / 2);
    const dy = top.length
      ? r.box.top - pad - Math.max(...top.map((h) => h.bottom)) // negative: scroll up, content moves down
      : Math.min(...bottom.map((h) => h.top)) - (r.box.bottom + pad); // negative: scroll down
    await page.evaluate((d) => scrollBy({ top: -d, behavior: "instant" }), dy);
    r = await locator.evaluate(measure, pad);
  }
  const covered = r.hit.filter((h) => h.covers);
  if (covered.length) return { ok: false, coveredBy: covered.map((h) => h.name), reason: "taller than the clear viewport" };
  if (r.cut) return { ok: false, coveredBy: [], reason: "taller than the clear viewport" };
  await page.screenshot({ path, clip: r.clip });
  return { ok: true };
}
