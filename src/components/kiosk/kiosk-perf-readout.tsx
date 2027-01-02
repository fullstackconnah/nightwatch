"use client";

/* The owner's ?perf=1 smoothness check: 10 s at rest, then one replay of the theme changeover.
   Nothing is sent or stored. */

import { useEffect, useRef, useState } from "react";
import { frameStats } from "@/components/kiosk/frame-stats";
import { fadeFromOldStop } from "@/components/kiosk/kiosk-sunroom";
import { sunroomCssVars, sunroomStateAt } from "@/lib/sunroom-light";
import { sceneStats } from "@/components/kiosk/wild/state";

const REST_MS = 10_000;
/** Safety net only: the run normally ends when the fade layer removes itself. */
const FADE_GIVE_UP_MS = 15_000;

/** The other side's look (midday or night), so the replayed fade is a real light/dark change. */
function oldLook(): [Record<string, string>, boolean] {
  const scope = document.querySelector("[data-kiosk-theme=\"sunroom\"]");
  const dark = !!scope && getComputedStyle(scope).colorScheme === "dark";
  const state = sunroomStateAt(dark ? 3 : 0);
  return [sunroomCssVars(state, state.light), !dark];
}

function line(ts: number[]) {
  const s = frameStats(ts);
  return s ? `${s.fps.toFixed(1)} fps, longest gap ${Math.round(s.longestMs)} ms` : "not enough frames";
}

function device() {
  const safari = /Version\/([\d.]+).*Safari/.exec(navigator.userAgent)?.[1] ?? "unknown";
  const app =
    (navigator as { standalone?: boolean }).standalone || window.matchMedia("(display-mode: standalone)").matches;
  return [
    `${window.innerWidth} x ${window.innerHeight} at ${window.devicePixelRatio}x`,
    `Safari ${safari}`,
    app ? "Home-screen app" : "Browser tab",
  ];
}

export function KioskPerfReadout() {
  const [lines, setLines] = useState(["Tap to measure"]);
  const raf = useRef(0);

  useEffect(() => {
    const interrupt = () => {
      if (!document.hidden || !raf.current) return;
      cancelAnimationFrame(raf.current);
      raf.current = 0;
      setLines(["Interrupted, tap to try again"]);
    };
    document.addEventListener("visibilitychange", interrupt);
    return () => {
      document.removeEventListener("visibilitychange", interrupt);
      cancelAnimationFrame(raf.current);
    };
  }, []);

  const measure = () => {
    if (raf.current) return;
    const [vars, wasDark] = oldLook();
    const rest: number[] = [];
    const fade: number[] = [];
    let layer: Element | null = null;
    let shown = 0;
    let settle = 0;

    const finish = () => {
      raf.current = 0;
      const minute = sceneStats();
      setLines([
        `At rest: ${line(rest)}`,
        layer ? `Changeover: ${line(fade)}` : "No changeover",
        ...(minute ? [`Minute change: ${minute.frames} frames, ${minute.fps.toFixed(1)} fps, longest gap ${Math.round(minute.longestMs)} ms`] : []),
        ...device(),
        "Tap to measure again",
      ]);
    };

    const frame = (now: number) => {
      raf.current = requestAnimationFrame(frame);
      if (layer) {
        fade.push(now);
        if (layer.isConnected && now - fade[0] < FADE_GIVE_UP_MS) return;
        cancelAnimationFrame(raf.current);
        return finish();
      }
      if (!settle) {
        rest.push(now);
        const left = Math.ceil((REST_MS - (now - rest[0])) / 1000);
        if (left > 0) {
          if (left !== shown) setLines([`Measuring at rest, ${(shown = left)} s`]);
          return;
        }
      }
      if (
        document.querySelector("[data-kiosk-theme=\"sunroom\"]") &&
        !window.matchMedia("(prefers-reduced-motion: reduce)").matches
      ) {
        // Two frames for the new text to paint, so its repaint is not counted in the changeover.
        if (settle++ === 0) setLines(["Measuring changeover"]);
        if (settle < 3) return;
        // This frame's timestamp is the first sample, so the next gap includes the cost of cloning the page.
        fadeFromOldStop(vars, wasDark);
        layer = document.querySelector(".sr-stopfade");
        if (layer) return void fade.push(now);
      }
      cancelAnimationFrame(raf.current);
      finish();
    };
    raf.current = requestAnimationFrame(frame);
  };

  return (
    <button
      type="button"
      onClick={measure}
      // Sunroom puts a transition on every button; anything moving here would be measured.
      style={{ transition: "none" }}
      className="fixed z-(--z-sticky) top-[max(0.5rem,env(safe-area-inset-top))] left-[max(0.5rem,env(safe-area-inset-left))] min-h-11 min-w-11 rounded-tile border border-line bg-panel-2 px-3 py-2 text-left text-sm tabular-nums text-ink"
    >
      {lines.map((l) => (
        <span key={l} className="block">
          {l}
        </span>
      ))}
    </button>
  );
}
