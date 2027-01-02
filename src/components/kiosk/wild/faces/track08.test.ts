// Track 08: a port of the accepted picture. These hold its places, its baked light, its swing, its turn and the driver around it.
import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";
import { fitStage } from "../engine.ts";
import { canvasRatio, liveScene, type LiveState } from "../live.ts";
import { standInContext, standInDom, standInPath2D, type Call } from "../stand-in.ts";
import { DIGITS } from "./track08-glyphs.ts";
import { bake, END, FROM, IN, type Fan } from "./track08-light.ts";
import { adminInk, beams, CX, CY, digitBox, HOME, lamp, LINE, plan, R, RIGHT, shade, SWAP, track08Wall, words } from "./track08.ts";

standInPath2D();

const state = (over: Partial<LiveState> = {}): LiveState => ({
  h: "10", m: "08", min: 608, sec: 20, date: "Saturday 2 January", month: 1, temp: "24°", sky: "clear", calm: false, night: false, view: [0, 0, 1180, 820], ...over,
});

/** A wall driven as the driver drives it at rest: draw, prep, then wait what `next` asks. Every look at the clock is 0.5 ms. */
function rig(over: Partial<LiveState> = {}) {
  const dom = standInDom();
  let clock = 0;
  const wall = track08Wall(dom.doc as unknown as Document, () => (clock += 0.5));
  const calls: Call[] = [], g = standInContext(calls, { width: 1180, height: 820 });
  const S = state(over);
  const r = {
    wall, dom, calls, S,
    slice: 0,
    draw(t = Infinity, P: LiveState | null = null) {
      calls.length = 0;
      wall.draw(g, S, t, P);
      return [...calls];
    },
    tick() {
      const drawn = r.draw();
      const from = clock;
      wall.prep(S);
      r.slice = clock - from;
      const ms = wall.next(S);
      S.sec += ms / 1000;
      if (Number.isFinite(ms)) clock += ms;
      return { drawn, ms };
    },
    /** Move the monotonic clock alone. */
    pass(ms: number) {
      clock += ms;
    },
    bake() {
      for (let i = 0; wall.held().fans < 4; i++, assert.ok(i < 5000)) r.tick();
    },
  };
  return r;
}
const named = (calls: Call[], name: string) => calls.filter((c) => c.name === name);
const whole = (calls: Call[]) => named(calls, "fill").some((c) => c.args[0] === "evenodd");
const alphas = (calls: Call[]) => named(calls, "set globalAlpha").map((c) => c.args[0] as number);

describe("track 08: places and words", () => {
  it("puts the minutes at the hole and ends the hour there, so a leading 1 moves only with the hour", () => {
    const at = (h: string, m: string) => Object.fromEntries(plan(h, m).map((e) => [e.slot, e.x]));
    assert.equal(at("10", "08").h, CX - 46 - 22 - DIGITS["0"].w);
    assert.equal(at("10", "08").H, CX - 46 - 22 - DIGITS["0"].w - 26 - DIGITS["1"].w);
    assert.equal(at("10", "08").M, CX + 46 + 22);
    assert.equal(at("10", "08").m, CX + 46 + 22 + DIGITS["0"].w + 26);
    assert.equal(at("12", "58").H, at("12", "59").H);
    assert.equal(at("9", "59").H, undefined);
    assert.deepEqual(digitBox({ h: "9", m: "59" }).slice(1), [CY - 150, digitBox({ h: "9", m: "59" })[2], 300]);
  });

  it("keeps the longest line on the disc and 24 px above the ledge, and leaves no gap", () => {
    const line = words({ date: "Wednesday 30 September", temp: "−12°", sky: "thunderstorm" });
    assert.equal(line.s, "Wednesday 30 September   −12° Thunderstorm");
    assert.ok(Math.hypot(RIGHT - line.w - CX, LINE + 9 - CY) <= R - 16);
    assert.ok(Math.hypot(RIGHT - CX, LINE + 9 - CY) <= R - 16);
    for (const [vw, vh] of [[1180, 820], [1024, 768], [1366, 1024]]) assert.ok((vh - 76) - (LINE + 9) * fitStage(vw, vh).s >= 24, `${vw}x${vh}`);
    assert.equal(words({ date: "Saturday 2 January", temp: null, sky: null }).s, "Saturday 2 January");
    assert.equal(words({ date: "Saturday 2 January", temp: null, sky: "clear" }).s, "Saturday 2 January   Clear");
    assert.equal(words({ date: `Wednesday 30 ${"W".repeat(30)}`, temp: "1°", sky: null }).s, "Wed 30 WWW   1°");
    const odd = words({ date: "Saturday 2 January", temp: "24°", sky: "sm\u00f6g" });
    assert.equal(odd.d.length, odd.s.length - 1);
  });
});

