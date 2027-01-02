// W1a: every shipped face against a stand-in canvas, over the skies, times and worst strings.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SceneDay, SceneSky } from "../../../lib/kiosk-scene-day.ts";
import { createScene, fitStage, REST_BYTES, type WildFace } from "./engine.ts";
import { blindsFace } from "./faces/blinds.ts";
import { standInContext, standInDom, standInPath2D, type Call } from "./stand-in.ts";

standInPath2D();
const FACES: [string, WildFace][] = [["blinds", blindsFace("Barlow")]];
const SKIES: SceneSky[] = ["clear", "partly", "cloudy", "rain", "fog", "storm", "snow"];
const TIMES = ["1:11", "4:47", "9:59", "10:00", "12:59", "1:00", "00:34"];
const CHANGE_BYTES = 64e6;

const day = (time: string, over: Partial<SceneDay> = {}): SceneDay => {
  const [h, m] = time.split(":");
  return {
    h, m, per: "PM", date: new Date(2026, 8, 30), minute: Number(h) * 60 + Number(m), dark: false, sun01: 0.5, elevation: 60,
    sky: "clear", windy: false, temp: "\u221212°", word: "clear", ...over,
  };
};
const texts = (calls: Call[]) => calls.filter((c) => c.name === "fillText").map((c) => String(c.args[0]));

for (const [name, face] of FACES) {
  describe(`${name} draws every day`, () => {
    it("takes all skies, windy or not, day and night, the times and the worst strings without NaN", () => {
      const view = fitStage(1180, 820).view;
      for (const sky of SKIES)
        for (const windy of [false, true])
          for (const dark of [false, true])
            for (const time of TIMES)
              for (const over of [{}, { temp: "104°" }, { temp: null, word: null }]) {
                const d = day(time, { sky, windy, dark, elevation: dark ? -20 : 60, ...over });
                for (const layer of face.layers(d)) if (!layer.change) face.draw(layer.id, standInContext(), d, view);
              }
    });
    it("stays inside the byte limits at rest and in a change", () => {
      for (const [vw, vh, dpr] of [[1180, 820, 2], [1024, 768, 2], [1366, 1024, 2], [2560, 1440, 1]]) {
        const dom = standInDom();
        let time = 0;
        let queue: ((t: number) => void)[] = [];
        let failed = false;
        const scene = createScene({
          root: dom.root as unknown as HTMLElement, doc: dom.doc as unknown as Document, face,
          raf: (cb) => queue.push(cb), caf: () => void (queue = []), now: () => time, onFail: () => (failed = true),
        });
        const env = { vw, vh, dpr, hidden: false, blocked: false, reduced: false };
        scene.update(day("9:59"), env);
        assert.ok(Number(dom.root.dataset.sceneBytes) <= REST_BYTES, `rest ${dom.root.dataset.sceneBytes}`);
        scene.update(day("10:00", { minute: 600 }), env);
        assert.equal(dom.root.dataset.sceneState, "changing");
        assert.ok(Number(dom.root.dataset.sceneBytes) <= CHANGE_BYTES, `change ${dom.root.dataset.sceneBytes}`);
        const made = dom.made.length;
        while (queue.length) {
          time += 16;
          queue.splice(0).forEach((cb) => cb(time));
        }
        assert.equal(dom.made.length, made, "no new canvas on a drawn frame");
        assert.equal(dom.root.dataset.sceneState, "still");
        assert.equal(failed, false);
        scene.destroy();
      }
    });
  });
}

describe("blinds words and cat", () => {
  const face = FACES[0][1];
  const view = fitStage(1180, 820).view;
  const draw = (id: string, over: Partial<SceneDay> = {}) => {
    const calls: Call[] = [];
    face.draw(id, standInContext(calls), day("10:08", over), view);
    return calls;
  };
  it("writes the date, temperature, word and am/pm, the minus as a bar", () => {
    const calls = draw("front");
    assert.deepEqual(texts(calls), ["12° clear  PM", "Wednesday 30 September"]);
    assert.ok(calls.some((c) => c.name === "fillRect" && c.args[3] === 5), "a drawn minus");
    assert.ok(texts(calls).every((t) => !t.includes("\u2212")), "the font has no minus");
  });
  it("leaves out a missing temperature and word", () => {
    assert.deepEqual(texts(draw("front", { temp: null, word: null })), ["PM", "Wednesday 30 September"]);
  });
  it("steps the date down beside a long condition", () => {
    const long = "thunderstorm with heavy hail and more besides";
    assert.equal(texts(draw("front", { word: long }))[1], "Wed 30 Sep");
  });
  it("keeps the cat beside the last digit and its tail below every digit", () => {
    for (const id of ["front", "tail"]) {
      const calls = draw(id);
      const seat = calls.find((c) => c.name === "translate")!.args as number[];
      const scale = calls.find((c) => c.name === "scale")!.args as number[];
      // Digit ink ends at x 1137 (the 2's foot, h:mm with two hour digits) and y 652.5.
      // The head and ears reach 48 u each side of the seat; the tail rises to about -108.
      if (id === "front") assert.ok(seat[0] - 48 * scale[1] >= 1137, "head clears the ink");
      else assert.ok(seat[1] - 108 * scale[1] > 652.5, "tail top");
    }
  });
  it("draws no new canvas and no tail outside its own layer", () => {
    assert.equal(draw("front").filter((c) => c.name === "bezierCurveTo").length > 0, true);
    assert.ok(!draw("front").some((c) => c.name === "set lineCap" && c.args[0] === "round"));
    assert.ok(draw("tail").some((c) => c.name === "set lineCap" && c.args[0] === "round"));
  });
});

