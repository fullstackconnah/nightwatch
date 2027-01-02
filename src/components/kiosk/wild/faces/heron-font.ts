import localFont from "next/font/local";

// Letters, digits, degree, true minus and punctuation only; next/font reads these options at build time.
export const heronBarlow = localFont({ src: "../fonts/heron.woff2", weight: "600", style: "normal", display: "block", preload: false, adjustFontFallback: false });
