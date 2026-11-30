import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { actionCopy, confirmSay, flightText, forceFor, isUnknownWrite, laneButtons, noteFor, outcomeFor, settle } from "./lane-action.ts";

describe("laneButtons (S1-S3)", () => {
  it("running and stalled show Stop and Restart, stopped shows Start, unknown shows none", () => {
    assert.deepEqual(laneButtons("running"), ["stop", "restart"]);
    assert.deepEqual(laneButtons("stalled"), ["stop", "restart"]);
    assert.deepEqual(laneButtons("stopped"), ["start"]);
    assert.deepEqual(laneButtons("unknown"), []);
  });
});

describe("confirmSay (S4, S5, s5.1)", () => {
  it("Stop names every agent word for word", () => {
    assert.equal(confirmSay("stop", "dev", []), "Stop dev? No agents are in flight.");
    assert.equal(confirmSay("stop", "dev", ["a"]), "Stop dev? a is in flight and stops with it. It does not resume on Start.");
    assert.equal(confirmSay("stop", "dev", ["a", "b", "c"]), "Stop dev? 3 agents in flight stop with it: a, b, c. They do not resume on Start.");
  });
  it("Restart names every agent word for word", () => {
    assert.equal(confirmSay("restart", "dev", []), "Restart dev? No agents are in flight. The lane starts a fresh session.");
    assert.equal(confirmSay("restart", "dev", ["a"]), "Restart dev? a is in flight and stops with it. The lane starts a fresh session; it does not resume.");
    assert.equal(
      confirmSay("restart", "dev", ["a", "b"]),
      "Restart dev? 2 agents in flight stop with it: a, b. The lane starts a fresh session; they do not resume.",
    );
  });
});

describe("forceFor (s5.2)", () => {
  it("force only when the confirmed question named agents, or this frame already came back in-flight", () => {
    assert.equal(forceFor(0, false), false);
    assert.equal(forceFor(2, false), true);
    assert.equal(forceFor(0, true), true);
  });
});

describe("actionCopy (S11, s5.3)", () => {
  const cases: Array<[string, number, string]> = [
    ["already-running", 409, "Already running."],
    ["not-running", 409, "Not running."],
    ["busy", 409, "Orchestra is still busy with the last action. Try again in a minute."],
    ["writes-off", 409, "Writes are off on the PC."],
    ["orchestra-rejected-write-token", 502, "Orchestra refused the write token. Check it matches the PC and that writes are on there."],
    ["ambiguous", 409, "Two sessions are running in this lane’s folder. Stop one from the PC."],
    ["controls-off", 403, "Controls are off: no write token is set in Settings."],
    ["not-found", 404, "Orchestra does not know this lane."],
    ["stop-failed", 502, "The lane did not stop. Check it on the PC."],
    ["start-failed", 502, "The lane did not start. Check it on the PC."],
    ["orchestra-failed", 502, "Orchestra sent an answer nightwatch could not read."],
  ];
  for (const [code, status, text] of cases) {
    it(`${code} reads as its sentence`, () => assert.equal(actionCopy(code, { status }), text));
  }
  it("start-failed after a Restart says it stopped", () => {
    assert.equal(actionCopy("start-failed", { status: 502, action: "restart" }), "Stopped, but it did not start again. Check it on the PC.");
  });
  it("any other 403 asks for a full sign-in", () => {
    assert.equal(actionCopy("Only the owner can do that.", { status: 403 }), "Only a full sign-in can start or stop lanes.");
  });
  it("the fallback covers undefined and unknown codes, and never leaks the raw code", () => {
    const fallback = "Nightwatch could not send that. Reload the page and try again.";
    for (const code of [undefined, "Unknown action.", "weird-code", "Request too large."]) {
      const t = actionCopy(code, { status: 400 });
      assert.equal(t, fallback);
      assert.ok(!t?.includes(String(code)) || code === undefined);
    }
  });
  it("S10: a timeout or an unreachable service is not a refusal", () => {
    assert.equal(actionCopy("orchestra-unreachable", { status: 502 }), null);
    assert.equal(actionCopy("orchestra-timeout", { status: 504 }), null);
  });
  it("in-flight names both agents, or one with it", () => {
    assert.equal(actionCopy("in-flight", { status: 409, agents: ["a", "b"] }), "a, b started since this page last checked. Try again stops them too.");
    assert.equal(actionCopy("in-flight", { status: 409, agents: ["a"] }), "a started since this page last checked. Try again stops it too.");
  });
});

