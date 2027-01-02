"use client";

import { forwardRef, useEffect, useLayoutEffect, useRef, useState } from "react";
import { KIOSK_MOVE_MS } from "@/lib/kiosk-motion";
import { formatWallClock } from "@/lib/format";
import { useNow } from "@/lib/use-now";
import { cn } from "@/lib/utils";
import { useKioskTheme } from "@/components/kiosk/kiosk-theme";
import { useKioskNight } from "@/lib/kiosk-activity";
import { useSceneUp, useWild } from "@/components/kiosk/wild/state";
import { KioskClockFace, KioskClockFaceTail, useDrawnClockFace } from "@/components/kiosk/kiosk-clock-face";
import { facePeriodStyle, faceRowStyle } from "@/lib/kiosk-clock-face";

const dateFormatter = new Intl.DateTimeFormat("en-AU", {
  weekday: "long",
  day: "numeric",
  month: "long",
});

const DIGIT_GLYPHS = [..."0123456789"];

/** The time with every digit in a fixed-width cell, so the clock keeps one width all minute long in any face. A display face
 *  (Orbitron, Silkscreen) draws "1" narrower than "8", so a plain string reflowed (11:11 sat 60 px under 88:88). Each cell stacks all
 *  ten glyphs in one grid area and shows only its own: the cell is as wide as the widest digit in the face and tracking in force,
 *  whatever they are, and a face with tabular digits measures what it did. The colon keeps its own width. The cells are
 *  aria-hidden and one sr-only string carries the time, so a screen reader still reads it as one. */
export function ClockDigits({ time }: { time: string }) {
  return (
    <>
      <span className="sr-only">{time}</span>
      <span aria-hidden>
        {[...time].map((ch, i) =>
          /\d/.test(ch) ? (
            <span key={i} className="inline-grid justify-items-center">
              {DIGIT_GLYPHS.map((g) => (
                <span key={g} className={cn("[grid-area:1/1]", g !== ch && "invisible")}>
                  {g}
                </span>
              ))}
            </span>
          ) : (
            <span key={i}>{ch}</span>
          ),
        )}
      </span>
    </>
  );
}

/** The one figure this whole surface exists to report from across a room —
 *  bigger than anything the logged-in dashboard ever sets, but still mono,
 *  tabular and built from the same DESIGN.md ramp (an arbitrary size, not a
 *  new token). `useNow`'s server snapshot is 0 ("not yet known"), so this
 *  renders a placeholder until the first client tick lands, same as every
 *  other ticking value in the app.
 *
 *  `size` + the forwarded ref exist for the merged surface (redesign-06
 *  §5): this is the SAME DOM node in glance and full mode, registered by
 *  the caller via useFlipGroup(mode).register("clock") — only classes
 *  change here, never the node's identity, or FLIP has nothing to animate
 *  across (see kiosk-surface.tsx). "full" mirrors the old status strip's
 *  compact inline baseline (time + date on one line); "glance" is the
 *  original huge stacked wall-clock reading, unchanged. */
