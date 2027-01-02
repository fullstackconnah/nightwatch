"use client";

import localFont from "next/font/local";
import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { KIOSK_EASE_OUT, KIOSK_FADE_MS, KIOSK_REDUCED_MS, KIOSK_REEL_MS, prefersReducedMotion } from "@/lib/kiosk-motion";
import {
  changedGlyphs,
  digitTravel,
  drawnFace,
  faceChange,
  faceCopyStyle,
  faceLayout,
  faceLoads,
  faceSvgStyle,
  faceTailStyle,
  isWildFace,
  readKioskClockFace,
  subscribeKioskClockFace,
  type DrawnClockFaceId,
  type FaceChange,
  type FaceDraw,
  type FaceForm,
  type FaceGlyph,
  type FaceLayout,
} from "@/lib/kiosk-clock-face";
import { useWildOverride } from "@/components/kiosk/wild/state";

// Digits and the colon only. next/font reads these options at build time, so each call stays a literal.
const lean = localFont({ src: "./fonts/lean.woff2", weight: "900", style: "italic", display: "block", preload: false, adjustFontFallback: false });
const almanac = localFont({ src: "./fonts/almanac.woff2", weight: "900", style: "normal", display: "block", preload: false, adjustFontFallback: false });
const sunbeam = localFont({ src: "./fonts/sunbeam.woff2", weight: "800", style: "normal", display: "block", preload: false, adjustFontFallback: false });
const arc = localFont({ src: "./fonts/arc.woff2", weight: "800", style: "normal", display: "block", preload: false, adjustFontFallback: false });
const stairs = localFont({ src: "./fonts/stairs.woff2", weight: "400", style: "normal", display: "block", preload: false, adjustFontFallback: false });

const FONTS: Record<DrawnClockFaceId, { font: typeof lean; weight: number; style: "normal" | "italic" }> = {
  lean: { font: lean, weight: 900, style: "italic" },
  almanac: { font: almanac, weight: 900, style: "normal" },
  sunbeam: { font: sunbeam, weight: 800, style: "normal" },
  arc: { font: arc, weight: 800, style: "normal" },
  stairs: { font: stairs, weight: 400, style: "normal" },
};

/* Module level, so a remount (or the 10 pm clock) does not flash Upright again, and a failure is not retried until reload. */
const loaded = new Map<DrawnClockFaceId, boolean>();
const pending = new Set<DrawnClockFaceId>();
const listeners = new Set<() => void>();

const subscribeLoaded = (onChange: () => void) => {
  listeners.add(onChange);
  return () => void listeners.delete(onChange);
};

export function loadFace(face: DrawnClockFaceId) {
  if (loaded.has(face) || pending.has(face)) return;
  pending.add(face);
  const { font, weight, style } = FONTS[face];
  void faceLoads(() => document.fonts.load(`${style} ${weight} 100px ${font.style.fontFamily}`, "0123456789:")).then((ok) => {
    loaded.set(face, ok);
    listeners.forEach((l) => l());
  });
}

export const useStoredClockFace = () => useSyncExternalStore(subscribeKioskClockFace, readKioskClockFace, () => "upright" as const);

const faceFontStyle = (face: DrawnClockFaceId) => {
  const { font, weight, style } = FONTS[face];
  return { fontFamily: font.style.fontFamily, fontWeight: weight, fontStyle: style };
};

/** For the picker's samples: `ok` is undefined while the font loads and false once it failed. */
export function useFaceFont(face: DrawnClockFaceId) {
  const ok = useSyncExternalStore(subscribeLoaded, () => loaded.get(face), () => undefined);
  return { ok, fontStyle: faceFontStyle(face) };
}

/** The face to draw now, or null for Upright's own markup: another theme, nothing chosen, or the font not here yet. */
export function useDrawnClockFace(sunroom: boolean): DrawnClockFaceId | null {
  const stored = useStoredClockFace();
  // A ?face= picture clock stands on Upright: its markup is what loads, fails and travels.
  const wild = useWildOverride();
  const wanted = sunroom && !wild && stored !== "upright" && !isWildFace(stored) ? stored : null;
  const ready = useSyncExternalStore(subscribeLoaded, () => wanted !== null && loaded.get(wanted) === true, () => false);
  useEffect(() => {
    if (wanted) loadFace(wanted);
  }, [wanted]);
  return drawnFace(sunroom, wild ? "upright" : stored, ready);
}

/** The digits. `old` and `moved` add the outgoing digits of a minute change. Each glyph moves by a wrapping g: a CSS
 *  transform on the text would replace Arc's own turn. */
export function drawing(layout: FaceLayout, maskId: string, old?: FaceGlyph[], moved: number[] = []) {
  const text = (g: FaceGlyph) => (
    <text x={g.x} y={g.y} fontSize={g.fs}>
      {g.ch}
    </text>
  );
  const digits = layout.glyphs.map((g, i) => {
    const was = moved.includes(i) ? old?.[i] : undefined;
    return (
      <Fragment key={i}>
        <g transform={g.transform}>
          <g data-digit={was ? "in" : undefined}>{text(g)}</g>
        </g>
        {was && (
          <g transform={was.transform}>
            <g data-digit="out">{text(was)}</g>
          </g>
        )}
      </Fragment>
    );
  });

  return layout.cut ? (
    // A mask, so the real sky shows through the cut.
    <>
      <mask id={maskId} maskUnits="userSpaceOnUse" x="-50" y="-260" width="1000" height="330">
        <rect x="-50" y="-260" width="1000" height="330" fill="#fff" />
        <path d="M-50 -32L950 -112" stroke="#000" strokeWidth="9" />
      </mask>
      <g mask={`url(#${maskId})`}>{digits}</g>
    </>
  ) : layout.skew ? (
    // A skew climbs without standing the italic back up, which a rotation does.
    <g transform="skewY(-5) skewX(-4)">{digits}</g>
  ) : (
    <>{digits}</>
  );
}

