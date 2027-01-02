/** The Sunroom clock faces: the stored choice and every number that places one. No React and no font import: node tests load
 *  this. The drawing and the fonts are in components/kiosk/kiosk-clock-face.tsx. */

export const KIOSK_CLOCK_FACES = ["upright", "lean", "almanac", "sunbeam", "arc", "stairs", "blinds", "heron", "cursor", "ripe", "tailwind", "lastlight", "phase", "track08"] as const;
export type KioskClockFaceId = (typeof KIOSK_CLOCK_FACES)[number];
export type FaceForm = "glance" | "board" | "night";

/** The picture clocks: their own drawing, not a font face. */
export const WILD_FACES = ["blinds", "heron", "cursor", "ripe", "tailwind", "lastlight", "phase", "track08"] as const;
export type WildFaceId = (typeof WILD_FACES)[number];
export type DrawnClockFaceId = Exclude<KioskClockFaceId, "upright" | WildFaceId>;
export const isWildFace = (id: string): id is WildFaceId => WILD_FACES.some((w) => w === id);
export const wildFaceOverride = (search: string): WildFaceId | null => {
  const raw = new URLSearchParams(search).get("face");
  return WILD_FACES.find((id) => id === raw) ?? null;
};

export const KIOSK_CLOCK_FACE_NAMES: Record<KioskClockFaceId, string> = {
  upright: "Upright",
  lean: "Lean",
  almanac: "Almanac",
  sunbeam: "Sunbeam",
  arc: "Arc",
  stairs: "Stairs",
  blinds: "Blinds",
  heron: "Heron",
  cursor: "Cursor",
  ripe: "Ripe",
  tailwind: "Tailwind",
  lastlight: "Last Light",
  phase: "Phase",
  track08: "Track 08",
};

const STORAGE_KEY = "kiosk-clock-face";
const CHANGE_EVENT = "kiosk-clock-face-change";

/** Set only while a write has failed (private mode, blocked storage), as kiosk-accent.ts does: the choice holds until reload. */
let memory: KioskClockFaceId | null = null;

export function readKioskClockFace(): KioskClockFaceId {
  if (memory) return memory;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    return KIOSK_CLOCK_FACES.find((id) => id === raw) ?? "upright";
  } catch {
    return "upright";
  }
}

