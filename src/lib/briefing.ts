import { loadConfig, unconfiguredDetail } from "@/lib/config";
import { Memo } from "@/lib/cache";
import { readCapped } from "./read-capped";
import { localDateString } from "./local-time";

/**
 * Server-only "morning briefing" assembler for the public /kiosk display: the
 * top headlines from the configured RSS feeds. An unreachable feed never turns
 * into a 500 for the kiosk card (see fetchNews). Only a genuinely unconfigured
 * install (no `display` block, hence no timezone to key the daily cache on)
 * short-circuits with a problem status.
 */

const FEED_TIMEOUT_MS = 6000;
const FEED_MAX_BYTES = 1024 * 1024;
const MAX_HEADLINES_CONSIDERED = 8;
const MAX_HEADLINES_SHOWN = 4;

export interface BriefingNews {
  headlines: string[];
  source: string;
}

export interface BriefingOk {
  status: "ok";
  /** Local date (YYYY-MM-DD) in config.display.timezone — also the cache key. */
  date: string;
  news?: BriefingNews;
}

export interface BriefingProblem {
  status: "unconfigured";
  date: string;
  detail: string;
}

export type BriefingResponse = BriefingOk | BriefingProblem;

export const BRIEFING_UNCONFIGURED_DETAIL =
  'No display config. Add a "display" block (with a "timezone") to data/config.json on the ' +
  'server: { "display": { "timezone": "<IANA tz>", "newsFeeds": ["<rss url>"] } }';

interface BriefingConfig {
  timezone: string;
  newsFeeds: string[];
}

function briefingConfig(): BriefingConfig | null {
  const d = loadConfig().display;
  if (!d || !d.timezone) return null;
  return {
    timezone: d.timezone,
    newsFeeds: Array.isArray(d.newsFeeds) ? d.newsFeeds.filter((u): u is string => typeof u === "string" && !!u) : [],
  };
}

// --- news: RSS titles ---------------------------------------------------------

const ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&quot;": '"',
  "&apos;": "'",
  "&lt;": "<",
  "&gt;": ">",
  "&#039;": "'",
};

function decodeEntities(s: string): string {
  return s.replace(/&amp;|&quot;|&apos;|&lt;|&gt;|&#039;/g, (m) => ENTITIES[m]);
}

/** Deliberately not a real XML parser — no new dependency, and RSS <title>
 *  extraction is regular enough that a scoped-to-<item> regex is reliable in
 *  practice. Titles are commonly CDATA-wrapped; unwrap before entity-decoding. */
function extractTitles(xml: string): string[] {
  const items = xml.match(/<item\b[\s\S]*?<\/item>/gi) ?? [];
  const titles: string[] = [];
  for (const item of items) {
    const m = /<title>([\s\S]*?)<\/title>/i.exec(item);
    if (!m) continue;
    let t = m[1].trim();
    const cdata = /^<!\[CDATA\[([\s\S]*?)\]\]>$/.exec(t);
    if (cdata) t = cdata[1].trim();
    t = decodeEntities(t).trim();
    if (t) titles.push(t);
  }
  return titles;
}

/** null = the feed failed (threw, non-2xx, over the byte cap); [] = it answered with no titles. */
async function fetchFeedTitles(url: string): Promise<string[] | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(FEED_TIMEOUT_MS), cache: "no-store" });
    if (!res.ok) return null;
    const xml = await readCapped(res, FEED_MAX_BYTES);
    return xml === null ? null : extractTitles(xml);
  } catch {
    // One dead feed must not sink the others — it contributes nothing.
    return null;
  }
}

/** Case-insensitive de-dupe across every configured feed, stopping as soon as
 *  MAX_HEADLINES_CONSIDERED unique titles are found (feed order = config
 *  order), so "top 8 overall" doesn't require waiting on every feed to know
 *  it can stop collecting. */
