import localFont from "next/font/local";

// Geist Mono 500, subset to lowercase, digits, degree, true minus and punctuation; next/font reads these options at build time.
export const cursorMono = localFont({ src: "../fonts/cursor.woff2", weight: "500", style: "normal", display: "block", preload: false, adjustFontFallback: false });
