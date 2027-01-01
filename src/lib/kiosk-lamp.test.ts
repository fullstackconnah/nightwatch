import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";
import { HOLD_MS, PRESS_MS, STUCK_MS, dropHold, gestureBusy, pressTimer, lampQueue, kelvinHs, lampColour, lampDelays, lampGesture, liveHolds, shownLight, type Gesture, type GestureEvent, type Hold } from "./kiosk-lamp.ts";
import { lampLight } from "./sunroom-light.ts";

const W = 200; // key width: 2 px a point
const run = (events: GestureEvent[]) => {
  let g: Gesture | undefined;
  const effects: string[] = [];
  for (const e of events) {
    const [next, out] = lampGesture(g, e);
    g = next;
    for (const f of out) effects.push("pct" in f ? `${f.type} ${f.pct}` : f.type);
  }
  return { g: g!, effects, of: (type: string) => effects.filter((f) => f.split(" ")[0] === type) };
};
const down = (level = 62, x = 100, y = 100, id = 1): GestureEvent => ({ type: "down", id, x, y, width: W, level, dimmable: true });
const move = (x: number, y = 100, id = 1): GestureEvent => ({ type: "move", id, x, y });
const up: GestureEvent = { type: "up", id: 1 };
const click: GestureEvent = { type: "click", keyboard: false };
const rest: GestureEvent = { type: "rest" };
/** A slide from `level` that ends `points` further on (the 8 px start is on top). */
const slide = (level: number, points: number) => [down(level), move(100 + Math.sign(points) * 8 + points * 2)];

describe("D: tap", () => {
  it("toggles once, and 6 px of wobble is still a tap", () => {
    assert.deepEqual(run([down(), move(106, 104), up, click]).effects, ["disarm", "toggle"]);
  });
  it("a click after a slide is swallowed; the next tap and a keyboard click are not", () => {
    assert.equal(run([...slide(62, 20), up, click]).of("toggle").length, 0);
    assert.equal(run([...slide(62, 20), up, down(), up, click]).of("toggle").length, 1);
    assert.equal(run([...slide(62, 20), up, { type: "click", keyboard: true }]).of("toggle").length, 1);
  });
  it("a tap drops a slide write still waiting", () => {
    assert.equal(run([...slide(62, 20), up, down(), up, click, rest]).of("write").length, 0);
  });
});

describe("E: slide", () => {
  it("starts from the level it had: 62 to 82 writes 82, and touching never jumps", () => {
    assert.deepEqual(run([down(62), move(108)]).of("ask"), ["ask 62"]);
    assert.deepEqual(run([...slide(62, 20), up, rest]).of("write"), ["write 82"]);
    assert.deepEqual(run([...slide(62, -20), up, rest]).of("write"), ["write 42"]);
  });
  it("stops at 100, and far left gives 1, never off", () => {
    assert.deepEqual(run([...slide(62, 90), rest]).of("write"), ["write 100"]);
    assert.deepEqual(run([...slide(62, -90), rest]).of("write"), ["write 1"]);
  });
  it("20 moves give one write", () => {
    const moves = Array.from({ length: 20 }, (_, i) => move(108 + i * 2));
    assert.deepEqual(run([down(34), ...moves, up, rest]).of("write"), ["write 53"]);
  });
});

describe("F: cancel", () => {
  for (const [name, events] of [
    ["up or down first", [down(), move(103, 112), move(160, 112), up, click]],
    ["pointercancel", [down(), { type: "cancel", id: 1 }, click]],
    ["a cancel mid-slide", [...slide(62, 20), { type: "cancel", id: 1 }, rest, click]],
    ["unmount mid-slide", [...slide(62, 20), { type: "cancel" }, rest]],
  ] as [string, GestureEvent[]][]) {
    it(`${name} sends nothing`, () => {
      const r = run(events);
      assert.deepEqual([...r.of("write"), ...r.of("toggle")], []);
    });
  }
  it("a scroll that starts on the key leaves an earlier slide's write waiting", () => {
    assert.deepEqual(run([...slide(62, 20), up, down(), { type: "cancel", id: 1 }, rest]).of("write"), ["write 82"]);
  });
  it("a cancel mid-slide gives the real value back", () => {
    assert.equal(run([...slide(62, 20), { type: "cancel", id: 1 }]).of("revert").length, 1);
  });
  it("ignores a second finger", () => {
    const r = run([down(62), down(10, 20, 20, 2), move(190, 100, 2), { type: "up", id: 2 }, move(148), up, rest]);
    assert.deepEqual(r.of("write"), ["write 82"]);
  });
});