describe("track 08: the baked light", () => {
  it("opens with the whole time and no light, bakes in slices and never shows half a fan", () => {
    const r = rig();
    const first = r.draw();
    assert.ok(whole(first));
    assert.equal(named(first, "drawImage").length, 0);
    assert.ok(named(first, "fill").length > 20, "disc, hole, four digits and the line");
    assert.equal(r.wall.next(r.S), 16);
    let ticks = 0, random = 0;
    const was = Math.random;
    Math.random = () => (random++, was());
    for (; r.wall.held().fans < 4; ticks++) {
      const { drawn } = r.tick();
      assert.ok(r.slice <= 4.5, `slice ${r.slice}`);
      for (const c of named(drawn, "drawImage")) assert.equal(named((c.args[0] as { calls: Call[] }).calls, "putImageData").length, 1);
      if (r.wall.held().fans < 2) assert.equal(named(drawn, "drawImage").length, 0, "day pair first");
    }
    Math.random = was;
    assert.equal(random, 0);
    assert.ok(ticks > 20);
    assert.equal(FROM, IN - 4);
  });

  it("brings the lamp up over 400 ms at 30 paints a second, with the ring over the light", () => {
    const r = rig();
    const seen: number[] = [], when: number[] = [];
    for (let i = 0; i < 600 && (r.wall.held().fans < 4 || r.S.sec < 24); i++) {
      const sec = r.S.sec, { drawn } = r.tick();
      const images = named(drawn, "drawImage");
      if (!images.length) continue;
      seen.push(Math.max(...alphas(drawn)));
      when.push(sec);
      const names = drawn.map((c) => (c.name === "arc" && c.args[2] === IN ? "ring" : c.name));
      assert.ok(names.lastIndexOf("ring") > names.lastIndexOf("drawImage"));
    }
    assert.ok(seen[0] < 0.2, `starts at ${seen[0]}`);
    assert.equal(Math.max(...seen), 1);
    const rising = when.filter((_, i) => seen[i] < 1);
    assert.ok(rising.length >= 8 && rising.length <= 13, `${rising.length} paints`);
    rising.slice(1).forEach((s, i) => assert.ok(s - rising[i] >= 0.029));
  });

  it("shows the light in calm, at once and before the minute is out", () => {
    const r = rig({ calm: true, sec: 5, night: true }); // the day pair is baked last
    let lit: number[] = [];
    while (!lit.length) {
      const sec = r.S.sec;
      lit = alphas(r.tick().drawn);
      assert.ok(sec < 30, "still dark");
    }
    assert.equal(Math.max(...lit), 0.9);
  });

  it("bakes the night pair first at night, keeps the fans through a wake and lets all go when freed", () => {
    const night = rig({ night: true });
    while (night.wall.held().fans < 2) night.tick();
    night.wall.wake(night.S, false);
    const shown = named(night.draw(), "drawImage").map((c) => c.args[0]);
    assert.ok(shown.length > 0 && shown.every((cv) => night.dom.made.indexOf(cv as never) < 2), "the two it has are the night's");
    night.wall.free();
    assert.deepEqual(night.wall.held(), { fans: 0, baking: false, bytes: 0 });

    const r = rig();
    r.draw();
    r.wall.prep(r.S);
    r.wall.wake(r.S, false);
    assert.equal(r.wall.held().baking, true, "a wake keeps the half-done bake");
    r.bake();
    r.wall.wake(r.S, false);
    const back = r.draw();
    assert.ok(whole(back));
    assert.equal(Math.max(...alphas(back)), 1, "at once");
    assert.ok(r.wall.held().bytes > 0 && r.wall.held().bytes < 40e6);
    assert.ok(r.dom.made.every((c) => c.width > 0));
    r.wall.free();
    assert.ok(r.dom.made.every((c) => c.width === 0 && c.height === 0));
  });
});

