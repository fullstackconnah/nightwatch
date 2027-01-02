/** The driver for a clock that draws on one canvas: fit, seconds, the change, the rest timer, stop rules and failure.
 *  The face only draws. The minute comes only from `update`, so the picture, the DOM clock and the board agree. */
import { pickDate, type SceneDay } from "../../../lib/kiosk-scene-day.ts";
import { frameStats } from "../frame-stats.ts";
import { fitStage, REST_BYTES, type Box, type Scene, type SceneEnv, type SceneIo } from "./engine.ts";

export interface LiveState {
  h: string;
  m: string;
  min: number;
  /** 0..60 within `min`. */
  sec: number;
  date: string;
  /** 1..12, from the same date. */
  month: number;
  temp: string | null;
  sky: string | null;
  calm: boolean;
  night: boolean;
  view: [x0: number, y0: number, x1: number, y1: number];
}
export interface LiveSpec {
  /** `t` ms since the change began and `P` the state before it; at rest Infinity and null. */
  draw(g: CanvasRenderingContext2D, S: LiveState, t: number, P: LiveState | null): void;
  /** ms of drawing this change needs; 0 swaps in one frame. */
  span(S: LiveState, P: LiveState): number;
  /** ms until the next picture at rest; Infinity only when updated. */
  next(S: LiveState): number;
  /** Work for a later picture, done only after one that `next` asked for: never in a change or a return from the board. */
  prep?(S: LiveState): void;
  digitBox(day: SceneDay): Box;
  /** The screen is back from hidden, a new size, or (`back`) a sheet or the board: drop what may not be shown. Before the paint. */
  wake?(S: LiveState, back: boolean): void;
  /** Fetches what this state needs drawn; null when it is held. The same promise while one load is running. */
  load?(S: LiveState): Promise<void> | null;
  free?(): void;
}

/** Device pixels per CSS pixel of the canvas: at most 2, and less if it would pass the memory limit. */
export function canvasRatio(vw: number, vh: number, dpr: number) {
  const sharp = Math.min(2, dpr);
  return sharp * Math.min(1, Math.sqrt((REST_BYTES * 0.95) / (vw * vh * 4 * sharp * sharp)));
}