async function collectHeadlines(feeds: string[]): Promise<{ headlines: string[]; anyFailed: boolean }> {
  const perFeed = await Promise.all(feeds.map(fetchFeedTitles));
  const anyFailed = perFeed.includes(null);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const titles of perFeed) {
    for (const title of titles ?? []) {
      const key = title.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(title);
      if (out.length >= MAX_HEADLINES_CONSIDERED) return { headlines: out, anyFailed };
    }
  }
  return { headlines: out, anyFailed };
}

function sourceLabel(feeds: string[]): string {
  const hosts = new Set<string>();
  for (const url of feeds) {
    try {
      hosts.add(new URL(url).hostname.replace(/^www\./, ""));
    } catch {
      // malformed feed URL — excluded from the label rather than shown raw
    }
  }
  return hosts.size ? Array.from(hosts).join(", ") : "News";
}

async function fetchNews(cfg: BriefingConfig): Promise<BriefingNews | null> {
  if (cfg.newsFeeds.length === 0) return null;
  const { headlines, anyFailed } = await collectHeadlines(cfg.newsFeeds);
  if (headlines.length === 0) {
    if (anyFailed) throw new Error("news unavailable"); // failed, not empty: the caller retries a throw
    return null;
  }

  return { headlines: headlines.slice(0, MAX_HEADLINES_SHOWN), source: sourceLabel(cfg.newsFeeds) };
}

// --- assembly, daily cache + in-flight guard ---------------------------------

/**
 * The local calendar date the memo's current slot belongs to, and the date the
 * next load is for. A single slot (rather than one per date) matches what the
 * hand-rolled cache did and keeps memory flat: yesterday's briefing is dead
 * weight the moment the date rolls over.
 */
/** A failed load is retried no sooner than this after it finished. */
export const BRIEFING_RETRY_FLOOR_MS = 5 * 60_000;

/** The day's news. `newsNeeded` stays true until the feeds ANSWERED (even with nothing); a failed load is retried after the floor. */
function freshDay(date: string) {
  return { date, news: undefined as BriefingNews | undefined, newsNeeded: true, retryAt: 0 };
}
let day = freshDay("");
let pendingDate = "";
let pendingConfig: BriefingConfig | null = null;

/**
 * One assembled briefing per local calendar day. The TTL is nominal — 25h, just
 * over a day, so a slot can never outlive its own date even if `isValid` were
 * somehow bypassed — because the real freshness test is the date check below.
 * Memo's in-flight dedup lets a second kiosk tab racing the first join the same
 * feed fetch.
 */
const briefingMemo = new Memo<BriefingOk>({
  key: "briefing.daily",
  ttlMs: 25 * 60 * 60 * 1000,
  isValid: () => day.date === pendingDate && !(day.newsNeeded && Date.now() >= day.retryAt),
  load: () => assembleBriefing(pendingConfig!, pendingDate),
});

async function assembleBriefing(cfg: BriefingConfig, date: string): Promise<BriefingOk> {
  if (day.date !== date) day = freshDay(date);
  const d = day;
  if (d.newsNeeded) {
    // A throw = the feeds failed (retry after the floor); null = they answered with nothing.
    const news = await fetchNews(cfg).then((v) => ({ v }), () => null);
    if (news) {
      d.news = news.v ?? undefined;
      d.newsNeeded = false;
    }
  }
  d.retryAt = Date.now() + BRIEFING_RETRY_FLOOR_MS; // from completion, not start
  return { status: "ok", date, news: d.news };
}

/** One assembled briefing per local calendar day; every request after the first reads the cached result. */
export async function getBriefing(): Promise<BriefingResponse> {
  const cfg = briefingConfig();
  if (!cfg) {
    return { status: "unconfigured", date: localDateString(undefined), detail: unconfiguredDetail(BRIEFING_UNCONFIGURED_DETAIL) };
  }

  pendingDate = localDateString(cfg.timezone, new Date(Date.now())); // Date.now so a test clock moves the date too
  pendingConfig = cfg;
  return briefingMemo.get();
}
