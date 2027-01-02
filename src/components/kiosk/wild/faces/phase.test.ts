// Phase: a port of the accepted picture. These hold its places, its pictures, their slices, its change and its night.
import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";
import { liveScene, type LiveState } from "../live.ts";
import { standInContext, standInDom, standInPath2D, type Call } from "../stand-in.ts";
import { DIGITS } from "./phase-glyphs.ts";
import { hex } from "./phase-light.ts";
import { adminInk, digitBox, inks, LOOK, phaseWall, plan, span, words } from "./phase.ts";

standInPath2D();

const SWEEPS = { fine: [100, 200], quick: [60, 120] } as const;
const state = (over: Partial<LiveState> = {}): LiveState => ({
  h: "10", m: "08", min: 608, sec: 0, date: "Saturday 2 January", month: 1, temp: "24°", sky: "clear", calm: false, night: false, view: [0, 0, 1180, 820], ...over,
});
/** The state `a` seconds into the day. */
const at = (a: number, over: Partial<LiveState> = {}) => {
  const min = Math.floor(a / 60) % 1440;
  return state({ min, sec: a % 60, h: String(Math.floor(min / 60) % 12 || 12), m: String(min % 60).padStart(2, "0"), ...over });
};
const T = (h: number, m: number, s = 0) => h * 3600 + m * 60 + s;

/** A wall driven as the driver drives it at rest: draw, prep, then wait what `next` asks. */
function rig(a: number, over: Partial<LiveState> = {}) {
  const dom = standInDom();
  let clock = 0;
  const wall = phaseWall(dom.doc as unknown as Document, () => clock++, SWEEPS);
  const calls: Call[] = [], g = standInContext(calls, { width: 1180, height: 820 });
  const r = {
    wall, dom, calls, a,
    draw(t = Infinity, P: LiveState | null = null) {
      calls.length = 0;
      wall.draw(g, at(r.a, over), t, P);
      return [...calls];
    },
    /** One timer wake; returns the ms until the next. */
    tick() {
      const S = at(r.a, over);
      calls.length = 0;
      wall.draw(g, S, Infinity, null);
      wall.prep(S);
      const ms = wall.next(S);
      assert.ok(Number.isFinite(ms) && ms >= 16, `next ${ms}`);
      return ms;
    },
    /** Runs the timer until `end` s of the day; `seen` is called after each wake. */
    run(end: number, seen: () => void = () => {}) {
      while (r.a < end) {
        const ms = r.tick();
        seen();
        r.a += ms / 1000;
      }
    },
    st: () => wall.state(),
  };
  return r;
}
const drawn = (calls: Call[]) => calls.filter((c) => c.name === "drawImage").length;
const painted = (calls: Call[]) => calls.some((c) => c.name === "fillRect");

describe("phase places", () => {
  it("stands the digits on the lab's line, right end at 1132, a 1 in the middle of its cell", () => {
    const row = plan("10", "08");
    const last = row.find((e) => e.slot === "m2")!;
    assert.equal(last.x, 1132 - 194 + (194 - DIGITS["8"].w) / 2);
    assert.equal(row.length, 5);
    const [x, y, w, h] = digitBox({ h: "10", m: "08" } as never);
    assert.deepEqual([y, h], [266, 300]);
    assert.ok(x > 100 && x + w <= 1132);
  });

  it("sets the line longest first and shortens it to fit; an unknown character draws nothing", () => {
    assert.equal(words(state({ temp: "24°", sky: "clear" })).s, "Saturday 2 January\u200324° Clear");
    assert.equal(words(state({ temp: null, sky: null })).s, "Saturday 2 January");
    assert.match(words(state({ date: "Wednesday 30 September", temp: "−12°", sky: "thunderstorm" })).s, /^Wed 30 Sep/);
    for (const s of ["Wednesday 30 September", "Sunday 4 May"]) assert.ok(words(state({ date: s })).w <= 590);
    assert.doesNotThrow(() => rig(T(10, 8), { temp: "2☃°" }).draw());
  });
});

