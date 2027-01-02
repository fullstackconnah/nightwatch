import localFont from "next/font/local";

// Letters, digits, degree and punctuation only; next/font reads these options at build time.
export const barlow = localFont({ src: "../fonts/barlow.woff2", weight: "600", style: "normal", display: "block", preload: false, adjustFontFallback: false });
