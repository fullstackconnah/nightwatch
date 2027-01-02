// Last Light: a port of the accepted picture. These hold its places, its change, its windows, its photo and its night.
import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import { pickDate } from "../../../../lib/kiosk-scene-day.ts";
import { wmo } from "../../../../lib/weather.ts";
import { fitStage } from "../engine.ts";
import { liveScene, type LiveState } from "../live.ts";
import { standInContext, standInDom, standInPath2D, type Call } from "../stand-in.ts";
import { DIGITS, LETTERS } from "./lastlight-glyphs.ts";
import { adminInk, lamps, lastlightWall, loadLastlight, nightAmount, OPEN, plan, span } from "./lastlight.ts";

standInPath2D();

const state = (over: Partial<LiveState> = {}): LiveState => ({
  h: "10", m: "08", min: 608, sec: 0, date: "Saturday 2 January", month: 1, temp: "24°", sky: "clear", calm: false, night: false, view: [0, 0, 1180, 820], ...over,
});
const later = (over: Partial<LiveState> = {}) => state({ m: "09", min: 609, ...over });
const flush = () => new Promise((done) => setImmediate(done));

/** Images that decode when told to. */
function opener() {
  const made: { src: string; ok(): void; no(): void }[] = [];
  const open = () => {
    let ok!: () => void, no!: () => void;
    const p = new Promise<void>((a, b) => ((ok = a), (no = () => b(new Error("decode")))));
    const img = { src: "", decode: () => p, ok, no };
    made.push(img);
    return img as unknown as HTMLImageElement;
  };
  return { open, made };
}

/** A wall with its photo landed (or not), and a wall-sized context that records. */
async function rig(photo = true) {
  const dom = standInDom(), o = opener();
  const wall = lastlightWall(dom.doc as unknown as Document, o.open);
  if (photo) {
    const p = wall.load(state())!;
    o.made[0].ok();
    await p;
  }
  const calls: Call[] = [], g = standInContext(calls, { width: 1180, height: 820 });
  const draw = (S: LiveState, t = Infinity, P: LiveState | null = null) => {
    calls.length = 0;
    wall.draw(g, S, t, P);
    return [...calls];
  };
  return { wall, draw, dom, ...o };
}

type Blit = { alpha: number; el: { width: number; height: number }; x: number };
/** Every drawImage with the alpha it was drawn at. */
const blits = (calls: Call[]) => {
  let alpha = 1;
  const out: Blit[] = [];
  for (const c of calls) {
    if (c.name === "set globalAlpha") alpha = c.args[0] as number;
    if (c.name === "drawImage") out.push({ alpha, el: c.args[0] as Blit["el"], x: c.args[1] as number });
  }
  return out;
};
const inks = (calls: Call[]) => blits(calls).filter((b) => b.el.height === 440);
const halo = (calls: Call[]) => blits(calls).find((b) => b.el.width === 227);
/** The dark windows' strengths, in lamp order. */
const patches = (calls: Call[]) => blits(calls).filter((b) => b.el.width < 100 && b.el.height < 100).map((b) => b.alpha);
const city = (calls: Call[]) => blits(calls).find((b) => b.el.width === 2720);
const ghost = (calls: Call[]) => calls.filter((c) => c.name === "set fillStyle" && String(c.args[0]).startsWith("rgba(36,7,1"))
  .map((c) => Number(String(c.args[0]).split(",")[3].slice(0, -1)));
const line = (calls: Call[]) => calls.filter((c) => c.name === "translate" && c.args[1] === 716).map((c) => c.args[0] as number);
const rects = (calls: Call[]) => calls.filter((c) => c.name === "rect").map((c) => c.args as number[]);

