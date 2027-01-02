"use client";

/** The picture clock behind the glass: `fixed`, at z -2 (under Sunroom's sky and weather), for the eyes only. The DOM
 *  clock stays the one a screen reader hears. The drawing is engine.ts; this holds React's inputs to it. */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useWeatherView } from "@/components/kiosk/kiosk-display";
import { useKioskTheme } from "@/components/kiosk/kiosk-theme";
import { useWxParams } from "@/lib/kiosk-client";
import { KIOSK_FADE_MS, KIOSK_MOVE_MS, usePrefersReducedMotion } from "@/lib/kiosk-motion";
import { sceneDay, sceneFits, type SceneWeather } from "@/lib/kiosk-scene-day";
import { wxSunPinned } from "@/lib/kiosk-weather-fx";
import { useSunroomClock } from "@/lib/kiosk/use-sunroom-sun";
import { useNow } from "@/lib/use-now";
import type { Box } from "./engine";
import { faces, setScenePlain, setSceneStats, setSceneUp, useWildChoice } from "./state";

interface Screen { vw: number; vh: number; dpr: number; hidden: boolean }

function useScreen(): Screen | null {
  const [screen, setScreen] = useState<Screen | null>(null);
  useEffect(() => {
    const read = () => setScreen({ vw: window.innerWidth, vh: window.innerHeight, dpr: window.devicePixelRatio || 1, hidden: document.hidden });
    read();
    window.addEventListener("resize", read);
    document.addEventListener("visibilitychange", read);
    return () => {
      window.removeEventListener("resize", read);
      document.removeEventListener("visibilitychange", read);
    };
  }, []);
  return screen;
}

/** What the board tells the page: whether the resting view is up, and whether a modal is over it. */
export interface SceneView { resting: boolean; blocked: boolean }
export const AT_REST: SceneView = { resting: true, blocked: false };
/** `bare`: the night overlay is the view, so nothing travels onto the picture. */
interface HostProps extends SceneView { night: boolean; bare: boolean }
type FaceId = NonNullable<ReturnType<typeof useWildChoice>>;

/** `resting` is false while the board is up; `blocked` while a modal or the alert list is over the view.
 *  `night` is the page's own period, the one the night overlay follows. */
export function KioskWildHost(props: HostProps) {
  const id = useWildChoice();
  const sunroom = useKioskTheme() === "sunroom";
  return id && sunroom ? <Fitted id={id} {...props} /> : null;
}

/** Mounted only when a face is asked for, so no other kiosk listens to the screen. */
function Fitted(props: HostProps & { id: FaceId }) {
  const screen = useScreen();
  const entry = useSyncExternalStore(faces.subscribe, () => faces.get(props.id), () => undefined);
  const fits = !!screen && sceneFits(screen.vw, screen.vh);
  useEffect(() => {
    if (fits) faces.load(props.id);
  }, [fits, props.id]);
  // At night only a face that drives itself stays up; a layered one unmounts, as does one not loaded yet.
  const wanted = fits && (!props.night || (!!entry && "mount" in entry.face));
  return wanted ? <Scene screen={screen} {...props} /> : null;
}

