// Ripe: a port of the accepted picture. These hold its places, its fruit of the month, its picture store and its rest.
import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import type { LiveState } from "../live.ts";
import { standInContext, standInDom, standInPath2D, type Call } from "../stand-in.ts";
import { fitStage } from "../engine.ts";
import { GROT, LABEL } from "./ripe-glyphs.ts";
import { angle, digits, draw, FRUITS, fruitOf, lines, loadRipe, pictures, ripeFace, ripeSpec, type Held } from "./ripe.ts";

standInPath2D();

const state = (over: Partial<LiveState> = {}): LiveState => ({
  h: "10", m: "08", min: 608, sec: 0, date: "Saturday 2 January", month: 1, temp: "24°", sky: "clear", calm: false, night: false, view: [0, 0, 1180, 820], ...over,
});
const [plum, apple] = FRUITS;
const picture = (F = plum) => ({ F, img: {}, dark: {} }) as unknown as Held;
const drawn = (S: LiveState, held: Held | null, t = Infinity, P: LiveState | null = null) => {
  const calls: Call[] = [];
  draw(standInContext(calls), S, t, P, held);
  return calls;
};
const fills = (c: Call[]) => c.filter((x) => x.name === "set fillStyle").map((x) => x.args[0]);

/** Images that decode when told to. */
function opener() {
  const made: { src: string; ok(): void; no(): void }[] = [];
  const open = () => {
    let ok!: () => void, no!: () => void;
    const p = new Promise<void>((a, b) => ((ok = a), (no = () => b(new Error("decode")))));
    const img = { src: "", naturalWidth: 1280, decode: () => p, ok, no };
    made.push(img);
    return img as unknown as HTMLImageElement;
  };
  return { open, made };
}
const flush = () => new Promise((done) => setImmediate(done));

describe("the picture by day", () => {
  it("has a southern fruit for every month", () => {
    assert.deepEqual([1, 3, 6, 9, 12].map((m) => fruitOf(m).id), ["plum", "apple", "lemon", "peach", "plum"]);
  });
  it("sets the new time whole from the first frame, and lands only what changed", () => {
    const S = state({ m: "09", min: 609 }), P = state();
    const d = digits(S, 0, P);
    assert.deepEqual(d.map((e) => e.ch), ["1", "0", "0", "9"]);
    assert.deepEqual(d.map((e) => e.s), [1, 1, 1, 1.04]);
    assert.deepEqual(digits(S, 300, P).map((e) => Math.round(e.s * 1e6) / 1e6), [1, 1, 1, 1]);
  });
  it("rocks inside its own hour until the minute turns, also when the tick is late", () => {
    const late = state({ h: "9", m: "59", min: 599, sec: 60 });
    assert.ok(Math.abs(angle(plum, late, Infinity, null) - angle(plum, { ...late, sec: 59 }, Infinity, null)) < 0.1);
  });
  it("takes ground and ink from the fruit on screen, not the month, and draws no fruit it does not hold", () => {
    const april = state({ month: 4 });
    assert.equal(fills(drawn(april, picture(plum)))[0], plum.day.ground);
    const none = drawn(april, null);
    assert.equal(fills(none)[0], apple.day.ground);
    assert.ok(!none.some((c) => c.name === "drawImage"));
    assert.ok(none.some((c) => c.name === "fill"), "the time and sticker are there");
  });
  it("rests a second by day; calm and night only when updated", () => {
    assert.equal(ripeSpec.next(state()), 1000);
    assert.equal(ripeSpec.next(state({ calm: true })), Infinity);
    assert.equal(ripeSpec.next(state({ night: true })), Infinity);
    const P = state(), S = state({ m: "09", min: 609 });
    assert.equal(ripeSpec.span(S, P), 1200);
    assert.equal(ripeSpec.span({ ...S, calm: true }, { ...P, calm: true }), 0);
  });
});

