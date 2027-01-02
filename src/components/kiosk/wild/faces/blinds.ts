/** BLINDS: light through a slatted blind on a coloured wall. The stripes jump where they climb the raised numerals, and
 *  a cat sits on the sill. Ported from the lab's blinds.js; one new canvas set per minute change, none per frame. */
import type { SceneDay } from "../../../../lib/kiosk-scene-day.ts";
import { pickDate } from "../../../../lib/kiosk-scene-day.ts";
import { STAGE_H, STAGE_W, type Box, type Layer, type View, type WildFace } from "../engine.ts";
import { pen, rng, row, SLAB } from "../kit.ts";

const SX = 1.38, SY = 1.72, STROKE = 68, CY = 336, PITCH = 43, SILL = 722;
/** The sill words: baseline 786 at 44 px, from the date's left edge to am/pm's right. */
const WORDS: Box = [46, 750, 1088, 46];
// 20 u past each side: at sunrise and sunset the sides of a two-digit hour reach 48 u out.
const DIGITS: Box = [-20, 0, STAGE_W + 40, 700];
/** Past the stage's 1180: the cat's back reaches 1200. */
const FRONT: Box = [0, 560, STAGE_W + 24, STAGE_H - 560];
const TAIL: Box = [1065, 655, 90, 85];
/** Right of the last digit: the head (48 u wide each side) starts past 1137, the widest digit's ink. */
const CAT = { x: 1159, y: 726, k: 0.448 };
/** The tail's root, mirrored like the cat, as a share of its layer. */
const TAIL_ORIGIN = [(CAT.x - 48 * CAT.k - TAIL[0]) / TAIL[2], (CAT.y - 14 * CAT.k - TAIL[1]) / TAIL[3]].map((v) => `${Math.round(v * 100)}%`).join(" ");
const TAU = Math.PI * 2;
const FRINGE = 6;
const MINUS = "\u2212";
const MINUS_W = 18;

interface Palette { dark: string; lit: string; deep: string; top: string; hot: string }
const PAL = {
  day: { dark: "#b01454", lit: "#ff9a00", deep: "#7d0f45", top: "#e8265f", hot: "#ffe45c" },
  low: { dark: "#a3124c", lit: "#ff7a1a", deep: "#5c0a3a", top: "#c41c50", hot: "#ffc23d" },
  night: { dark: "#090c18", lit: "#4a3315", deep: "#020308", top: "#0e1222", hot: "#d99238" },
  cloud: { dark: "#6d5a78", lit: "#ae9aa4", deep: "#45374f", top: "#7c6886", hot: "#f0dcd2" },
  fog: { dark: "#8b7891", lit: "#ac9da8", deep: "#4c3f56", top: "#9a87a0", hot: "#f6ebe4" },
  storm: { dark: "#3d3250", lit: "#6a5a76", deep: "#1c1529", top: "#4a3e60", hot: "#d8c6cf" },
  snow: { dark: "#3f5d8c", lit: "#a9c4e6", deep: "#203556", top: "#5b78a6", hot: "#f4f9ff" },
} satisfies Record<string, Palette>;

const palette = (d: SceneDay): Palette =>
  d.dark ? PAL.night
  : d.sky === "storm" ? PAL.storm
  : d.sky === "snow" ? PAL.snow
  : d.sky === "fog" ? PAL.fog
  : d.sky === "cloudy" || d.sky === "rain" ? PAL.cloud
  : d.elevation < 24 ? PAL.low
  : PAL.day;

/** By day the slats always lean the same way, easing with the sun, and shadows fall down right; wind tips 3 degrees more. */
function light(d: SceneDay) {
  const tilt = (d.dark ? 0.2 : 0.24 - 0.12 * d.sun01) + (d.windy ? (3 * Math.PI) / 180 : 0);
  return { tilt, shadow: [d.dark ? 28 : 40 - 16 * d.sun01, 30] };
}

const digitRow = (d: SceneDay) => row(d.h, d.m, 262, 84, STAGE_W / 2 - 4, CY);

