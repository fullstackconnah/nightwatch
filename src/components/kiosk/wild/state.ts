/** What the rest of the kiosk needs to know about the picture clock: the ?face= override, whether a scene is up, and
 *  the last minute change's frame rate. Nothing here is stored. */
import { useEffect, useSyncExternalStore } from "react";
import { isWildFace, readKioskClockFace, subscribeKioskClockFace, wildFaceOverride, type WildFaceId } from "@/lib/kiosk-clock-face";
import { sceneFits } from "@/lib/kiosk-scene-day";
import { WILD_LOADERS } from "./index";
import { createFaceStore } from "./store";

const idle = () => () => {};
/** For this page only: never saved. */
export const useWildOverride = (): WildFaceId | null =>
  useSyncExternalStore(idle, () => wildFaceOverride(window.location.search), () => null);

/** The face, the engine, the flat renderer and its sizes, each its own chunk: a kiosk without a picture clock downloads none. */
export const faces = createFaceStore(async (id: WildFaceId) => {
  const font = getComputedStyle(document.querySelector("[data-kiosk-theme]") ?? document.body).fontFamily;
  const [face, engine, flat, size] = await Promise.all([WILD_LOADERS[id](font), import("./engine"), import("./flat"), import("./flat-layout")]);
  return { id, face, engine, Flat: flat.FlatClock, size };
});

/** The picture clock this page asks for: `?face=`, else the stored one. */
export function useWildChoice(): WildFaceId | null {
  const override = useWildOverride();
  const stored = useSyncExternalStore(subscribeKioskClockFace, readKioskClockFace, () => "upright" as const);
  return override ?? (isWildFace(stored) ? stored : null);
}

const onResize = (onChange: () => void) => {
  window.addEventListener("resize", onChange);
  return () => window.removeEventListener("resize", onChange);
};
/** "WxH" while the screen can hold a scene, else "". Listens only while a face is asked for. */
export const useSceneScreen = (wanted: boolean) =>
  useSyncExternalStore(wanted ? onResize : idle, () => (wanted && sceneFits(window.innerWidth, window.innerHeight) ? `${window.innerWidth}x${window.innerHeight}` : ""), () => "");

/** The picture clock to show, or null for Upright: another theme, a small screen, still loading, or failed. */
export function useWild(sunroom: boolean) {
  const choice = useWildChoice();
  const id = sunroom ? choice : null;
  const screen = useSceneScreen(!!id);
  const entry = useSyncExternalStore(faces.subscribe, () => (id ? faces.get(id) : undefined), () => undefined);
  useEffect(() => {
    if (id && screen) faces.load(id);
  }, [id, screen]);
  if (!screen || !entry) return null;
  const [vw, vh] = screen.split("x").map(Number);
  return { ...entry, vw, vh };
}

let up = false;
const listeners = new Set<() => void>();
const subscribe = (onChange: () => void) => {
  listeners.add(onChange);
  return () => void listeners.delete(onChange);
};
export function setSceneUp(next: boolean) {
  if (next === up) return;
  up = next;
  listeners.forEach((l) => l());
}
/** True while a scene covers the resting view: its own rain box stands in for the clock's. */
export const useSceneUp = () => useSyncExternalStore(subscribe, () => up, () => false);

let plain = false;
export function setScenePlain(next: boolean) {
  if (next === plain) return;
  plain = next;
  listeners.forEach((l) => l());
}
/** True once a live scene is fully up: it says its own weather, so Sunroom's layer stops. */
export const useScenePlain = () => useSyncExternalStore(subscribe, () => plain, () => false);

let stats: (() => { frames: number; fps: number; longestMs: number } | null) | null = null;
export const setSceneStats = (read: typeof stats) => void (stats = read);
/** ?perf=1: the last minute change. */
export const sceneStats = () => stats?.() ?? null;
