// W1a: the scene's engine (fit, layers, stop rules, minute change, veil, failure). host.tsx is its React shell.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import type { SceneDay } from "../../../lib/kiosk-scene-day.ts";
import { createScene, fitStage, REST_BYTES, startScene, type LiveFace, type SceneEnv, type WildFace } from "./engine.ts";
import { standInDom } from "./stand-in.ts";
import { fontArrives } from "./kit.ts";

const day = (minute: number, over: Partial<SceneDay> = {}): SceneDay => ({
  h: "10", m: String(minute % 60).padStart(2, "0"), per: "AM", date: new Date(2027, 0, 2), minute, dark: false, sun01: 0.5,
  elevation: 60, sky: "clear", windy: false, temp: "31°", word: "clear", ...over,
});
const env = (over: Partial<SceneEnv> = {}): SceneEnv => ({ vw: 1180, vh: 820, dpr: 2, hidden: false, blocked: false, reduced: false, ...over });

function rig(over: Partial<WildFace> = {}) {
  const dom = standInDom();
  const drawn: string[] = [];
  const frames: number[] = [];
  let queue: ((t: number) => void)[] = [];
  let time = 0;
  let failed = 0;
  const face: WildFace = {
    ms: 1300,
    digitBox: () => [0, 0, 1180, 700],
    flat: () => ({ box: [0, 0, 1, 1], cap: 1, stroke: 1, glyphs: [], dots: [] }),
    layers: () => [
      { id: "wall", px: 2, fixed: true },
      { id: "digits", px: 2, box: [0, 0, 1180, 700] },
      { id: "move", px: 1, change: true },
      { id: "tail", px: 2, box: [1000, 640, 140, 90], live: { frames: [{ transform: "none" }], ms: 2600 } },
    ],
    draw: (id, _g, d) => void drawn.push(`${id} ${d.m}`),
    change: () => ({ frame: (p) => void frames.push(p) }),
    ...over,
  };
  const scene = createScene({
    root: dom.root as unknown as HTMLElement,
    doc: dom.doc as unknown as Document,
    face,
    raf: (cb) => queue.push(cb),
    caf: () => void (queue = []),
    now: () => time,
    onFail: () => failed++,
  });
  const run = (ms: number) => {
    const end = time + ms;
    while (queue.length && time < end) {
      time += 16;
      queue.splice(0).forEach((cb) => cb(time));
    }
  };
  return { scene, dom, drawn, frames, run, failed: () => failed, layers: () => dom.children.map((c) => c.layer) };
}
const liveCount = (r: ReturnType<typeof rig>) => r.dom.animations.filter((a) => a.live).length;

describe("fit", () => {
  it("scales above the 76 px ledge, centred, at the three sizes", () => {
    const a = fitStage(1180, 820);
    assert.equal(a.s.toFixed(3), "0.907");
    assert.equal(fitStage(1024, 768).s.toFixed(3), "0.844");
    assert.equal(fitStage(1366, 1024).s.toFixed(3), "1.156");
    for (const [vw, vh] of [[1180, 820], [1024, 768], [1366, 1024]]) {
      const { s, view } = fitStage(vw, vh);
      assert.ok(Math.abs((view.x1 - view.x0) * s - vw) < 1e-6 && Math.abs(view.y1 * s - vh) < 1e-6, "bleeds to every edge");
      assert.ok(Math.abs(view.x0 + view.x1 - 1180) < 1e-6, "centred");
    }
  });
});

describe("drawing and stopping", () => {
  it("draws every resting layer once and starts the living one", () => {
    const r = rig();
    r.scene.update(day(608), env());
    assert.deepEqual(r.drawn, ["wall 08", "digits 08", "tail 08"]);
    assert.deepEqual(r.layers(), ["wall", "digits", "tail"]);
    assert.equal(liveCount(r), 1);
    assert.equal(r.dom.root.dataset.sceneState, "still");
    assert.ok(Number(r.dom.root.dataset.sceneBytes) <= REST_BYTES);
  });
  it("draws nothing while hidden, then the current minute at once", () => {
    const r = rig();
    r.scene.update(day(608), env({ hidden: true }));
    assert.deepEqual(r.drawn, []);
    r.scene.update(day(608), env());
    r.scene.update(day(608), env({ hidden: true }));
    assert.equal(liveCount(r), 0);
    r.drawn.length = 0;
    r.scene.update(day(609), env({ hidden: true }));
    assert.deepEqual(r.drawn, []);
    r.scene.update(day(609), env());
    assert.equal(r.dom.root.dataset.sceneState, "still");
    assert.deepEqual(r.drawn, ["digits 09", "tail 09"]);
  });
  it("stops the living layer behind the board or a modal and under reduced motion", () => {
    for (const over of [{ blocked: true }, { reduced: true }]) {
      const r = rig();
      r.scene.update(day(608), env());
      r.scene.update(day(608), env(over));
      assert.equal(liveCount(r), 0);
      r.scene.update(day(609), env(over));
      assert.equal(r.dom.root.dataset.sceneState, "still", "swaps at once");
      assert.ok(r.drawn.includes("digits 09"));
    }
  });
});