describe("flightText (S7) and noteFor (S8-S10)", () => {
  it("uses the ellipsis character and the Restart tail", () => {
    assert.equal(flightText("stop"), "Stopping…");
    assert.equal(flightText("start"), "Starting…");
    assert.equal(flightText("restart"), "Restarting… up to 15 seconds.");
  });
  it("the result notes", () => {
    assert.equal(noteFor("matched", "stop", "dev"), "dev stopped.");
    assert.equal(noteFor("matched", "start", "dev"), "dev started.");
    assert.equal(noteFor("matched", "restart", "dev"), "dev restarted.");
    assert.equal(noteFor("sent", "stop", "dev"), "Sent. The strip shows the change when Orchestra sees it.");
    assert.equal(noteFor("unknown", "stop", "dev"), "Orchestra did not answer in time. The stop may still finish; the strip shows it when it does.");
    assert.equal(noteFor("unknown", "restart", "dev"), "Orchestra did not answer in time. The restart may still finish; the strip shows it when it does.");
  });
});

// A fake clock: sleep moves it, so no real timers run.
function clock() {
  let t = 0;
  return { now: () => t, sleep: async (ms: number) => void (t += ms), at: () => t };
}

describe("settle (S8, S9, A3)", () => {
  it("matches on the third read", async () => {
    const c = clock();
    let n = 0;
    const read = async () => (++n < 3 ? true : false);
    assert.equal(await settle(read, false, { every: 2000, max: 20000, ...c }), true);
    assert.equal(n, 3);
  });
  it("ends not matched at the 20 s deadline and never reads past it", async () => {
    const c = clock();
    const times: number[] = [];
    const read = async () => (times.push(c.at()), true);
    assert.equal(await settle(read, false, { every: 2000, max: 20000, ...c }), false);
    assert.ok(Math.max(...times) <= 20000, `read at ${Math.max(...times)}`);
    assert.ok(times.length >= 10);
  });
  it("a missing lane or snapshot keeps polling to the deadline, then ends not matched (R7: unreachable polls too)", async () => {
    const c = clock();
    let n = 0;
    assert.equal(await settle(async () => (n++, null), true, { every: 2000, max: 20000, ...c }), false);
    assert.ok(n >= 10, `read ${n} times`);
    let m = 0;
    const read = async () => (++m < 4 ? undefined : true);
    assert.equal(await settle(read, true, { every: 2000, max: 20000, ...c }), true);
  });
  it("stop ends the loop before another read or sleep (hunt 183-4)", async () => {
    const c = clock();
    let n = 0;
    let off = false;
    const read = async () => (++n, off = n >= 2, true);
    assert.equal(await settle(read, false, { every: 2000, max: 20000, stop: () => off, ...c }), false);
    assert.equal(n, 2);
    assert.equal(c.at(), 2000, "no sleep after stop");
  });
  it("a read that throws counts as not matched and the poll carries on to the deadline", async () => {
    const c = clock();
    let n = 0;
    const read = async () => {
      if (++n < 3) throw new Error("network");
      return true;
    };
    assert.equal(await settle(read, true, { every: 2000, max: 20000, ...c }), true);
    assert.equal(n, 3);
  });
});

describe("an unanswered write (R7, REVIEW F1 and F4)", () => {
  it("timeout, unreachable and a bodiless 502 or 504 are unknown; other refusals and successes are not", () => {
    assert.equal(isUnknownWrite(false, 504, "orchestra-timeout"), true);
    assert.equal(isUnknownWrite(false, 502, "orchestra-unreachable"), true);
    assert.equal(isUnknownWrite(false, 502, undefined), true);
    assert.equal(isUnknownWrite(false, 504, undefined), true);
    assert.equal(isUnknownWrite(false, 409, "busy"), false);
    assert.equal(isUnknownWrite(false, 500, undefined), false);
    assert.equal(isUnknownWrite(false, 502, "orchestra-failed"), false);
    assert.equal(isUnknownWrite(true, 200, undefined), false);
  });
  it("an unknown Start or Stop that the poll sees land is matched; otherwise the unknown note", () => {
    assert.equal(outcomeFor(true, true, "start"), "matched");
    assert.equal(outcomeFor(true, true, "stop"), "matched");
    assert.equal(outcomeFor(true, false, "stop"), "unknown");
  });
  it("an unknown Restart is never matched by the poll", () => {
    assert.equal(outcomeFor(true, true, "restart"), "unknown");
    assert.equal(outcomeFor(true, false, "restart"), "unknown");
  });
  it("an answered write is matched or sent", () => {
    assert.equal(outcomeFor(false, true, "restart"), "matched");
    assert.equal(outcomeFor(false, false, "start"), "sent");
  });
});