describe("the sticker", () => {
  it("has a letter for every date and temperature, and two lines without a temperature", () => {
    const long = new Intl.DateTimeFormat("en-AU", { weekday: "long", day: "numeric", month: "long" });
    const all = new Set("0123456789°\u2212-");
    for (let d = 0; d < 366; d++) for (const ch of long.format(new Date(2027, 0, 1 + d)).replace(/,/g, "")) all.add(ch);
    for (const ch of all) if (ch !== "-") assert.ok(LABEL[ch], `no letter ${ch}`);
    assert.deepEqual(lines(state({ temp: null })), ["Saturday", "2 January"]);
    assert.deepEqual(lines(state()), ["Saturday", "2 January", "24°"]);
  });
});

describe("the picture store", () => {
  afterEach(() => {
    mock.timers.reset();
    mock.restoreAll();
  });
  const store = () => {
    const o = opener(), dom = standInDom();
    return { ...o, dom, p: pictures(dom.doc as unknown as Document, o.open) };
  };

  it("fetches one fruit, darkens it once on a smaller copy, and holds the old one until the new is decoded", async () => {
    const r = store();
    const first = r.p.load(state())!;
    assert.equal(r.p.load(state()), first, "one load while it runs");
    assert.deepEqual(r.made.map((i) => i.src), ["/kiosk-ripe-plum.webp"]);
    r.made[0].ok();
    await first;
    assert.equal(r.p.held!.F.id, "plum");
    assert.equal(r.p.load(state()), null);
    const dark = r.dom.made[0];
    assert.deepEqual([dark.width, dark.height], [1024, 1024]);
    assert.ok(dark.calls.some((c) => c.name === "set fillStyle" && c.args[0] === "rgb(23,23,23)"));

    const next = r.p.load(state({ month: 3 }))!;
    assert.equal(r.p.held!.F.id, "plum");
    r.made[1].ok();
    await next;
    assert.equal(r.p.held!.F.id, "apple");
    assert.deepEqual([r.made[0].src, dark.width], ["", 0]);
  });
  it("tries a failed picture again at the next minute, not before", async () => {
    const r = store();
    const first = r.p.load(state())!;
    r.made[0].no();
    await assert.rejects(first);
    assert.equal(r.p.held, null);
    assert.equal(r.p.load(state({ temp: "25°" })), null);
    assert.ok(r.p.load(state({ min: 609 })));
    r.p.free(); // stops its 60 s timer
  });
  it("gives up on a picture that never settles after 60 s, and tries at the next minute", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    const r = store();
    let gone = false;
    const first = r.p.load(state())!;
    first.catch(() => (gone = true));
    assert.equal(r.p.load(state({ min: 609 })), first);
    mock.timers.tick(59_999);
    await flush();
    assert.equal(gone, false);
    mock.timers.tick(1);
    await flush();
    assert.equal(gone, true);
    assert.equal(r.made[0].src, "");
    assert.equal(r.p.load(state({ min: 609 })), null);
    const again = r.p.load(state({ min: 610 }))!;
    r.made[1].ok();
    await again;
    r.made[0].ok();
    await flush();
    assert.equal(r.p.held!.img, r.made[1] as unknown as HTMLImageElement, "a late decode changes nothing");
  });
  it("leaves no timer after a good load, a superseded one or free", async () => {
    const live = new Set<unknown>(), set = globalThis.setTimeout, clear = globalThis.clearTimeout;
    mock.method(globalThis, "setTimeout", (f: () => void, ms: number) => {
      const t = set(f, ms);
      live.add(t);
      return t;
    });
    mock.method(globalThis, "clearTimeout", (t: ReturnType<typeof set>) => {
      live.delete(t);
      clear(t);
    });
    const r = store();
    const first = r.p.load(state())!;
    assert.equal(live.size, 1);
    r.made[0].ok();
    await first;
    assert.equal(live.size, 0);
    r.p.load(state({ month: 3 }));
    r.p.load(state({ month: 6 }));
    assert.equal(live.size, 1);
    r.p.free();
    assert.equal(live.size, 0);
  });
  it("releases everything on free, a picture still decoding included", async () => {
    const r = store();
    const first = r.p.load(state())!;
    r.p.free();
    r.made[0].ok();
    await first;
    assert.equal(r.p.held, null);
    assert.equal(r.made[0].src, "");
    r.p.load(state());
    r.made[1].ok();
    await flush();
    r.p.free();
    assert.deepEqual([r.p.held, r.made[1].src, r.dom.made.at(-1)!.width], [null, "", 0]);
  });
  it("is decoded before the face is handed over, and waits 3 s at most", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    const o = opener(), dom = standInDom();
    let face: Awaited<ReturnType<typeof loadRipe>> | null = null;
    void loadRipe(dom.doc as unknown as Document, o.open).then((f) => (face = f));
    await flush();
    assert.equal(face, null);
    mock.timers.tick(3000);
    await flush();
    assert.ok(face);
  });
});

