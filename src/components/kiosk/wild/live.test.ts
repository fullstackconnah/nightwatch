// The live driver: one canvas, its own clock for seconds, the host's update for the minute.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import type { SceneDay } from "../../../lib/kiosk-scene-day.ts";
import { REST_BYTES, type SceneEnv } from "./engine.ts";
import { liveScene, type LiveSpec, type LiveState } from "./live.ts";
import { standInDom } from "./stand-in.ts";

const day = (minute: number, sec = 0, over: Partial<SceneDay> = {}): SceneDay => ({
  h: "10", m: String(minute % 60).padStart(2, "0"), per: "AM", date: new Date(2027, 0, 2, 10, minute % 60, sec), minute,
  dark: false, sun01: 0.5, elevation: 60, sky: "clear", windy: false, temp: "24°", word: "clear", ...over,
});
const env = (over: Partial<SceneEnv> = {}): SceneEnv => ({ vw: 1180, vh: 820, dpr: 2, hidden: false, blocked: false, reduced: false, ...over });

interface Drawn { t: number; m: string; from: string | null; sec: number; state: LiveState }

function rig(over: Partial<LiveSpec> = {}) {
  const dom = standInDom();
  const drawn: Drawn[] = [];
  let queue: ((t: number) => void)[] = [];
  let time = 1000;
  let failed = 0;
  let freed = 0;
  const scene = liveScene(
    {
      root: dom.root as unknown as HTMLElement,
      doc: dom.doc as unknown as Document,
      raf: (cb) => queue.push(cb),
      caf: () => void (queue = []),
      now: () => time,
      onFail: () => failed++,
    },
    {
      draw: (_g, S, t, P) => void drawn.push({ t, m: S.m, from: P?.m ?? null, sec: S.sec, state: { ...S } }),
      span: () => 1450,
      next: () => 66,
      digitBox: () => [55, 396, 760, 304],
      free: () => void freed++,
      ...over,
    },
  );
  /** Frames and timers together, 16 ms at a time. */
  const run = (ms: number) => {
    for (const end = time + ms; time < end; ) {
      time += 16;
      queue.splice(0).forEach((cb) => cb(time));
      mock.timers.tick(16);
    }
  };
  const last = () => drawn.at(-1)!;
  return { scene, dom, drawn, run, last, sleep: (ms: number) => void (time += ms), frames: () => queue.length, failed: () => failed, freed: () => freed };
}

beforeEach(() => mock.timers.enable({ apis: ["setTimeout"] }));
afterEach(() => mock.timers.reset());

describe("the canvas", () => {
  it("draws the whole time before the first update returns, on one canvas under the limit", () => {
    const r = rig();
    r.scene.update(day(608, 12), env());
    assert.equal(r.drawn.length, 1);
    assert.equal(r.last().t, Infinity);
    assert.equal(r.last().sec, 12);
    assert.deepEqual([r.last().state.h, r.last().state.temp, r.last().state.sky, r.last().state.date], ["10", "24°", "clear", "Saturday 2 January"]);
    assert.equal(r.dom.children.length, 1);
    assert.deepEqual([r.dom.children[0].width, r.dom.children[0].height], [2360, 1640]);
    assert.deepEqual([r.dom.children[0].style.width, r.dom.children[0].style.height], ["1180px", "820px"]);
    const move = r.dom.children[0].calls.find((c) => c.name === "setTransform")!.args as number[];
    assert.ok(Math.abs(move[0] - (744 / 820) * 2) < 1e-9 && move[5] === 0, String(move));
    assert.deepEqual(r.scene.box(), [55, 396, 760, 304]);
    assert.equal(r.dom.root.dataset.sceneState, "still");
  });
  it("keeps a big screen inside the limit", () => {
    const r = rig();
    r.scene.update(day(608), env({ vw: 2560, vh: 1440 }));
    const bytes = Number(r.dom.root.dataset.sceneBytes);
    assert.ok(bytes > 0 && bytes <= REST_BYTES, String(bytes));
  });
  it("holds nothing after destroy, and no timer draws", () => {
    const r = rig();
    r.scene.update(day(608), env());
    r.scene.update(day(609), env());
    const el = r.dom.children[0];
    r.scene.destroy();
    assert.deepEqual([el.width, el.height, r.dom.children.length, r.dom.root.dataset.sceneBytes, r.freed()], [0, 0, 0, "0", 1]);
    const n = r.drawn.length;
    r.run(2000);
    assert.equal(r.drawn.length, n);
  });
  it("gives up once when a timer's draw throws, and holds nothing", () => {
    let n = 0;
    const r = rig({ draw: () => { if (++n > 1) throw new Error("no"); } });
    r.scene.update(day(608), env());
    assert.doesNotThrow(() => r.run(1000));
    assert.equal(r.failed(), 1);
    assert.deepEqual([r.dom.children.length, r.dom.made.every((c) => c.width === 0)], [0, true]);
    r.scene.update(day(609), env());
    assert.equal(r.failed(), 1);
  });
  it("gives up when getContext is null", () => {
    const r = rig();
    const create = r.dom.doc.createElement;
    r.dom.doc.createElement = () => Object.assign(create(), { getContext: () => null }) as never;
    r.scene.update(day(608), env());
    assert.equal(r.failed(), 1);
  });
});

