/* Sunroom controls (Sill DS PR 2): the small pure pieces of bundle.js the React controls share. */

/** The sun catch disc's transform-origin, so it grows from where the finger landed (bundle.js aimCatch).
 *  The disc is 160% wide and its layout box starts at (-0.3w, h/2 - 0.8w) inside the lit layer.
 *  A missing touch point (keyboard activation) clears the origin back to the centre. */
export function catchOrigin(lit: { left: number; top: number; width: number; height: number }, x: number | null, y: number | null): string {
  if (x == null || y == null) return "";
  return `${x - lit.left + 0.3 * lit.width}px ${y - lit.top - lit.height / 2 + 0.8 * lit.width}px`;
}

/** The word beside a chip's pip (rule 5: a state is never colour alone). An error is the only status colour here. */
export function chipWord(s: { on: boolean; error?: boolean; busy?: boolean; scene?: boolean }): { word: string; tone?: "bad" } {
  if (s.error) return { word: "Error", tone: "bad" };
  if (s.scene) return { word: "" }; // a scene has no off state; its sublabel is the state word (N18 holds via the accent tone)
  if (s.busy) return { word: "Working" };
  return { word: s.on ? "On" : "Off" };
}

/** Whether a chip's sublabel still earns its place beside the DS state word: not when it only repeats it. */
export function showSub(sub: string, word: string): boolean {
  return word === "Error" || sub.trim().toLowerCase() !== word.toLowerCase();
}

/* S4, Sunroom board: what a cell is made of and what it draws. */
export const sideMaterial = (scenes: number): "tray" | "slab" => (scenes > 0 ? "tray" : "slab");
/** The count is not drawn in Sunroom (it moves to the group label); the stale note is. */
export const headNote = (sr: boolean, stale: boolean, note: string): string | undefined => (sr && !stale ? undefined : note);
export const groupLabel = (label: string, count: string): string => `${label}, ${count}`;
export const todayOneLine = (s: { nothingOn: boolean; playing: boolean; stale: boolean; loading: boolean }): boolean => s.nothingOn && !s.playing && !s.stale && !s.loading;
export const runningHidden = (sr: boolean, mode: "full" | "glance", hideRunning: boolean): boolean => hideRunning || (sr && mode === "full");
export const autoOffDrawn = (sr: boolean, enabled: boolean, view: { text: string; tone: string }): string =>
  sr && enabled && view.tone === "accent" ? `Off at ${view.text}` : view.text;