// ---- the outlines, filled by hand ----
type Pt = [number, number];
/** Absolute M, L, Q, C and Z, curves cut into 8. */
function rings(d: string): Pt[][] {
  const out: Pt[][] = [];
  let ring: Pt[] = [];
  for (const [, cmd, rest] of d.matchAll(/([MLQCZ])([^MLQCZ]*)/g)) {
    const n = (rest.match(/-?(\d+\.?\d*|\.\d+)/g) ?? []).map(Number);
    const p = Array.from({ length: n.length / 2 }, (_, i) => [n[2 * i], n[2 * i + 1]] as Pt);
    if (cmd === "M") out.push((ring = [p[0], ...p.slice(1)]));
    else if (cmd === "L") ring.push(...p);
    else if (cmd === "Q" || cmd === "C") {
      const q = [ring.at(-1)!, ...p];
      for (let s = 1; s <= 8; s++) {
        let a = q;
        while (a.length > 1) a = a.slice(1).map((b, i) => [a[i][0] + ((b[0] - a[i][0]) * s) / 8, a[i][1] + ((b[1] - a[i][1]) * s) / 8] as Pt);
        ring.push(a[0]);
      }
    }
  }
  return out;
}
const inside = (r: Pt[][], x: number, y: number) => {
  let w = 0;
  for (const ring of r)
    for (let i = 0; i < ring.length; i++) {
      const [ax, ay] = ring[i], [bx, by] = ring[(i + 1) % ring.length];
      if (ay <= y !== by <= y && x < ax + ((y - ay) / (by - ay)) * (bx - ax)) w += by > ay ? 1 : -1;
    }
  return w !== 0;
};

/** Of what separates two digits in a slot, the least share that stays above the roofs. `k`, `dx`, `dy`: how the digits are set. */
export function leastSeen(k: number, dx: number, dy: number) {
  const open = rings(OPEN);
  const slots = [[10, "0123456789", 1], [608, "012345", 3], [608, "0123456789", 4]] as const;
  let worst = 1;
  for (const [, set, at] of slots) {
    const shapes = [...set].map((ch) => {
      const e = at === 1 ? plan(ch, "08")[0] : at === 3 ? plan("1", ch + "8")[2] : plan("1", "0" + ch)[3];
      return { r: rings(DIGITS[ch].d), x: e.x, y: e.y };
    });
    const x0 = Math.min(...shapes.map((s) => s.x)) - 2, x1 = Math.max(...shapes.map((s, i) => s.x + DIGITS[set[i]].w)) + 2;
    const grids = shapes.map(() => [] as boolean[]), seen: boolean[] = [];
    for (let y = 502 - 430; y < 506; y += 3)
      for (let x = x0; x < x1; x += 3) {
        shapes.forEach((s, i) => grids[i].push(inside(s.r, x - s.x, y - s.y)));
        seen.push(inside(open, x * k + dx, y * k + dy));
      }
    for (let a = 0; a < set.length; a++)
      for (let b = a + 1; b < set.length; b++) {
        let all = 0, vis = 0;
        for (let i = 0; i < seen.length; i++) if (grids[a][i] !== grids[b][i]) { all++; if (seen[i]) vis++; }
        worst = Math.min(worst, vis / all);
      }
  }
  return worst;
}