export function setKioskClockFace(id: KioskClockFaceId): void {
  try {
    if (id === "upright") window.localStorage.removeItem(STORAGE_KEY);
    else window.localStorage.setItem(STORAGE_KEY, id);
    memory = null;
  } catch {
    memory = id;
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

export const clearKioskClockFace = () => setKioskClockFace("upright");

export function subscribeKioskClockFace(onChange: () => void): () => void {
  window.addEventListener(CHANGE_EVENT, onChange);
  return () => window.removeEventListener(CHANGE_EVENT, onChange);
}

/** Did the font arrive? An empty list is a failure, like a rejection or a browser without the API. */
export async function faceLoads(load: () => Promise<ArrayLike<unknown>>): Promise<boolean> {
  try {
    return (await load()).length > 0;
  } catch {
    return false;
  }
}

/** Null keeps today's Upright markup. */
export function drawnFace(sunroom: boolean, stored: KioskClockFaceId | WildFaceId, loaded: boolean): DrawnClockFaceId | null {
  return sunroom && stored !== "upright" && !isWildFace(stored) && loaded ? stored : null;
}

/* Geometry. Units: 212 to the drawing's em (T1's large clock size); y = 0 is the lowest baseline. Numbers from the mock. */

const EM = 212;
const FACES = {
  lean: { cap: 0.705, fs: 184, p: 110, c: 50 },
  almanac: { cap: 0.62, fs: 284, p: 149, c: 76 },
  sunbeam: { cap: 0.658, fs: 266, p: 115, c: 54 },
  arc: { cap: 0.615, fs: 228, p: 138, c: 50 },
  stairs: { cap: 0.736, fs: 148, p: 138, c: 44 },
};
const BOARD_ROW = 56;
const BOARD_DIGIT = 40;
/** Lean and Stairs keep their shape on the board: the glance drawing at 0.30. */
const BOARD_SMALL_FONT = 63.6;
/** The present board am/pm (0.7em of the row), which would grow with the 63.6 px node. */
const BOARD_PERIOD = "39.2px";
const NIGHT_RATIO: Partial<Record<DrawnClockFaceId, number>> = { almanac: 1.21, arc: 0.97 };
const SLOPE = Math.tan((5 * Math.PI) / 180);
const ARC_RADIUS = 1000;

const smallOnBoard = (face: DrawnClockFaceId) => face === "lean" || face === "stairs";

export type FaceGlyph = { ch: string; x: number; y: number; fs: number; transform?: string };
export type FaceLayout = {
  w: number;
  glyphs: FaceGlyph[];
  /** Lean's slant. */
  skew: boolean;
  /** Sunbeam's diagonal cut. */
  cut: boolean;
  /** Where am/pm starts. */
  pmX: number;
  /** How far am/pm climbs with the slope. */
  lift: number;
};

export function faceLayout(face: DrawnClockFaceId, form: FaceForm, time: string): FaceLayout {
  const [h = "", m = ""] = time.split(":");
  const straight = form === "board" && !smallOnBoard(face);
  const F = FACES[face];
  const k = straight ? (BOARD_DIGIT * EM) / BOARD_ROW / (F.cap * F.fs) : 1;
  const fs = F.fs * k;
  const p = F.p * k;
  const c = F.c * k;
  const a = h.length * p;
  const row = (str: string, x: number, y = 0, size = fs, pitch = p): FaceGlyph[] =>
    [...str].map((ch, i) => ({ ch, x: x + i * pitch + pitch / 2, y, fs: size }));
  const colon: FaceGlyph = { ch: ":", x: a + c / 2, y: 0, fs };
  const base = { skew: false, cut: false, lift: 0 };
  const w = a + c + 2 * p;
  const line = [...row(h, 0), colon, ...row(m, a + c)];
  if (straight) return { ...base, w, pmX: w, glyphs: line };
  switch (face) {
    case "lean":
      return { ...base, w, pmX: w + 14, glyphs: line, skew: true, lift: (w + 14) * SLOPE };
    case "sunbeam":
      return { ...base, w, pmX: w + 14, glyphs: line, cut: true };
    case "almanac": {
      const small = 142;
      const pitch = 75;
      // the small minutes hang from the hour's cap line
      const raised = -(F.fs - small) * F.cap;
      return { ...base, w: a + 18 + 2 * pitch, pmX: a + 22, glyphs: [...row(h, 0), ...row(m, a + 18, raised, small, pitch)] };
    }
    case "arc": {
      const edge = Math.cos((w / 2 - p / 2) / ARC_RADIUS);
      const glyphs = line.map(({ ch, x }) => {
        const q = (x - w / 2) / ARC_RADIUS;
        const dx = (w / 2 + ARC_RADIUS * Math.sin(q)).toFixed(2);
        const dy = (ARC_RADIUS * (edge - Math.cos(q)) - 14).toFixed(2);
        return { ch, x: 0, y: 0, fs, transform: `translate(${dx} ${dy}) rotate(${((q * 180) / Math.PI).toFixed(3)})` };
      });
      return { ...base, w, pmX: w + 22, glyphs };
    }
    case "stairs": {
      const wide = a + 4 + 2 * p;
      return { ...base, w: wide, pmX: wide + 14, glyphs: [...row(h, 0, -64), ...row(m, a + 4)] };
    }
  }
}

/** The picker's Upright sample: every digit in a cell as wide as the widest digit of the number font in force, measured at
 *  the drawing's em. */
export function uprightLayout(time: string, digits: number[], colon: number): FaceLayout {
  const cell = Math.max(...digits);
  let w = 0;
  const glyphs = [...time].map((ch) => {
    const width = ch === ":" ? colon : cell;
    w += width;
    return { ch, x: w - width / 2, y: -8, fs: EM };
  });
  return { w, glyphs, skew: false, cut: false, pmX: w, lift: 0 };
}

/* Styles. The time node is the face's box only while a face is drawn; the svg's own em margins set the baseline, so am/pm stays
   the existing span on that line. Nothing here depends on the chosen number font. */

type Style = Record<string, string | number>;

const ratio = (face: DrawnClockFaceId, form: FaceForm) => (form === "night" && NIGHT_RATIO[face]) || 1;
const em = (units: number) => `${units / EM}em`;

export function faceRowStyle(face: DrawnClockFaceId, form: FaceForm): Style {
  const box: Style = { display: "flow-root", whiteSpace: "nowrap", letterSpacing: 0 };
  // Upright's line is taller than 1em at the smaller resting sizes; surface.css holds the difference.
  if (form === "glance") Object.assign(box, { boxSizing: "content-box", paddingBlock: "var(--sr-face-pad)" });
  if (form !== "board") return { ...box, lineHeight: 0, height: `${ratio(face, form)}em` };
  const row = `${BOARD_ROW}px`;
  return { ...box, lineHeight: row, height: row, ...(smallOnBoard(face) && { fontSize: `${BOARD_SMALL_FONT}px` }) };
}

/** The viewBox is 210 units high from y = -200, so it ends 10 under the lowest baseline. Off the board that baseline is 182
 *  units under the box's top (the accepted mocks); on the board the svg takes no height, so am/pm and the row stay Upright's. */
export function faceSvgStyle(face: DrawnClockFaceId, form: FaceForm, time: string): Style {
  const { w, pmX, lift } = faceLayout(face, form, time);
  const board = form === "board";
  return {
    display: "inline",
    verticalAlign: "baseline",
    overflow: "visible",
    width: em(w),
    height: em(210),
    marginTop: em(board ? -200 : -18),
    marginBottom: em(board ? -10 : -10 - lift),
    ...(!board && { marginRight: em(pmX - w) }),
    ...(ratio(face, form) !== 1 && { fontSize: `${ratio(face, form)}em` }),
  };
}

export function facePeriodStyle(face: DrawnClockFaceId, form: FaceForm, time: string): Style {
  const board = form === "board";
  const { lift } = faceLayout(face, form, time);
  const style: Style = board ? {} : { display: "inline-block", marginLeft: 0, minWidth: "1.8em", textAlign: "left" };
  if (board && smallOnBoard(face)) style.fontSize = BOARD_PERIOD;
  // Almanac: takes no width, so it can sit under the minutes without moving the centre.
  if (!board && face === "almanac") style.marginRight = "-1.8em";
  if (lift && !board) Object.assign(style, { transform: "skewY(-5deg)", transformOrigin: "left" });
  return style;
}

/** Almanac's am/pm starts left of the drawing's right edge; this gives the width back after it. */
export function faceTailStyle(face: DrawnClockFaceId, form: FaceForm, time: string): Style | null {
  const { w, pmX } = faceLayout(face, form, time);
  if (form === "board" || pmX >= w) return null;
  return { display: "inline-block", width: `${((w - pmX) / EM) * ratio(face, form)}em` };
}

/* What a redraw does (CF2). */

export type FaceDraw = { form: FaceForm; time: string };
export type FaceChange = { kind: "forms" | "count" | "digits"; old: FaceDraw } | null;

/** Between the resting view and the board, Almanac, Sunbeam and Arc cross-fade two forms. A new minute on the resting
 *  view moves its changed digits, or cross-fades the whole face when the digit count changes; `busy` (a cross-fade or a
 *  travel is running) and everywhere else is a plain swap. */
export function faceChange(face: DrawnClockFaceId, prev: FaceDraw, next: FaceDraw, busy: boolean): FaceChange {
  if (prev.form !== next.form) return smallOnBoard(face) ? null : { kind: "forms", old: prev };
  if (prev.time === next.time || next.form !== "glance" || busy) return null;
  return { kind: prev.time.length === next.time.length ? "digits" : "count", old: prev };
}

/** Which glyphs of the resting drawing differ. By glyph, not by character: Almanac and Stairs draw no colon. */
export function changedGlyphs(face: DrawnClockFaceId, from: string, to: string): number[] {
  const was = faceLayout(face, "glance", from).glyphs;
  return faceLayout(face, "glance", to).glyphs.flatMap((g, i) => (was[i]?.ch === g.ch ? [] : [i]));
}

/** Where a new digit comes from, in viewBox units; the old one leaves the other way. Almanac and Sunbeam only fade. */
const DIGIT_FROM: Partial<Record<DrawnClockFaceId, [number, number]>> = { lean: [0, 24], stairs: [0, -24], arc: [-24, 0] };

export function digitTravel(face: DrawnClockFaceId, reduced: boolean): { enter: string; exit: string } | null {
  const from = !reduced && DIGIT_FROM[face];
  if (!from) return null;
  const [x, y] = from;
  return { enter: `translate(${x}px, ${y}px)`, exit: `translate(${-x}px, ${-y}px)` };
}

/** The old drawing, hung from a zero-size point on the baseline just after the new svg: between forms on the new svg's left
 *  and baseline, for a new digit count centred on it. */
export function faceCopyStyle(face: DrawnClockFaceId, kind: "forms" | "count", old: FaceDraw, next: FaceDraw): Style {
  const was = faceLayout(face, old.form, old.time);
  const now = faceLayout(face, next.form, next.time);
  const board = next.form === "board";
  const advance = board ? now.w : now.pmX;
  const shift = kind === "count" ? (now.w - was.w) / 2 : 0;
  return {
    position: "absolute",
    overflow: "visible",
    left: em(shift - advance),
    bottom: em(-10 - (board ? 0 : now.lift)),
    width: em(was.w),
    height: em(210),
  };
}
