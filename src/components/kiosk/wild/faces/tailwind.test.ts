// Tailwind: a port of the accepted picture. These hold its change, its letters, its baked strips and its rest.
import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";
import { pickDate } from "../../../../lib/kiosk-scene-day.ts";
import { fitStage } from "../engine.ts";
import { canvasRatio, type LiveState } from "../live.ts";
import { standInContext, standInDom, standInPath2D, type Call } from "../stand-in.ts";
import { DIGITS, LETTERS } from "./tailwind-glyphs.ts";
import { bake, scene, span, tailwindFace, tailwindWall } from "./tailwind.ts";

standInPath2D();

const state = (over: Partial<LiveState> = {}): LiveState => ({
  h: "10", m: "08", min: 608, sec: 0, date: "Saturday 2 January", month: 1, temp: "24°", sky: "clear", calm: false, night: false, view: [0, 0, 1180, 820], ...over,
});
const P = state(), S = state({ m: "09", min: 609 });
const wall = (calls: Call[] = []) => {
  const dom = standInDom(), w = tailwindWall(dom.doc as unknown as Document), c = standInContext(calls, { width: 2360, height: 1640 });
  const draw = (s: LiveState, t = Infinity, p: LiveState | null = null) => {
    calls.length = 0;
    w.draw(c, s, t, p);
    return calls;
  };
  return { dom, w, draw, calls };
};
const count = (c: Call[], name: string) => c.filter((x) => x.name === name).length;

describe("by day", () => {
  it("is still at rest: the streak ends at the strip's left end whatever the time", () => {
    const { draw } = wall();
    const ends = (s: LiveState) => JSON.stringify(draw(s).map((c) => [c.name, c.args.filter((a) => typeof a !== "object")]));
    assert.equal(ends(state({ sec: 5 })), ends(state({ sec: 25 })));
  });
  it("leans, leaves and brakes over 1,180 ms, minutes 20 ms behind; calm swaps in one frame", () => {
    assert.equal(span(S, P), 1180);
    assert.equal(span({ ...S, calm: true }, { ...P, calm: true }), 0);
    const at = (t: number) => scene(S, t, P).rows.filter((r) => r.r === "m");
    assert.deepEqual(at(0).map((r) => r.s), ["08", "09"]);
    assert.ok(at(200)[0].shift > 0 && at(200)[0].lean > 0, "the old row leans and goes");
    assert.ok(at(600)[1].shift < 0, "the new one comes from behind");
    assert.deepEqual(scene(S, 1180, P).rows.map((r) => [r.s, r.shift, r.lean]), [["10", 0, 0], ["09", 0, 0]]);
    const hour = scene(state({ h: "11", m: "00", min: 660 }), 250, state({ h: "10", m: "59", min: 659 })).rows;
    const old = (r: string) => hour.find((x) => x.r === r)!;
    assert.ok(old("h").shift > old("m").shift, "the hour is ahead");
  });
  it("keeps the time on screen through an hour change", () => {
    const from = state({ h: "12", m: "59", min: 779 }), to = state({ h: "1", m: "00", min: 780 });
    for (const r of ["h", "m"]) {
      let gone = 0, worst = 0;
      for (let t = 0; t <= 1180; t++) {
        const seen = scene(to, t, from).rows.some((R) => R.r === r && R.ink && R.join + R.shift < 1180 && 1116 + R.shift > 0);
        gone = seen ? 0 : gone + 1;
        worst = Math.max(worst, gone);
      }
      assert.ok(worst <= 150, `${r} gone ${worst} ms`);
    }
  });
  it("paints only the minutes' band while the hour stays, and never carries that over", () => {
    const { draw } = wall();
    const clipped = (s: LiveState, t?: number, p?: LiveState) => count(draw(s, t, p ?? null), "clip") === 1;
    assert.equal(clipped(S, 0, P), false);
    assert.equal(clipped(S, 100, P), true);
    assert.equal(clipped(S), false); // the end of it, a resize, a board visit, a hidden spell
    assert.equal(clipped(S, 200, P), false);
    assert.equal(clipped(S, 300, P), true);
    assert.equal(clipped({ ...S, temp: "25°" }, 400, P), false);
    assert.equal(clipped({ ...S, view: [-60, 0, 1240, 820] }, 500, P), false);
  });
  it("bakes a strip once, and frees every sheet", () => {
    const { dom, w, draw } = wall();
    draw(state());
    const made = dom.made.length;
    draw(state({ sec: 9 }));
    assert.equal(dom.made.filter((el) => el.width > 0).length, 2, "the hour's strip and the minute's");
    assert.ok(dom.made.length <= made + 1);
    w.free();
    assert.equal(dom.made.reduce((a, el) => a + el.width * el.height, 0), 0);
  });
});