describe("by day", () => {
  it("stands every digit on fixed centres", () => {
    assert.deepEqual(plan("10", "08").map((e) => e.ch).join(""), "10:08");
    const centre = (e: { ch: string; x: number }) => e.x + DIGITS[e.ch].w / 2;
    assert.equal(centre(plan("1", "00")[0]), centre(plan("12", "59")[1]));
  });
  it("never lets the roofs hide which digit it is", () => {
    const least = leastSeen(1, 0, 0);
    assert.ok(least >= 0.75, String(least));
  });
  it("sets the line at 716, and leaves no gap for what is missing", async () => {
    const r = await rig();
    const width = (over: Partial<LiveState>) => 1133 - Math.min(...line(r.draw(state(over))));
    assert.equal(line(r.draw(state())).length, "Saturday 2 January   24° clear".length);
    assert.equal(line(r.draw(state({ temp: null, sky: null }))).length, "Saturday 2 January".length);
    assert.equal(line(r.draw(state({ temp: null }))).length, "Saturday 2 January   clear".length);
    assert.ok(width({ temp: null, sky: null }) < width({}));
    assert.doesNotThrow(() => r.draw(state({ date: "\u65e5 \u{1f600}" })));
  });
  it("keeps the line at least 24 px clear of the ledge", () => {
    const low = Math.max(...Object.values(LETTERS).flatMap((g) => rings(g.d).flat().map((p) => p[1])));
    for (const [vw, vh] of [[1180, 820], [1024, 768], [1366, 1024]]) {
      // The ledge stands 72 px up (LIVE-SHAPE section 5), and a 20 px home bar may lift it.
      const gap = vh - 72 - 20 - (716 + low) * fitStage(vw, vh).s;
      assert.ok(gap >= 24, `${vw}x${vh}: ${gap}`);
    }
    const gaps = [[1180, 820], [1024, 768], [1366, 1024]].map(([vw, vh]) => {
      const clear = vh - 72 - (716 + low) * fitStage(vw, vh).s;
      return [Math.floor(clear), Math.floor(clear - 20)];
    });
    assert.deepEqual(gaps, [[91, 71], [85, 65], [115, 95]]);
  });
  it("has a letter for every date, temperature and weather word", () => {
    // Every WMO code, and the fallback an unknown one takes: a new word with a new letter fails here.
    const words = Array.from({ length: 101 }, (_, code) => wmo(code).label.toLowerCase());
    assert.ok(words.includes("thunderstorm, heavy hail") && words.includes("cloudy"));
    const all = new Set(words.join(""));
    for (let d = 0; d < 366; d++) for (const ch of pickDate(new Date(2028, 0, 1 + d), () => true)) all.add(ch);
    for (let t = -20; t <= 50; t++) for (const ch of `${String(t).replace("-", "\u2212")}°`) all.add(ch);
    for (const ch of all) assert.ok(LETTERS[ch], `no letter ${ch}`);
  });
});

describe("the minute change", () => {
  const P = state(), S = later();
  it("has new ink at 80% in the first frame and full at 110 ms, only where a digit is new", async () => {
    const r = await rig();
    assert.deepEqual(inks(r.draw(S, 0, P)).map((b) => b.alpha), [1, 1, 1, 1, 0.8]);
    assert.deepEqual(inks(r.draw(S, 110, P)).map((b) => b.alpha), [1, 1, 1, 1, 1]);
    assert.equal(span(S, P), 1250);
    assert.equal(span(later({ calm: true }), state({ calm: true })), 0);
  });
  it("has the old red glow gone by 600 ms and the haze settled at 1,250", async () => {
    const r = await rig();
    assert.ok(ghost(r.draw(S, 0, P))[0] === 1);
    assert.deepEqual(ghost(r.draw(S, 600, P)), []);
    const held = halo(r.draw(S, 1249, P))!.el, rest = halo(r.draw(S))!.el;
    assert.notEqual(held, rest, "still mixing");
    assert.equal(halo(r.draw(S, 1250, P))!.el, rest);
  });
  it("keeps the faint old digits under 1.5 to 1, so they never read as a second time", async () => {
    const r = await rig();
    const calls = r.draw(state({ h: "1", m: "00", min: 780 }), 0, state({ h: "12", m: "59", min: 779 }));
    const [red, green, blue] = [36, 7, 1], a = ghost(calls)[0];
    const lum = (c: number[]) => c.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)).reduce((n, v, i) => n + v * [0.2126, 0.7152, 0.0722][i], 0);
    for (const bg of [[0, 0, 0], [5, 15, 27], [16, 39, 62]]) {
      const lit = (lum([bg[0] + red * a, bg[1] + green * a, bg[2] + blue * a]) + 0.05) / (lum(bg) + 0.05);
      assert.ok(lit < 1.5, String(lit));
    }
  });
  it("paints at most 30 pictures a second after 110 ms, and repaints only its part of the wall", async () => {
    const r = await rig();
    let painted = 0, boxed = 0, box: number[] = [];
    for (let i = 0; i < 75; i++) {
      const calls = r.draw(S, i * (1000 / 60), P);
      if (!calls.length) continue;
      painted++;
      boxed += rects(calls).length;
      box = rects(calls)[0] ?? box;
    }
    assert.ok(painted <= 7 + Math.ceil((1250 - 110) / 30), String(painted));
    assert.ok(painted > 30, String(painted));
    assert.equal(boxed, painted - 1, "every frame but the first is boxed");
    assert.ok(box[0] > 400, "only the minutes' side");
    assert.ok(line(r.draw(S, 1270, P)).length > 0, "the line is drawn again under the box");
    assert.deepEqual(rects(r.draw(S)), [], "the last frame is whole");
    assert.ok(rects(r.draw(later(), 400, P)).length === 0, "a new state paints whole");
  });
});