describe("track 08: back from the board", () => {
  const back = (night: boolean) => {
    const r = rig({ night });
    while (r.wall.held().fans < 2) r.tick();
    r.wall.wake(r.S, true);
    const shown = r.draw();
    assert.ok(whole(shown), "the time at once");
    assert.equal(Math.max(...alphas(shown)), night ? 0.9 : 1, "the light at once");
    return r;
  };
  const idle = (r: ReturnType<typeof rig>, ms: number) => {
    r.pass(ms);
    r.wall.prep(r.S);
    assert.deepEqual([r.wall.held().fans, r.wall.held().baking], [2, false]);
  };

  for (const night of [false, true])
    it(`bakes nothing for 420 ms, then goes on to the end, ${night ? "by night" : "by day"}`, () => {
      const r = back(night);
      const ms = r.wall.next(r.S);
      assert.ok(ms > 400 && ms <= 420, `asks again when the hold ends: ${ms}`);
      for (const step of [0, 100, 200, 100]) idle(r, step);
      r.pass(30);
      r.wall.prep(r.S);
      assert.ok(r.wall.held().baking || r.wall.held().fans > 2);
      r.bake();
    });

  it("still ends when the clock is set back an hour during the hold", () => {
    const r = back(false);
    idle(r, 100);
    r.S.min -= 60;
    r.bake();
  });

  it("holds nothing on a plain wake", () => {
    const r = rig();
    while (r.wall.held().fans < 2) r.tick();
    r.wall.wake(r.S, false);
    r.wall.prep(r.S);
    assert.ok(r.wall.held().baking || r.wall.held().fans > 2);
  });
});

describe("track 08: a turn over midnight", () => {
  it("keeps the old date with the old digits until the new ones come", () => {
    const P = state({ h: "23", m: "59", min: 1439, sec: 59, date: "Saturday 2 January" });
    const S = state({ h: "0", m: "00", min: 0, sec: 0, date: "Sunday 3 January" });
    assert.notEqual(words(P).w, words(S).w);
    const line = (calls: Call[]) => named(calls, "translate").find((c) => c.args[1] === LINE)!.args[0];
    for (const [t, row] of [[SWAP - 1, P], [SWAP, S]] as const) {
      const r = rig(S);
      assert.equal(line(r.draw(t, P)), RIGHT - words(row).w, `at ${t} ms`);
    }
  });
});

describe("track 08: the swing at rest", () => {
  const settled = () => {
    const r = rig();
    r.bake();
    r.S.sec = 20;
    r.wall.wake(r.S, false);
    r.draw();
    return r;
  };

  it("asks for a picture when the lamp has moved, 66 ms to 1 s apart and never past the minute", () => {
    const r = settled();
    assert.equal(r.wall.next(state({ calm: true })), Infinity);
    assert.equal(r.wall.span(state({ night: true }), state()), 4000, "a flip is its own change");
    assert.equal(r.wall.span(state({ min: 609 }), state()), 1500);
    for (let sec = 0; sec < 60; sec += 0.37) {
      const S = state({ sec }), ms = r.wall.next(S);
      assert.ok(ms >= Math.min(66, (60 - sec) * 1000) && ms <= 1000 && ms <= (60 - sec) * 1000 + 2, `${sec}: ${ms}`);
      if (ms > 66 && ms < 1000 && sec + ms / 1000 < 60) assert.ok(Math.abs(lamp({ ...S, sec: sec + ms / 1000 }) - lamp(S)) >= 0.08);
    }
    assert.ok(r.wall.next(state({ sec: 60 })) >= 66);
  });

  it("redraws only the two bands, and nothing when nothing would change", () => {
    const r = settled();
    assert.equal(r.draw().length, 0);
    r.S.sec += 2;
    const rest = r.draw();
    assert.equal(named(rest, "clip").length, 2);
    assert.equal(named(rest, "rect").length, 2);
    assert.equal(named(rest, "fill").length, 2, "only the clear ring, once a band");
    assert.ok(named(rest, "drawImage").length > 0);
    r.S.temp = "25°";
    assert.ok(whole(r.draw()), "new weather rides the next paint");
  });
});