describe("the line", () => {
  it("draws date and temperature, leaves no gap without one, and takes any letter", () => {
    const { draw } = wall();
    const xs = (s: LiveState) => draw(s).filter((c) => c.name === "translate").map((c) => c.args[0] as number);
    const full = xs(state()), bare = xs(state({ temp: null }));
    assert.equal(full.length, "Saturday 2 January   24°".length);
    assert.equal(bare.length, "Saturday 2 January".length);
    assert.ok(Math.max(...bare) > 1000, "set against the same right edge");
    assert.equal(xs(state({ date: "Ω #", temp: null })).length, 3);
  });
});

describe("the strip", () => {
  it("burns left of the ink, tapers to nothing at its far end and leaves bare rows clear", () => {
    const wide = 600, ink = new Uint8Array(wide * 318);
    for (let y = 100; y < 130; y++) ink.fill(255, y * wide + 400, y * wide + 500);
    const out = bake(ink, wide, "h", { far: "#c0142e", near: "#6c0846" });
    const alpha = (x: number, y: number) => out[(y * wide + x) * 4 + 3];
    assert.ok(alpha(395, 115) > 0);
    assert.equal(alpha(0, 115), 0);
    assert.equal(alpha(590, 115), 0);
    assert.equal(alpha(300, 10), 0);
  });
});