/** The numerals and the colon in the current stroke and fill. */
function numerals(g: CanvasRenderingContext2D, d: SceneDay) {
  const r = digitRow(d);
  for (const c of r.cells) pen(g, SLAB[Number(c.ch)], c.x, c.y, SX, SY, 300, STROKE);
  for (const y of [CY - 104, CY + 104]) g.fillRect(r.colon - 37, y - 37, 74, 74);
}

/** Half the diagonal of what is on screen, about the stage's centre: the stripes reach every corner. */
const reach = (view: View) => Math.hypot(Math.max(STAGE_W / 2 - view.x0, view.x1 - STAGE_W / 2), Math.max(view.y1 - STAGE_H / 2, STAGE_H / 2));

/** Slat stripes across the current ink, turned with the blind. `shut` widens or closes them. */
function stripes(g: CanvasRenderingContext2D, view: View, tilt: number, off: number, duty: number, colour: string, shut: number, soft = false) {
  const r = reach(view);
  g.save();
  g.translate(STAGE_W / 2, STAGE_H / 2);
  g.rotate(tilt);
  g.fillStyle = colour;
  // The lab's phase (from -900), carried on by whole slats.
  for (let y = -900 - PITCH * Math.ceil(Math.max(0, r - 900) / PITCH); y < r; y += PITCH) {
    const h = PITCH * duty * shut;
    g.fillRect(-r, y + off, r * 2, h);
    if (!soft) continue;
    // Fog: two tones, a half-strength fringe each side of the slat.
    g.globalAlpha = 0.5;
    g.fillRect(-r, y + off - FRINGE, r * 2, FRINGE);
    g.fillRect(-r, y + off + h, r * 2, FRINGE);
    g.globalAlpha = 1;
  }
  g.restore();
}

function wall(g: CanvasRenderingContext2D, d: SceneDay, view: View, shut: number, sway = 0) {
  const c = palette(d);
  const { tilt } = light(d);
  const w = view.x1 - view.x0;
  g.fillStyle = c.dark;
  g.fillRect(view.x0, view.y0, w, view.y1 - view.y0);
  stripes(g, view, tilt, 0, 0.34, c.lit, shut, d.sky === "fog");
  const r = reach(view);
  g.save();
  g.translate(STAGE_W / 2, STAGE_H / 2);
  g.rotate(tilt);
  g.fillStyle = c.dark;
  for (const x of [-470, 470]) g.fillRect(x - 3 + sway, -r, 6, r * 2);
  g.restore();
  if (d.sky === "partly") {
    g.save();
    // Four faint rings each, so the edge is soft.
    g.globalAlpha = 0.06;
    g.fillStyle = c.deep;
    // Between the hour and the minutes: over a leading 1 it read as a smudge.
    for (const [x, y, rx] of [[590, 130, 110], [640, 100, 90], [690, 150, 100]]) {
      for (const grow of [24, 12, 0, -12]) {
        g.beginPath();
        g.ellipse(x, y, rx + grow, rx * 0.45 + grow, 0, 0, TAU);
        g.fill();
      }
    }
    g.restore();
  }
  if (d.sky === "rain") {
    // Drops' shadows running down the wall.
    const next = rng(11);
    g.save();
    g.fillStyle = c.deep;
    for (let i = 0; i < 70; i++) {
      const x = view.x0 + next() * w, y = next() * SILL, len = 14 + next() * 36, size = 3 + next() * 4;
      // A streak that tapers to nothing, then a head: a faint rim round a firmer middle.
      g.globalAlpha = 0.35;
      g.beginPath();
      g.moveTo(x, y - len);
      g.lineTo(x + size * 0.6, y);
      g.lineTo(x - size * 0.6, y);
      g.fill();
      for (const grow of [1.4, 0.8]) {
        g.beginPath();
        g.ellipse(x, y, size * 0.7 * grow, size * 1.3 * grow, 0, 0, TAU);
        g.fill();
      }
    }
    g.restore();
  }
  g.fillStyle = c.deep;
  g.fillRect(view.x0, SILL, w, view.y1 - SILL);
}