describe("time", () => {
  it("works the seconds out between updates, and stops at 60 when the tick is late", () => {
    const r = rig();
    r.scene.update(day(608, 59), env());
    r.run(500);
    assert.ok(r.last().sec > 59.3 && r.last().sec < 59.6, String(r.last().sec));
    r.run(3000);
    assert.equal(r.last().sec, 60);
    assert.equal(r.last().m, "08");
  });
  it("rests at the face's own pace, and an update that changes nothing draws nothing and moves no timer", () => {
    const r = rig();
    r.scene.update(day(608), env());
    r.run(40);
    r.scene.update(day(608), env());
    assert.equal(r.drawn.length, 1);
    r.run(40);
    assert.equal(r.drawn.length, 2, "the 66 ms picture was not put back by the update");
  });
  it("plays the next minute, from the one on screen, then rests", () => {
    const r = rig();
    r.scene.update(day(608), env());
    r.scene.update(day(609), env());
    assert.deepEqual([r.last().t, r.last().from], [0, "08"]);
    assert.equal(r.dom.root.dataset.sceneState, "changing");
    r.run(700);
    assert.ok(r.last().t > 600 && r.last().t < 1450);
    r.scene.update(day(609, 1), env());
    assert.ok(r.frames() > 0, "the change goes on");
    r.run(900);
    assert.deepEqual([r.last().t, r.last().from, r.last().m], [Infinity, null, "09"]);
    assert.equal(r.dom.root.dataset.sceneState, "still");
  });
  const whole = (name: string, then: (r: ReturnType<typeof rig>) => void, m = "09") =>
    it(`draws the whole time after ${name}`, () => {
      const r = rig();
      r.scene.update(day(608), env());
      then(r);
      assert.deepEqual([r.last().t, r.last().from, r.last().m], [Infinity, null, m]);
      assert.equal(r.dom.root.dataset.sceneState, "still");
    });
  whole("a skipped minute", (r) => r.scene.update(day(610), env()), "10");
  whole("a wake", (r) => {
    r.scene.update(day(608), env({ hidden: true }));
    r.scene.update(day(609), env());
  });
  whole("a resize", (r) => r.scene.update(day(609), env({ vw: 1024, vh: 768 })));
  whole("a dpr change in mid-strike", (r) => {
    r.scene.update(day(609), env());
    r.scene.update(day(609), env({ dpr: 1 }));
  });
  whole("a minute under a sheet", (r) => r.scene.update(day(609), env({ blocked: true })));
  whole("a minute under reduced motion", (r) => r.scene.update(day(609), env({ reduced: true })));
  it("stops moving when blocked, and steps to the current second when unblocked", () => {
    const r = rig();
    r.scene.update(day(608), env());
    r.scene.update(day(608, 5), env({ blocked: true }));
    const n = r.drawn.length;
    r.run(1000);
    assert.equal(r.drawn.length, n);
    r.scene.update(day(608, 30), env());
    assert.equal(r.last().sec, 30);
    r.run(200);
    assert.ok(r.drawn.length > n + 1, "resting again");
  });
  it("draws nothing while hidden", () => {
    const r = rig();
    r.scene.update(day(608), env({ hidden: true }));
    r.run(500);
    r.scene.update(day(609), env({ hidden: true }));
    assert.equal(r.drawn.length, 0);
    r.scene.update(day(609), env());
    assert.equal(r.last().m, "09");
    r.scene.update(day(609), env({ hidden: true }));
    const n = r.drawn.length;
    r.run(1000);
    assert.equal(r.drawn.length, n);
  });
  it("draws new weather at once when the face is still, and with the next picture when it moves", () => {
    const wet = day(608, 0, { word: "rain" });
    const still = rig({ next: () => Infinity });
    still.scene.update(day(608), env());
    still.scene.update(wet, env());
    assert.equal(still.last().state.sky, "rain");
    const moving = rig();
    moving.scene.update(day(608), env());
    moving.scene.update(wet, env());
    assert.equal(moving.drawn.length, 1);
    moving.run(80);
    assert.equal(moving.last().state.sky, "rain");
  });
  it("plays a night flip once", () => {
    const r = rig();
    r.scene.update(day(608), env());
    r.scene.update(day(608), env({ night: true }));
    assert.deepEqual([r.last().t, r.last().state.night], [0, true]);
  });
});

