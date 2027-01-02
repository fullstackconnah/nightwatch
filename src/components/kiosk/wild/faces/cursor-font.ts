import localFont from "next/font/local";
import { fontArrives } from "../kit";
import { cursorFace } from "./cursor";

// Geist Mono 500, subset to lowercase, digits, degree, true minus and punctuation; next/font reads these options at build time.
const cursorMono = localFont({ src: "../fonts/cursor.woff2", weight: "500", style: "normal", display: "block", preload: false, adjustFontFallback: false });

/** The whole loader lives here, not in index.ts, so the first load carries one line for this face. */
export async function loadCursor(fallback: string) {
  const family = cursorMono.style.fontFamily;
  const ok = await fontArrives(() => document.fonts.load(`500 34px ${family}`, "0123456789°\u2212"));
  return cursorFace(ok ? `${family}, ${fallback}` : fallback);
}