describe("baking ahead", () => {
  const keys = (w: { held(): string[] }) => w.held().map((k) => k.split(",").slice(0, 3).join(" ")).sort();
  const last = state({ h: "12", m: "59", min: 779 });

  it("waits for the quiet half, bakes one row a call, then only waits to be updated", () => {
    const { w, draw } = wall();
    draw(last);
    assert.deepEqual([w.next(last), w.next({ ...last, sec: 10 }), w.next({ ...last, sec: 31 })], [30_000, 20_000, 1000]);
    draw({ ...last, sec: 31 });
    w.prep({ ...last, sec: 29 });
    assert.deepEqual(keys(w), ["12 h day", "59 m day"], "painting, or the first half, bakes nothing ahead");
    w.prep({ ...last, sec: 31 });
    assert.deepEqual(keys(w), ["1 h day", "12 h day", "59 m day"]);
    w.prep({ ...last, sec: 32 });
    assert.deepEqual(keys(w), ["00 m day", "1 h day", "12 h day", "59 m day"]);
    assert.equal(w.next({ ...last, sec: 0 }), Infinity);
  });
  it("takes the next minute from the state, past 11:59 PM too, in night colours at night", () => {
    const { w, draw } = wall();
    const late = state({ h: "11", m: "59", min: 1439, sec: 40, night: true });
    draw(late);
    w.prep(late);
    w.prep(late);
    assert.deepEqual(keys(w), ["00 m night", "11 h night", "12 h night", "59 m night"]);
    const mid = wall();
    mid.draw(state({ sec: 40 }));
    mid.w.prep(state({ sec: 40 }));
    mid.w.prep(state({ sec: 41 }));
    assert.deepEqual(keys(mid.w), ["08 m day", "09 m day", "10 h day"]);
  });
  it("waits a second after any paint, so closing the board never bakes", () => {
    const { w } = wall();
    assert.equal(w.next(state({ sec: 29.9 })), 1000);
    assert.equal(w.next(state({ sec: 45 })), 1000);
  });
  it("paints the whole picture before a baking call, so new weather is never late", () => {
    const { draw } = wall();
    draw(state({ sec: 10 }));
    const c = draw(state({ sec: 31, temp: "25°" }));
    assert.equal(count(c, "translate"), "Saturday 2 January   25°".length);
    assert.equal(count(c, "fillRect"), 1);
  });

  for (const [vw, vh, limit] of [[1180, 820, 30e6], [1024, 768, 30e6], [1366, 1024, 30.5e6]] as const)
    it(`bakes nothing inside a change, and holds at most four strips at ${vw} x ${vh}`, () => {
      const { view } = fitStage(vw, vh), r = canvasRatio(vw, vh, 2), screen = Math.floor(vw * r) * Math.floor(vh * r) * 4;
      const { dom, w, draw } = wall();
      let peak = screen;
      // Counted at every change of a sheet's size, so a sheet that lives only inside a call counts too.
      const create = dom.doc.createElement, total = () => dom.made.reduce((a, el) => a + el.width * el.height * 4, 0);
      dom.doc.createElement = () => {
        const el = create(), size = { width: 0, height: 0 };
        for (const side of ["width", "height"] as const)
          Object.defineProperty(el, side, { get: () => size[side], set: (v: number) => { size[side] = v; peak = Math.max(peak, screen + total()); } });
        return el;
      };
      const at = (s: LiveState, t?: number, p?: LiveState) => {
        draw({ ...s, view: [view.x0, view.y0, view.x1, view.y1] }, t, p && { ...p, view: [view.x0, view.y0, view.x1, view.y1] });
        assert.ok(w.held().length <= 4, w.held().join(" / "));
        return dom.made.length;
      };
      const P = state({ h: "9", m: "59", min: 599, sec: 31, view: [view.x0, view.y0, view.x1, view.y1] }), S = state({ h: "10", m: "00", min: 600 });
      at(P);
      w.prep(P);
      w.prep(P);
      // Both of the next rows were baked ahead, so the change makes no sheet.
      const before = dom.made.length;
      at(S, 0, P);
      assert.equal(w.held().length, 4);
      at(S, 600, P);
      assert.equal(dom.made.length, before);
      at(S);
      assert.equal(w.held().length, 2);
      const night = { ...S, night: true };
      at(night, 0, S);
      const flipping = at(night, 100, S);
      assert.equal(at(night, 200, S), flipping);
      // A minute that lands during the flip.
      at({ ...night, m: "01", min: 601 }, 2000, S);
      at({ ...night, m: "01", min: 601 });
      assert.equal(w.held().length, 2);
      console.log(`tailwind bytes ${vw}x${vh}`, peak);
      assert.ok(peak <= limit, String(peak));
      w.free();
      assert.equal(dom.made.reduce((a, el) => a + el.width * el.height, 0), 0);
    });
});

