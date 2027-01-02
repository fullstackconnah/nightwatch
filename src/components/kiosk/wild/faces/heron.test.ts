// Heron: a port of the accepted picture. These hold its bounds, its night switch, its font and its line.
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { describe, it, mock } from "node:test";
import type { LiveState } from "../live.ts";
import { standInContext, standInDom, standInPath2D, type Call } from "../stand-in.ts";
import { DIGITS, draw, heronFace, INK, plan } from "./heron.ts";

standInPath2D();
const state = (over: Partial<LiveState> = {}): LiveState => ({
  h: "10", m: "08", min: 608, sec: 0, date: "Saturday 2 January", month: 1, temp: "24°", sky: "clear", calm: false, night: false, view: [0, 0, 1180, 820], ...over,
});
const drawn = (S: LiveState, t?: number, P?: LiveState | null) => {
  const calls: Call[] = [];
  draw(standInContext(calls), S, t, P, "Fam");
  return calls;
};
const set = (calls: Call[], name: string) => calls.filter((c) => c.name === `set ${name}`).map((c) => c.args[0]);
const words = (calls: Call[]) => calls.filter((c) => c.name === "fillText").map((c) => c.args[0]);

describe("the picture", () => {
  for (const time of ["1:11", "10:08", "12:59"])
    it(`${time}: the digits stay between 55 and 820`, () => {
      const [h, m] = time.split(":");
      for (const { ch, x } of plan(h, m)) assert.ok(x >= 55 && x + DIGITS[ch].w <= 820, `${ch} at ${x}`);
    });
  it("takes night from the host, never from the minute", () => {
    assert.equal(set(drawn(state({ min: 1320, h: "10", m: "00" })), "fillStyle")[0], INK.day.ground);
    assert.equal(set(drawn(state({ night: true })), "fillStyle")[0], INK.night.ground);
  });
  it("draws a change, a strike and a dusk without a bad number", () => {
    const P = state({ sec: 60 });
    for (const t of [0, 120, 240, 600, 1200]) drawn(state({ m: "09", min: 609 }), t, P);
    for (const t of [0, 2000, 4000]) drawn(state({ night: true }), t, P);
    drawn(state({ h: "1", m: "00", min: 60 }), 300, state({ h: "12", m: "59", min: 59 }));
    drawn(state({ calm: true }));
  });
  it("writes its line in the loader's font, with the date alone when the weather is missing", () => {
    assert.deepEqual(set(drawn(state()), "font"), ["600 28px Fam"]);
    assert.deepEqual(words(drawn(state())), ["Saturday 2 January   24° Clear"]);
    assert.deepEqual(words(drawn(state({ temp: null, sky: null }))), ["Saturday 2 January"]);
    assert.doesNotMatch(readFileSync(new URL("./heron.ts", import.meta.url), "utf8"), /Barlow Condensed"|'Barlow|"Barlow/);
  });
  it("ships its own small font under the licence already here", () => {
    assert.ok(statSync(new URL("../fonts/heron.woff2", import.meta.url)).size <= 8 * 1024);
    assert.match(readFileSync(new URL("../fonts/barlow.OFL.txt", import.meta.url), "utf8"), /Barlow/);
    assert.match(readFileSync(new URL("./heron-font.ts", import.meta.url), "utf8"), /"\.\.\/fonts\/heron\.woff2"/);
  });
});

describe("the face in the slot", () => {
  it("mounts, draws the time, strikes on the next minute and rests while awake", () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    const dom = standInDom();
    let queue: ((t: number) => void)[] = [];
    let time = 0;
    const scene = heronFace("Fam").mount({
      root: dom.root as unknown as HTMLElement, doc: dom.doc as unknown as Document,
      raf: (cb) => queue.push(cb), caf: () => void (queue = []), now: () => time, onFail: () => assert.fail("threw"),
    });
    const day = (minute: number) => ({
      h: "10", m: String(minute % 60).padStart(2, "0"), per: "AM", date: new Date(2027, 0, 2, 10, minute % 60), minute,
      dark: false, sun01: 0.5, elevation: 60, sky: "clear" as const, windy: false, temp: null, word: null,
    });
    const env = { vw: 1180, vh: 820, dpr: 1, hidden: false, blocked: false, reduced: false };
    scene.update(day(608), env);
    scene.update(day(609), env);
    assert.equal(dom.root.dataset.sceneState, "changing");
    for (; time < 2000; time += 16) queue.splice(0).forEach((cb) => cb(time));
    assert.equal(dom.root.dataset.sceneState, "still");
    scene.update(day(610), { ...env, night: true });
    assert.equal(dom.root.dataset.sceneState, "changing", "the dusk");
    scene.destroy();
    mock.timers.reset();
  });
});
