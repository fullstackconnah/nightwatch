/** A picture clock's canvases: fit, layers, the living parts, the minute change, the veil, stop rules and failure.
 *  No React, and the DOM comes in as `root` and `doc`, so node tests drive it. */
import type { SceneDay } from "../../../lib/kiosk-scene-day.ts";
import { frameStats } from "../frame-stats.ts";

export const STAGE_W = 1180;
export const STAGE_H = 820;
/** The stage is fitted above this strip, where the buttons stand. */
const LEDGE_PX = 76;
export const REST_BYTES = 40e6;
const VEIL_MS = 1200;
const VEIL_REDUCED_MS = 120;
const REST_MS = 250;

export type Box = [x: number, y: number, w: number, h: number];
export interface View { x0: number; y0: number; x1: number; y1: number }
export interface Layer {
  id: string;
  /** In stage units; omitted covers the whole visible rectangle. */
  box?: Box;
  px: 1 | 1.5 | 2;
  /** Nothing in it changes with the minute. */
  fixed?: boolean;
  /** Exists only while a minute change runs. */
  change?: boolean;
  live?: { frames: Keyframe[]; ms: number; origin?: string };
}
export interface Scratch { el: HTMLCanvasElement; g: CanvasRenderingContext2D }
export interface ChangeTools {
  g(id: string): CanvasRenderingContext2D;
  /** A 1x canvas that lasts for this change, drawn in stage units. */
  scratch(box: Box): Scratch;
}
/** The face's own numerals as one flat line, in stage units: stroked paths on a 100 x 300 grid and the colon's two squares,
 *  or, with `filled`, outlines. */
export interface FlatLayout {
  box: Box;
  /** Ink height of a numeral. */
  cap: number;
  stroke: number;
  /** The glyphs are outlines to fill, not lines to stroke. */
  filled?: true;
  glyphs: { d: string; x: number; y: number; sx: number; sy: number }[];
  dots: Box[];
}
/** What the rest of the kiosk reads from any face. */
export interface FaceBase {
  flat(h: string, m: string): FlatLayout;
  /** The digits: where Sunroom's rain stays quieter. */
  digitBox(day: SceneDay): Box;
  /** Small text drawn on the canvas, kept free of rain rings. */
  wordsBox?: Box;
  /** The scene's digits do not sit where the flat ones land: a return fades through, never both at once. */
  apart?: true;
}
export interface WildFace extends FaceBase {
  ms: number;
  layers(day: SceneDay): Layer[];
  draw(id: string, g: CanvasRenderingContext2D, day: SceneDay, view: View): void;
  change(from: SceneDay, to: SceneDay, view: View, tools: ChangeTools): { frame(p: number): void };
}
export interface SceneEnv { vw: number; vh: number; dpr: number; hidden: boolean; blocked: boolean; reduced: boolean; night?: boolean }
/** What a scene gets from the host, besides its face. */
export interface SceneIo {
  root: HTMLElement;
  doc: Document;
  raf: (cb: (t: number) => void) => number;
  caf: (id: number) => void;
  now: () => number;
  onFail: () => void;
}
export type Scene = ReturnType<typeof createScene>;
/** A face that drives itself (live.ts), where WildFace is drawn in layers by createScene. */
export interface LiveFace extends FaceBase {
  /** The host's Admin word over this face's night picture. */
  adminInk: string;
  mount(io: SceneIo): Scene;
}
export function startScene(face: WildFace | LiveFace, io: SceneIo): Scene {
  if (!("mount" in face)) return createScene({ ...io, face });
  try {
    return face.mount(io);
  } catch {
    // The same end as a throw later on: Upright, and a handle with nothing behind it.
    io.onFail();
    return { update: () => {}, finish: () => {}, stats: () => null, box: () => null, destroy: () => {} };
  }
}

export function fitStage(vw: number, vh: number) {
  const s = Math.min(vw / STAGE_W, (vh - LEDGE_PX) / STAGE_H);
  const ox = (vw - STAGE_W * s) / 2;
  const view: View = { x0: -ox / s, y0: 0, x1: (vw - ox) / s, y1: vh / s };
  return { s, ox, view };
}

interface Held { el: HTMLCanvasElement; g: CanvasRenderingContext2D; layer: Layer; anim?: Animation | null; ease?: Animation | null }