describe("the windows", () => {
  const at = (sec: number, over: Partial<LiveState> = {}) => state({ m: "08", min: 608, sec, ...over });
  it("switch one at a time, about every 40 seconds, 4 s each and never across a minute", () => {
    const live: number[] = [];
    for (let s = 0; s < 120; s++) if (lamps(state({ min: 608 + Math.floor(s / 60), sec: s % 60 })).now >= 0) live.push(s);
    assert.deepEqual(live, [12, 13, 14, 15, 50, 51, 52, 53, 90, 91, 92, 93]);
    assert.equal(lamps(at(13, { calm: true })).now, -1);
  });
  it("draw at most 15 pictures a second and only their own box, then settle and rest", async () => {
    const r = await rig(), S = at(11);
    r.draw(S);
    assert.deepEqual(r.draw(S), [], "nothing moved, nothing drawn");
    assert.ok(r.wall.next(S) <= 1000);
    S.sec = 13;
    assert.ok(r.wall.next(S) >= 1000 / 15);
    const mid = r.draw(S), box = rects(mid)[0];
    assert.ok(box[2] < 20 && box[3] < 20, String(box));
    S.sec = 16.1;
    assert.deepEqual(rects(r.draw(S))[0], box, "its last picture");
    assert.deepEqual(r.draw(S), []);
  });
  it("paint whole after anything else changed the state", async () => {
    const r = await rig();
    r.draw(at(13));
    assert.deepEqual(rects(r.draw(at(13.1))), []);
  });
});

describe("the photo", () => {
  afterEach(() => {
    mock.timers.reset();
    mock.restoreAll();
  });
  it("without it shows sky, ground and the whole time, uncut", async () => {
    const r = await rig(false), calls = r.draw(state());
    assert.equal(city(calls), undefined);
    assert.equal(inks(calls).length, 5);
    assert.ok(!calls.some((c) => c.name === "clip"), "no roofs to cut them");
    assert.ok(line(calls).length > 0);
    assert.ok(r.wall.next(state()) > 1000, "no windows to switch");
    // One sky down to the ground: a second flat slab would meet it in a hard line behind the digits.
    for (const night of [false, true]) {
      const all = r.draw(state({ night })), slabs = all.filter((c) => c.name === "fillRect").slice(0, 2);
      assert.deepEqual(slabs[0].args, [0, 0, 1180, 820]);
      assert.ok(!all.some((c) => c.name === "set fillStyle" && c.args[0] === "#02060b"));
    }
  });
  it("is held as one canvas, and a late one comes in at rest, never during a change", async () => {
    const r = await rig(false), P = state(), S = later();
    const p = r.wall.load(P)!;
    assert.equal(r.wall.load(P), p, "one load while it runs");
    assert.equal(r.made[0].src, "/kiosk-lastlight.webp");
    assert.equal(city(r.draw(S, 0, P)), undefined);
    r.made[0].ok();
    await p;
    assert.equal(r.made[0].src, "");
    assert.equal(city(r.draw(S, 500, P)), undefined);
    assert.ok(city(r.draw(S)));
    assert.equal(r.wall.load(S), null);
  });
  it("tries a failed or hung load again at the next minute, and free stops it", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    const r = await rig(false);
    const first = r.wall.load(state())!;
    r.made[0].no();
    await assert.rejects(first);
    assert.equal(r.wall.load(state()), null);
    const hung = r.wall.load(later())!;
    let gone = false;
    hung.catch(() => (gone = true));
    mock.timers.tick(60_000);
    await flush();
    assert.equal(gone, true);
    const last = r.wall.load(state({ min: 610 }))!;
    r.wall.free();
    r.made[2].ok();
    await last;
    assert.equal(r.made[2].src, "");
    assert.equal(city(r.draw(state())), undefined);
  });
  it("is waited for 3 s before the scene first shows", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    const r = await rig(false);
    let done = false;
    void r.wall.preload().then(() => (done = true));
    mock.timers.tick(3000);
    await flush();
    assert.equal(done, true);
    r.wall.free();
  });
});