describe("the face in the slot", () => {
  it("bakes nothing in the picture that returns from the board, and one row a second later", (ctx) => {
    mock.timers.enable({ apis: ["setTimeout"] });
    const G = globalThis as { Path2D?: unknown }, was = G.Path2D;
    G.Path2D = class {};
    ctx.after(() => {
      mock.timers.reset();
      G.Path2D = was;
    });
    const dom = standInDom();
    let time = 0;
    const mounted = tailwindFace.mount({
      root: dom.root as unknown as HTMLElement, doc: dom.doc as unknown as Document,
      raf: () => 1, caf: () => {}, now: () => time, onFail: () => assert.fail("the face gave up"),
    });
    const day = (sec: number) => ({
      h: "10", m: "08", per: "AM", date: new Date(2027, 0, 2, 10, 8, sec), minute: 608,
      dark: false, sun01: 0.5, elevation: 60, sky: "clear" as const, windy: false, temp: "24°", word: null,
    });
    const env = { vw: 1180, vh: 820, dpr: 2, hidden: false, blocked: false, reduced: false, night: false };
    mounted.update(day(5), env);
    mounted.update(day(6), { ...env, blocked: true });
    time = 35_000;
    const before = dom.made.length;
    mounted.update(day(40), env);
    mock.timers.tick(900);
    assert.equal(dom.made.length, before, "baked during the return");
    mock.timers.tick(200);
    assert.ok(dom.made.length > before, "never baked ahead");
    mounted.destroy();
  });
  it("repaints whole after a minute, a resize, a hidden spell and a flip, survives a missed prep, and holds nothing after destroy", (ctx) => {
    mock.timers.enable({ apis: ["setTimeout"] });
    const G = globalThis as { Path2D?: unknown }, was = G.Path2D;
    // Keeps the outline, so a painted picture says which digits it holds.
    G.Path2D = class {
      d: string;
      constructor(d: string) {
        this.d = d;
      }
    };
    ctx.after(() => {
      mock.timers.reset();
      G.Path2D = was;
    });
    for (const midChange of [false, true]) {
      const dom = standInDom();
      let queue: ((t: number) => void)[] = [], time = 0;
      const mounted = tailwindFace.mount({
        root: dom.root as unknown as HTMLElement, doc: dom.doc as unknown as Document,
        raf: (cb) => queue.push(cb), caf: () => void (queue = []), now: () => time, onFail: () => assert.fail("the face gave up"),
      });
      const day = (m: number) => ({
        h: "10", m: String(m % 60).padStart(2, "0"), per: "AM", date: new Date(2027, 0, 2, 10, m % 60), minute: 600 + m,
        dark: false, sun01: 0.5, elevation: 60, sky: "clear" as const, windy: false, temp: "24°", word: null,
      });
      const env = { vw: 1180, vh: 820, dpr: 2, hidden: false, blocked: false, reduced: false, night: false };
      const calls = () => dom.children[0].calls;
      const run = (ms: number) => {
        for (const end = time + ms; time < end && queue.length; ) {
          time += 16;
          queue.splice(0).forEach((cb) => cb(time));
        }
      };
      /** The last picture on the canvas is a whole one, with these digits on it. */
      const whole = (minute: string, what: string) => {
        const all = calls(), from = all.findLastIndex((c) => c.name === "fillRect");
        const pic = all.slice(all.slice(0, from).findLastIndex((c) => c.name === "save"));
        assert.ok(from >= 0 && !pic.some((c) => c.name === "clip"), what + ": clipped");
        const drawn = pic.filter((c) => c.name === "fill").map((c) => (c.args[0] as { d: string }).d);
        assert.deepEqual(drawn.slice(0, 4), [..."10" + minute].map((ch) => DIGITS[ch].d), what + ": digits");
        assert.ok(drawn.includes(LETTERS["S"].d), what + ": no date");
      };
      mounted.update(day(8), env);
      whole("08", "first");
      mounted.update(day(9), env);
      run(300);
      assert.ok(calls().some((c) => c.name === "clip"), "the change paints only the band");
      if (!midChange) run(1500);
      if (!midChange) whole("09", "minute");
      mounted.update(day(9), { ...env, vw: 1024, vh: 768 });
      whole("09", "resize");
      mounted.update(day(10), { ...env, vw: 1024, vh: 768 });
      run(midChange ? 300 : 1500);
      mounted.update(day(10), { ...env, vw: 1024, vh: 768, hidden: true });
      const parked = calls().length;
      mounted.update(day(11), { ...env, vw: 1024, vh: 768, hidden: true });
      assert.equal(calls().length, parked);
      mounted.update(day(11), { ...env, vw: 1024, vh: 768 });
      whole("11", "wake");
      mounted.update(day(11), { ...env, vw: 1024, vh: 768, night: true });
      run(midChange ? 2000 : 5000);
      if (!midChange) {
        whole("11", "flip");
        // The bake timer never fires: the next minute is baked when it is needed.
        mounted.update(day(12), { ...env, vw: 1024, vh: 768, night: true });
        whole("12", "missed prep at night");
        mounted.update(day(12), { ...env, vw: 1024, vh: 768 });
        run(5000);
        mounted.update(day(13), { ...env, vw: 1024, vh: 768 });
        run(1500);
        whole("13", "missed prep by day");
        assert.equal(dom.root.dataset.sceneState, "still");
      }
      mounted.destroy();
      assert.equal(dom.made.reduce((a, el) => a + el.width * el.height, 0), 0);
      assert.equal(dom.children.length, 0);
    }
  });
});