describe("the minute change", () => {
  it("runs when a sun step lands on the minute tick, and repaints the wall after it", () => {
    const r = rig();
    r.scene.update(day(608), env());
    r.drawn.length = 0;
    r.scene.update(day(609, { sun01: 0.6 }), env());
    assert.equal(r.dom.root.dataset.sceneState, "changing");
    r.run(2000);
    assert.ok(r.drawn.includes("wall 09"), "the slats turned");
  });
  it("cross-fades on a sun step alone, but never cuts a running change for one", () => {
    const r = rig();
    r.scene.update(day(608), env());
    r.scene.update(day(608, { sun01: 0.6 }), env());
    assert.equal(r.dom.root.dataset.sceneState, "veil");
    r.scene.update(day(609, { sun01: 0.6 }), env());
    r.scene.update(day(609, { sun01: 0.7 }), env());
    assert.equal(r.dom.root.dataset.sceneState, "changing");
    r.run(2000);
    r.scene.update(day(609, { sun01: 0.7 }), env());
    assert.equal(r.dom.root.dataset.sceneState, "veil", "the held step fades in after");
  });
  it("gives the face up when digitBox throws", () => {
    const r = rig({ digitBox: () => { throw new Error("box"); } });
    r.scene.update(day(608), env());
    assert.equal(r.failed(), 1);
  });
  it("runs on its own canvas, ends on a sharp draw and frees the canvas", () => {
    const r = rig();
    r.scene.update(day(608), env());
    r.drawn.length = 0;
    r.scene.update(day(609), env());
    assert.equal(r.dom.root.dataset.sceneState, "changing");
    assert.deepEqual(r.layers(), ["wall", "digits", "move", "tail"]);
    const move = r.dom.children[2];
    assert.equal(move.width, 1180, "drawn at 1x");
    assert.equal(liveCount(r), 0);
    r.run(2000);
    assert.equal(r.frames.at(-1), 1);
    assert.equal(r.dom.root.dataset.sceneState, "still");
    assert.deepEqual(r.layers(), ["wall", "digits", "tail"]);
    assert.equal(move.width, 0);
    assert.ok(r.drawn.includes("digits 09"));
    assert.equal(liveCount(r), 1);
    assert.ok(r.scene.stats()!.frames > 50);
  });
  it("ends on the new minute when tapped", () => {
    const r = rig();
    r.scene.update(day(608), env());
    r.scene.update(day(609), env());
    r.scene.finish();
    assert.equal(r.dom.root.dataset.sceneState, "still");
    assert.ok(r.drawn.includes("digits 09"));
  });
  it("veils a change of weather instead", () => {
    const r = rig();
    r.scene.update(day(608), env());
    r.scene.update(day(608, { sky: "rain", word: "rain" }), env());
    assert.equal(r.dom.root.dataset.sceneState, "veil");
    assert.equal(r.layers().at(-1), "veil");
    assert.equal(r.frames.length, 0);
    assert.ok(r.drawn.includes("wall 08"));
  });
});

describe("the living part around a change", () => {
  it("eases to rest from where it is, and starts again after", () => {
    const r = rig();
    r.scene.update(day(608), env());
    const tail = r.dom.children.at(-1)!;
    r.dom.animations[0].el.style.transform = "";
    Object.assign(r.dom.animations[0], { commitStyles: () => void (tail.style.transform = "rotate(3deg)") });
    r.scene.update(day(609), env());
    const ease = r.dom.animations.at(-1)!;
    assert.deepEqual(ease.frames, [{ transform: "rotate(3deg)" }, { transform: "none" }]);
    assert.equal(liveCount(r), 1);
    r.run(2000);
    assert.equal(ease.live, false);
    assert.equal(liveCount(r), 1);
  });
});