describe("track 08: the minute turn", () => {
  const P = state({ h: "12", m: "59", min: 779, sec: 60 });
  const digitsAt = (calls: Call[]) => named(calls, "translate").filter((c) => c.args[1] === CY + 150).map((c) => c.args[0]);

  it("holds the old digits to 200 ms, then the whole new time in one frame", () => {
    const r = rig({ h: "1", m: "00", min: 780, sec: 0 });
    r.bake();
    r.S.sec = 0.19;
    assert.deepEqual(digitsAt(r.draw(199, P)), plan("12", "59").map((e) => e.x));
    assert.deepEqual(digitsAt(r.draw(200, P)), plan("1", "00").map((e) => e.x));
    r.S.sec = 1.5;
    assert.ok(whole(r.draw()), "the sweep lit more than the bands");
  });

  it("smears with beams no more than 3.5 degrees apart that share one light", () => {
    const S = state({ sec: 0 });
    let most = 0;
    for (let t = 1; t < 1500; t += 5) {
      const { at } = beams(S, t);
      most = Math.max(most, at.length);
      assert.ok(at.length >= 1 && at.length <= 8);
      at.slice(1).forEach((a, i) => assert.ok(Math.abs(a - at[i]) <= 3.5, `${t}: ${Math.abs(a - at[i])}`));
    }
    assert.equal(most, 8);
    const r = rig({ sec: 0.6 });
    r.bake();
    r.S.sec = 0.6;
    const turn = r.draw(600, P), front = alphas(turn).slice(0, -1);
    assert.ok(front.length > 1);
    assert.ok(Math.abs(front.reduce((a, b) => a + b, 0) - alphas(turn).at(-1)!) < 1e-9, "the answer holds the same light");
    assert.ok(front.every((a) => a === front[0]));
    assert.equal(shade(HOME), 1);
    assert.equal(shade(HOME + 100), 0.25);
  });

  it("ends a late turn where the swing is, and an on-time one at home", () => {
    assert.ok(Math.abs(lamp(state({ sec: 1.4999 }), 1499.9) - HOME - 360) < 0.01);
    const late = state({ sec: 21.4999 }), rest = state({ sec: 21.5 });
    assert.ok(HOME - lamp(rest) > 1.5);
    assert.ok(Math.abs(lamp(late, 1499.9) - 360 - lamp(rest)) <= 1.5);
    assert.equal(shade(lamp(rest) + 360, lamp(rest) + 360), 1);
  });
});

