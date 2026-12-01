import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { register } from "node:module";
import { afterEach, beforeEach, describe, it } from "node:test";

// briefing.ts imports "@/lib/..." which plain node cannot resolve; map it for this process only.
const SRC = new URL("../", import.meta.url).href;
register("data:text/javascript," + encodeURIComponent(`
const SRC = ${JSON.stringify(SRC)};
export async function resolve(s, c, next) {
  if (s.startsWith("@/")) return next(SRC + s.slice(2) + ".ts", c);
  if (/^\\.\\.?\\/[^.?]*$/.test(s)) return next(s + ".ts", c); // briefing.ts imports "./read-capped" with no extension
  return next(s, c);
}`));

type Briefing = typeof import("./briefing.ts");
type Up = "ok" | "down" | "empty";

const ENV = ["DATA_DIR"] as const;
const saved: Record<string, string | undefined> = {};
const realFetch = globalThis.fetch;
const realNow = Date.now;
const T0 = Date.UTC(2026, 10, 19, 12, 0, 0);
const MIN = 60_000;
let dir = "";
let n = 0;
let clock = T0;
// What the feed answers, how often it was asked, and every URL fetched.
let feedUp: Up;
let calls: { feed: number };
let urls: string[];

const rss = (titles: string[]) => `<rss><channel>${titles.map((t) => `<item><title>${t}</title></item>`).join("")}</channel></rss>`;

function stubFetch() {
  globalThis.fetch = (async (url: string | URL | Request) => {
    const u = String(url);
    urls.push(u);
    if (!u.startsWith("http://feed.test")) throw new Error(`unexpected fetch ${u}`);
    calls.feed++;
    if (feedUp === "down") throw new Error("feed down");
    return new Response(rss(feedUp === "ok" ? ["Headline one", "Headline two"] : []), { status: 200 });
  }) as typeof fetch;
}

/** A fresh copy of the module (its own day state) over an emptied Memo slot, so test order does not matter. */
async function freshBriefing(): Promise<Briefing> {
  (globalThis as unknown as { __memoStore?: Map<string, unknown> }).__memoStore?.delete("briefing.daily");
  return (await import(`./briefing.ts?t=${++n}`)) as Briefing;
}

async function at(b: Briefing, t: number) {
  clock = t;
  const r = await b.getBriefing();
  assert.equal(r.status, "ok");
  return r as import("./briefing.ts").BriefingOk;
}

beforeEach(() => {
  for (const k of ENV) saved[k] = process.env[k];
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "briefing-"));
  process.env.DATA_DIR = dir;
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ display: { timezone: "UTC", newsFeeds: ["http://feed.test/rss"] } }));
  feedUp = "ok";
  calls = { feed: 0 };
  urls = [];
  clock = T0;
  Date.now = () => clock;
  stubFetch();
});
afterEach(() => {
  globalThis.fetch = realFetch;
  Date.now = realNow;
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("the briefing is the RSS headlines only", () => {
  it("returns the headlines and makes no call except to the feed", async () => {
    const b = await freshBriefing();
    const r = await at(b, T0);
    assert.deepEqual(r.news?.headlines, ["Headline one", "Headline two"]);
    assert.equal(r.news?.source, "feed.test");
    assert.deepEqual(Object.keys(r).sort(), ["date", "news", "status"]);
    assert.deepEqual(urls, ["http://feed.test/rss"]);
  });
});

describe("a failed feed load is retried after the floor", () => {
  it("A: a failure is cached inside 5 min with no feed call, then refetched", async () => {
    const b = await freshBriefing();
    feedUp = "down";
    const first = await at(b, T0);
    assert.equal(first.news, undefined);
    const asked = { ...calls };

    const inside = await at(b, T0 + 4 * MIN);
    assert.equal(inside.news, undefined);
    assert.deepEqual(calls, asked, "no upstream call inside the floor");

    feedUp = "ok";
    const after = await at(b, T0 + 5 * MIN + 1000);
    assert.deepEqual(after.news?.headlines, ["Headline one", "Headline two"]);
  });

  it("B: empty feeds are cached for the day, not retried", async () => {
    const b = await freshBriefing();
    feedUp = "empty";
    const first = await at(b, T0);
    assert.equal(first.news, undefined);
    assert.equal(calls.feed, 1);

    await at(b, T0 + 10 * MIN);
    assert.equal(calls.feed, 1);
  });

  it("C: a retry that fails again starts a new floor", async () => {
    const b = await freshBriefing();
    feedUp = "down";
    await at(b, T0);
    const retryAt = T0 + 5 * MIN + 1000;
    await at(b, retryAt);
    assert.equal(calls.feed, 2, "the retry asked again");

    await at(b, retryAt + 4 * MIN);
    assert.equal(calls.feed, 2, "inside the new floor");
    await at(b, retryAt + 5 * MIN + 1000);
    assert.equal(calls.feed, 3);
  });

  it("D: a date roll after a failure loads fresh", async () => {
    const b = await freshBriefing();
    feedUp = "down";
    const first = await at(b, T0);
    assert.equal(first.news, undefined);

    feedUp = "ok";
    const next = await at(b, T0 + 13 * MIN * 60); // 01:00 UTC the next day
    assert.notEqual(next.date, first.date);
    assert.equal(next.news?.headlines.length, 2);
  });

  it("E: a date roll inside the floor still reloads", async () => {
    const b = await freshBriefing();
    clock = Date.UTC(2026, 10, 19, 23, 58, 0);
    feedUp = "down";
    const first = await at(b, clock);
    feedUp = "ok";
    const next = await at(b, Date.UTC(2026, 10, 20, 0, 1, 0)); // 3 min later, after midnight
    assert.notEqual(next.date, first.date);
    assert.equal(next.news?.headlines.length, 2);
  });
});