describe("tap and stats", () => {
  it("draws the new time at once when tapped in mid-strike", () => {
    const r = rig();
    r.scene.update(day(608), env());
    r.scene.update(day(609), env());
    r.run(200);
    r.scene.finish();
    assert.deepEqual([r.last().t, r.last().m, r.dom.root.dataset.sceneState], [Infinity, "09", "still"]);
    r.run(100);
    assert.equal(r.last().t, Infinity);
  });
  it("has the frames of the last change", () => {
    const r = rig();
    r.scene.update(day(608), env());
    assert.equal(r.scene.stats(), null);
    r.scene.update(day(609), env());
    r.sleep(0);
    r.run(2000);
    const s = r.scene.stats()!;
    assert.ok(s.frames > 50 && s.fps > 50 && s.longestMs <= 32, JSON.stringify(s));
  });
});

describe("destroy", () => {
  const changed = () => {
    const r = rig();
    r.scene.update(day(608), env());
    r.scene.update(day(609), env());
    r.run(2000);
    r.scene.update(day(610), env());
    r.scene.finish();
    return r;
  };
  it("cancels the stats frame a finished change queued", () => {
    const r = changed();
    assert.equal(r.frames(), 1);
    r.scene.destroy();
    assert.equal(r.frames(), 0);
  });
  it("leaves the driver dead: a later update draws nothing", () => {
    const r = rig();
    r.scene.update(day(608), env());
    r.scene.destroy();
    r.scene.update(day(609), env({ vw: 1024, vh: 768 }));
    assert.deepEqual([r.drawn.length, r.dom.children.length], [1, 0]);
  });
  it("does nothing the second time", () => {
    const r = rig();
    r.scene.update(day(608), env());
    r.scene.destroy();
    r.scene.destroy();
    assert.equal(r.freed(), 1);
  });
});

