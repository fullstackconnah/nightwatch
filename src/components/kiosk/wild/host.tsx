"use client";

/** The picture clock behind the glass: `fixed`, at z -2 (under Sunroom's sky and weather), for the eyes only. The DOM
 *  clock stays the one a screen reader hears. The drawing is engine.ts; this holds React's inputs to it. */
import { useEffect, useRef, useState } from "react";
import { useWeatherView } from "@/components/kiosk/kiosk-display";
import { useKioskTheme } from "@/components/kiosk/kiosk-theme";
import { useKioskNight } from "@/lib/kiosk-activity";
import { useWxParams } from "@/lib/kiosk-client";
import { usePrefersReducedMotion } from "@/lib/kiosk-motion";
import { sceneDay, sceneFits, type SceneWeather } from "@/lib/kiosk-scene-day";
import { wxSunPinned } from "@/lib/kiosk-weather-fx";
import { useSunroomClock } from "@/lib/kiosk/use-sunroom-sun";
import { useNow } from "@/lib/use-now";
import { createScene, fitStage, type Box, type WildFace } from "./engine";
import { WILD_LOADERS } from "./index";
import { setSceneStats, setSceneUp, useWildOverride } from "./state";

// Module level, so a remount never flashes Upright and a failed face is not tried again.
// shortcut: one face, so one slot; key both by id when W2 adds the next.
let loaded: WildFace | null = null;
let failed = false;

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

interface HostProps { resting: boolean; blocked: boolean }
type FaceId = NonNullable<ReturnType<typeof useWildOverride>>;

/** `resting` is false while the board is up; `blocked` while a modal or the alert list is over the view. */
export function KioskWildHost(props: HostProps) {
  const id = useWildOverride();
  const sunroom = useKioskTheme() === "sunroom";
  return id && sunroom ? <Fitted id={id} {...props} /> : null;
}

/** Mounted only when a face is asked for, so no other kiosk listens to the screen. */
function Fitted(props: HostProps & { id: FaceId }) {
  const night = useKioskNight();
  const screen = useScreen();
  const wanted = !night && !!screen && sceneFits(screen.vw, screen.vh);
  return wanted ? <Scene screen={screen} {...props} /> : null;
}

function Scene({ id, screen, resting, blocked }: HostProps & { id: FaceId; screen: Screen }) {
  const [face, setFace] = useState(loaded);
  const [broken, setBroken] = useState(failed);
  const [drawn, setDrawn] = useState(false);
  const [digits, setDigits] = useState<Box | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const scene = useRef<ReturnType<typeof createScene> | null>(null);
  const now = useNow(true, true);
  const ok = (useWeatherView().ok ?? null) as SceneWeather | null;
  const { wx, wxsun } = useWxParams();
  const { minutes } = useSunroomClock(ok, { extrapolate: !wxSunPinned(wx, wxsun), ease: false });
  const reduced = usePrefersReducedMotion();

  const fail = () => {
    failed = true;
    setBroken(true);
    setDrawn(false);
  };

  useEffect(() => {
    if (face || broken) return;
    const font = getComputedStyle(root.current?.parentElement ?? document.body).fontFamily;
    WILD_LOADERS[id](font).then((next) => setFace((loaded = next)), fail);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one load per mount
  }, [id, face, broken]);

  useEffect(() => {
    if (!face || broken || !root.current) return;
    const made = createScene({
      root: root.current,
      doc: document,
      face,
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
  }, [face, broken]);

  // Every render: the engine redraws only when the minute, the look or the size moved.
  useEffect(() => {
    if (!scene.current || now === 0) return;
    // Date.now(), not the minute tick: after a hidden spell the tick can still hold the old minute.
    scene.current.update(sceneDay(Date.now(), ok, minutes), { vw: screen.vw, vh: screen.vh, dpr: screen.dpr, hidden: screen.hidden, blocked: blocked || !resting, reduced });
    const next = scene.current?.box() ?? null;
    setDigits((was) => (String(was) === String(next) ? was : next));
    if (!failed && !screen.hidden) setDrawn(true);
  });

  const on = drawn && !broken && resting;
  useEffect(() => {
    setSceneUp(on);
    return () => setSceneUp(false);
  }, [on]);

  if (broken) return null;
  const { s, ox } = fitStage(screen.vw, screen.vh);
  const zone = ([x, y, w, h]: Box, pad = 0) => ({ left: ox + x * s - pad, top: y * s - pad, width: w * s + 2 * pad, height: h * s + 2 * pad, zIndex: -2 });
  return (
    <>
      <div
        ref={root}
        aria-hidden
        data-scene={on ? "on" : "off"}
        className="pointer-events-none fixed inset-0 overflow-hidden transition-opacity duration-[180ms] motion-reduce:duration-[120ms]"
        style={{ zIndex: -2, opacity: on ? 1 : 0 }}
      />
      {on && digits && <div aria-hidden data-rain-zone="clock" className="pointer-events-none fixed" style={zone(digits)} />}
      {on && face?.wordsBox && <div aria-hidden data-rain-zone="words" className="pointer-events-none fixed" style={zone(face.wordsBox, 8)} />}
    </>
  );
}