/** The striped faces on a clear canvas: the canvas's own alpha is their mask. */
function faces(g: CanvasRenderingContext2D, d: SceneDay, view: View, shut: number) {
  const c = palette(d);
  g.strokeStyle = g.fillStyle = c.top;
  numerals(g, d);
  g.globalCompositeOperation = "source-atop";
  stripes(g, view, light(d).tilt, PITCH * 0.5, 0.68, c.hot, shut, d.sky === "fog");
  g.globalCompositeOperation = "source-over";
}

/** The raised sides, 25 steps deep. */
function sides(g: CanvasRenderingContext2D, d: SceneDay) {
  const [dx, dy] = light(d).shadow;
  g.strokeStyle = g.fillStyle = palette(d).deep;
  for (let i = 24; i >= 0; i--) {
    g.save();
    g.translate((dx * i) / 24, (dy * i) / 24);
    numerals(g, d);
    g.restore();
  }
}

/** The cat's seat: mirrored, so it looks in at the clock. */
function seat(g: CanvasRenderingContext2D) {
  g.translate(CAT.x, CAT.y);
  g.scale(-CAT.k, CAT.k);
}

function cat(g: CanvasRenderingContext2D, d: SceneDay) {
  const c = palette(d);
  g.save();
  seat(g);
  g.fillStyle = c.deep;
  g.beginPath();
  g.moveTo(-66, 0);
  g.bezierCurveTo(-84, -62, -58, -112, -34, -134);
  g.bezierCurveTo(-46, -150, -48, -172, -42, -186);
  g.lineTo(-40, -222);
  g.lineTo(-14, -200);
  g.quadraticCurveTo(2, -204, 16, -199);
  g.lineTo(42, -220);
  g.lineTo(43, -184);
  g.bezierCurveTo(48, -166, 42, -148, 32, -136);
  g.bezierCurveTo(58, -108, 74, -56, 62, 0);
  g.closePath();
  g.fill();
  if (!d.dark || d.sky === "storm") {
    // A 1 px lighter rim, or the cat is dark on dark.
    g.strokeStyle = c.lit;
    g.lineWidth = 1 / CAT.k;
    g.stroke();
  }
  if (d.sky === "storm") {
    // Fur up along the back and the chest.
    for (const [x, y, side] of [[-70, -36, -1], [-68, -68, -1], [-54, -100, -1], [56, -92, 1], [65, -60, 1], [64, -30, 1]]) {
      g.beginPath();
      g.moveTo(x, y - 14);
      g.lineTo(x + side * 30, y - 6);
      g.lineTo(x, y + 14);
      g.fill();
    }
  }
  if (d.dark) {
    g.strokeStyle = "#80561f";
    g.lineWidth = 3;
    g.stroke();
    const open = d.minute % 5 ? 8 : 1.4;
    for (const x of [-15, 17]) {
      g.fillStyle = "#f2b04a";
      g.beginPath();
      g.ellipse(x, -172, 9, open, 0, 0, TAU);
      g.fill();
      if (d.minute % 5) {
        g.fillStyle = c.deep;
        g.beginPath();
        g.ellipse(x, -172, 2.2, 8, 0, 0, TAU);
        g.fill();
      }
    }
  }
  g.restore();
}

/** Somewhere else every minute. */
function tail(g: CanvasRenderingContext2D, d: SceneDay) {
  const u = [-60, -20, 24, 60, 30, -10, -44][d.minute % 7];
  g.save();
  seat(g);
  g.strokeStyle = palette(d).deep;
  g.lineWidth = 19;
  g.lineCap = "round";
  g.beginPath();
  g.moveTo(48, -14);
  g.bezierCurveTo(118, -4, 150 + u * 0.3, -40, 138 + u * 0.5, -84 - Math.abs(u) * 0.4);
  g.stroke();
  g.restore();
}