describe("phase pictures by day", () => {
  it("holds the whole time at once, then fades the quick picture in, then the fine one", () => {
    const r = rig(T(10, 8, 20));
    const first = r.draw();
    assert.equal(drawn(first), 0);
    assert.equal(first.filter((c) => c.name === "fill").length >= 5, true);
    const seen: string[] = [];
    r.run(r.a + 4, () => {
      const s = r.st();
      const k = s.shown ? `${s.shown.fine ? "fine" : "quick"}${s.fade ? "+" + s.fade.dur : ""}` : s.fade ? `in ${s.fade.dur}` : "bare";
      if (seen.at(-1) !== k) seen.push(k);
    });
    assert.deepEqual(seen.slice(0, 4), ["bare", "in 0.12", "quick", "quick+1"]);
    assert.equal(r.st().shown!.fine, true);
  });

  it("makes a picture every 10 s, fades it from 3 s in over 4 s, and paints nothing between", () => {
    const r = rig(T(10, 8, 20));
    r.run(T(10, 9, 0));
    const fades: number[] = [], poses: number[] = [];
    let paints = 0, idle = 0;
    r.run(T(10, 10, 0), () => {
      const s = r.st(), p = painted(r.calls);
      if (s.fade && !poses.includes(s.fade.pic.n)) (poses.push(s.fade.pic.n), fades.push(r.a % 10));
      if (p) paints++;
      else idle++;
    });
    assert.equal(poses.length, 6);
    for (let i = 1; i < poses.length; i++) assert.equal(poses[i] - poses[i - 1], 10);
    for (const f of fades) assert.ok(f >= 3 && f < 3.2, `fade at ${f}`);
    // 6 fades of 4 s at 15 a second at most, and the minute.
    assert.ok(paints <= 6 * 62 + 4, `${paints} paints`);
    assert.ok(idle > 0);
  });

  it("never shows a picture that is not finished, and no slice runs past its time", () => {
    const r = rig(T(10, 8, 20));
    let open = 0;
    r.run(T(10, 8, 50), () => {
      const s = r.st();
      if (s.job) open++;
      if (s.job) for (const p of [s.shown, s.fade?.pic]) assert.notEqual(p?.cv, s.job.cv);
    });
    assert.ok(open > 3, "the work was sliced");
  });

  it("opens the knot on the hour from 0.7 s over 5 s, then fades the fine one in", () => {
    const r = rig(T(10, 59, 20));
    r.run(T(11, 0, 0));
    const morph: number[] = [];
    let first = 0, fineAt = 0;
    r.run(T(11, 0, 12), () => {
      const s = r.st(), p = s.fade?.pic ?? s.shown;
      if (p?.m != null) {
        first ||= r.a - T(11, 0, 0);
        morph.push(p.m);
      } else if (first && !fineAt) fineAt = r.a - T(11, 0, 0);
    });
    assert.ok(first >= 0.7 && first < 1.5, `opened at ${first}`);
    assert.ok(new Set(morph).size > 3);
    assert.equal(Math.max(...morph), 1);
    assert.ok(fineAt >= 5.7 && fineAt < 9, `fine at ${fineAt}`);
    assert.equal(Math.floor(r.st().shown!.n / 3600) % 12, 11);
  });

  it("opens on the coming hour in the last 3 s of an hour", () => {
    const r = rig(T(10, 59, 58));
    r.run(T(10, 59, 59.5));
    assert.equal((r.st().fade?.pic ?? r.st().shown)!.n, T(11, 0));
  });

  it("writes only the changed digits, left to right, and keeps the figure still", () => {
    const r = rig(T(10, 8, 20));
    r.run(T(10, 8, 30));
    const P = at(T(10, 8, 30));
    r.a = T(10, 9);
    const mid = r.draw(60, P);
    assert.equal(mid.filter((c) => c.name === "createLinearGradient").length, 1);
    assert.equal(drawn(mid), 1);
    assert.equal(span(at(r.a), P), 510);
    assert.equal(span(at(r.a, { calm: true }), P), 0);
    assert.equal(r.draw(Infinity).filter((c) => c.name === "createLinearGradient").length, 0);
  });

  it("drops a kept picture of another hour on the way back, and does no work for 420 ms", () => {
    const r = rig(T(10, 30, 20));
    r.run(T(10, 30, 30));
    r.a = T(11, 30, 20);
    r.wall.wake(at(r.a), true);
    assert.equal(drawn(r.draw()), 0);
    r.run(r.a + 0.41, () => assert.equal(r.st().job, null));
    r.run(r.a + 3);
    assert.equal(Math.floor(r.st().shown!.n / 3600), 11);
  });

  it("shows a kept picture of this hour at once and catches up by a normal fade", () => {
    const r = rig(T(10, 30, 20));
    r.run(T(10, 30, 30));
    r.a = T(10, 44, 20);
    r.wall.wake(at(r.a), true);
    assert.equal(drawn(r.draw()), 1);
    let dur = 0;
    r.run(r.a + 4, () => (dur ||= r.st().fade?.dur ?? 0));
    assert.equal(dur, 4);
  });
});

describe("phase calm", () => {
  it("changes the figure with the minute, in one frame, made in the second half before it", () => {
    const r = rig(T(10, 8, 5), { calm: true });
    r.run(T(10, 8, 29));
    const held = r.st().shown!;
    assert.deepEqual([held.n, held.fine], [T(10, 8), true]);
    r.run(T(10, 8, 59), () => assert.equal(r.st().fade, null));
    assert.equal(r.st().ready!.pic.n, T(10, 9));
    assert.equal(r.st().shown, held);
    r.a = T(10, 9);
    r.draw();
    assert.equal(r.st().shown!.n, T(10, 9));
    assert.equal(r.st().ready, null);
  });
});

