"use client";

/* The Sunroom clock face picker, in two groups. Digits tiles show each face at the real time from the clock's geometry and
   drawing, never its component; scenes tiles show a still, so opening the tab downloads no scene. Saving is on tap; the clock
   follows the stored face. */

import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { Check } from "lucide-react";
import { aimCatch, SunCatch } from "@/components/kiosk/kiosk-sun-catch";
import { faces, useSceneScreen } from "@/components/kiosk/wild/state";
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
  type KioskClockFaceId,
  type WildFaceId,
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

/** A scene's sample: its still, or why there is none. */
function SceneSample({ id }: { id: WildFaceId }) {
  const failed = useSyncExternalStore(faces.subscribe, () => faces.get(id) === false, () => false);
  const [noPicture, setNoPicture] = useState(false);
  if (failed) return <span className="sr-tile-failed">{"Couldn't load"}</span>;
  if (noPicture) return <span className="sr-tile-failed">No picture</span>;
  // eslint-disable-next-line @next/next/no-img-element -- a small static still, already sized
  return <img className="sr-tile-still" src={`/kiosk-still-${id}.webp`} alt="" onError={() => setNoPicture(true)} />;
}

function FaceTile({ id, stored, children }: { id: KioskClockFaceId; stored: KioskClockFaceId; children: ReactNode }) {
  const active = id === stored;
  const scene = isWildFace(id);
  return (
    <button
      type="button"
      onClick={() => !active && setKioskClockFace(id)}
      // A face that failed to load is tried again, chosen already or not.
      onClickCapture={scene ? () => faces.retry(id) : undefined}
      onPointerDown={aimCatch}
      aria-pressed={active}
      className={scene ? "sr-chip sr-chip-sm sr-chip-tile sr-scene-tile" : "sr-chip sr-chip-sm sr-chip-tile"}
    >
      <SunCatch />
      {children}
      <span className="sr-tile-name">
        <span>
          {KIOSK_CLOCK_FACE_NAMES[id]}
          {id === "upright" && <span aria-hidden className="text-ink-dim max-sm:sr-only"> · default</span>}
        </span>
        {active && <Check aria-hidden size={16} />}
      </span>
    </button>
  );
}

export function KioskClockFacePicker() {
  const stored = useStoredClockFace();
  const now = useNow(true, true);
  const time = now === 0 ? null : formatWallClock(new Date(now)).time;
  const mono = useKioskFonts("sunroom").mono;
  const labelId = useId();
  const digits = KIOSK_CLOCK_FACES.filter((id) => !isWildFace(id));
  const scenes = KIOSK_CLOCK_FACES.flatMap((id) => (isWildFace(id) ? [id] : []));
  const wide = useSceneScreen(true) !== "";

  useEffect(() => {
    digits.forEach((id) => id !== "upright" && loadFace(id));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the list is a constant
  }, []);

  return (
    <div className="flex flex-col gap-2">
      <span className="microlabel">
        clock face
      </span>
      <span id={`${labelId}-digits`} className="text-2xs text-ink-faint">
        digits
      </span>
      <div role="group" aria-labelledby={`${labelId}-digits`} className="sr-tiles">
        {digits.map((id) => (
          <FaceTile key={id} id={id} stored={stored}>
            <span aria-hidden className="sr-tile-sample">
              {id === "upright" ? <UprightSample time={time} mono={mono} /> : !isWildFace(id) && <FaceSample face={id} time={time} />}
            </span>
          </FaceTile>
        ))}
      </div>
      {scenes.length > 0 && (
        <>
          <span id={`${labelId}-scenes`} className="text-2xs text-ink-faint">
            scenes
          </span>
          {!wide && <p className="text-2xs text-ink-dim">Scenes need a wide screen. This one shows Upright.</p>}
          <div role="group" aria-labelledby={`${labelId}-scenes`} className="sr-tiles sr-tiles-scenes">
            {scenes.map((id) => (
              <FaceTile key={id} id={id} stored={stored}>
                <span className="sr-tile-picture">
                  <SceneSample id={id} />
                </span>
              </FaceTile>
            ))}
          </div>
        </>
      )}
      <p className="text-2xs text-ink-faint">
        The resting clock shows the face in full. The small clock on the board can be a simpler version.
      </p>
    </div>
  );
}