const called = (calls: Call[], name: string) => calls.filter((c) => c.name === name).map((c) => c.args as number[]);
/** The digits' own transform, [k, dx, dy]: where night stands them. */
const set = (calls: Call[]) => {
  const k = called(calls, "scale")[0]?.[0] ?? 1, i = calls.findIndex((c) => c.name === "scale");
  const [dx, dy] = i < 0 ? [0, 0] : (calls[i - 1].args as number[]);
  return [k, dx, dy];
};
const round = (v: number[]) => v.map((n) => Math.round(n * 100) / 100);
const FULL = [0.72, 333.2, 132.56];

describe("by night", () => {
  const N = state({ night: true }), D = state();

  it("comes from the state, never from the hour", async () => {
    const r = await rig();
    assert.deepEqual(set(r.draw(state({ h: "2", min: 120 }))), [1, 0, 0]);
    assert.deepEqual(round(set(r.draw(state({ night: true, min: 720 })))), FULL);
  });
  it("is calm night in its final place from the first frame", async () => {
    const r = await rig(), calls = r.draw(state({ night: true, calm: true }), 0);
    assert.deepEqual(round(set(calls)), FULL);
    assert.deepEqual(inks(calls).map((b) => b.alpha), [1, 1, 1, 1, 1]);
    assert.equal(span(state({ night: true, calm: true }), state({ calm: true })), 0, "one frame, as the other calm flips");
  });
  it("never lets the roofs hide which digit it is", async () => {
    const r = await rig(), [k, dx, dy] = set(r.draw(N));
    assert.equal(k, 0.72);
    const least = leastSeen(k, dx, dy);
    assert.ok(least >= 0.75, String(least));
  });
  it("scales only the digits: the roofs, city, haze and line stay", async () => {
    const r = await rig(), calls = r.draw(N), scale = calls.findIndex((c) => c.name === "scale");
    assert.ok(calls.findIndex((c) => c.name === "clip") < scale);
    assert.ok(calls.findIndex((c) => c.name === "drawImage") < scale);
    assert.equal(called(calls, "scale").length, 1);
    assert.deepEqual(line(calls), line(r.draw(D)));
  });
  it("uses the night ink and the night line, with no windows, glow or haze", async () => {
    const r = await rig(), calls = r.draw(state({ night: true, sec: 13 }));
    const made = r.dom.made.find((el) => el.height === 440 && el.calls.some((c) => c.args[0] === "#6c4227"));
    assert.ok(made, "night ink");
    assert.ok(calls.some((c) => c.name === "set fillStyle" && c.args[0] === "rgb(150,95,62)"));
    assert.equal(halo(calls), undefined);
    assert.equal(r.wall.next(state({ night: true, sec: 13 })), Infinity);
    const a = patches(r.draw(state({ night: true, sec: 13 }))), b = patches(r.draw(state({ night: true, sec: 55 })));
    assert.deepEqual(a, b, "no window switches in the night");
  });
  it("swaps a minute in one frame, with no glow", () => {
    assert.equal(span(later({ night: true }), N), 0);
  });
  it("turns in one eased change of 4,000 ms both ways, position and size together", async () => {
    const r = await rig();
    assert.equal(span(N, D), 4000);
    assert.equal(span(D, N), 4000);
    assert.deepEqual([nightAmount(N, 0, D), nightAmount(N, 2000, D), nightAmount(N, 4000, D)], [0, 0.5, 1]);
    assert.deepEqual([nightAmount(D, 0, N), nightAmount(D, 2000, N), nightAmount(D, 4000, N)], [1, 0.5, 0]);
    assert.ok(nightAmount(N, 400, D) < 0.05, "eased");
    r.draw(D);
    const half = set(r.draw(N, 2000, D));
    assert.deepEqual(round(half), [0.86, 166.6, 66.28]);
    assert.deepEqual(patches(r.draw(N, 0, D)), patches(r.draw(D)), "the windows do not jump at the start");
    assert.deepEqual(patches(r.draw(N, 3999.9, D)).map((v) => Math.round(v * 1000)), patches(r.draw(N)).map((v) => Math.round(v * 1000)), "nor at the end");
  });
  it("draws no old digits and no strike when a minute lands with the turn", async () => {
    const r = await rig(), calls = r.draw(later({ night: true }), 100, D);
    assert.deepEqual(ghost(calls), []);
    assert.equal(inks(calls).length, 10, "the new time, in both lights");
  });
  it("has a warm Admin ink at 4.5 to 1 where it stands", () => {
    const lum = (c: number[]) => c.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)).reduce((n, v, i) => n + v * [0.2126, 0.7152, 0.0722][i], 0);
    const ink = [1, 3, 5].map((i) => parseInt(adminInk.slice(i, i + 2), 16)), sky = [3, 6, 10];
    assert.ok(ink[0] > ink[2]);
    assert.ok((lum(ink) + 0.05) / (lum(sky) + 0.05) >= 4.5);
  });
});