export const KioskClock = forwardRef<HTMLDivElement, { size: "glance" | "full"; onRedraw?: () => void }>(function KioskClock(
  { size, onRedraw },
  ref,
) {
  const now = useNow(true);
  const date = now === 0 ? null : new Date(now);
  const full = size === "full";
  const sr = useKioskTheme() === "sunroom";
  const sceneUp = useSceneUp();
  const clock = date ? formatWallClock(date) : null;
  // "--:--" is always Upright's own markup.
  const drawn = useDrawnClockFace(sr);
  const face = clock ? drawn : null;
  const form = full ? "board" : "glance";
  // A picture clock's own numerals. Until its chunk is here, and on the resting view, this stays Upright's.
  const wild = useWild(sr);
  const [hh = "", mm = ""] = clock?.time.split(":") ?? [];
  const night = useKioskNight();
  // A face arriving at rest cross-fades from Upright to its scene first; only then, unseen, does the clock turn flat.
  // Already here at mount (leaving night), it is flat at once, so Upright never flashes.
  const [settled, setSettled] = useState(full || !!wild);
  const hasWild = !!wild;
  useEffect(() => {
    if (!hasWild) return setSettled(false);
    if (full) return setSettled(true);
    if (!sceneUp) return;
    const timer = setTimeout(() => setSettled(true), KIOSK_MOVE_MS);
    return () => clearTimeout(timer);
  }, [hasWild, full, sceneUp]);
  // Resting under a scene they sit on its digits. Woken at night there is no scene, so Upright rests.
  // A face that draws itself keeps its picture at night, so its numerals rest on it then too.
  const flat = wild && clock && (full || (("mount" in wild.face || !night) && settled)) ? wild.face.flat(hh, mm) : null;
  const onScene = !!flat && !full;
  const fit = onScene && wild ? wild.engine.fitStage(wild.vw, wild.vh) : null;
  // The tick re-renders only this component, so the travel's stored rect is refreshed from here. Not on a size change:
  // child effects run first, and the stored rect is then the "from" of the travel about to start.
  const lastSize = useRef(size);
  useLayoutEffect(() => {
    if (lastSize.current === size) onRedraw?.();
    lastSize.current = size;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- onRedraw is a new function every parent render
  }, [size, clock?.time, face, !!flat, wild?.vw, wild?.vh]);

  return (
    <div ref={ref} data-wild-flat={flat ? "" : undefined} data-rain-zone={!full && sceneUp ? undefined : "clock"} className={cn("select-none", full ? "flex items-baseline gap-2.5" : "text-center")} style={wild && flat && fit ? wild.size.restingRoot(flat, fit) : undefined}>
      <div
        data-sr-live
        data-hero="time"
        data-flip-font={sr || undefined}
        className={cn(
          "font-mono tabular-nums leading-none text-ink",
          full ? "text-lg md:text-xl" : "text-[4.5rem] min-[420px]:text-[5.5rem] md:text-[7rem]",
          /* The glance ramp above is keyed on WIDTH alone, which is the wrong
             question on a landscape wall panel: at 800×480 the `md` breakpoint
             hands it the 7rem face — 112px of clock inside a 448px-tall box —
             and the column then overflowed its own fixed height by ~45px, so
             the top of the hour was clipped off the screen (measured: header
             top at y=-18). Capped by height, and `!` because this and `md:`
             are the same specificity, so without it the winner would depend on
             Tailwind's variant ordering rather than on intent. */
          !full && !onScene && "[@media(max-height:700px)]:!text-[4.5rem]",
          // Sunroom sets this one in surface.css, where the large playing layout can outrank it.
          !full && !sr && "group-data-[np]/col:[@media(max-height:800px)]:!text-[4.5rem]",
        )}
        style={wild && flat && fit ? wild.size.restingRow(flat, fit.s) : wild && flat ? wild.size.boardRow() : face ? faceRowStyle(face, form) : undefined}
      >
        {flat && wild && clock ? <wild.Flat id={wild.id} layout={flat} time={clock.time} style={fit ? wild.size.restingSvg(flat, fit.s) : wild.size.boardSvg(flat)} /> : face && clock ? <KioskClockFace key={face} face={face} form={form} time={clock.time} /> : clock ? <ClockDigits time={clock.time} /> : "--:--"}
        {/* Sized off the digits it trails rather than the ramp: the am/pm marker
            is a qualifier on the reading, and at the glance clock's scale it has
            to stay subordinate or it competes with the hour for the eye. `ml`
            replaces the locale's own space so the gap does not scale with it. */}
        {clock && (
          <span data-flip-marker={sr || undefined}
            className={cn("text-ink-dim", full ? "ml-1 text-[0.7em]" : "ml-2 text-[0.32em]", onScene && "sr-only")}
            style={face ? facePeriodStyle(face, form, clock.time) : undefined}
          >
            {clock.period}
          </span>
        )}
        {face && clock && <KioskClockFaceTail face={face} form={form} time={clock.time} />}
      </div>
      <div
        data-hero="date"
        data-flip-marker={sr || undefined}
        className={cn(
          full ? "hidden text-2xs text-ink-dim sm:inline" : "mt-2 text-sm md:text-base text-ink-dim",
          onScene && "sr-only",
        )}
      >
        {date ? dateFormatter.format(date) : " "}
      </div>
    </div>
  );
});
