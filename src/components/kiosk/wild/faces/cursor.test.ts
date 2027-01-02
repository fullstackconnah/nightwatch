// Cursor: a port of the accepted picture. These hold its pixels, its rows, its line, its bounds and its place on the screen.
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { afterEach, describe, it, mock } from "node:test";
import { fitStage } from "../engine.ts";
import { canvasRatio, type LiveState } from "../live.ts";
import { standInContext, standInDom, type Call } from "../stand-in.ts";
import { cursorFace, cursorSpec, DAY, draw, ground, NIGHT, scene } from "./cursor.ts";

const SIZES = [[1180, 820], [1024, 768], [1366, 1024]] as const;
const state = (over: Partial<LiveState> = {}): LiveState => ({
  h: "10", m: "08", min: 608, sec: 0, date: "Saturday 2 January", month: 1, temp: "24°", sky: "clear", calm: false, night: false, view: [0, 0, 1180, 820], ...over,
});
const LONGEST = { date: "Wednesday 30 September", temp: "\u221212°", sky: "thunderstorm, heavy hail" };
const at = (vw: number, vh: number) => [vw * 2, vh * 2] as const;
const rowsOf = (S: LiveState) => {
  const { G, rects } = scene(S, ...at(1180, 820));
  const c = rects.find((r) => r.part === "cursor")!;
  return c.h / G.P;
};

describe("the pixels", () => {
  it("every digit and cursor rectangle is on whole device pixels at all three sizes", () => {
    for (const [vw, vh] of SIZES) {
      assert.equal(canvasRatio(vw, vh, 2), 2);
      for (const time of ["1:11", "10:08", "12:59", "9:59"]) {
        const [h, m] = time.split(":");
        const P = state({ h: h === "1" ? "12" : h, m: "00" });
        for (const [t, from] of [[Infinity, null], [0, P]] as const)
          for (const r of scene(state({ h, m, sec: 33 }), ...at(vw, vh), t, from).rects)
            for (const v of [r.x, r.y, r.w, r.h]) assert.equal(v, Math.round(v), `${vw} ${time} ${r.part} ${v}`);
      }
    }
  });
});

describe("the rest", () => {
  it("is one row at :00, a row more every 5 s, and never more than twelve", () => {
    assert.deepEqual([0, 4.999, 5, 55, 59.9, 60].map((sec) => rowsOf(state({ sec }))), [1, 1, 2, 12, 12, 12]);
    assert.equal(rowsOf(state({ calm: true, sec: 3 })), 12);
  });
  it("sleeps to the next row, and calm only when updated", () => {
    const { next } = cursorSpec;
    assert.equal(next(state({ sec: 0 })), 5000);
    assert.equal(next(state({ sec: 12 })), 3000);
    assert.equal(next(state({ sec: 60 })), 5000);
    assert.ok(next(state({ sec: 4.9999999 })) >= 1);
    assert.equal(next(state({ calm: true })), Infinity);
  });
});

describe("the change", () => {
  const P = state({ sec: 60 });
  const S = state({ m: "09", min: 609 });
  const parts = (t: number, over: Partial<LiveState> = {}, from: LiveState = P) => new Set(scene({ ...S, ...over }, ...at(1180, 820), t, from).rects.map((r) => r.part));
  it("jumps onto the digits that change for 400 ms, by day only", () => {
    assert.ok(parts(0).has("jump") && parts(399).has("jump"));
    assert.ok(!parts(400).has("jump") && parts(400).has("cursor"));
    assert.ok(!parts(0, { calm: true }).has("jump"));
    assert.ok(!parts(0, { night: true }).has("jump"));
    assert.equal(cursorSpec.span(S, P), 400);
    assert.equal(cursorSpec.span({ ...S, calm: true }, P), 0);
    assert.equal(cursorSpec.span({ ...S, night: true }, { ...P, night: true }), 0);
  });
  it("takes night from the host, never from the minute, and fades when it flips", () => {
    const ink = (s: LiveState, t?: number, from?: LiveState) => scene(s, ...at(1180, 820), t, from).A.ink;
    assert.equal(ink(state({ min: 1320, sec: 30 })), DAY.ink);
    assert.equal(ink(state({ night: true })), NIGHT.ink);
    assert.equal(ink(state({ night: true }), 0, state()), DAY.ink);
    assert.equal(ink(state({ night: true }), 4000, state()), NIGHT.ink);
    assert.equal(ink(state(), 0, state({ night: true })), NIGHT.ink);
    assert.equal(cursorSpec.span(state({ night: true }), state()), 4000);
  });
});