const halosMade = (dom: ReturnType<typeof standInDom>) => dom.made.filter((el) => el.calls.some((c) => c.name === "putImageData" && el.width === 227)).length;

describe("made ahead", () => {
  it("bakes the next minute's haze in the second half, never in the change, at night or during a window", async () => {
    const r = await rig(), S = state({ sec: 0 });
    r.draw(S);
    assert.equal(halosMade(r.dom), 1);
    assert.equal(r.wall.next(state({ calm: true, sec: 1 })), 29_000, "a timer for it, in calm too");
    assert.equal(r.wall.next(state({ night: true, sec: 1 })), Infinity);
    for (const over of [{ sec: 20 }, { sec: 40, night: true }, { sec: 31 }, { sec: 34.5 }]) r.wall.prep(state({ min: 609, m: "09", ...over }));
    assert.equal(halosMade(r.dom), 1);
    r.wall.prep(state({ sec: 40 }));
    assert.equal(halosMade(r.dom), 2);
    assert.equal(r.wall.next(state({ calm: true, sec: 40 })), Infinity, "nothing owed");
    r.draw(later(), 0, state({ sec: 59 }));
    assert.equal(halosMade(r.dom), 2, "the change has it");
  });
});

describe("the face in the slot", () => {
  it("stays inside 40 MB through a minute, a resize, a hidden spell, a flip and a board return, and holds nothing after destroy", async (ctx) => {
    mock.timers.enable({ apis: ["setTimeout"] });
    ctx.after(() => mock.timers.reset());
    for (const [vw, vh] of [[1180, 820], [1366, 1024]]) {
      const dom = standInDom(), o = opener();
      let queue: ((t: number) => void)[] = [], time = 0, peak = 0;
      const held = () => dom.made.reduce((n, el) => n + el.width * el.height * 4, 0);
      const look = () => (peak = Math.max(peak, held()));
      const wall = lastlightWall(dom.doc as unknown as Document, o.open);
      const scene = liveScene({
        root: dom.root as unknown as HTMLElement, doc: dom.doc as unknown as Document,
        raf: (cb) => queue.push(cb), caf: () => void (queue = []), now: () => time, onFail: () => assert.fail("the face gave up"),
      }, wall);
      const day = (m: number, sec = 0) => ({
        h: "12", m: String(m).padStart(2, "0"), per: "PM", date: new Date(2027, 0, 2, 12, m, sec), minute: 720 + m,
        dark: false, sun01: 0.5, elevation: 60, sky: "clear" as const, windy: false, temp: "24°", word: "clear",
      });
      const env = { vw, vh, dpr: 2, hidden: false, blocked: false, reduced: false, night: false };
      const run = (ms: number) => {
        for (const end = time + ms; time < end && queue.length; ) {
          time += 16;
          queue.splice(0).forEach((cb) => cb(time));
          look();
        }
      };
      const wait = (ms: number) => {
        for (let i = 0; i < ms; i += 50) {
          time += 50;
          mock.timers.tick(50);
          look();
        }
      };
      const screen = () => dom.children[0].calls;
      /** The last picture on the canvas is a whole one: no box was clipped before its sky. */
      const whole = (what: string) => {
        const all = screen(), sky = all.findLastIndex((c) => c.name === "createLinearGradient");
        assert.ok(sky > 0 && all[sky - 1].name !== "clip", what + ": clipped");
      };

      scene.update(day(58), env);
      o.made[0].ok();
      await flush();
      look();
      wait(59_000);
      scene.update(day(59), env);
      run(2000);
      wait(59_000);
      scene.update(day(0), env);
      run(2000);
      whole("a minute");
      scene.update(day(0, 5), { ...env, vw: vw - 10 });
      scene.update(day(0, 6), env);
      whole("a resize");
      scene.update(day(0, 7), { ...env, hidden: true });
      scene.update(day(1), env);
      whole("a hidden spell");
      scene.update(day(1, 1), { ...env, night: true });
      run(5000);
      scene.update(day(2), { ...env, night: true });
      scene.update(day(2, 1), env);
      run(5000);
      whole("a flip");
      scene.update(day(3), { ...env, blocked: true });
      time += 40_000;
      const made = dom.made.length;
      screen().length = 0;
      scene.update(day(3, 40), env);
      whole("the return from the board");
      wait(400);
      assert.equal(dom.made.length, made, "heavy work within 420 ms of the return");
      wait(2000);
      assert.ok(peak <= 40e6, `${vw}x${vh}: ${peak}`);
      assert.ok(peak > 20e6, "the photo was held");
      scene.destroy();
      assert.equal(held(), 0, "zero bytes held");
      console.log(`# bytes ${vw}x${vh} ${peak}`);
    }
  });
});

