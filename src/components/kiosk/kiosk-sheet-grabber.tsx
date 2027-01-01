"use client";

/* The Sunroom Sheet's grabber (Sill DS PR 3): drag the sheet 1:1 down, rubber-banded up, dismiss on dy > 0.4h or a quick
   flick (bundle.js:450-470). Under any other theme it renders nothing. `onDismiss` is the sheet's own close path, so every
   guard that path has (the collapse animation, the pending-write check) still runs. */

import { useRef, type PointerEvent, type RefObject } from "react";
import { useKioskTheme } from "@/components/kiosk/kiosk-theme";
import { SHEET_SETTLE_MS, flickEasing, releaseVelocity, sheetDragRaw, sheetDragY, sheetExitFrame, shouldDismiss } from "@/lib/sunroom-overlays";

const closing = new WeakSet<HTMLElement>(); // a closing sheet finishes: it cannot be caught
const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const easeOut = (el: HTMLElement) => getComputedStyle(el).getPropertyValue("--sr-m-ease-out").trim() || "ease-out";

/** Where the sheet is on screen right now, mid-rise or mid-settle included. */
function liveY(panel: HTMLElement): number {
  const t = getComputedStyle(panel).transform;
  return t && t !== "none" ? new DOMMatrixReadOnly(t).m42 : 0;
}

/** Sunroom only: slide the sheet down over --sr-m-slide (a 180 ms fade under reduced motion), then call `done` once. From its
 *  live offset; `v` (px/ms) is a flick's speed, absent for a button close. False elsewhere: the caller closes as before. */
export function slideSheetOut(panel: HTMLElement, done: () => void, v?: number): boolean {
  if (!panel.closest('[data-kiosk-theme="sunroom"]')) return false;
  const reduced = reducedMotion();
  const cs = getComputedStyle(panel);
  const ms = reduced ? 180 : parseFloat(cs.getPropertyValue("--sr-m-slide")) || 260;
  let fired = false;
  const fire = () => {
    if (fired) return;
    fired = true;
    done();
  };
  closing.add(panel);
  const y = liveY(panel);
  const exit = sheetExitFrame(reduced);
  const easing = reduced ? "ease" : (flickEasing(v, ms, panel.offsetHeight - y) ?? easeOut(panel));
  panel.style.transition = "none";
  panel.animate(reduced ? exit : [{ transform: `translateY(${y}px)` }, exit as Keyframe], { duration: ms, easing, fill: "forwards" }).finished.catch(() => {}).finally(fire);
  window.setTimeout(fire, ms + 80); // an unmount race can leave `finished` unresolved; the sheet must still close
  return true;
}

/** Let go without closing: back to rest from where the finger left it, no bounce (at once under reduced motion). */
function settle(panel: HTMLElement) {
  const from = panel.style.transform;
  panel.style.transform = "";
  if (!from || reducedMotion()) {
    panel.style.transition = "";
    return;
  }
  panel
    .animate([{ transform: from }, { transform: "none" }], { duration: SHEET_SETTLE_MS, easing: easeOut(panel) })
    .finished.then(() => (panel.style.transition = ""))
    .catch(() => {}); // caught again mid-settle
}

export function SunSheetGrabber({ panelRef, onDismiss }: { panelRef: RefObject<HTMLElement | null>; onDismiss: (v?: number) => void }) {
  const sunroom = useKioskTheme() === "sunroom";
  const drag = useRef<{ id: number; y0: number; h: number; dy: number; pts: [number, number][] } | null>(null);
  if (!sunroom) return null;

  const down = (e: PointerEvent<HTMLDivElement>) => {
    const panel = panelRef.current;
    if (drag.current || !panel || closing.has(panel)) return;
    const h = panel.offsetHeight;
    const y = liveY(panel);
    const raw = sheetDragRaw(y, h);
    drag.current = { id: e.pointerId, y0: e.clientY - raw, h, dy: y, pts: [[e.timeStamp, raw]] };
    e.currentTarget.setPointerCapture(e.pointerId);
    panel.style.transition = "none";
    panel.style.transform = y ? `translateY(${y}px)` : "";
    // Hold it where it was caught. Reduced motion has only the opacity fade, which the drag does not fight.
    if (!reducedMotion()) panel.getAnimations().forEach((a) => a.cancel());
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    const panel = panelRef.current;
    if (!d || !panel || e.pointerId !== d.id || closing.has(panel)) return;
    const raw = e.clientY - d.y0;
    d.dy = sheetDragY(raw, d.h);
    d.pts.push([e.timeStamp, raw]);
    if (d.pts.length > 5) d.pts.shift();
    panel.style.transform = `translateY(${d.dy}px)`;
  };
  /** The drag this pointer owns, ended; null for another finger, or when the sheet started closing under it. */
  const release = (id: number) => {
    const d = drag.current;
    if (!d || id !== d.id) return null;
    drag.current = null;
    const panel = panelRef.current;
    return panel && !closing.has(panel) ? { d, panel } : null;
  };
  const end = (e: PointerEvent<HTMLDivElement>) => {
    const r = release(e.pointerId);
    if (!r) return;
    const v = releaseVelocity(r.d.pts, e.timeStamp);
    if (shouldDismiss(r.d.dy, r.d.h, v)) onDismiss(v); // keeps the offset: the close slides on from here
    else settle(r.panel);
  };
  const cancel = (e: PointerEvent<HTMLDivElement>) => {
    const r = release(e.pointerId);
    if (r) settle(r.panel); // the system took the touch: never a dismissal
  };

  return (
    <div className="sr-sheet-head" onPointerDown={down} onPointerMove={move} onPointerUp={end} onPointerCancel={cancel} aria-hidden>
      <span className="sr-grabber" />
    </div>
  );
}