describe("G: an off light", () => {
  it("sliding right turns it on, counting from 1", () => {
    assert.deepEqual(run([down(0), move(110)]).of("ask"), ["ask 1"]);
    assert.deepEqual(run([...slide(0, 40), rest]).of("write"), ["write 40"]);
  });
  it("sliding left does nothing and sends nothing", () => {
    const r = run([...slide(0, -40), up, rest, click]);
    assert.deepEqual(r.effects.filter((f) => /ask|write|toggle/.test(f)), []);
    assert.equal(run(slide(0, -40)).g.level, null);
  });
});

describe("H: rests", () => {
  it("holds at 25, 50 and 75 within 2 points: 76 rests at 75", () => {
    for (const r of [25, 50, 75]) {
      for (const at of [r - 2, r + 1, r + 2]) {
        const done = run([...slide(40, at - 40)]);
        assert.deepEqual([done.of("ask"), done.g.rest], [[`ask ${r}`], r], `${at}`);
      }
    }
    assert.deepEqual(run(slide(40, 38)).of("ask"), ["ask 78"]);
  });
  it("arrow keys step by 1 and never hold", () => {
    assert.deepEqual(run([{ type: "key", pct: 76 }, rest]).effects, ["ask 76", "arm", "write 76"]);
  });
});

describe("a light that cannot dim", () => {
  it("ignores a sideways slide", () => {
    assert.deepEqual(run([{ ...down(), dimmable: false } as GestureEvent, move(160), up]).of("ask"), []);
  });
});

const light = (patch = {}) => ({ entityId: "light.a", name: "A", on: true, brightnessPct: 62 as number | null, available: true, dimmable: true, ...patch });
const hold = (patch: Partial<Hold> = {}): Hold => ({ seq: 1, on: true, pct: 82, at: 1000, ...patch });
const live = (h: Hold, l = light(), now = 1000, held: string[] = []) => "light.a" in liveHolds({ "light.a": h }, [l], new Set(held), now);

describe("K: showing what was asked", () => {
  it("is held until the feed agrees, a slide to within 1 point", () => {
    assert.equal(live(hold()), true);
    assert.equal(live(hold(), light({ brightnessPct: 80 })), true);
    assert.equal(live(hold(), light({ brightnessPct: 81 })), false);
    assert.equal(live(hold({ on: false, pct: undefined })), true);
    assert.equal(live(hold({ on: false, pct: undefined }), light({ on: false, brightnessPct: null })), false);
  });
  it("is released at 9 s", () => {
    assert.equal(HOLD_MS, 9000);
    assert.equal(live(hold(), light(), 9999), true);
    assert.equal(live(hold(), light(), 10000), false);
  });
  it("a key under a finger is never released", () => {
    assert.equal(live(hold(), light({ brightnessPct: 82 }), 20000, ["light.a"]), true);
  });
  it("shows the asked state, not a level half way through a fade", () => {
    assert.deepEqual(shownLight(light({ brightnessPct: 30 }), hold({ on: false, pct: undefined })), light({ on: false, brightnessPct: null }));
    assert.equal(shownLight(light({ brightnessPct: 30 }), hold()).brightnessPct, 82);
    assert.deepEqual(shownLight(light(), undefined), light());
  });
  it("an older failed write does not drop a newer hold", () => {
    const holds = { "light.a": hold({ seq: 2 }) };
    assert.equal(dropHold(holds, "light.a", 1), holds);
    assert.deepEqual(dropHold(holds, "light.a", 2), {});
  });
});

describe("P: lights go dark in turn", () => {
  const lamps = (on: boolean[]) => on.map((v, i) => ({ id: `${i}`, on: v, x: 100 * (on.length - i) }));
  it("starts them left to right, 90 ms apart for three", () => {
    assert.deepEqual(lampDelays(new Set(["0", "1", "2"]), lamps([false, false, false])), { "2": 0, "1": 90, "0": 180 });
  });
  it("closes the gap so six take 270 ms", () => {
    const all = new Set(["0", "1", "2", "3", "4", "5"]);
    assert.equal(lampDelays(all, lamps(Array(6).fill(false)))["0"], 270);
  });
  it("delays nothing for one lamp, and none that stays on", () => {
    assert.deepEqual(lampDelays(new Set(["0"]), lamps([false])), {});
    assert.deepEqual(Object.keys(lampDelays(new Set(["0", "1", "2"]), lamps([true, false, false]))).sort(), ["1", "2"]);
  });
});

