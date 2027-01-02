/** The only file that names the faces: each one, with its font, is its own chunk. */
import type { WildFaceId } from "@/lib/kiosk-clock-face";
import { faceLoads } from "@/lib/kiosk-clock-face";
import type { WildFace } from "./engine";

/** `fallback` draws the small text if the face's own font never arrives. */
export const WILD_LOADERS: Record<WildFaceId, (fallback: string) => Promise<WildFace>> = {
  blinds: async (fallback) => {
    const [{ blindsFace }, { barlow }] = await Promise.all([import("./faces/blinds"), import("./faces/blinds-font")]);
    const family = barlow.style.fontFamily;
    const ok = await faceLoads(() => document.fonts.load(`600 44px ${family}`, "0123456789"));
    return blindsFace(ok ? `${family}, ${fallback}` : fallback);
  },
};
