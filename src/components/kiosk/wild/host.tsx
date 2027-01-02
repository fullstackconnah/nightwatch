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
import type { Box, WildFace } from "./engine";
import { WILD_LOADERS } from "./index";
import { setSceneStats, setSceneUp, useWildOverride } from "./state";

// Module level, so a remount never flashes Upright and a failed face is not tried again.
// shortcut: one face, so one slot; key both by id when W2 adds the next.
// The engine comes with the face, so a kiosk without a scene never downloads it.
let loaded: { face: WildFace; engine: typeof import("./engine") } | null = null;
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
  const [ready, setReady] = useState(loaded);
  const [broken, setBroken] = useState(failed);
  const [drawn, setDrawn] = useState(false);
  const [digits, setDigits] = useState<Box | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const scene = useRef<ReturnType<typeof import("./engine").createScene> | null>(null);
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
    if (ready || broken) return;
    const font = getComputedStyle(root.current?.parentElement ?? document.body).fontFamily;
    Promise.all([WILD_LOADERS[id](font), import("./engine")]).then(([face, engine]) => setReady((loaded = { face, engine })), fail);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one load per mount
  }, [id, ready, broken]);

  useEffect(() => {
    if (!ready || broken || !root.current) return;
    const made = ready.engine.createScene({
      root: root.current,
      doc: document,
      face: ready.face,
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
  const { s, ox } = ready?.engine.fitStage(screen.vw, screen.vh) ?? { s: 1, ox: 0 };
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
      {on && ready?.face.wordsBox && <div aria-hidden data-rain-zone="words" className="pointer-events-none fixed" style={zone(ready.face.wordsBox, 8)} />}
    </>
  );
}