describe("N: lamp colour", () => {
  const lum = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  it("pins the luminance over every hue and strength, day and night", () => {
    for (let h = 0; h < 360; h++) for (const s of [0, 50, 100]) {
      assert.ok(Math.abs(lum(lampLight(h, s, false)) - 0.52) <= 0.01, `day ${h} ${s}`);
      assert.ok(Math.abs(lum(lampLight(h, s, true)) - 0.062) <= 0.01, `night ${h} ${s}`);
    }
  });
  it("a white lamp uses its warmth: 2700 K is amber, 6500 K is nearly white", () => {
    const [h, s] = kelvinHs(2700);
    assert.ok(h > 20 && h < 40 && s > 55, `${h} ${s}`);
    assert.ok(kelvinHs(6500)[1] < 5);
  });
  it("picks hue, then warmth, then nothing; a group uses its first available member", () => {
    const hue = { colour: { h: 200, s: 80 }, colourMode: "hs" };
    const white = { colour: { h: 30, s: 60 }, colourMode: "color_temp", kelvin: { min: 2000, max: 6500, now: 2700 } };
    assert.deepEqual(lampColour(light(hue)), [200, 80]);
    assert.deepEqual(lampColour(light(white)), kelvinHs(2700));
    assert.equal(lampColour(light()), null);
    const members = [{ entityId: "light.x", name: "x", available: false, ...white }, { entityId: "light.y", name: "y", available: true, ...hue }];
    assert.deepEqual(lampColour(light({ ...white, members })), [200, 80]);
  });
});

describe("S1: one send at a time per light", () => {
  const flush = () => new Promise((r) => setImmediate(r));
  const setup = () => {
    const push = lampQueue();
    const started: string[] = [];
    const ends: Record<string, { ok: () => void; fail: () => void }> = {};
    const send = (id: string, name: string) =>
      push(id, () => {
        started.push(name);
        return new Promise<void>((ok, fail) => (ends[name] = { ok: () => ok(), fail: () => fail(new Error(name)) }));
      });
    return { send, started, ends };
  };
  it("the second waits for the first", async () => {
    const q = setup();
    q.send("a", "1");
    q.send("a", "2");
    await flush();
    assert.deepEqual(q.started, ["1"]);
    q.ends["1"].ok();
    await flush();
    assert.deepEqual(q.started, ["1", "2"]);
  });
  it("of three quick sends the middle one is dropped", async () => {
    const q = setup();
    for (const n of ["1", "2", "3"]) q.send("a", n);
    q.ends["1"].ok();
    await flush();
    assert.deepEqual(q.started, ["1", "3"]);
  });
  it("a failed first does not block the next", async () => {
    const q = setup();
    q.send("a", "1");
    q.send("a", "2");
    q.ends["1"].fail();
    await flush();
    assert.deepEqual(q.started, ["1", "2"]);
  });
  it("a hung first stops blocking after 5 s, and its late end starts nothing twice", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const q = setup();
      q.send("a", "1");
      q.send("a", "2");
      mock.timers.tick(STUCK_MS - 1);
      assert.deepEqual(q.started, ["1"]);
      mock.timers.tick(1);
      assert.deepEqual(q.started, ["1", "2"]);
      q.send("a", "3");
      q.ends["1"].ok();
      await flush();
      assert.deepEqual(q.started, ["1", "2"]);
      q.ends["2"].ok();
      await flush();
      assert.deepEqual(q.started, ["1", "2", "3"]);
    } finally {
      mock.timers.reset();
    }
  });
  it("two lights do not wait for each other", () => {
    const q = setup();
    q.send("a", "1");
    q.send("b", "2");
    assert.deepEqual(q.started, ["1", "2"]);
  });
});