describe("the night flip", () => {
  // Faces as Heron and Cursor: a 4 s fade when night flips, a 1.45 s change for a day minute.
  const face = { span: (S: LiveState, P: LiveState) => (S.calm ? 0 : S.night !== P.night ? 4000 : S.night ? 0 : 1450), next: () => 60_000 };
  const night = env({ night: true });
  const flip = (e: Partial<SceneEnv> = {}) => {
    const r = rig(face);
    r.scene.update(day(608), env());
    r.scene.update(day(608), { ...night, ...e });
    return r;
  };
  const state = (r: ReturnType<typeof rig>) => r.dom.root.dataset.sceneState;

  it("runs one 4 s change, then rests until the face's own next tick", () => {
    const r = flip();
    assert.equal(state(r), "changing");
    r.run(3900);
    assert.equal(state(r), "changing");
    r.run(200);
    assert.equal(state(r), "still");
    r.run(100);
    assert.equal(r.frames(), 0);
  });
  it("lets a running minute change end first, then fades, with no other update", () => {
    const r = rig(face);
    r.scene.update(day(608), env());
    r.scene.update(day(609), env());
    r.run(200);
    r.scene.update(day(609), night);
    assert.equal(r.last().state.night, false, "the strike is not cut");
    r.run(1300);
    assert.deepEqual([state(r), r.last().state.night, r.last().from], ["changing", true, "09"]);
    r.run(4100);
    assert.deepEqual([state(r), r.last().t, r.last().state.night], ["still", Infinity, true]);
  });
  it("lets a minute land inside the fade, at night and at dawn", () => {
    for (const to of [true, false]) {
      const r = rig(face);
      r.scene.update(day(608), env({ night: !to }));
      r.scene.update(day(608), env({ night: to }));
      r.run(1000);
      r.scene.update(day(609), env({ night: to }));
      r.run(16);
      assert.equal(state(r), "changing");
      assert.deepEqual([r.last().m, r.last().state.night], ["09", to]);
      assert.ok(r.last().t > 900 && r.last().t < 1100, `the fade runs on: ${r.last().t}`);
    }
  });
  it("swaps once under reduced motion, under a sheet, and out of hidden", () => {
    for (const e of [{ reduced: true }, { blocked: true }]) {
      const r = flip(e);
      assert.deepEqual([state(r), r.drawn.length, r.last().state.night], ["still", 2, true]);
    }
    const r = flip({ hidden: true });
    assert.equal(r.drawn.length, 1);
    r.scene.update(day(608), night);
    assert.deepEqual([state(r), r.drawn.length, r.last().state.night], ["still", 2, true]);
  });
  it("swaps when a sheet was open at the flip", () => {
    const r = rig(face);
    r.scene.update(day(608), env({ blocked: true }));
    r.scene.update(day(608), night);
    assert.deepEqual([state(r), r.last().state.night], ["still", true]);
  });
  it("stays in the night form through a wake and back to rest, with no second fade", () => {
    const r = rig(face);
    r.scene.update(day(1380), night);
    r.scene.update(day(1380), { ...night, blocked: true });
    r.scene.update(day(1381), { ...night, blocked: true });
    r.scene.update(day(1381), night);
    assert.equal(state(r), "still");
    assert.ok(r.drawn.every((d) => d.state.night), "no day colour in any frame");
    assert.equal(r.last().m, "01");
  });
  it("draws the night form first when opened at night", () => {
    const r = rig(face);
    r.scene.update(day(1380), night);
    assert.deepEqual([state(r), r.drawn.length, r.last().state.night], ["still", 1, true]);
  });
});

describe("a face that loads a picture", () => {
  /** A load the test settles by hand; `held` makes it answer null, as a face with its picture does. */
  const loader = () => {
    let done!: () => void, fail!: () => void;
    const p = new Promise<void>((ok, no) => ((done = ok), (fail = () => no(new Error("no picture")))));
    const l = { p, done, fail, calls: 0, held: false };
    return l;
  };
  const withLoad = (l: ReturnType<typeof loader>, over: Partial<LiveSpec> = {}) =>
    rig({ next: () => Infinity, load: () => (l.calls++, l.held ? null : l.p), ...over });
  const flush = () => new Promise((done) => setImmediate(done));

  it("is asked after the first picture, and draws once more when it lands, at night with no next tick", async () => {
    const l = loader();
    const r = withLoad(l);
    r.scene.update(day(1320), env({ night: true }));
    assert.equal(r.drawn.length, 1, "the time does not wait");
    assert.equal(l.calls, 1);
    r.scene.update(day(1320), env({ night: true }));
    l.held = true;
    l.done();
    await flush();
    assert.equal(r.drawn.length, 2, "one repaint, though two updates saw the same load");
    assert.equal(r.last().t, Infinity);
  });
  it("swallows a failed load and asks again at the next update", async () => {
    const l = loader();
    const r = withLoad(l);
    r.scene.update(day(608), env());
    l.fail();
    await flush();
    assert.deepEqual([r.drawn.length, r.failed()], [1, 0]);
    r.scene.update(day(609), env());
    assert.equal(l.calls, 2);
  });
  for (const [name, then] of [
    ["destroyed", (r: ReturnType<typeof rig>) => r.scene.destroy()],
    ["hidden", (r: ReturnType<typeof rig>) => r.scene.update(day(608), env({ hidden: true }))],
    ["mid-change", (r: ReturnType<typeof rig>) => r.scene.update(day(609), env())],
  ] as const) {
    it(`draws nothing when it lands ${name}`, async () => {
      const l = loader();
      const r = withLoad(l);
      r.scene.update(day(608), env());
      then(r);
      const n = r.drawn.length;
      l.done();
      await flush();
      assert.equal(r.drawn.length, n);
    });
  }
  it("is not asked while hidden", () => {
    const l = loader();
    const r = withLoad(l);
    r.scene.update(day(608), env({ hidden: true }));
    assert.equal(l.calls, 0);
  });
  it("hands the face the month of the host's date", () => {
    const r = rig();
    r.scene.update(day(608), env());
    assert.equal(r.last().state.month, 1);
  });
});
