"use client";

/* The Sunroom clock face picker: six tiles, each the resting form of its face at the real time. Samples are still: they reuse
   the clock's geometry and drawing, never its component. Saving is on tap; the clock follows the stored face. */

import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { Check } from "lucide-react";
import { aimCatch, SunCatch } from "@/components/kiosk/kiosk-sun-catch";
import { drawing, loadFace, SVG_PAINT, useFaceFont, useStoredClockFace } from "@/components/kiosk/kiosk-clock-face";
import {
  faceLayout,
  isWildFace,
  KIOSK_CLOCK_FACE_NAMES,
  KIOSK_CLOCK_FACES,
  setKioskClockFace,
  uprightLayout,
  type DrawnClockFaceId,
  type FaceLayout,
} from "@/lib/kiosk-clock-face";
import { formatWallClock } from "@/lib/format";
import { useKioskFonts } from "@/lib/kiosk-fonts";
import { useNow } from "@/lib/use-now";

/** Fits itself to the sample box by its viewBox. */
const sampleSvg = (layout: FaceLayout | null, style: CSSProperties) => ({
  viewBox: `0 -200 ${layout?.w ?? 1} 210`,
  width: "100%",
  height: "100%",
  overflow: "visible",
  ...SVG_PAINT,
  style,
});

function FaceSample({ face, time }: { face: DrawnClockFaceId; time: string | null }) {
  const maskId = `face-cut-${useId().replace(/\W/g, "")}`;
  const { ok, fontStyle } = useFaceFont(face);
  if (ok === false) return <span className="sr-tile-failed">{"Couldn't load"}</span>;
  if (!ok || !time) return null;
  const layout = faceLayout(face, "glance", time);
  return <svg {...sampleSvg(layout, fontStyle)}>{drawing(layout, maskId)}</svg>;
}

const UPRIGHT_FONT: CSSProperties = { fontFamily: "var(--font-mono)", fontWeight: 900, fontSynthesisWeight: "none" };

/** Upright will show in the number font in force, so its cells are measured in that font: again when it changes (`mono`)
 *  or a font finishes loading. */
function UprightSample({ time, mono }: { time: string | null; mono: string }) {
  const probe = useRef<SVGGElement>(null);
  const [widths, setWidths] = useState<number[] | null>(null);
  useLayoutEffect(() => {
    const measure = () => {
      const next = Array.from(probe.current?.querySelectorAll("text") ?? [], (t) => t.getComputedTextLength());
      setWidths((prev) => (prev?.join() === next.join() ? prev : next));
    };
    measure();
    document.fonts.addEventListener("loadingdone", measure);
    return () => document.fonts.removeEventListener("loadingdone", measure);
  }, [mono]);
  const layout = time && widths ? uprightLayout(time, widths.slice(0, 10), widths[10]) : null;
  return (
    <svg {...sampleSvg(layout, UPRIGHT_FONT)}>
      <g ref={probe} visibility="hidden">
        {[..."0123456789:"].map((ch) => (
          <text key={ch} fontSize={212}>
            {ch}
          </text>
        ))}
      </g>
      {layout && drawing(layout, "")}
    </svg>
  );
}

export function KioskClockFacePicker() {
  const stored = useStoredClockFace();
  const now = useNow(true, true);
  const time = now === 0 ? null : formatWallClock(new Date(now)).time;
  const mono = useKioskFonts("sunroom").mono;
  const labelId = useId();

  useEffect(() => {
    KIOSK_CLOCK_FACES.forEach((id) => id !== "upright" && !isWildFace(id) && loadFace(id));
  }, []);

  return (
    <div className="flex flex-col gap-2">
      <span id={labelId} className="microlabel">
        clock face
      </span>
      <div role="group" aria-labelledby={labelId} className="sr-tiles">
        {KIOSK_CLOCK_FACES.map((id) => {
          const active = id === stored;
          return (
            <button
              key={id}
              type="button"
              onClick={() => !active && setKioskClockFace(id)}
              onPointerDown={aimCatch}
              aria-pressed={active}
              className="sr-chip sr-chip-sm sr-chip-tile"
            >
              <SunCatch />
              <span aria-hidden className="sr-tile-sample">
                {id === "upright" ? <UprightSample time={time} mono={mono} /> : !isWildFace(id) && <FaceSample face={id} time={time} />}
              </span>
              <span className="sr-tile-name">
                <span>
                  {KIOSK_CLOCK_FACE_NAMES[id]}
                  {id === "upright" && <span aria-hidden className="text-ink-dim max-sm:sr-only"> · default</span>}
                </span>
                {active && <Check aria-hidden size={16} />}
              </span>
            </button>
          );
        })}
      </div>
      <p className="text-2xs text-ink-faint">
        The resting clock shows the face in full. The small clock on the board can be a simpler version.
      </p>
    </div>
  );
}