describe("the words", () => {
  const line = (over: Partial<LiveState>, vw = 1180, vh = 820) => scene(state(over), ...at(vw, vh)).text.str;
  it("is the date and the weather, and the date alone without it", () => {
    assert.equal(line({}), "saturday 2 january  24° clear");
    assert.equal(line({ temp: null, sky: null }), "saturday 2 january");
    assert.equal(line({ sky: null }), "saturday 2 january  24°");
    assert.equal(line({ temp: null }), "saturday 2 january  clear");
  });
  it("shortens the date only when the line would not fit", () => {
    assert.equal(line(LONGEST), "wednesday 30 september  \u221212° thunderstorm, heavy hail");
    assert.equal(line({ ...LONGEST, h: "1" }, 1024, 768), "wed 30 sep  \u221212° thunderstorm, heavy hail");
  });
  it("stays on screen, 24 px clear of the ledge, with the block's right edge on it too", () => {
    for (const [vw, vh] of SIZES)
      for (const h of ["1", "12"]) {
        const [W, H] = at(vw, vh);
        const s = scene(state({ ...LONGEST, h }), W, H);
        // Geist Mono: 0.6 em a letter, 0.295 em under the baseline.
        assert.ok(s.text.x >= 0 && s.text.x + s.text.str.length * 0.6 * s.text.size <= W, `${vw} ${h} ${s.text.str}`);
        assert.ok((s.text.y + 0.295 * s.text.size) / 2 <= vh - 72 - 24, `${vw} ${s.text.y}`);
        for (const r of s.rects) assert.ok(r.x >= 0 && r.x + r.w <= W, `${vw} ${h} ${r.part}`);
        for (const r of scene(state({ h, m: "00" }), W, H, 0, state({ h: h === "1" ? "12" : "11", m: "59" })).rects) assert.ok(r.x >= 0 && r.x + r.w <= W);
      }
  });
  it("writes in the loader's font", () => {
    const calls: Call[] = [];
    const dom = standInDom();
    draw(standInContext(calls, { width: 2360, height: 1640 }), state(), Infinity, null, "Fam", ground(dom.doc as unknown as Document));
    assert.deepEqual(calls.filter((c) => c.name === "set font").map((c) => c.args[0]), ["500 68px Fam"]);
    assert.ok(calls.some((c) => c.name === "drawImage"));
  });
  it("ships its own small font, with the licence of both faces", () => {
    assert.ok(statSync(new URL("../fonts/cursor.woff2", import.meta.url)).size <= 8 * 1024);
    const ofl = readFileSync(new URL("../fonts/cursor.OFL.txt", import.meta.url), "utf8");
    assert.match(ofl, /Soft Type/);
    assert.match(ofl, /Geist/);
    assert.match(readFileSync(new URL("./cursor-font.ts", import.meta.url), "utf8"), /"\.\.\/fonts\/cursor\.woff2"/);
  });
});

describe("the place of the digits", () => {
  afterEach(() => void delete (globalThis as { window?: unknown }).window);
  for (const [vw, vh] of SIZES)
    for (const time of ["1:11", "10:08"])
      it(`${vw}x${vh} ${time}: digitBox, through the stage fit, is the ink on the canvas`, () => {
        (globalThis as { window?: unknown }).window = { innerWidth: vw, innerHeight: vh, devicePixelRatio: 2 };
        const [h, m] = time.split(":");
        const ink = scene(state({ h, m }), ...at(vw, vh)).rects.filter((r) => typeof r.part === "number");
        const left = Math.min(...ink.map((r) => r.x)) / 2, right = Math.max(...ink.map((r) => r.x + r.w)) / 2;
        const top = Math.min(...ink.map((r) => r.y)) / 2, bottom = Math.max(...ink.map((r) => r.y + r.h)) / 2;
        const { s, ox } = fitStage(vw, vh);
        const [x, y, w, ht] = cursorFace("Fam").digitBox({ h, m } as Parameters<ReturnType<typeof cursorFace>["digitBox"]>[0]);
        [ox + x * s - left, y * s - top, w * s - (right - left), ht * s - (bottom - top)].forEach((d) => assert.ok(Math.abs(d) < 0.5, String(d)));
      });
});

describe("the face in the slot", () => {
  it("mounts, jumps on the next minute, rests, and frees both canvases", () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    const dom = standInDom();
    let queue: ((t: number) => void)[] = [];
    let time = 0;
    const mounted = cursorFace("Fam").mount({
      root: dom.root as unknown as HTMLElement, doc: dom.doc as unknown as Document,
      raf: (cb) => queue.push(cb), caf: () => void (queue = []), now: () => time, onFail: () => assert.fail("threw"),
    });
    const day = (minute: number) => ({
      h: "10", m: String(minute % 60).padStart(2, "0"), per: "AM", date: new Date(2027, 0, 2, 10, minute % 60), minute,
      dark: false, sun01: 0.5, elevation: 60, sky: "clear" as const, windy: false, temp: null, word: null,
    });
    const env = { vw: 1180, vh: 820, dpr: 2, hidden: false, blocked: false, reduced: false };
    mounted.update(day(608), env);
    mounted.update(day(609), env);
    assert.equal(dom.root.dataset.sceneState, "changing");
    for (; time < 500; time += 16) queue.splice(0).forEach((cb) => cb(time));
    assert.equal(dom.root.dataset.sceneState, "still");
    assert.equal(dom.made.length, 2);
    mounted.destroy();
    assert.deepEqual(dom.made.map((c) => c.width + c.height), [0, 0]);
    mock.timers.reset();
  });
});