describe("a cleared canvas", () => {
  it("is painted whole again after a same-size resize, a wake and a board return", async (ctx) => {
    mock.timers.enable({ apis: ["setTimeout"] });
    ctx.after(() => mock.timers.reset());
    const dom = standInDom(), o = opener();
    let queue: ((t: number) => void)[] = [];
    const scene = liveScene({
      root: dom.root as unknown as HTMLElement, doc: dom.doc as unknown as Document,
      raf: (cb) => queue.push(cb), caf: () => void (queue = []), now: () => 0, onFail: () => assert.fail("the face gave up"),
    }, lastlightWall(dom.doc as unknown as Document, o.open));
    const day = { h: "12", m: "05", per: "PM", date: new Date(2027, 0, 2, 12, 5), minute: 725, dark: false, sun01: 0.5, elevation: 60, sky: "clear" as const, windy: false, temp: "24°", word: "clear" };
    const env = { vw: 1180, vh: 820, dpr: 2, hidden: false, blocked: false, reduced: false, night: false };
    scene.update(day, env);
    o.made[0].ok();
    await flush();
    const canvas = dom.children[0];
    // Nothing about the time changes: only the canvas is lost, or may have been.
    const repaints = (what: string, ...steps: (typeof env)[]) => {
      canvas.calls.length = 0;
      for (const step of steps) scene.update(day, step);
      const sky = canvas.calls.findIndex((c) => c.name === "createLinearGradient");
      assert.ok(sky > 0 && canvas.calls[sky - 1].name !== "clip", what);
    };
    const size = [canvas.width, canvas.height];
    // Past the 2x cap, so the element is cleared and keeps its pixel size.
    repaints("a same-size resize", { ...env, dpr: 3 });
    assert.deepEqual([canvas.width, canvas.height], size);
    repaints("a wake", { ...env, dpr: 3, hidden: true }, { ...env, dpr: 3 });
    repaints("a board return", { ...env, dpr: 3, blocked: true }, { ...env, dpr: 3 });
    scene.destroy();
  });
});

describe("the loader", () => {
  it("hands the face over only once its photo is decoded", async () => {
    const dom = standInDom(), o = opener();
    let face: Awaited<ReturnType<typeof loadLastlight>> | null = null;
    const done = loadLastlight(dom.doc as unknown as Document, o.open).then((f) => (face = f));
    await flush();
    assert.equal(face, null);
    assert.equal(o.made[0].src, "/kiosk-lastlight.webp");
    o.made[0].ok();
    await done;
    assert.equal(face!.apart, true);
  });
});