describe("track 08: under the driver", () => {
  function mount(ctx: { after(fn: () => void): void }, at: Date, over: { night?: boolean; reduced?: boolean } = {}) {
    mock.timers.enable({ apis: ["setTimeout"] });
    ctx.after(() => mock.timers.reset());
    const dom = standInDom();
    let clock = 0, ms = 0, queue: ((t: number) => void)[] = [], cleared = 0, painted = 0;
    const calls: Call[] = [];
    const wall = track08Wall(dom.doc as unknown as Document, () => (clock += 0.5));
    const doc = {
      createElement() {
        const el = dom.doc.createElement() as unknown as Record<string, unknown>;
        // The driver's canvas: note every clearing of it.
        if (dom.made.length === 1) {
          let w = 0;
          Object.defineProperty(el, "width", { get: () => w, set: (v: number) => ((w = v), cleared++) });
          el.calls = calls;
        }
        return el;
      },
    };
    const scene = liveScene(
      { root: dom.root as unknown as HTMLElement, doc: doc as unknown as Document, raf: (cb) => queue.push(cb), caf: () => void (queue = []), now: () => ms, onFail: () => assert.fail("the face threw") },
      wall,
    );
    let env = { vw: 1180, vh: 820, dpr: 2, hidden: false, blocked: false, reduced: false, night: false, ...over };
    let time = at.getTime();
    const day = () => {
      const d = new Date(time);
      return { h: String(d.getHours() % 12 || 12), m: String(d.getMinutes()).padStart(2, "0"), per: "am", date: d, minute: d.getHours() * 60 + d.getMinutes(), dark: false, sun01: 0.5, elevation: 30, sky: "clear" as never, windy: false, temp: "24°", word: "clear" };
    };
    let checked = 0, midBake = 0;
    const check = () => {
      for (const c of calls.slice(checked)) {
        if (c.name === "drawImage") assert.equal(named((c.args[0] as { calls: Call[] }).calls, "putImageData").length, 1, "unfinished fan");
        if (c.name === "fill" && c.args[0] === "evenodd") painted = cleared;
      }
      checked = calls.length;
      if (!env.hidden) assert.equal(painted, cleared, "a cleared canvas left unpainted");
    };
    const update = () => {
      scene.update(day(), env);
      check();
    };
    /** `span` ms pass: frames every 16 ms, timers as they fall, an update at each minute. */
    const pass = (span: number) => {
      for (let i = 0; i < span; i += 16) {
        const before = clock, minute = new Date(time).getMinutes();
        const changing = dom.root.dataset.sceneState === "changing";
        ms += 16;
        time += 16;
        const due = queue;
        queue = [];
        due.forEach((cb) => cb(ms));
        mock.timers.tick(16);
        if (changing && dom.root.dataset.sceneState === "changing") {
          // Only a slice looks at the wall's clock.
          assert.equal(clock, before, "a slice in a change");
          if (wall.held().fans < 4) midBake++;
        }
        if (new Date(time).getMinutes() !== minute) update();
        check();
      }
    };
    return {
      scene, wall, dom, calls, pass, update,
      get midBake() { return midBake; },
      get env() { return env; },
      set env(v) { env = v; },
      /** Jump the clock, or wait out all but `ms` of this minute. */
      set time(v: number) { time = v; },
      get time() { return time; },
      reset() { calls.length = checked = 0; },
    };
  }

  it("never shows an unfinished fan or an unpainted canvas, bakes in no change and holds nothing after", (ctx) => {
    const m = mount(ctx, new Date(2027, 0, 2, 9, 58, 58));
    const { wall, dom, calls, pass, update, scene } = m;
    update();
    pass(15_000);
    assert.ok(m.midBake > 0, "a turn landed mid-bake");
    assert.equal(wall.held().fans, 4);
    const from = calls.length;
    pass(600_000);
    const paints = named(calls.slice(from), "clip").length / 2 / 10;
    ctx.diagnostic(`rest paints a minute: ${Math.round(paints)}`);
    assert.ok(paints > 300 && paints < 900, `${paints}`);
    // 10:08 and on: a turn, then 9:59 to 10:00.
    m.time = new Date(2027, 0, 2, 9, 59, 50).getTime();
    update();
    m.reset();
    pass(13_000);
    assert.ok(named(calls, "translate").some((c) => c.args[0] === plan("10", "00")[0].x));
    for (const change of [{ vw: 1024, vh: 768 }, { hidden: true }, { hidden: false }, { blocked: true }, { blocked: false }]) {
      m.env = { ...m.env, ...change };
      update();
      pass(2000);
    }
    assert.equal(wall.held().fans, 4, "baked once");
    assert.equal(dom.made.length, 5);
    scene.destroy();
    assert.equal(dom.root.dataset.sceneBytes, "0");
    assert.equal(wall.held().bytes, 0);
  });

  for (const [name, over, rests] of [["at night", { night: true }, 0], ["in calm", { reduced: true }, 0], ["in calm at night", { night: true, reduced: true }, 0]] as const)
    it(`${name}: one whole picture a minute, and nothing between`, (ctx) => {
      const m = mount(ctx, new Date(2027, 0, 2, 22, 58, 50), over);
      m.update();
      m.pass(15_000);
      assert.equal(m.wall.held().fans, 4);
      m.reset();
      m.pass(120_000);
      assert.equal(named(m.calls, "fill").filter((c) => c.args[0] === "evenodd").length, 2);
      assert.equal(named(m.calls, "clip").length, rests);
      m.scene.destroy();
      assert.equal(m.wall.held().bytes, 0);
    });

  it("flips both ways with a minute landing in it, in one change with no turn", (ctx) => {
    const m = mount(ctx, new Date(2027, 0, 2, 18, 0, 10));
    m.update();
    m.pass(15_000);
    // Minutes whose second digit changes width, so its place tells which time is drawn.
    for (const [night, minute, h, was, is] of [[true, 9, "6", "09", "10"], [false, 19, "6", "19", "20"]] as const) {
      // 2 s before the minute: the flip starts, and the minute lands half way through it.
      m.time = new Date(2027, 0, 2, 18, minute, 58).getTime();
      m.update();
      const before = m.calls.length;
      m.env = { ...m.env, night };
      m.update();
      assert.equal(m.dom.root.dataset.sceneState, "changing");
      m.pass(1500);
      const xs = () => named(m.calls, "translate").map((c) => c.args[0]);
      const old = plan(h, was).at(-1)!.x, now = plan(h, is).at(-1)!.x;
      assert.notEqual(old, now);
      assert.ok(turned(m.calls.slice(before)).length > 0);
      m.reset();
      m.pass(2300);
      assert.equal(m.dom.root.dataset.sceneState, "changing", "4 s, with no turn after it");
      assert.ok(xs().includes(now), "the new minute is drawn before the flip ends");
      // A turn goes all the way round; a flip stays within the swing, and its answer across from it.
      assert.ok(turned(m.calls).every((a) => Math.abs(a) <= 12.001 || Math.abs(a - 180) <= 12.001));
      m.pass(400);
      assert.equal(m.dom.root.dataset.sceneState, "still");
      m.pass(3000);
    }
    m.scene.destroy();
  });
});