describe("phase in the slot", () => {
  it("never shows an old hour or an unfinished picture, works only when it may, and holds nothing after destroy", (ctx) => {
    mock.timers.enable({ apis: ["setTimeout"] });
    ctx.after(() => mock.timers.reset());
    const dom = standInDom();
    let queue: ((t: number) => void)[] = [], time = 0;
    // The clock moves a little at every look, so a slice can end.
    const now = () => (time += 0.5);
    const wall = phaseWall(dom.doc as unknown as Document, now, SWEEPS);
    const scene = liveScene({
      root: dom.root as unknown as HTMLElement, doc: dom.doc as unknown as Document,
      raf: (cb) => queue.push(cb), caf: () => void (queue = []), now, onFail: () => assert.fail("the face gave up"),
    }, wall);
    let env = { vw: 1180, vh: 820, dpr: 2, hidden: false, blocked: false, reduced: false, night: false };
    /** The wall clock, ms into the day. */
    let wallMs = T(10, 58) * 1000;
    const day = () => {
      const date = new Date(2027, 0, 2, 0, 0, 0, wallMs), min = date.getHours() * 60 + date.getMinutes();
      return {
        h: String(date.getHours() % 12 || 12), m: String(date.getMinutes()).padStart(2, "0"), per: "AM", date, minute: min,
        dark: false, sun01: 0.5, elevation: 60, sky: "clear" as const, windy: false, temp: "24°", word: "clear",
      };
    };
    const screen = () => dom.children[0].calls;
    const slices = () => dom.made.filter((el) => el !== dom.children[0]).reduce((n, el) => n + el.calls.filter((c) => c.name === "putImageData").length, 0);
    const check = (what: string) => {
      const s = wall.state(), a = wallMs / 1000, hour = Math.floor(a / 3600) % 12;
      for (const p of [s.shown, s.fade?.pic]) {
        if (!p || env.blocked || env.hidden) continue;
        const h = Math.floor(p.n / 3600) % 12;
        // The old knot stands until the opening starts, 0.7 s past the hour, and the first quick picture is in.
        assert.ok(h === hour || (h === (hour + 11) % 12 && a % 3600 < 2) || h === (hour + 1) % 12 && a % 3600 >= 3597, `${what}: hour ${h} at ${a % 3600} of ${hour}`);
        assert.notEqual(p.cv, s.job?.cv, `${what}: unfinished`);
        if (what.startsWith("after")) assert.equal(p.night, env.night, `${what}: the wrong light`);
      }
    };
    const update = (what: string) => {
      scene.update(day(), env);
      check(what);
    };
    /** Lets `ms` pass, the page updating once a second. */
    const pass = (ms: number, what: string) => {
      for (let i = 16; i <= ms; i += 16) {
        time += 16;
        wallMs += 16;
        mock.timers.tick(16);
        queue.splice(0).forEach((cb) => cb(time));
        if (Math.floor(wallMs / 1000) !== Math.floor((wallMs - 16) / 1000)) update(what);
        else check(what);
      }
    };

    update("open");
    assert.equal(screen().filter((c) => c.name === "drawImage").length, 0);
    assert.ok(screen().filter((c) => c.name === "fill").length >= 5, "the time is up");
    pass(12 * 60_000, "twelve minutes, an hour among them");
    assert.equal(Math.floor(wall.state().shown!.n / 3600) % 12, 11);

    env = { ...env, vw: 1024, vh: 768 };
    update("a resize");
    assert.equal(screen().filter((c) => c.name === "drawImage").length > 0, true);
    pass(8000, "after the resize");

    env = { ...env, hidden: true };
    update("hidden");
    let made = slices();
    wallMs = T(12, 20, 20) * 1000;
    pass(3000, "hidden");
    assert.equal(slices(), made, "no work hidden");
    env = { ...env, hidden: false };
    screen().length = 0;
    update("a wake");
    assert.equal(screen().filter((c) => c.name === "drawImage").length, 0, "the old hour is not shown");
    pass(8000, "after the wake");
    assert.equal(Math.floor(wall.state().shown!.n / 3600) % 12, 0);

    env = { ...env, blocked: true };
    update("the board");
    made = slices();
    wallMs += 3600_000;
    pass(3000, "behind the board");
    assert.equal(slices(), made, "no work behind the board");
    env = { ...env, blocked: false };
    screen().length = 0;
    update("the return");
    assert.equal(screen().filter((c) => c.name === "drawImage").length, 0);
    pass(400, "420 ms after the return");
    assert.equal(slices(), made, "no work for 420 ms");
    pass(8000, "after the return");
    assert.ok(wall.state().shown);

    for (const dark of [true, false]) {
      env = { ...env, night: dark };
      made = slices();
      update("a flip");
      pass(3900, "in the flip");
      assert.equal(slices(), made, "no work in a change");
      pass(8000, "after the flip");
      assert.equal(wall.state().shown!.night, dark);
    }

    scene.destroy();
    assert.equal(wall.bytes(), 0);
    assert.equal(dom.made.reduce((n, el) => n + el.width * el.height * 4, 0), 0);
  });
});