function Scene({ id, screen, resting, blocked, night, bare }: HostProps & { id: FaceId; screen: Screen }) {
  const entry = useSyncExternalStore(faces.subscribe, () => faces.get(id), () => undefined);
  const ready = entry || null;
  const broken = entry === false;
  const [drawn, setDrawn] = useState(false);
  const [digits, setDigits] = useState<Box | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const scene = useRef<import("./engine").Scene | null>(null);
  const now = useNow(true, true);
  const ok = (useWeatherView().ok ?? null) as SceneWeather | null;
  const { wx, wxsun } = useWxParams();
  const { minutes } = useSunroomClock(ok, { extrapolate: !wxSunPinned(wx, wxsun), ease: false });
  const reduced = usePrefersReducedMotion();

  const fail = () => {
    faces.fail(id);
    setDrawn(false);
  };

  useEffect(() => {
    if (!ready || broken || !root.current) return;
    const made = ready.engine.startScene(ready.face, {
      root: root.current,
      doc: document,
      raf: (cb) => requestAnimationFrame(cb),
      caf: (handle) => cancelAnimationFrame(handle),
      now: () => performance.now(),
      onFail: fail,
    });
    scene.current = made;
    setSceneStats(made.stats);
    // A tap ends a minute change on the new minute.
    const finish = () => made.finish();
    window.addEventListener("pointerdown", finish, true);
    return () => {
      window.removeEventListener("pointerdown", finish, true);
      scene.current = null;
      setSceneStats(null);
      made.destroy();
      setDrawn(false);
    };
  }, [ready, broken]);

  // Every render: the engine redraws only when the minute, the look or the size moved.
  useEffect(() => {
    if (!scene.current || now === 0) return;
    // Date.now(), not the minute tick: after a hidden spell the tick can still hold the old minute.
    scene.current.update(sceneDay(Date.now(), ok, minutes), { vw: screen.vw, vh: screen.vh, dpr: screen.dpr, hidden: screen.hidden, blocked: blocked || !resting, reduced, night });
    const next = scene.current?.box() ?? null;
    setDigits((was) => (String(was) === String(next) ? was : next));
    if (faces.get(id) !== false && !screen.hidden) setDrawn(true);
  });

  const on = drawn && !broken && resting;
  // Only a return from the board waits for the numerals to land; the first showing cross-fades from Upright at once.
  const beenAway = useRef(false);
  if (!resting) beenAway.current = true;
  // Stays true on the board only if a scene was up when it was left.
  const wasOn = useRef(false);
  if (resting) wasOn.current = on;
  useEffect(() => {
    setSceneUp(on);
    return () => setSceneUp(false);
  }, [on]);
  // A live clock has the whole picture; Sunroom's weather leaves once the scene has faded in, later after a return.
  const plain = !!ready && "mount" in ready.face;
  const apart = !!ready?.face.apart;
  useEffect(() => {
    if (!on || !plain) return;
    const timer = setTimeout(() => setScenePlain(true), beenAway.current ? KIOSK_MOVE_MS : KIOSK_FADE_MS);
    return () => {
      clearTimeout(timer);
      setScenePlain(false);
    };
  }, [on, plain]);

  if (broken) return null;
  const { s, ox } = ready?.engine.fitStage(screen.vw, screen.vh) ?? { s: 1, ox: 0 };
  const zone = ([x, y, w, h]: Box, pad = 0) => ({ left: ox + x * s - pad, top: y * s - pad, width: w * s + 2 * pad, height: h * s + 2 * pad, zIndex: -2 });
  return (
    <>
      <div
        ref={root}
        aria-hidden
        data-scene={on ? "on" : "off"}
        data-scene-return={on && beenAway.current ? "" : undefined}
        data-scene-leaving={!resting && wasOn.current ? "" : undefined}
        data-scene-plain={plain ? "" : undefined}
        data-scene-apart={apart ? "" : undefined}
        data-scene-night={on && night ? "" : undefined}
        className="pointer-events-none fixed inset-0 overflow-hidden transition-[opacity,visibility] duration-[180ms] motion-reduce:!delay-0 motion-reduce:duration-[120ms]"
        // Gone at once after its fade; back only as the numerals land on it.
        style={{ zIndex: -2, opacity: on ? 1 : 0, visibility: on ? "visible" : "hidden", transitionDelay: on && beenAway.current && !bare ? `${KIOSK_MOVE_MS - KIOSK_FADE_MS / (apart ? 2 : 1)}ms` : "0ms", transitionDuration: apart && on && beenAway.current && !bare && !reduced ? `${KIOSK_FADE_MS / 2}ms` : undefined }}
      />
      {on && digits && <div aria-hidden data-rain-zone="clock" className="pointer-events-none fixed" style={zone(digits)} />}
      {on && ready?.face.wordsBox && <div aria-hidden data-rain-zone="words" className="pointer-events-none fixed" style={zone(ready.face.wordsBox, 8)} />}
    </>
  );
}