describe("limits and failure", () => {
  it("keeps a big screen inside the resting limit", () => {
    const r = rig();
    r.scene.update(day(608), env({ vw: 2560, vh: 1440 }));
    assert.ok(Number(r.dom.root.dataset.sceneBytes) <= REST_BYTES);
  });
  it("gives every canvas width 0 on unmount", () => {
    const r = rig();
    r.scene.update(day(608), env());
    r.scene.update(day(609), env());
    r.scene.destroy();
    assert.ok(r.dom.made.every((c) => c.width === 0));
    assert.deepEqual(r.layers(), []);
  });
  it("gives up once when a face throws, and holds nothing", () => {
    const r = rig({ draw: () => { throw new Error("no"); } });
    assert.doesNotThrow(() => r.scene.update(day(608), env()));
    assert.equal(r.failed(), 1);
    assert.ok(r.dom.made.every((c) => c.width === 0));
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

describe("wiring by source", () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
  it("reads ?face= and never stores it", () => {
    const src = read("./state.ts");
    assert.doesNotMatch(read("./host.tsx"), /localStorage|setKioskClockFace/);
    assert.match(src, /wildFaceOverride\(window\.location\.search\)/);
    assert.doesNotMatch(src, /localStorage|setKioskClockFace/);
  });
});

describe("the resting view, sky and failure (H to L)", () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const css = () => read("../../../app/kiosk/sunroom/surface.css");

  it("downloads the engine with the face, not with the board", () => {
    for (const p of ["./host.tsx", "./index.ts", "./kit.ts"]) assert.doesNotMatch(read(p), /^import (?!type )[^;]*"\.\/engine(\.ts)?"/m, p);
  });

  it("gives the engine the current minute, not the tick's", () => {
    assert.match(read("./host.tsx"), /update\(sceneDay\(Date\.now\(\), ok, minutes\)/);
  });

  it("is told by the surface when the board or a modal is up", () => {
    assert.match(read("../kiosk-surface.tsx"), /onView\?\.\(\{ resting: !full, blocked: suspended \}\)/);
  });
  it("keeps Upright's markup for the travel while ?face= applies", () => {
    assert.match(read("../kiosk-clock-face.tsx"), /sunroom && !wild && stored !== "upright"/);
  });
  it("leaves the DOM clock and temperature readable and hides the rest of the resting view", () => {
    const s = css();
    assert.match(s, /:has\(\[data-scene="on"\]\) header\[data-mode="glance"\] > \* \{\s*opacity: 0;/);
    assert.match(s, /header\[data-mode="glance"\] > :nth-child\(n \+ 3\),[^{]*\{\s*visibility: hidden;/);
    assert.match(s, /\[data-glance-widget\],[^{]*\[data-bin-night="line"\] \{\s*display: none;/);
  });
  it("fades the board's header plate in as a scene leaves, so its digits are not covered", () => {
    assert.match(read("./host.tsx"), /data-scene-leaving=\{!resting && wasOn\.current \?/);
    const s = css();
    assert.match(s, /:has\(\[data-scene-leaving\]\) header\[data-mode="full"\] \{\s*background: transparent;/);
    assert.match(s, /header\[data-mode="full"\]::before \{[^}]*animation: sr-plate 180ms;/);
    assert.match(s, /@keyframes sr-plate \{\s*from \{\s*opacity: 0;/);
    assert.match(s, /::before \{\s*animation-duration: 120ms;/);
  });
  it("puts its own rain box in place of the clock's", () => {
    assert.match(read("../kiosk-clock.tsx"), /data-rain-zone=\{!full && sceneUp \? undefined : "clock"\}/);
    assert.match(read("./host.tsx"), /data-rain-zone="clock"/);
  });
  it("hides stars and sky under a scene, and skips the dusk copy", () => {
    assert.match(css(), /:has\(\[data-scene="on"\]\) \.kiosk-sr-star \{\s*visibility: hidden;/);
    assert.match(css(), /:has\(\[data-scene="on"\]\) \.kiosk-sky-layer \{\s*opacity: 0;\s*\}/);
    assert.match(read("../kiosk-sunroom.tsx"), /querySelector\('\[data-scene="on"\]'\)\) return null;/);
  });
  it("prints the last minute change under ?perf=1", () => {
    assert.match(read("../kiosk-perf-readout.tsx"), /Minute change: /);
  });
});

describe("the face's font", () => {
  const waits: number[] = [];
  const wait = async (ms: number) => void waits.push(ms);
  it("asks again while the list is empty", async () => {
    waits.length = 0;
    let n = 0;
    assert.equal(await fontArrives(async () => (++n < 3 ? [] : [{}]), wait), true);
    assert.deepEqual(waits, [100, 100]);
  });
  it("gives up after 4 s of empty lists, and at once on a rejection", async () => {
    waits.length = 0;
    assert.equal(await fontArrives(async () => [], wait), false);
    assert.equal(waits.reduce((a, b) => a + b, 0), 4000);
    waits.length = 0;
    assert.equal(await fontArrives(() => Promise.reject(new Error("no")), wait), false);
    assert.equal(waits.length, 0);
  });
});

describe("the host's one branch", () => {
  it("mounts a live face: update, finish and destroy are its own", () => {
    const calls: string[] = [];
    const handle = { update: () => void calls.push("update"), finish: () => void calls.push("finish"), stats: () => null, box: () => null, destroy: () => void calls.push("destroy") };
    const dom = standInDom();
    const io = { root: dom.root as unknown as HTMLElement, doc: dom.doc as unknown as Document, raf: () => 1, caf: () => {}, now: () => 0, onFail: () => {} };
    const face = { flat: () => ({ box: [0, 0, 1, 1], cap: 1, stroke: 0, glyphs: [], dots: [] }), digitBox: () => [0, 0, 1, 1], mount: (got: unknown) => (assert.equal(got, io), calls.push("mount"), handle) };
    const scene = startScene(face as unknown as LiveFace, io);
    scene.update(day(608), env());
    scene.finish();
    scene.destroy();
    assert.deepEqual(calls, ["mount", "update", "finish", "destroy"]);
    assert.equal(dom.made.length, 0, "no layered canvas");
  });
  it("gives a face whose mount throws up once, and hands back a handle that does nothing", () => {
    let failed = 0;
    const dom = standInDom();
    const io = { root: dom.root as unknown as HTMLElement, doc: dom.doc as unknown as Document, raf: () => 1, caf: () => {}, now: () => 0, onFail: () => failed++ };
    const scene = startScene({ mount: () => { throw new Error("no"); } } as unknown as LiveFace, io);
    scene.update(day(608), env());
    scene.finish();
    scene.destroy();
    assert.deepEqual([failed, scene.stats(), scene.box()], [1, null, null]);
  });
  it("builds a layered face with createScene, and the host asks for neither by name", () => {
    const dom = standInDom();
    const io = { root: dom.root as unknown as HTMLElement, doc: dom.doc as unknown as Document, raf: () => 1, caf: () => {}, now: () => 0, onFail: () => {} };
    const face = { ms: 1, digitBox: () => [0, 0, 1, 1], layers: () => [{ id: "wall", px: 1 }], draw: () => {} };
    startScene(face as unknown as WildFace, io).update(day(608), env());
    assert.equal(dom.children[0].layer, "wall");
    const host = readFileSync(new URL("./host.tsx", import.meta.url), "utf8");
    assert.match(host, /ready\.engine\.startScene\(ready\.face, \{/);
    assert.match(host, /addEventListener\("pointerdown", finish, true\)/);
    assert.doesNotMatch(host, /blinds|heron|cursorFace|loadRipe|tailwindFace|lastlight|phase|track08/i);
  });
});

describe("the weather layer under a live clock", () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
  it("marks a live scene, not a layered one, and says so once it is in", () => {
    const host = read("./host.tsx");
    assert.match(host, /const plain = !!ready && "mount" in ready\.face;/);
    assert.match(host, /data-scene-plain=\{plain \? "" : undefined\}/);
    assert.match(host, /if \(!on \|\| !plain\) return;/);
    assert.match(host, /setScenePlain\(true\), beenAway\.current \? KIOSK_MOVE_MS : KIOSK_FADE_MS\)/);
    assert.match(host, /clearTimeout\(timer\);\s*setScenePlain\(false\);/);
  });
  it("unmounts the layer after its hooks, so the memory of rain survives", () => {
    const w = read("../kiosk-sunroom-weather.tsx");
    const at = w.indexOf("if (plain) return null;");
    assert.ok(at > w.indexOf("setWetHeld(false)") && w.indexOf("useScenePlain()") < w.indexOf("return null;"), String(at));
  });
  it("fades it with the scene, waits on the way back and rises as the scene leaves", () => {
    const css = read("../../../app/kiosk/sunroom/surface.css");
    assert.match(css, /\.kiosk-sr-weather \{\s*transition: opacity 180ms;/);
    assert.match(css, /:has\(\[data-scene="on"\]\[data-scene-plain\]\) \.kiosk-sr-weather \{\s*opacity: 0;/);
    assert.match(css, /:has\(\[data-scene-return\]\[data-scene-plain\]\) \.kiosk-sr-weather \{\s*transition-delay: 240ms;/);
    assert.match(css, /:has\(\[data-scene-leaving\]\[data-scene-plain\]\) \.kiosk-sr-weather \{\s*animation: sr-plate 180ms;/);
  });
});
