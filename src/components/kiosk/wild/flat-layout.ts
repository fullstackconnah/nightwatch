/** Sizes the flat numerals: board, resting (on the scene's digits) and 10 pm. Pure: node tests load it. */
import type { FlatLayout } from "./engine.ts";

const BOARD_ROW = 56;
const BOARD_CAP = 40;
/** Nunito's cap height, in em: Upright's 10 pm digits. */
const NIGHT_CAP = 0.705;

type Style = Record<string, string | number>;

export const boardRow = (): Style => ({ display: "flow-root", whiteSpace: "nowrap", letterSpacing: 0, lineHeight: `${BOARD_ROW}px`, height: `${BOARD_ROW}px` });

/** Takes no height, so am/pm and the row stay Upright's; its ink bottom sits on their baseline. */
export function boardSvg({ box: [, , w, h], cap }: FlatLayout): Style {
  const k = BOARD_CAP / cap;
  return { display: "inline", verticalAlign: "baseline", overflow: "visible", width: `${w * k}px`, height: `${h * k}px`, marginTop: `-${h * k}px` };
}

/* The 10 pm clock: the digits' type size comes from the night clock's own CSS, so the numerals are sized in em. */
export const nightRow = (): Style => ({ display: "flex", alignItems: "baseline", justifyContent: "center", height: "1em", letterSpacing: 0 });

export function nightSvg({ box: [, , w, h], cap }: FlatLayout): Style {
  const k = NIGHT_CAP / cap;
  return { flex: "none", overflow: "visible", width: `${w * k}em`, height: `${h * k}em`, marginTop: "0.14em" };
}