describe("the letters", () => {
  it("has one for every weekday, month, day and temperature from -20 to 50", () => {
    const all = new Set<string>();
    for (let d = 0; d < 366; d++) for (const ch of pickDate(new Date(2028, 0, 1 + d), () => true)) all.add(ch);
    for (let t = -20; t <= 50; t++) for (const ch of `${String(t).replace("-", "\u2212")}°`) all.add(ch);
    for (const ch of all) assert.ok(LETTERS[ch], `no letter ${ch}`);
  });
});

describe("the ledge", () => {
  const UP = Math.tan((5 * Math.PI) / 180);
  /** Every y of an outline (absolute M, L, Q, Z only: every second number). */
  const points = (d: string) => (d.match(/-?\d*\.?\d+/g) ?? []).map(Number).reduce<number[][]>((a, n, i) => (i % 2 ? a[a.length - 1].push(n) : a.push([n]), a), []);
  const WEEK = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

  /** Lowest ink of the text line and of any minute, in stage units, from where the picture puts them. */
  const lowest = (night: boolean) => {
    const { draw } = wall();
    let text = 0, minute = 0;
    const read = (s: LiveState) => {
      const calls = draw(s);
      // At night the wall is drawn smaller about y = 410.
      const k = night ? (calls.find((c) => c.name === "scale")!.args[0] as number) : 1;
      assert.equal(k, night ? 0.8 : 1);
      return { calls, y: (y: number) => 410 + (y - 410) * k };
    };
    for (const week of WEEK)
      for (const month of MONTHS)
        for (const n of [2, 10, 23, 28, 30]) {
          const date = `${week} ${n} ${month}`, temp = "\u221212°", line = date + "   " + temp;
          const { calls, y } = read(state({ date, temp, night }));
          const at = calls.filter((c) => c.name === "translate" && c.args[1] === 818).map((c) => c.args[0] as number);
          assert.equal(at.length, line.length);
          [...line].forEach((ch, i) => {
            for (const [px, py] of points(LETTERS[ch].d)) text = Math.max(text, y(818 + py - UP * (at[i] + px)));
          });
        }
    for (let m = 0; m < 60; m++) {
      const mm = String(m).padStart(2, "0"), { calls, y } = read(state({ m: mm, night }));
      // Each digit is set by a transform ending at its place on the baseline; the minutes' is 750.
      const at = calls.filter((c) => c.name === "transform" && c.args[5] === 750).map((c) => c.args[4] as number);
      assert.equal(at.length, 2);
      at.forEach((x, i) => {
        for (const [px, py] of points(DIGITS[mm[i]].d)) minute = Math.max(minute, y(750 + py - UP * (x + px)));
      });
    }
    return [text, minute];
  };

  it("keeps the text line and the minutes 24 px clear of the buttons, by day and at night", () => {
    const low = [lowest(false), lowest(true)];
    for (const [vw, vh] of [[1180, 820], [1024, 768], [1366, 1024]]) {
      // The ledge is 56 px high, 16 px off the bottom, and may be full from side to side.
      const top = vh - 72, { s } = fitStage(vw, vh);
      low.forEach((ys, night) => {
        const [text, minute] = ys.map((y) => top - y * s);
        console.log(`# tailwind ledge ${vw}x${vh} ${night ? "night" : "day"}: text ${text.toFixed(1)} px, minute ${minute.toFixed(1)} px`);
        assert.ok(text >= 24 && minute >= 24, String([text, minute]));
      });
    }
  });
});