/** Date, temperature and condition on the sill. The small font has no minus, so that is a bar. */
function words(g: CanvasRenderingContext2D, d: SceneDay, font: string) {
  const below = d.temp?.startsWith(MINUS) ?? false;
  const sky = [below ? d.temp!.slice(1) : d.temp, d.word].filter(Boolean).join(" ");
  // Two spaces keep am/pm apart from the condition, as the lab had it.
  const text = [sky, d.per].filter(Boolean).join("  ");
  g.save();
  g.font = `600 44px ${font}`;
  if ("letterSpacing" in g) g.letterSpacing = "0.5px";
  g.textBaseline = "alphabetic";
  g.fillStyle = d.dark ? "#d99238" : "#fff3c4";
  const width = g.measureText(text).width + (below ? MINUS_W + 2 : 0);
  g.textAlign = "right";
  g.fillText(text, 1134, 786);
  if (below) g.fillRect(1134 - width, 771, MINUS_W, 5);
  g.textAlign = "left";
  const room = 1134 - width - 40 - 46;
  g.fillText(pickDate(d.date, (s) => g.measureText(s).width <= room), 46, 786);
  g.restore();
}

const LAYERS: Layer[] = [
  { id: "wall", px: 2, fixed: true },
  { id: "digits", px: 2, box: DIGITS },
  { id: "move", px: 1, change: true },
  { id: "front", px: 2, box: FRONT },
  { id: "tail", px: 2, box: TAIL, live: { frames: [0, 5.5, 0, -5.5, 0].map((a) => ({ transform: `rotate(${a}deg)`, easing: "ease-in-out" })), ms: 5200, origin: TAIL_ORIGIN } },
];

export function blindsFace(font: string): WildFace {
  return {
    ms: 1300,
    layers: () => LAYERS,
    wordsBox: WORDS,
    digitBox: (d) => {
      const r = digitRow(d);
      return [r.x0, CY - 317, r.w, 634];
    },
    draw(id, g, d, view) {
      if (id === "wall") wall(g, d, view, 1);
      else if (id === "digits") {
        faces(g, d, view, 1);
        // Behind what is there, so the stripes never reach the sides.
        g.globalCompositeOperation = "destination-over";
        sides(g, d);
        g.globalCompositeOperation = "source-over";
      } else if (id === "front") {
        cat(g, d);
        words(g, d, font);
      } else if (id === "tail") tail(g, d);
    },
    // The blind shuts, the numerals swap behind it, and it opens.
    change(from, to, view, tools) {
      const move = tools.g("move");
      // shortcut: both minutes' sides and masks are drawn in one go at :00; slice them if the iPad drops a frame there.
      const prepared = (d: SceneDay) => {
        const shade = tools.scratch(DIGITS);
        sides(shade.g, d);
        const mask = tools.scratch(DIGITS);
        mask.g.strokeStyle = mask.g.fillStyle = palette(d).top;
        numerals(mask.g, d);
        return { shade: shade.el, mask: mask.el };
      };
      const old = prepared(from);
      const next = prepared(to);
      const work = tools.scratch(DIGITS);
      let swapped = false;
      return {
        frame(p) {
          const d = p < 0.5 ? from : to;
          const set = p < 0.5 ? old : next;
          const shut = p < 1 ? Math.min(1, Math.abs(p - 0.5) * 2.3) : 1;
          wall(move, d, view, shut, d.windy ? Math.sin(p * TAU) * 9 : 0);
          work.g.clearRect(...DIGITS);
          work.g.drawImage(set.mask, ...DIGITS);
          work.g.globalCompositeOperation = "source-atop";
          stripes(work.g, view, light(d).tilt, PITCH * 0.5, 0.68, palette(d).hot, shut, d.sky === "fog");
          work.g.globalCompositeOperation = "source-over";
          move.drawImage(set.shade, ...DIGITS);
          move.drawImage(work.el, ...DIGITS);
          if (p >= 0.5 && !swapped) {
            swapped = true;
            const front = tools.g("front");
            front.clearRect(...FRONT);
            cat(front, to);
            words(front, to, font);
          }
        },
      };
    },
  };
}
