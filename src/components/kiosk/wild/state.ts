/** What the rest of the kiosk needs to know about the picture clock: the ?face= override, whether a scene is up, and
 *  the last minute change's frame rate. Nothing here is stored. */
import { useSyncExternalStore } from "react";
import { wildFaceOverride, type WildFaceId } from "@/lib/kiosk-clock-face";

const idle = () => () => {};
/** For this page only: never saved. */
export const useWildOverride = (): WildFaceId | null =>
  useSyncExternalStore(idle, () => wildFaceOverride(window.location.search), () => null);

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

let stats: (() => { frames: number; fps: number; longestMs: number } | null) | null = null;
export const setSceneStats = (read: typeof stats) => void (stats = read);
/** ?perf=1: the last minute change. */
export const sceneStats = () => stats?.() ?? null;