describe("the mounted face", () => {
  it("draws the time, brings the fruit in when it lands, stays inside the lab's memory and lets it all go", async () => {
    const o = opener(), dom = standInDom();
    const scene = ripeFace(dom.doc as unknown as Document, o.open).mount({
      root: dom.root as unknown as HTMLElement, doc: dom.doc as unknown as Document, raf: () => 0, caf: () => {}, now: () => 0, onFail: () => assert.fail("the face gave up"),
    });
    scene.update(
      { h: "10", m: "08", per: "PM", date: new Date(2027, 0, 2, 22, 8), minute: 1328, dark: true, sun01: 0, elevation: -30, sky: "clear", windy: false, temp: "24°", word: "clear" },
      { vw: 1180, vh: 820, dpr: 2, hidden: false, blocked: false, reduced: false, night: true },
    );
    const [canvas] = dom.children, images = () => canvas.calls.filter((c) => c.name === "drawImage").length;
    assert.ok(canvas.calls.some((c) => c.name === "fill"));
    assert.equal(images(), 0);
    o.made[0].ok();
    await flush();
    assert.equal(images(), 1);
    const dark = dom.made.at(-1)!, photo = 1280 * 1280 * 4;
    const held = canvas.width * canvas.height * 4 + photo + dark.width * dark.height * 4;
    assert.ok(held <= 27.4e6, `held ${held}`);
    assert.ok(held + photo <= 40e6, `changing month ${held + photo}`);
    scene.destroy();
    assert.deepEqual([o.made[0].src, dark.width, dark.height, canvas.width], ["", 0, 0, 0]);
  });
});

describe("the ledge", () => {
  /** Lowest ink of the sticker and of any minute, in stage units, from what is drawn. */
  const lowest = (night: boolean) => {
    const calls = drawn(state({ night }), picture());
    const at = calls.findIndex((c) => c.name === "ellipse");
    const [, , rx, ry] = calls[at].args as number[];
    const [, cy] = calls.slice(0, at).findLast((c) => c.name === "translate")!.args as number[];
    const tilt = calls.slice(0, at).findLast((c) => c.name === "rotate")!.args[0] as number;
    const sticker = cy + Math.hypot(rx * Math.sin(tilt), ry * Math.cos(tilt));
    let minute = 0;
    for (let n = 0; n < 60; n++)
      for (const g of digits(state({ m: String(n).padStart(2, "0") }), Infinity, null)) {
        if (g.set !== "m") continue;
        // Absolute M, L, Q, Z only, so every second number is a y.
        const ys = (GROT[g.ch].d.match(/-?\d*\.?\d+/g) ?? []).map(Number).filter((_, i) => i % 2);
        minute = Math.max(minute, g.y + Math.max(...ys) * g.k);
      }
    // At night the cover is drawn smaller about y = 410.
    const k = night ? (calls.find((c) => c.name === "scale")!.args[0] as number) : 1;
    assert.equal(k, night ? 0.8 : 1);
    return [sticker, minute].map((y) => 410 + (y - 410) * k);
  };
  for (const [vw, vh] of [[1180, 820], [1024, 768], [1366, 1024]])
    it(`${vw}x${vh}: sticker and minute stand 24 px clear of the buttons, by day and at night`, () => {
      // The ledge is 56 px high, 16 px off the bottom, and may be full from side to side.
      const top = vh - 72, { s } = fitStage(vw, vh);
      for (const night of [false, true]) {
        const [sticker, minute] = lowest(night).map((y) => top - y * s);
        console.log(`# ripe ledge ${vw}x${vh} ${night ? "night" : "day"}: sticker ${sticker.toFixed(1)} px, minute ${minute.toFixed(1)} px`);
        assert.ok(sticker >= 24 && minute >= 24, String([sticker, minute]));
      }
    });
});