export function liveScene(io: SceneIo, spec: LiveSpec): Scene {
  let el: HTMLCanvasElement | null = null;
  let g: CanvasRenderingContext2D;
  let env: SceneEnv | null = null;
  let S: LiveState | null = null;
  let zone: Box | null = null;
  let size = "";
  let missed = false;
  let dead = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let change: { raf: number; frames: number[]; fade: boolean } | null = null;
  /** The frame queued by `end` to time the redraw. */
  let after: number | null = null;
  let stats: { frames: number; fps: number; longestMs: number } | null = null;
  /** Seconds into the minute when `update` last said, and `io.now()` then. */
  let base = 0;
  let at = 0;
  /** The load whose repaint is already asked for. */
  let loading: Promise<void> | null = null;

  const report = () => {
    io.root.dataset.sceneBytes = String(el ? el.width * el.height * 4 : 0);
    io.root.dataset.sceneState = change ? "changing" : "still";
  };
  const paint = (t = Infinity, P: LiveState | null = null) => {
    S!.sec = Math.min(60, Math.max(0, base + (io.now() - at) / 1000));
    spec.draw(g, S!, t, P);
  };
  const sleep = () => {
    clearTimeout(timer);
    timer = undefined;
  };
  const stop = () => {
    sleep();
    if (change) io.caf(change.raf);
    change = null;
  };
  /** One timer at most; an update that changes nothing must not move it. */
  const arm = () => {
    if (env!.blocked) return sleep();
    if (change || timer !== undefined) return;
    const ms = spec.next(S!);
    if (!Number.isFinite(ms)) return;
    timer = setTimeout(() => {
      timer = undefined;
      guard(() => {
        paint();
        spec.prep?.(S!);
        arm();
      });
    }, ms);
  };

  function end() {
    const c = change!;
    io.caf(c.raf);
    change = null;
    // Night flipped while this change ran: its fade follows on.
    if (S!.night !== !!env!.night && !env!.blocked && !env!.reduced) {
      const from = S!;
      S = { ...from, night: !from.night };
      const ms = spec.span(S, from);
      if (ms > 0) return start(from, ms);
    }
    paint();
    // The frame after the sharp redraw, so its cost is in the gap.
    after = io.raf((t) => {
      after = null;
      c.frames.push(t);
      const s = frameStats(c.frames);
      if (s) stats = { frames: c.frames.length, ...s };
    });
    report();
    arm();
  }

  function start(from: LiveState, ms: number) {
    const t0 = io.now();
    const c = { raf: 0, frames: [t0], fade: from.night !== S!.night };
    change = c;
    paint(0, from);
    const step = (t: number) =>
      guard(() => {
        c.frames.push(t);
        const p = Math.max(0, t - t0);
        if (p >= ms) return end();
        paint(p, from);
        c.raf = io.raf(step);
      });
    c.raf = io.raf(step);
  }

  function fit() {
    const { vw, vh, dpr } = env!;
    if (!el) {
      el = io.doc.createElement("canvas");
      const made = el.getContext("2d");
      if (!made) throw new Error("no 2d context");
      g = made;
      io.root.insertBefore(el, null);
    }
    const ratio = canvasRatio(vw, vh, dpr);
    el.width = Math.floor(vw * ratio);
    el.height = Math.floor(vh * ratio);
    Object.assign(el.style, { position: "absolute", left: "0", top: "0", width: `${vw}px`, height: `${vh}px` });
    const { s, view } = fitStage(vw, vh);
    g.setTransform(s * ratio, 0, 0, s * ratio, -view.x0 * s * ratio, 0);
  }

  function destroy() {
    if (dead) return;
    dead = true;
    stop();
    if (after !== null) io.caf(after);
    after = null;
    if (el) {
      el.width = 0;
      el.height = 0;
      el.remove();
      el = null;
    }
    S = null;
    report();
    spec.free?.();
  }

  /** A face that throws is given up for good; the throw never reaches the page. */
  function guard(run: () => void) {
    if (dead) return;
    try {
      run();
    } catch {
      destroy();
      io.onFail();
    }
  }

  function update(day: SceneDay, nextEnv: SceneEnv) {
    const wasBlocked = env?.blocked;
    env = nextEnv;
    zone = spec.digitBox(day);
    at = io.now();
    base = day.date.getSeconds() + day.date.getMilliseconds() / 1000;
    if (env.hidden) {
      missed = true;
      stop();
      return report();
    }
    const { view } = fitStage(env.vw, env.vh);
    const P = S;
    const next: LiveState = {
      h: day.h, m: day.m, min: day.minute, sec: 0, date: pickDate(day.date, () => true), month: day.date.getMonth() + 1, temp: day.temp, sky: day.word,
      calm: env.reduced, night: !!env.night, view: [view.x0, view.y0, view.x1, view.y1],
    };
    const nextSize = `${env.vw}x${env.vh}@${env.dpr}`;
    const live = !!P && !missed && nextSize === size && !env.blocked && !env.reduced;
    // A minute change in progress keeps its light; end() starts the fade.
    if (live && change && !change.fade) next.night = P.night;
    S = next;
    const back = !!wasBlocked && !env.blocked;
    if (P && (missed || nextSize !== size || back)) spec.wake?.(Object.assign(next, { sec: base }), back);
    const newMinute = !!P && (P.min !== next.min || P.date !== next.date);
    const flipped = !!P && P.night !== next.night;
    const follows = !!P && next.min === (P.min + 1) % 1440;
    // A minute that lands during the fade is drawn by its next frame.
    const fading = live && !!change?.fade && !flipped;
    let ms = 0;
    if (live && !fading && (flipped ? !wasBlocked && (follows || !newMinute) : follows)) ms = spec.span(next, P);
    if (nextSize !== size) {
      stop();
      fit();
      paint();
    } else if (ms > 0) {
      stop();
      start(P!, ms);
    } else if (!fading && (missed || newMinute || flipped)) {
      stop();
      paint();
    } else if (change) {
      // New weather waits for the next frame; a sheet or reduced motion ends the change.
      if (env.blocked || env.reduced) end();
    } else {
      const moved = !!P && (P.temp !== next.temp || P.sky !== next.sky || P.calm !== next.calm);
      // Still faces have no next picture to carry it, and an unblocked one steps to the current second.
      if ((wasBlocked && !env.blocked) || (moved && (env.blocked || !Number.isFinite(spec.next(next))))) paint();
    }
    size = nextSize;
    missed = false;
    arm();
    report();
    fetchPicture();
  }

  /** The picture never holds up the time: one more paint when it lands, or the next frame carries it. */
  function fetchPicture() {
    const p = spec.load?.(S!);
    if (!p || p === loading) return;
    loading = p;
    p.then(
      () => guard(() => void (env!.hidden || change || paint())),
      () => {},
    );
  }

  return {
    update: (day, nextEnv) => guard(() => update(day, nextEnv)),
    finish: () => guard(() => void (change && end())),
    stats: () => stats,
    box: () => zone,
    destroy,
  };
}
