"use client";

/* THESIS: the bridge between real solar position and the sunroom theme's CSS.
   The ramp itself (src/lib/sunroom-light.ts) is pure data and pure maths; this
   file is the only thing that knows about time, the network, or the DOM.

   It renders NOTHING visible. Its entire output is one <style> element
   carrying the `--sr-*` custom properties (colours, light model, the six
   shadows and the press vector) that src/app/kiosk/sunroom/*.css read. The
   generated tokens.css holds the morning stop as the static fallback, so the
   theme is complete before hydration, when the weather feed is down, or when
   this component is absent; this component only ever improves on it.

   THE 60-SECOND TICK: the weather feed refreshes every 15 minutes, so the
   fetched reading becomes an ANCHOR and each tick moves from it (sunAt): the
   hour angle by an exact 0.25 deg per minute, elevation and azimuth toward
   the feed's position 15 min ahead. Cloud and rain colour ease to new values.

   NOTHING TWEENS. Colours and shadows are never animated (Sunroom rule 8):
   each tick lands its values at once; a step is a few tenths of a pixel and
   a sub-percent colour change, which the eye cannot catch. The one exception
   is the dark crossing: when the ink snaps between the light and dark halves
   of the ramp, the old look is cloned onto a layer above the page and only
   that layer's OPACITY fades (SR bundle.js setStop). The clone is aria-hidden,
   inert, out of the focus order and removed when the fade ends.

   SCOPE: returns null on every theme but sunroom. The `:root ` prefix on the
   emitted selector is not cosmetic: it lifts specificity to (0,2,0) so these
   values outrank the static tokens.css block at (0,1,0) whatever order the
   stylesheets end up in. */

import { Component, useMemo } from "react";
import { useKioskWeather, useWxParams } from "@/lib/kiosk-client";
import { wxSunPinned } from "@/lib/kiosk-weather-fx";
import { sunAt } from "@/lib/kiosk/sunroom-sun";
import { useSunroomClock } from "@/lib/kiosk/use-sunroom-sun";
import { useKioskTheme } from "@/components/kiosk/kiosk-theme";
import { kioskAccentSwatch, useKioskAccent } from "@/lib/kiosk-accent";
import { shouldStopFade, sunroomCssVars, sunroomLightVector, sunroomStateAt, sunroomT } from "@/lib/sunroom-light";

const STYLE_SELECTOR = ":root [data-kiosk-theme=\"sunroom\"]";


/** The cross-fade clone's class (surface.css owns its look), the hard removal timeout (fade is 4s) and the
 *  quick exit on a touch. */
const FADE_CLASS = "sr-stopfade";
const FADE_REMOVE_MS = 4400;
const FADE_HURRY_MS = 180;

/** Ends the running fade, if any: timer, listener and clone. */
let endFade: (() => void) | null = null;

const MOVING = ".kiosk-sr-cloud, .kiosk-sr-star";

/** Copies the themed scope as it looks NOW, carrying the old stop's variables inline. The returned call lays the copy
 *  over the page and fades its opacity, so the copy can be taken before the DOM changes and shown after. */
function snapshotStop(oldVars: Record<string, string>, oldDark: boolean): (() => void) | null {
  // A copied canvas is blank, so a picture clock would vanish under the copy.
  if (document.querySelector('[data-scene="on"]')) return null;
  const scope = document.querySelector<HTMLElement>("[data-kiosk-theme=\"sunroom\"]");
  if (!scope) return null;
  // Where each cloud and star is in its drift, so the copy holds the same frame.
  const times = Array.from(scope.querySelectorAll(MOVING))
    .filter((el) => !el.closest(`.${FADE_CLASS}`))
    .map((el) => el.getAnimations().map((a) => a.currentTime));
  const copy = scope.cloneNode(true) as HTMLElement;
  copy.querySelectorAll("[id]").forEach((n) => n.removeAttribute("id"));
  copy.querySelectorAll(`.${FADE_CLASS}, style`).forEach((n) => n.remove());
  copy.querySelectorAll("[tabindex], a, button, input, select, textarea").forEach((n) => n.setAttribute("tabindex", "-1"));
  for (const [k, v] of Object.entries(oldVars)) copy.style.setProperty(k, v);
  copy.style.colorScheme = oldDark ? "dark" : "light";
  copy.style.cssText += `;position:absolute;left:0;right:0;top:${-window.scrollY}px`;

  return () => {
    endFade?.(); // a change mid-fade drops the older copy
    const layer = document.createElement("div");
    layer.className = FADE_CLASS;
    layer.setAttribute("aria-hidden", "true");
    layer.inert = true;
    layer.appendChild(copy);
    scope.appendChild(layer); // inside the scope so surface.css (scoped, N10) styles it and --sr-m-* resolve
    copy.querySelectorAll(MOVING).forEach((el, i) =>
      el.getAnimations().forEach((a, j) => {
        a.pause();
        a.currentTime = times[i]?.[j] ?? 0;
      }),
    );
    void layer.offsetWidth; // commit the opaque frame before the fade starts
    layer.setAttribute("data-out", "");

    const done = () => {
      clearTimeout(timer);
      window.removeEventListener("pointerdown", hurry, true);
      layer.remove();
      if (endFade === done) endFade = null;
    };
    // A touch means someone wants the live page: go quickly. The copy is inert, so the tap already lands below.
    const hurry = () => {
      window.removeEventListener("pointerdown", hurry, true);
      const from = getComputedStyle(layer).opacity;
      layer.style.transition = "none"; // a running CSS transition would outrank the animation
      layer.animate([{ opacity: from }, { opacity: 0 }], { duration: FADE_HURRY_MS, easing: "ease-out" }).finished.then(done, done);
    };
    const timer = setTimeout(done, FADE_REMOVE_MS);
    layer.addEventListener("transitionend", (e) => { if (e.target === layer) done(); });
    window.addEventListener("pointerdown", hurry, true);
    endFade = done;
  };
}

