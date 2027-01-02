// Track 08: a port of the accepted picture. These hold its places, its baked light, its swing, its turn and the driver around it.
import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";
import { fitStage } from "../engine.ts";
import { liveScene, type LiveState } from "../live.ts";
import { standInContext, standInDom, standInPath2D, type Call } from "../stand-in.ts";
import { DIGITS } from "./track08-glyphs.ts";
import { FROM, IN } from "./track08-light.ts";
import { beams, CX, CY, digitBox, HOME, lamp, LINE, plan, R, RIGHT, shade, track08Wall, words } from "./track08.ts";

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
      return { drawn, ms };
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
    assert.equal(Math.max(...lit), 1);
  });

  it("bakes the night pair first at night, keeps the fans through a wake and lets all go when freed", () => {
    const night = rig({ night: true });
    while (night.wall.held().fans < 2) night.tick();
    assert.equal(named(night.draw(), "drawImage").length, 0, "the two it has are the night's");
    night.wall.free();
    assert.deepEqual(night.wall.held(), { fans: 0, baking: false, bytes: 0 });

    const r = rig();
    r.draw();
    r.wall.prep(r.S);
    r.wall.wake();
    assert.equal(r.wall.held().baking, true, "a wake keeps the half-done bake");
    r.bake();
    r.wall.wake();
    const back = r.draw();
    assert.ok(whole(back));
    assert.equal(Math.max(...alphas(back)), 1, "at once");
    assert.ok(r.wall.held().bytes > 0 && r.wall.held().bytes < 40e6);
    assert.ok(r.dom.made.every((c) => c.width > 0));
    r.wall.free();
    assert.ok(r.dom.made.every((c) => c.width === 0 && c.height === 0));
  });
});

describe("track 08: the swing at rest", () => {
  const settled = () => {
    const r = rig();
    r.bake();
    r.S.sec = 20;
    r.wall.wake();
    r.draw();
    return r;
  };

  it("asks for a picture when the lamp has moved, 66 ms to 1 s apart and never past the minute", () => {
    const r = settled();
    assert.equal(r.wall.next(state({ calm: true })), Infinity);
    assert.equal(r.wall.span(state({ night: true }), state()), 0, "a flip alone is no turn");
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
  it("never shows an unfinished fan or an unpainted canvas, bakes in no change and holds nothing after", (ctx) => {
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
    let env = { vw: 1180, vh: 820, dpr: 2, hidden: false, blocked: false, reduced: false };
    let time = new Date(2027, 0, 2, 9, 58, 58).getTime();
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
    update();
    pass(15_000);
    assert.ok(midBake > 0, "a turn landed mid-bake");
    assert.equal(wall.held().fans, 4);
    const from = calls.length;
    pass(600_000);
    const paints = named(calls.slice(from), "clip").length / 2 / 10;
    ctx.diagnostic(`rest paints a minute: ${Math.round(paints)}`);
    assert.ok(paints > 300 && paints < 900, `${paints}`);
    // 10:08 and on: a turn, then 9:59 to 10:00.
    time = new Date(2027, 0, 2, 9, 59, 50).getTime();
    update();
    calls.length = checked = 0;
    pass(13_000);
    assert.ok(named(calls, "translate").some((c) => c.args[0] === plan("10", "00")[0].x));
    for (const change of [{ vw: 1024, vh: 768 }, { hidden: true }, { hidden: false }, { blocked: true }, { blocked: false }]) {
      env = { ...env, ...change };
      update();
      pass(2000);
    }
    assert.equal(wall.held().fans, 4, "baked once");
    assert.equal(dom.made.length, 5);
    scene.destroy();
    assert.equal(dom.root.dataset.sceneBytes, "0");
    assert.equal(wall.held().bytes, 0);
  });
});