describe("S3: a lamp drops out", () => {
  it("is busy mid-slide or with a write waiting; cancel sends nothing and the next touch works", () => {
    const sliding = run(slide(62, 20)).g;
    assert.ok(gestureBusy(sliding));
    assert.ok(gestureBusy(run([...slide(62, 20), up]).g));
    assert.ok(!gestureBusy(undefined));
    assert.ok(!gestureBusy(run([down(), up, click]).g));
    const dropped = run([...slide(62, 20), { type: "cancel" }]);
    assert.ok(!gestureBusy(dropped.g));
    const after = run([...slide(62, 20), { type: "cancel" }, rest, down(), up, click]);
    assert.equal(after.of("write").length, 0);
    assert.equal(after.of("toggle").length, 1);
  });
});

describe("A: hold", () => {
  const hold: GestureEvent = { type: "hold" };
  const dull = (): GestureEvent => ({ ...down(), dimmable: false }) as GestureEvent;
  it("opens the sheet while the finger is down; the release and its click then do nothing", () => {
    assert.deepEqual(run([down(), hold]).effects, ["open"]);
    assert.deepEqual(run([down(), hold, up, click]).effects, ["open"]);
  });
  it("fires at 500 ms and not at 499", () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    let fired = 0;
    pressTimer(() => fired++);
    mock.timers.tick(499);
    assert.equal(fired, 0);
    mock.timers.tick(1);
    assert.equal(fired, 1);
    pressTimer(() => fired++)();
    mock.timers.tick(600);
    assert.equal(fired, 1);
    mock.timers.reset();
    assert.equal(PRESS_MS, 500);
  });
  it("7 px in any direction still holds; 8 px cancels it", () => {
    for (const [x, y] of [[107, 100], [93, 100], [100, 107], [100, 93]]) assert.deepEqual(run([down(), move(x, y), hold]).of("open"), ["open"], `${x},${y}`);
    for (const [x, y] of [[108, 100], [92, 100], [100, 108], [100, 92], [107, 107], [94, 94]]) assert.deepEqual(run([down(), move(x, y), hold]).of("open"), [], `${x},${y}`);
  });
  it("8 px sideways cancels it on a light that cannot dim, and moving back does not restore it", () => {
    assert.deepEqual(run([dull(), move(108), hold]).of("open"), []);
    assert.deepEqual(run([dull(), move(160), move(100), hold]).of("open"), []);
    assert.deepEqual(run([dull(), move(107), hold]).of("open"), ["open"]);
  });
  it("cannot fire once dimming, on an off light slid left too", () => {
    assert.deepEqual(run([down(), move(120), move(120), hold]).of("open"), []);
    assert.deepEqual(run([down(0), move(80), hold]).of("open"), []);
  });
  it("up, pointercancel and unmount cancel it", () => {
    assert.deepEqual(run([down(), up, hold]).of("open"), []);
    assert.deepEqual(run([down(), { type: "cancel", id: 1 }, hold]).of("open"), []);
    assert.deepEqual(run([down(), { type: "cancel" }, hold]).of("open"), []);
  });
  it("ignores a second finger", () => {
    assert.deepEqual(run([down(), down(62, 150, 100, 2), move(160, 100, 2), hold]).of("open"), ["open"]);
  });
  it("the next tap after a hold toggles", () => {
    assert.equal(run([down(), hold, up, click, down(), up, click]).of("toggle").length, 1);
    // A release that never produced a click.
    assert.equal(run([down(), hold, up, down(), up, click]).of("toggle").length, 1);
  });
});

describe("B and D: hold beside a waiting write, and an unavailable lamp", () => {
  const hold: GestureEvent = { type: "hold" };
  const gone = (): GestureEvent => ({ ...down(), available: false }) as GestureEvent;
  it("slide, release, press again and hold: the level is sent once and the sheet opens", () => {
    const r = run([...slide(62, 20), up, down(82), hold, rest, up, click, rest]);
    assert.deepEqual(r.of("write"), ["write 82"]);
    assert.deepEqual(r.of("open"), ["open"]);
    assert.equal(r.of("disarm").length, 0);
  });
  it("a hold on an unavailable lamp opens; tap, slide and keyboard send nothing", () => {
    assert.deepEqual(run([gone(), hold]).of("open"), ["open"]);
    assert.deepEqual(run([gone(), up, { type: "click", keyboard: false, available: false }]).effects, []);
    assert.deepEqual(run([gone(), move(160), up, { type: "click", keyboard: false, available: false }, rest]).effects, []);
    assert.deepEqual(run([{ type: "click", keyboard: true, available: false }]).effects, []);
  });
});