const hexes = (calls: Call[]) => named(calls, "set fillStyle").map((c) => c.args[0]);
const turned = (calls: Call[]) => named(calls, "rotate").map((c) => (c.args[0] as number) * (180 / Math.PI));
const rgb = (c: string) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
const lum = (c: number[]) => c.reduce((n, v, i) => n + [0.2126, 0.7152, 0.0722][i] * (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4), 0);
const contrast = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
const made: Record<string, Fan> = {};
const fan = (dark: boolean, back: boolean) => {
  const key = `${dark}${back}`;
  if (made[key]) return made[key];
  const gen = bake(dark, back);
  let s = gen.next();
  while (!s.done) s = gen.next();
  return (made[key] = s.value);
};
/** The disc's colour at (x, y) on the stage: black, then each lamp's fans added at its strength. */
function under(x: number, y: number, lamps: { dark: boolean; a: number; power: number }[]) {
  const out = [7, 6, 12];
  for (const { dark, a, power } of lamps)
    for (const back of [false, true]) {
      const f = fan(dark, back), r = -(a + (back ? 180 : 0)) * (Math.PI / 180), X = x - CX, Y = y - CY;
      const u = Math.floor(X * Math.cos(r) - Y * Math.sin(r) + f.w / 2), v = Math.floor(X * Math.sin(r) + Y * Math.cos(r) + f.far);
      if (u >= 0 && v >= 0 && u < f.w && v < f.h) for (let k = 0; k < 3; k++) out[k] = Math.min(255, out[k] + power * f.data[(v * f.w + u) * 4 + k]);
    }
  return out;
}
/** Stage points a digit can touch, and points across the text line, each against the disc under it. */
function worst(type: string, text: string, hub: string, row: { h: string; m: string }, lamps: Parameters<typeof under>[2], line: number) {
  let digits = Infinity, words = Infinity;
  const [x0, y0, w, h] = digitBox(row);
  for (let y = y0 - 5; y <= y0 + h + 5; y += 5)
    for (let x = x0 - 5; x <= x0 + w + 5; x += 5)
      digits = Math.min(digits, contrast(lum(rgb(type)), Math.hypot(x - CX, y - CY) < IN ? lum(rgb(hub)) : lum(under(x, y, lamps))));
  for (let y = LINE - 26; y <= LINE + 9; y += 5) for (let x = RIGHT - line; x <= RIGHT; x += 5) words = Math.min(words, contrast(lum(rgb(text)), lum(under(x, y, lamps))));
  return { digits, words };
}
const LONG = { date: "Wednesday 30 September", temp: "−12°", sky: "thunderstorm" };