export function createScene(io: SceneIo & { face: WildFace }) {
  const { root, doc, face } = io;
  const held = new Map<string, Held>();
  let scratches: HTMLCanvasElement[] = [];
  let env: SceneEnv | null = null;
  let day: SceneDay | null = null;
  let look = "";
  let weather = "";
  let zone: Box | null = null;
  let size = "";
  let k = 1;
  let missed = false;
  let dead = false;
  let change: { raf: number; frames: number[]; end: () => void } | null = null;
  let veil: { el: HTMLCanvasElement; at: number; ms: number } | null = null;
  let stats: { frames: number; fps: number; longestMs: number } | null = null;

  const fit = () => fitStage(env!.vw, env!.vh);
  const boxOf = (layer: Layer): Box => {
    const { view } = fit();
    return layer.box ?? [view.x0, 0, view.x1 - view.x0, view.y1];
  };
  const pixels = (box: Box, ratio: number) => [Math.ceil(box[2] * fit().s * ratio - 1e-6), Math.ceil(box[3] * fit().s * ratio - 1e-6)];

  function canvas(box: Box, ratio: number) {
    const el = doc.createElement("canvas");
    const g = el.getContext("2d");
    if (!g) throw new Error("no 2d context");
    const [w, h] = pixels(box, ratio);
    el.width = w;
    el.height = h;
    const s = fit().s * ratio;
    g.setTransform(s, 0, 0, s, -box[0] * s, -box[1] * s);
    return { el, g };
  }

  /** Moving pictures are 1x, and no more pixels than the 1180 x 820 stage's on a bigger screen, so a change stays in its limit. */
  const changeRatio = (px: number) => Math.min(px, 1, env!.dpr) * Math.min(1, Math.sqrt((STAGE_W * STAGE_H) / (env!.vw * env!.vh))) * k;

  /** A canvas placed on the page, above the layers listed before it. */
  function add(layer: Layer) {
    const box = boxOf(layer);
    const { el, g } = canvas(box, layer.change ? changeRatio(layer.px) : Math.min(layer.px, env!.dpr) * k);
    const { s, ox } = fit();
    el.setAttribute("data-layer", layer.id);
    Object.assign(el.style, { position: "absolute", left: `${ox + box[0] * s}px`, top: `${box[1] * s}px`, width: `${box[2] * s}px`, height: `${box[3] * s}px` });
    if (layer.live?.origin) el.style.transformOrigin = layer.live.origin;
    const order = face.layers(day!).map((l) => l.id);
    const next = order.slice(order.indexOf(layer.id) + 1).map((id) => held.get(id)).find(Boolean);
    root.insertBefore(el, next?.el ?? null);
    const h: Held = { el, g, layer };
    held.set(layer.id, h);
    return h;
  }

  const free = (el: HTMLCanvasElement) => {
    el.width = 0;
    el.height = 0;
  };
  const drop = (id: string) => {
    const h = held.get(id);
    if (!h) return;
    h.anim?.cancel();
    h.ease?.cancel();
    free(h.el);
    h.el.remove();
    held.delete(id);
  };
  const dropVeil = () => {
    if (!veil) return;
    free(veil.el);
    veil.el.remove();
    veil = null;
  };
  const report = () => {
    const els = [...Array.from(held.values(), (h) => h.el), ...scratches, ...(veil ? [veil.el] : [])];
    root.dataset.sceneBytes = String(els.reduce((sum, el) => sum + el.width * el.height * 4, 0));
    root.dataset.sceneState = change ? "changing" : veil ? "veil" : "still";
  };

  function paint(h: Held, d: SceneDay) {
    const [x, y, w, hh] = boxOf(h.layer);
    h.g.clearRect(x, y, w, hh);
    h.g.save();
    face.draw(h.layer.id, h.g, d, fit().view);
    h.g.restore();
  }
  const paintAll = (d: SceneDay, fixed: boolean) =>
    held.forEach((h) => {
      if (!h.layer.change && (fixed || !h.layer.fixed)) paint(h, d);
    });

  function build(d: SceneDay) {
    Array.from(held.keys()).forEach(drop);
    const rest = face.layers(d).filter((l) => !l.change);
    const bytes = rest.reduce((sum, l) => {
      const [w, h] = pixels(boxOf(l), Math.min(l.px, env!.dpr));
      return sum + w * h * 4;
    }, 0);
    k = Math.min(1, Math.sqrt((REST_BYTES * 0.95) / bytes));
    rest.forEach(add);
    paintAll(d, true);
  }

  /** The living parts run only at rest, on screen, with motion allowed. A minute change eases them to rest first. */
  function live() {
    const still = !env || env.hidden || env.blocked || env.reduced;
    held.forEach((h) => {
      const move = h.layer.live;
      if (!move) return;
      if (!still && !change) {
        h.ease?.cancel();
        h.ease = null;
        h.anim ??= h.el.animate(move.frames, { duration: move.ms, iterations: Infinity });
        return;
      }
      if (still) {
        h.ease?.cancel();
        h.ease = null;
      } else if (h.anim) {
        // Where it is now, written to the element, then eased home.
        h.anim.commitStyles?.();
        const at = h.el.style.transform;
        h.el.style.transform = "";
        if (at) h.ease = h.el.animate([{ transform: at }, { transform: "none" }], { duration: REST_MS, easing: "ease-out" });
      }
      h.anim?.cancel();
      h.anim = null;
    });
  }

  /** The only way a whole scene changes: a 1x copy of what is on screen, faded away over the new drawing. */
  function startVeil() {
    const { el, g } = canvas([0, 0, 1, 1], 1);
    el.width = env!.vw;
    el.height = env!.vh;
    g.setTransform(1, 0, 0, 1, 0, 0);
    const put = (c: HTMLCanvasElement, style: CSSStyleDeclaration) =>
      g.drawImage(c, parseFloat(style.left), parseFloat(style.top), parseFloat(style.width), parseFloat(style.height));
    held.forEach((h) => put(h.el, h.el.style));
    if (veil) {
      g.globalAlpha = Math.max(0, 1 - (io.now() - veil.at) / veil.ms);
      g.drawImage(veil.el, 0, 0, env!.vw, env!.vh);
    }
    dropVeil();
    const ms = env!.reduced ? VEIL_REDUCED_MS : VEIL_MS;
    el.setAttribute("data-layer", "veil");
    Object.assign(el.style, { position: "absolute", left: "0", top: "0", width: "100%", height: "100%" });
    root.insertBefore(el, null);
    veil = { el, at: io.now(), ms };
    const anim = el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: ms, fill: "forwards" });
    anim.onfinish = () => {
      if (veil?.el !== el) return;
      dropVeil();
      report();
    };
  }

  const endChange = () => {
    if (!change) return;
    io.caf(change.raf);
    const { end } = change;
    change = null;
    end();
  };

  /** `all`: the look moved with the minute, so the fixed layers are redrawn too. */
  function startChange(from: SceneDay, to: SceneDay, all: boolean) {
    dropVeil();
    const began = io.now();
    face.layers(to).filter((l) => l.change).forEach(add);
    const running = face.change(from, to, fit().view, {
      g: (id) => held.get(id)!.g,
      scratch: (box) => {
        const made = canvas(box, changeRatio(1));
        scratches.push(made.el);
        return made;
      },
    });
    running.frame(0);
    const c = {
      raf: 0,
      frames: [began],
      end: () => {
        face.layers(to).filter((l) => l.change).forEach((l) => drop(l.id));
        scratches.forEach(free);
        scratches = [];
        paintAll(to, all);
        // The frame after the sharp redraw, so its cost is in the gap.
        io.raf((t) => {
          c.frames.push(t);
          const s = frameStats(c.frames);
          if (s) stats = { frames: c.frames.length, ...s };
        });
        live();
        report();
      },
    };
    change = c;
    const t0 = io.now();
    const step = (t: number) =>
      guard(() => {
        c.frames.push(t);
        const p = Math.min(1, Math.max(0, (t - t0) / face.ms));
        running.frame(p);
        if (p >= 1) endChange();
        else c.raf = io.raf(step);
      });
    c.raf = io.raf(step);
  }

  function destroy() {
    if (change) io.caf(change.raf);
    change = null;
    Array.from(held.keys()).forEach(drop);
    dropVeil();
    scratches.forEach(free);
    scratches = [];
    day = null;
  }

  /** A face that throws is given up for good; the throw never reaches the page. */
  function guard(run: () => void) {
    if (dead) return;
    try {
      run();
    } catch {
      dead = true;
      destroy();
      io.onFail();
    }
  }

  function update(next: SceneDay, nextEnv: SceneEnv) {
    env = nextEnv;
    zone = face.digitBox(next);
    if (env.hidden) {
      missed = true;
      endChange();
      live();
      return;
    }
    const nextSize = `${env.vw}x${env.vh}@${env.dpr}`;
    const nextLook = [next.sky, next.windy, next.dark, Math.round(next.sun01 * 60), next.elevation < 24, next.temp, next.word].join("|");
    const nextWeather = [next.sky, next.windy, next.dark].join("|");
    const prev = day;
    const newMinute = !!prev && (prev.minute !== next.minute || prev.date.toDateString() !== next.date.toDateString());
    const quiet = env.blocked || env.reduced;
    if (!prev || nextSize !== size) {
      endChange();
      dropVeil();
      day = next;
      build(next);
    } else if (newMinute && !missed && !quiet && next.minute === (prev.minute + 1) % 1440) {
      endChange();
      day = next;
      startChange(prev, next, nextLook !== look);
    } else if (nextLook !== look && change && !newMinute && !quiet && nextWeather === weather) {
      // A sun step just behind the tick: it waits, and fades in once the change has ended.
      return;
    } else if (nextLook !== look) {
      endChange();
      startVeil();
      day = next;
      paintAll(next, true);
    } else if (newMinute) {
      endChange();
      day = next;
      paintAll(next, false);
    } else if (quiet) endChange();
    size = nextSize;
    look = nextLook;
    weather = nextWeather;
    missed = false;
    live();
    report();
  }

  return {
    update: (next: SceneDay, nextEnv: SceneEnv) => guard(() => update(next, nextEnv)),
    finish: () => guard(endChange),
    stats: () => stats,
    /** The digits as last updated; read here so a throwing face falls back like any other. */
    box: () => zone,
    destroy,
  };
}