// W1b G, from the finish review: rooms away, not close up.
describe("blinds cat rim, storm spikes and cloud", () => {
  const face = FACES[0][1];
  const view = fitStage(1180, 820).view;
  const draw = (id: string, over: Partial<SceneDay>) => {
    const calls: Call[] = [];
    face.draw(id, standInContext(calls), day("10:08", over), view);
    return calls;
  };
  const rimmed = (calls: Call[]) => calls.some((c) => c.name === "set lineWidth" && c.args[0] === 1 / 0.448);
  it("rims the cat by day in the light slat colour, and not on a dry night", () => {
    const calls = draw("front", {});
    assert.ok(rimmed(calls));
    assert.ok(calls.some((c) => c.name === "set strokeStyle" && c.args[0] === "#ff9a00"));
    assert.ok(!rimmed(draw("front", { dark: true })));
    assert.ok(rimmed(draw("front", { dark: true, sky: "storm" })));
  });
  it("draws no rim line across the sill, and rims the tail like the body", () => {
    for (const [over, ink] of [[{}, "#ff9a00"], [{ dark: true }, "#80561f"]] as const) {
      const calls = draw("front", over);
      const foot = calls.findIndex((c) => c.name === "bezierCurveTo" && c.args[4] === 62 && c.args[5] === 0);
      assert.ok(foot > 0);
      assert.notEqual(calls[foot + 1].name, "closePath");
      const tail = draw("tail", over);
      assert.ok(tail.some((c) => c.name === "set strokeStyle" && c.args[0] === ink), ink);
      assert.equal(tail.filter((c) => c.name === "stroke").length, 2);
    }
  });
  // The body's own points: lineTo below the neck (the head's are above -150).
  const flank = (sky: SceneSky) =>
    draw("front", { sky }).filter((c) => c.name === "lineTo" && Number(c.args[1]) > -150).map((c) => c.args as [number, number]);
  it("furs both flanks of a storm cat as part of its outline, and of no other", () => {
    for (const sky of SKIES) if (sky !== "storm") assert.equal(flank(sky).length, 0, sky);
    const fur = flank("storm");
    for (const [side, points] of [[-1, 12], [1, 11]]) assert.equal(fur.filter(([x]) => x * side > 0).length, points, `side ${side}`);
    assert.ok(fur.every(([, y]) => y <= 0), "nothing below the sill");
    assert.ok(fur.every(([x]) => x >= -95 && x <= 85), "inside FRONT and no nearer the digits");
    const calls = draw("front", { sky: "storm" });
    assert.ok(calls.findLastIndex((c) => c.name === "lineTo" && Number(c.args[1]) > -150) < calls.findIndex((c) => c.name === "fill"));
  });
  it("puffs the tail to 28 u only in a storm", () => {
    for (const sky of SKIES) {
      const widths = draw("tail", { sky }).filter((c) => c.name === "set lineWidth").map((c) => c.args[0]);
      const w = sky === "storm" ? 28 : 19;
      assert.deepEqual(widths, [w + 1 / 0.448, w - 1 / 0.448], sky);
    }
  });
  it("covers the body rim at the root of the tail", () => {
    for (const sky of SKIES) {
      const calls = draw("front", { sky });
      const patch = calls.findIndex((c) => c.name === "fillRect" && c.args[0] === 58 && c.args[1] === -19);
      assert.ok(patch > calls.findIndex((c) => c.name === "stroke"), sky);
      const [, top, , height] = calls[patch].args as number[];
      assert.ok(top <= -19 && top + height >= 0, "down to the sill, or a hook of rim shows under the tail");
    }
  });
  it("draws no cloud blot on the wall: at some time it always sat on a 1", () => {
    assert.equal(draw("wall", { sky: "partly", windy: true }).filter((c) => c.name === "ellipse").length, 0);
  });
});
