/** The only file that names the faces: each one, with its font, is its own chunk. */
import type { WildFaceId } from "@/lib/kiosk-clock-face";
import type { LiveFace, WildFace } from "./engine";
import { fontArrives } from "./kit";

/** `fallback` draws the small text if the face's own font never arrives. */
export const WILD_LOADERS: Record<WildFaceId, (fallback: string) => Promise<WildFace | LiveFace>> = {
  blinds: async (fallback) => {
    const [{ blindsFace }, { barlow }] = await Promise.all([import("./faces/blinds"), import("./faces/blinds-font")]);
    const family = barlow.style.fontFamily;
    const ok = await fontArrives(() => document.fonts.load(`600 44px ${family}`, "0123456789"));
    return blindsFace(ok ? `${family}, ${fallback}` : fallback);
  },
  heron: async (fallback) => {
    const [{ heronFace }, { heronBarlow }] = await Promise.all([import("./faces/heron"), import("./faces/heron-font")]);
    const family = heronBarlow.style.fontFamily;
    const ok = await fontArrives(() => document.fonts.load(`600 28px ${family}`, "0123456789°\u2212"));
    return heronFace(ok ? `${family}, ${fallback}` : fallback);
  },
  cursor: async (fallback) => {
    const [{ cursorFace }, { cursorMono }] = await Promise.all([import("./faces/cursor"), import("./faces/cursor-font")]);
    const family = cursorMono.style.fontFamily;
    const ok = await fontArrives(() => document.fonts.load(`500 34px ${family}`, "0123456789°\u2212"));
    return cursorFace(ok ? `${family}, ${fallback}` : fallback);
  },
};