const lum = (c: number[]) => {
  const [r, g, b] = c.map((v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: number[], b: number[]) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
const night = { night: true };

describe("phase night", () => {
  it("takes night from the state alone and stands in the lead's look, the digits smaller about their right end", () => {
    // Half past two in the afternoon, dark because the host says so.
    const r = rig(T(14, 30, 20), night);
    const calls = r.draw();
    const fills = calls.filter((c) => c.name === "set fillStyle").map((c) => c.args[0]);
    assert.deepEqual([fills[0], fills[1], fills.at(-1)], ["rgba(2,7,6,1)", "rgba(59,81,68,1)", "rgba(72,101,85,1)"]);
    const [x, y] = calls.find((c) => c.name === "translate")!.args as number[];
    assert.deepEqual([x, y].map(Math.round), [181, 69]);
    assert.deepEqual(calls.find((c) => c.name === "scale")!.args, [0.84, 0.84]);
    assert.ok(ratio(hex(adminInk), hex(LOOK.night.ramp[2])) >= 4.5);
    assert.equal(rig(T(23, 0, 20)).draw().some((c) => c.name === "scale"), false);
  });

  it("makes one picture a minute in its second half and fades it from 3 s in", () => {
    const r = rig(T(23, 8, 10), night);
    r.run(T(23, 8, 29));
    const held = r.st().shown!;
    assert.deepEqual([held.n, held.night], [T(23, 8), true]);
    r.run(T(23, 8, 29.9), () => assert.equal(r.st().job, null));
    r.run(T(23, 8, 55));
    assert.equal(r.st().ready!.pic.n, T(23, 9));
    let from = 0;
    r.run(T(23, 9, 12), () => void (from ||= r.st().fade ? r.a - T(23, 9) : 0));
    assert.ok(from >= 2.99 && from < 3.2, `fade at ${from}`);
    assert.equal(r.st().shown!.n, T(23, 9));
  });

  it("cross-fades the hour, with no opening", () => {
    const r = rig(T(22, 59, 20), night);
    r.run(T(23, 0, 20), () => assert.equal(r.st().shown?.m ?? null, null));
    assert.equal(r.st().shown!.n, T(23, 0));
  });

  it("flips over 4 s both ways: the figure gone by 1.2 s, the ink never lost and never brighter than it needs", () => {
    assert.equal(span(state(night), state()), 4000);
    assert.equal(span(state(), state(night)), 4000);
    assert.equal(span(state(night), state(night)), 510);
    assert.equal(span(state({ night: true, calm: true }), state({ calm: true })), 0);
    for (let i = 0; i <= 40; i++) {
      const c = inks(i / 40);
      assert.ok(ratio(c.ink, c.ground) >= 2, `digits ${ratio(c.ink, c.ground).toFixed(2)} at ${i}`);
      assert.ok(ratio(c.text, c.ground) >= 3, `text ${ratio(c.text, c.ground).toFixed(2)} at ${i}`);
      if (lum(c.ground) <= 0.179) for (const k of [c.ink, c.text]) assert.ok(lum(k) < lum(c.ground) || ratio(k, c.ground) <= 4.55, `bright ${ratio(k, c.ground).toFixed(2)} at ${i}`);
    }
    const r = rig(T(21, 59, 20));
    r.run(T(21, 59, 30));
    const P = at(r.a), S = at(r.a, night);
    const g = standInContext(r.calls, { width: 1180, height: 820 });
    const frame = (t: number, from: LiveState, to: LiveState) => {
      r.calls.length = 0;
      r.wall.draw(g, to, t, from);
      return { pictures: drawn(r.calls), scale: r.calls.find((c) => c.name === "scale")?.args[0] as number | undefined };
    };
    assert.equal(frame(600, P, S).pictures, 1);
    assert.equal(frame(1200, P, S).pictures, 0);
    const half = frame(2000, P, S).scale!;
    assert.ok(half < 1 && half > 0.84, `size ${half}`);
    r.wall.draw(g, S);
    assert.equal(r.st().shown, null);
    r.wall.prep(S);
    assert.equal(r.st().job!.pic.night, true);
  });
});