/** Takes the copy and lays it over the page at once (the perf readout's measured changeover). */
export function fadeFromOldStop(oldVars: Record<string, string>, oldDark: boolean) {
  snapshotStop(oldVars, oldDark)?.();
}

type Stop = { vars: Record<string, string>; isDark: boolean; settled: boolean };

/** A class for getSnapshotBeforeUpdate: the copy must be taken before React paints the new clouds, stars and ink into the
 *  DOM. Unmounting (theme change, no sun) ends the fade and forgets the old stop. */
class StopFade extends Component<Stop, object, (() => void) | null> {
  getSnapshotBeforeUpdate(prev: Stop) {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    // A ?wx= preview answers with a placeholder sun before the first fetch lands; that is not a settled stop (spec 4: no fade on load).
    return shouldStopFade(prev.isDark, this.props.isDark, reduced, prev.settled) ? snapshotStop(prev.vars, prev.isDark) : null;
  }
  componentDidUpdate(_p: Stop, _s: object, run?: (() => void) | null) {
    run?.();
  }
  componentWillUnmount() {
    endFade?.();
  }
  render() {
    return null;
  }
}

export function KioskSunroomLight() {
  const theme = useKioskTheme();
  const accentId = useKioskAccent("sunroom");
  const { data, isLoading } = useKioskWeather();

  const ok = data && data.status === "ok" ? data : null;
  const sun = ok?.sun ?? null;
  // Sun minutes and eased cloud and rain from the shared clock; it runs only on the sunroom theme.
  // A ?wx= preview pins the sun and lands its weather at once.
  const { wx, wxsun } = useWxParams();
  const { minutes, cloud01, rain01 } = useSunroomClock(ok, { extrapolate: theme === "sunroom" && !wxSunPinned(wx, wxsun), ease: theme === "sunroom" && !wx });

  const out = useMemo(() => {
    if (!sun) return null;
    const { elevationDeg, azimuthDeg, hourAngleDeg } = sunAt(sun, minutes);
    const t = sunroomT({ elevationDeg, hourAngleDeg });
    const state = sunroomStateAt(t, { cloud01, rain01, accent: accentId ? kioskAccentSwatch(accentId) : null });
    const { light, isDark } = state;

    // Direction override: when the feed carries a true azimuth, point the shadow where the sun is while every
    // stop-driven quality (magnitude, blur, alphas, colours) stays as the ramp produced it. Azimuth runs toward
    // the feed's position 15 min ahead (sunAt).
    let lightX = light.lightX;
    let lightY = light.lightY;
    if (typeof azimuthDeg === "number" && Number.isFinite(azimuthDeg)) {
      const magnitude = Math.hypot(light.lightX, light.lightY);
      const vector = sunroomLightVector(azimuthDeg, elevationDeg, magnitude);
      // Below the horizon there is no sun to point at; fade the geometry back to the stop's own direction
      // over the civil-twilight band the ramp treats as dark.
      const geoWeight = Math.min(1, Math.max(0, (elevationDeg + 4) / 8));
      lightX = light.lightX + (vector.x - light.lightX) * geoWeight;
      lightY = light.lightY + (vector.y - light.lightY) * geoWeight;
    }

    // Shadows and the press vector derive from the EFFECTIVE (blended) light, so they follow the real sun.
    const vars = sunroomCssVars(state, { ...light, lightX, lightY }, { elevationDeg, cloud01 });
    const decls = Object.entries(vars).map(([k, v]) => `  ${k}: ${v};`).join("\n");
    const css = `${STYLE_SELECTOR} {\n  color-scheme: ${isDark ? "dark" : "light"};\n${decls}\n}`;
    return { css, vars, isDark };
  }, [sun, cloud01, rain01, minutes, accentId]);

  // Off-theme, or no sun to report: emit nothing; tokens.css is the whole definition.
  if (theme !== "sunroom" || !out) return null;

  return (
    <>
      <style>{out.css}</style>
      <StopFade vars={out.vars} isDark={out.isDark} settled={!isLoading} />
    </>
  );
}