describe("track 08: night", () => {
  const ready = (over: Partial<LiveState> = {}) => {
    const r = rig(over);
    r.bake();
    for (let i = 0; i < 40; i++) r.tick();
    r.wall.wake(r.S, false);
    return r;
  };

  it("takes night from the state alone: its own colours, the night fans at 0.9, the lamp still at HOME", () => {
    // Noon by the numbers: the hour says nothing.
    const r = ready({ night: true, min: 720, h: "12", m: "00" });
    const calls = r.draw();
    for (const ink of ["#4a4361", "#605879", "#464f11", "#0a0814", "#07060c"]) assert.ok(hexes(calls).includes(ink), ink);
    for (const ink of ["#ffffff", "#d6f21a", "#130f25"]) assert.ok(!hexes(calls).includes(ink), ink);
    assert.equal(Math.max(...alphas(calls)), 0.9);
    for (const sec of [0, 17, 30, 59]) assert.equal(lamp({ ...r.S, sec }), HOME);
    assert.equal(r.wall.next(r.S), Infinity);
    assert.equal(r.wall.span(r.S, { ...r.S, min: 719 }), 0, "the minute changes in one frame");
    r.draw();
    assert.equal(r.draw().length, 0);
    r.S.m = "01";
    const minute = r.draw();
    assert.ok(whole(minute));
    assert.ok(turned(minute).every((a) => Math.abs(a - HOME) < 1e-9 || Math.abs(a - HOME - 180) < 1e-9));
  });

  it("brings the night lamp up on a first open as the day one comes", () => {
    const r = rig({ night: true });
    const seen: number[] = [];
    for (let i = 0; i < 300; i++) seen.push(...alphas(r.tick().drawn));
    assert.ok(Math.min(...seen) < 0.1);
    assert.equal(Math.max(...seen), 0.9);
  });

  it("keeps the night's ground and light dim and its words readable, and has one ink for the host", () => {
    assert.ok(contrast(lum(rgb(adminInk)), lum(rgb("#07060c"))) >= 4.5);
    const lamps = [{ dark: true, a: HOME, power: 0.9 }];
    for (const row of [{ h: "12", m: "58" }, { h: "10", m: "08" }]) {
      const got = worst("#4a4361", "#605879", "#0a0814", row, lamps, words(LONG).w);
      assert.ok(got.digits >= 2 && got.words >= 3, JSON.stringify(got));
    }
    // All but the ink. Drawn at 2x with 12:58, the worst time: 0.01059 and 0.01114 with a usual line, 0.01082 and 0.01138 with the longest (both before the ink went to #605879).
    for (const [vw, vh] of [[1180, 820], [1024, 768]]) {
      const { s } = fitStage(vw, vh), ox = (vw - 1180 * s) / 2;
      let sum = 0, n = 0;
      for (let py = 2; py < vh; py += 4)
        for (let px = 2; px < vw; px += 4, n++) {
          const x = (px - ox) / s, y = py / s, r = Math.hypot(x - CX, y - CY);
          sum += lum(r > R ? [7, 6, 12] : r < 46 ? rgb("#464f11") : r < IN ? rgb("#0a0814") : under(x, y, lamps));
        }
      assert.ok(sum / n <= 0.0029, `${vw}x${vh}: ${(sum / n).toFixed(5)}`);
    }
  });

  it("flips in 4 s both ways, easing every colour and gliding the lamp, readable all the way", () => {
    for (const night of [true, false]) {
      const r = ready({ night: !night, sec: 20 });
      r.draw();
      const P = { ...r.S };
      r.S.night = night;
      assert.equal(r.wall.span(r.S, P), 4000);
      assert.equal(r.wall.span({ ...r.S, min: P.min + 1 }, P), 4000, "with a new minute it is still a flip");
      r.S.m = "09";
      const path: number[] = [], line = words(r.S).w;
      for (let k = 0; k <= 40; k++) {
        const calls = r.draw(k * 100, P), fills = hexes(calls) as string[];
        assert.ok(whole(calls));
        // Digits are stroked in their ink; the words are the last fill set.
        const type = named(calls, "set strokeStyle").at(-1)!.args[0] as string, text = fills.at(-1)!;
        const hub = named(calls, "set fillStyle")[fills.findIndex((c, i) => i > 0 && fills[i - 1] === "#07060c")].args[0] as string;
        const angles = turned(calls);
        // Each fan drawn, as its lamp and strength. The pair the rig started with was baked first.
        let alpha = 0;
        const shed: { dark: boolean; alpha: number }[] = [];
        for (const c of calls)
          if (c.name === "set globalAlpha") alpha = c.args[0] as number;
          else if (c.name === "drawImage") shed.push({ dark: r.dom.made.indexOf(c.args[0] as never) < 2 ? !night : night, alpha });
        path.push(angles[0]);
        const dayPower = night ? 1 - (k / 40) ** 2 * (3 - (2 * k) / 40) : (k / 40) ** 2 * (3 - (2 * k) / 40);
        const lamps = [{ dark: false, a: angles[0], power: dayPower }, { dark: true, a: angles[0], power: 0.9 * (1 - dayPower) }];
        for (const { dark, alpha } of shed) assert.ok(Math.abs(alpha - lamps[+dark].power) < 1e-9, `${night} ${k} ${dark} ${alpha}`);
        const seen = [...new Set(shed.map((e) => e.dark))].sort();
        assert.deepEqual(seen, k === 0 ? [!night] : k === 40 ? [night] : [false, true], `${night} ${k}`);
        const got = worst(type, text, hub, r.S, lamps, line);
        assert.ok(got.digits >= 2 && got.words >= 3, `${night} ${k} ${JSON.stringify(got)}`);
        if (k === 0 || k === 40) assert.equal(type, (k === 40) === night ? "#4a4361" : "#ffffff");
      }
      const from = lamp(P), end = lamp(r.S);
      assert.ok(Math.abs(path[0] - from) < 1e-6 && Math.abs(path[40] - end) < 1e-6, `${path[0]} ${from} ${path[40]} ${end}`);
      path.slice(1).forEach((a, i) => assert.ok(Math.abs(a - path[i]) < 1.5, "no jump"));
      r.draw(3999, P);
      assert.ok(whole(r.draw()), "the first paint after is a whole one");
    }
  });

  it("flips on time with the other pair unbaked: the old light goes out, the new comes up once whole", () => {
    for (const night of [true, false]) {
      const r = rig({ night: !night });
      while (r.wall.held().fans < 2) r.tick();
      r.wall.wake(r.S, false);
      r.draw();
      const P = { ...r.S };
      r.S.night = night;
      assert.equal(r.wall.span(r.S, P), 4000);
      let last = 2;
      for (let t = 0; t <= 4000; t += 500) {
        const powers = alphas(r.draw(t, P)), top = Math.max(0, ...powers);
        assert.ok(top <= last);
        last = top;
      }
      assert.equal(last, 0);
      const seen: number[] = [];
      for (let i = 0; i < 300; i++) seen.push(Math.max(-1, ...alphas(r.tick().drawn)));
      const lit = seen.filter((p) => p >= 0);
      assert.ok(lit[0] < 0.1, `no cut: ${lit[0]}`);
      assert.equal(lit.at(-1), night ? 0.9 : 1);
    }
  });

  it("in calm has no fade, no turn and no swing, by day at -8 and by night at HOME", () => {
    for (const night of [false, true]) {
      const r = ready({ calm: true, night });
      assert.equal(lamp(r.S), night ? HOME : -8);
      assert.equal(r.wall.span({ ...r.S, night: !night }, r.S), 0);
      assert.equal(r.wall.span({ ...r.S, min: r.S.min + 1 }, r.S), 0);
      assert.equal(r.wall.next(r.S), Infinity);
      assert.equal(Math.max(...alphas(r.draw())), night ? 0.9 : 1);
    }
  });

  it("holds at most 40 MB and drops a half-done bake", () => {
    const r = rig();
    r.bake();
    const fans = r.wall.held().bytes;
    for (const [vw, vh] of [[1180, 820], [1366, 1024]]) { const k = canvasRatio(vw, vh, 2), all = fans + Math.floor(vw * k) * Math.floor(vh * k) * 4; assert.ok(all <= 40 * 1024 * 1024, `${vw}x${vh}: ${all}`); }
    const half = rig();
    half.wall.prep(half.S);
    assert.equal(half.wall.held().baking, true);
    half.wall.free();
    assert.deepEqual(half.wall.held(), { fans: 0, baking: false, bytes: 0 });
  });
});
