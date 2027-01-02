// Tailwind: a port of the accepted picture. These hold its change, its letters, its baked strips and its rest.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fitStage } from "../engine.ts";
import { canvasRatio, type LiveState } from "../live.ts";
import { standInContext, standInDom, standInPath2D, type Call } from "../stand-in.ts";
import { bake, scene, span, tailwindWall } from "./tailwind.ts";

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
    assert.deepEqual([w.next(last), w.next({ ...last, sec: 10 }), w.next({ ...last, sec: 31 })], [30_000, 20_000, 100]);
    draw({ ...last, sec: 31 });
    assert.deepEqual(keys(w), ["1 h day", "12 h day", "59 m day"]);
    draw({ ...last, sec: 31 });
    assert.deepEqual(keys(w), ["00 m day", "1 h day", "12 h day", "59 m day"]);
    assert.equal(w.next({ ...last, sec: 0 }), Infinity);
  });
  it("takes the next minute from the state, past 11:59 PM too, in night colours at night", () => {
    const { w, draw } = wall();
    const late = state({ h: "11", m: "59", min: 1439, sec: 40, night: true });
    draw(late);
    draw(late);
    draw(late);
    assert.deepEqual(keys(w), ["00 m night", "11 h night", "12 h night", "59 m night"]);
    const mid = wall();
    mid.draw(state({ sec: 40 }));
    mid.draw(state({ sec: 40 }));
    assert.deepEqual(keys(mid.w), ["08 m day", "09 m day", "10 h day"]);
  });
  it("paints the whole picture on a baking call, so new weather is never late", () => {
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
      const P = state({ h: "9", m: "59", min: 599, sec: 31 }), S = state({ h: "10", m: "00", min: 600 });
      at(P);
      at(P);
      at(P);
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