export const SVG_PAINT = { fill: "currentColor", stroke: "none", textAnchor: "middle" } as const;

type Ghost = NonNullable<FaceChange> & { live?: { real: number; copy: number } };

/** Give it `key={face}`: a new face, a font arriving or a theme change is then a new mount, which animates nothing. */
export function KioskClockFace({ face, form, time }: { face: DrawnClockFaceId; form: FaceForm; time: string }) {
  const maskId = `face-cut-${useId().replace(/\W/g, "")}`;
  const svgRef = useRef<SVGSVGElement>(null);
  const copyRef = useRef<SVGSVGElement>(null);
  const last = useRef<FaceDraw>({ form, time });
  const [ghost, setGhost] = useState<Ghost | null>(null);
  const layout = faceLayout(face, form, time);
  const fontStyle = faceFontStyle(face);

  useLayoutEffect(() => {
    const prev = last.current;
    const svg = svgRef.current;
    if (!svg || (prev.form === form && prev.time === time)) return;
    last.current = { form, time };
    // The clock's root carries the travel.
    const travelling = !!svg.parentElement?.parentElement?.getAnimations().length;
    const next = faceChange(face, prev, { form, time }, travelling || ghost?.kind === "forms");
    // Reversed mid-fade: each drawing goes on from the opacity on screen, read before anything cancels it.
    const copy = copyRef.current;
    const opacity = (el: Element) => Number(getComputedStyle(el).opacity);
    const live = next?.kind === "forms" && ghost?.kind === "forms" && copy ? { real: opacity(copy), copy: opacity(svg) } : undefined;
    setGhost(next && { ...next, live });
  }, [face, form, time, ghost]);

  useLayoutEffect(() => {
    const svg = svgRef.current;
    if (!ghost || !svg) return;
    const reduced = prefersReducedMotion();
    const anims: Animation[] = [];
    const fade = (el: Element, from: number, to: number) =>
      anims.push(el.animate([{ opacity: from }, { opacity: to }], { duration: reduced ? KIOSK_REDUCED_MS : KIOSK_FADE_MS, easing: "linear", fill: "forwards" }));

    if (ghost.kind === "digits") {
      const travel = digitTravel(face, reduced);
      svg.querySelectorAll("[data-digit]").forEach((el) => {
        const entering = el.getAttribute("data-digit") === "in";
        fade(el, entering ? 0 : 1, entering ? 1 : 0);
        if (!travel) return;
        const keys = entering ? [{ transform: travel.enter }, { transform: "none" }] : [{ transform: "none" }, { transform: travel.exit }];
        anims.push(el.animate(keys, { duration: KIOSK_REEL_MS, easing: KIOSK_EASE_OUT, fill: "forwards" }));
      });
    } else if (copyRef.current) {
      // A new digit count moves am/pm at once, so it comes in with the new drawing. First: a view change may cancel it.
      const marker = ghost.kind === "count" && svg.parentElement?.querySelector("[data-flip-marker]");
      if (marker) fade(marker, 0, 1);
      fade(svg, ghost.live?.real ?? 0, 1);
      fade(copyRef.current, ghost.live?.copy ?? 1, 0);
    }

    // The last one started is among the longest. `onfinish` does not fire on cancel, so nothing is set after an unmount.
    const end = anims[anims.length - 1];
    if (end) end.onfinish = () => setGhost(null);
    return () => anims.forEach((a) => a.cancel());
  }, [face, ghost]);

  const old = ghost?.kind === "digits" ? ghost.old : null;

  return (
    <>
      <span className="sr-only">{time}</span>
      <svg
        aria-hidden
        ref={svgRef}
        data-clock-face={face}
        viewBox={`0 -200 ${layout.w} 210`}
        {...SVG_PAINT}
        style={{ ...faceSvgStyle(face, form, time), ...fontStyle }}
      >
        {drawing(layout, maskId, old ? faceLayout(face, old.form, old.time).glyphs : undefined, old ? changedGlyphs(face, old.time, time) : [])}
      </svg>
      {ghost && ghost.kind !== "digits" && (
        <span aria-hidden style={{ display: "inline-block", position: "relative" }}>
          <svg
            ref={copyRef}
            aria-hidden
            viewBox={`0 -200 ${faceLayout(face, ghost.old.form, ghost.old.time).w} 210`}
            {...SVG_PAINT}
            style={{ ...faceCopyStyle(face, ghost.kind, ghost.old, { form, time }), ...fontStyle }}
          >
            {drawing(faceLayout(face, ghost.old.form, ghost.old.time), `${maskId}-old`)}
          </svg>
        </span>
      )}
    </>
  );
}

/** Goes after the am/pm (Almanac only). */
export function KioskClockFaceTail({ face, form, time }: { face: DrawnClockFaceId; form: FaceForm; time: string }) {
  const style = faceTailStyle(face, form, time);
  return style && <span aria-hidden style={style} />;
}
