import { loadConfig, unconfiguredDetail } from "./config.ts";
import { Memo } from "./cache.ts";
import { readJsonCapped } from "./read-capped.ts";
import { commitDate, newestFirst } from "./git/commit-order.ts";
import { isTimeout } from "./integration-client.ts";
import { fetchAllPages } from "./forgejo-pages.ts";
import type {
  GitBranchSummary,
  GitCommitEntry,
  GitMirror,
  GitMirrorDefaultBranch,
  GitPullRequest,
  GitRepoSummary,
  GitSnapshot,
} from "./types/forgejo.ts";

/**
 * Server-only Forgejo client for the /git commit stream + mirror-sync
 * visualizer. Talks to Forgejo's stable v1 API (Gitea-compatible:
 * /api/v1/...) with token auth, and optionally enriches push-mirror rows
 * with GitHub Compare data when `config.github.token` is set.
 *
 * Forgejo itself was freshly installed with no account yet at design time —
 * "not configured" therefore has to be a first-class, calm state rather than
 * an error, same treatment as jellyfin.ts gives a missing API key.
 */

const FORGEJO_TIMEOUT_MS = 5000;
const GITHUB_TIMEOUT_MS = 5000;
const REPO_CONCURRENCY = 6;
const STREAM_CAP = 50;
const BRANCH_CAP = 60;
const SNAPSHOT_TTL_MS = 30_000;

// --- credentials ------------------------------------------------------------

interface ForgejoCredentials {
  url: string;
  token: string;
}

function forgejoCredentials(): ForgejoCredentials | null {
  const cfg = loadConfig();
  const url = cfg.forgejo?.url?.trim();
  const token = cfg.forgejo?.token?.trim();
  if (!url || !token) return null;
  return { url: url.replace(/\/+$/, ""), token };
}

function githubToken(): string | undefined {
  return loadConfig().github?.token?.trim() || undefined;
}

function enc(s: string): string {
  return encodeURIComponent(s);
}

// --- generic Forgejo fetch ---------------------------------------------------

interface ForgejoFetchOk<T> {
  ok: true;
  data: T;
}
interface ForgejoFetchErr {
  ok: false;
  kind: "unreachable" | "unauthorized" | "error";
  detail: string;
  /** HTTP status of a non-2xx answer (kind "error"), when there was one. */
  status?: number;
}
type ForgejoFetchResult<T> = ForgejoFetchOk<T> | ForgejoFetchErr;

async function forgejoFetch<T>(baseUrl: string, token: string, path: string): Promise<ForgejoFetchResult<T>> {
  let res: Response;
  try {
    res = await fetch(`${baseUrl}${path}`, {
      headers: { Authorization: `token ${token}` },
      signal: AbortSignal.timeout(FORGEJO_TIMEOUT_MS),
      cache: "no-store",
    });
  } catch (e) {
    return { ok: false, kind: "unreachable", detail: isTimeout(e) ? `Forgejo did not respond within ${FORGEJO_TIMEOUT_MS / 1000}s.` : "Forgejo is not reachable." };
  }
  if (res.status === 401 || res.status === 403) {
    return { ok: false, kind: "unauthorized", detail: `Forgejo rejected the API token (HTTP ${res.status}).` };
  }
  if (!res.ok) {
    return { ok: false, kind: "error", detail: `Forgejo returned HTTP ${res.status} for ${path}.`, status: res.status };
  }
  try {
    return { ok: true, data: await readJsonCapped<T>(res, 1024 * 1024) };
  } catch {
    return { ok: false, kind: "error", detail: `Forgejo returned a non-JSON response for ${path}.` };
  }
}

/** Runs `fn` over `items` with at most `limit` in flight at once. Mirrors
 *  processes.ts's mapWithConcurrency (not exported from there, so a small
 *  local copy beats reaching into a module that isn't this feature's). A
 *  homelab Forgejo could plausibly hold dozens of repos, each needing four
 *  calls (commits/branches/pulls/push_mirrors) — uncapped, that's a burst of
 *  sockets against a single-core VM the moment /git loads. */
async function mapWithConcurrency<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

// --- Forgejo raw response shapes (minimal, only what we read) ---------------

interface ForgejoUser {
  login?: string;
}
interface ForgejoRepository {
  id: number;
  name: string;
  full_name: string;
  owner?: ForgejoUser;
  private?: boolean;
  html_url: string;
  default_branch?: string;
  updated_at?: string;
}
interface ForgejoSearchReposResponse {
  ok?: boolean;
  data?: ForgejoRepository[];
}
interface ForgejoCommitPerson {
  name?: string;
  date?: string;
}
interface ForgejoCommitInfo {
  message?: string;
  author?: ForgejoCommitPerson;
}
interface ForgejoCommitRaw {
  sha: string;
  html_url: string;
  commit?: ForgejoCommitInfo;
}
interface ForgejoBranchCommit {
  id?: string;
  timestamp?: string;
}
interface ForgejoBranchRaw {
  name: string;
  commit?: ForgejoBranchCommit;
}
interface ForgejoPullRequestRaw {
  number: number;
  title: string;
  user?: ForgejoUser;
  created_at?: string;
  html_url: string;
}
interface ForgejoPushMirrorRaw {
  remote_address?: string;
  last_update?: string | null;
  last_error?: string;
  interval?: string;
}

/** First line only, trimmed — see GitCommitEntry.message doc comment. */
function firstLine(message: string): string {
  const line = message.split("\n")[0]?.trim();
  return line || "(no message)";
}

/** Strips embedded userinfo (user:pass@ or token@) from a mirror's remote
 *  address before it ever leaves the server. Forgejo has been observed to
 *  echo push-mirror credentials back in `remote_address`, and "never expose
 *  tokens in responses" applies to every secret reaching the client, not
 *  only the ones this dashboard itself holds. */
function maskCredentials(url: string): string {
  return url.replace(/:\/\/[^\s/@]+@/g, "://");
}

const GITHUB_REPO_RE = /github\.com[/:]([^/]+)\/([^/.]+?)(?:\.git)?\/?$/i;

function parseGithubRepo(remoteAddress: string): { owner: string; repo: string } | null {
  const match = GITHUB_REPO_RE.exec(remoteAddress);
  if (!match) return null;
  return { owner: match[1], repo: match[2] };
}

// --- GitHub enrichment (optional) --------------------------------------------

interface GithubBranchRaw {
  name: string;
  commit: { sha: string };
}
interface GithubCompareRaw {
  ahead_by: number;
  behind_by: number;
}

async function githubFetch(token: string, path: string): Promise<Response | null> {
  try {
    return await fetch(`https://api.github.com${path}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        // GitHub's REST API 4xx's requests with no User-Agent.
        "User-Agent": "nightwatch-dashboard",
      },
      signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
      cache: "no-store",
    });
  } catch {
    return null;
  }
}

/**
 * head-sha equality decides synced vs diverged; a full ahead/behind count is
 * only attempted for the default branch, via GitHub's own Compare API,
 * because that call can only diff two commits GitHub already holds as
 * objects. Forgejo's head sha IS a real object in the GitHub repo once a
 * prior mirror sync has pushed it — but if Forgejo has commits made *since*
 * the last sync, GitHub has never seen those sha's at all, and the compare
 * call 404s. That case still reports "diverged", just without counts —
 * degrading the number, not the verdict.
 */
async function compareGithubDefaultBranch(
  token: string,
  ghRepo: { owner: string; repo: string },
  branchName: string,
  forgejoHeadSha: string,
): Promise<GitMirrorDefaultBranch> {
  try {
    return await compareGithubDefaultBranchRaw(token, ghRepo, branchName, forgejoHeadSha);
  } catch {
    return { state: "unknown" }; // a malformed GitHub reply must not take the whole snapshot down
  }
}

async function compareGithubDefaultBranchRaw(
  token: string,
  ghRepo: { owner: string; repo: string },
  branchName: string,
  forgejoHeadSha: string,
): Promise<GitMirrorDefaultBranch> {
  const branchesRes = await githubFetch(token, `/repos/${enc(ghRepo.owner)}/${enc(ghRepo.repo)}/branches?per_page=100`);
  if (!branchesRes || !branchesRes.ok) return { state: "unknown" };

  let branches: GithubBranchRaw[];
  try {
    branches = (await branchesRes.json()) as GithubBranchRaw[];
  } catch {
    return { state: "unknown" };
  }

  const branch = branches.find((b) => b.name === branchName);
  if (!branch) return { state: "unknown" };
  if (branch.commit.sha === forgejoHeadSha) return { state: "synced" };

  const compareRes = await githubFetch(
    token,
    `/repos/${enc(ghRepo.owner)}/${enc(ghRepo.repo)}/compare/${enc(branch.commit.sha)}...${enc(forgejoHeadSha)}`,
  );
  // 404/422: GitHub lacks the Forgejo commit, which is real divergence. Any other failure says nothing about the mirror.
  if (compareRes && (compareRes.status === 404 || compareRes.status === 422)) return { state: "diverged" };
  if (!compareRes || !compareRes.ok) return { state: "unknown" };
  try {
    const compare = (await compareRes.json()) as GithubCompareRaw;
    return { state: "diverged", aheadBy: compare.ahead_by, behindBy: compare.behind_by };
  } catch {
    return { state: "unknown" };
  }
}

// --- per-repo fetch -----------------------------------------------------------

interface RepoBundle {
  commits: GitCommitEntry[];
  branches: GitBranchSummary[];
  pulls: GitPullRequest[];
  mirror: GitMirror | null;
  /** True when any of the four calls failed. */
  failed: boolean;
}

/**
 * Four calls per repo, best-effort: a repo whose push_mirrors endpoint 403's
 * (a read-only token, no mirror configured) or whose pulls list is empty
 * simply contributes nothing for that field — it never demotes the whole
 * snapshot's status. Only the top-level /repos/search call (in
 * buildGitSnapshot) decides unreachable/unauthorized/ok for the page.
 */
async function fetchRepoBundle(
  baseUrl: string,
  token: string,
  repo: GitRepoSummary,
  ghToken: string | undefined,
): Promise<RepoBundle> {
  const base = `/api/v1/repos/${enc(repo.owner)}/${enc(repo.name)}`;
  const [commitsRes, branchesRes, pullsRes, mirrorsRes] = await Promise.all([
    forgejoFetch<ForgejoCommitRaw[]>(baseUrl, token, `${base}/commits?limit=20`),
    fetchAllPages((p) => forgejoFetch<ForgejoBranchRaw[]>(baseUrl, token, `${base}/branches?limit=50&page=${p}`)),
    fetchAllPages((p) => forgejoFetch<ForgejoPullRequestRaw[]>(baseUrl, token, `${base}/pulls?state=open&limit=50&page=${p}`)),
    forgejoFetch<ForgejoPushMirrorRaw[]>(baseUrl, token, `${base}/push_mirrors`),
  ]);

  const commits: GitCommitEntry[] = commitsRes.ok && Array.isArray(commitsRes.data)
    ? commitsRes.data.filter((c) => c && typeof c.sha === "string").map((c) => ({
        repo: repo.fullName,
        sha: c.sha,
        shortSha: c.sha.slice(0, 7),
        message: firstLine(c.commit?.message ?? "(no message)"),
        authorName: c.commit?.author?.name ?? "unknown",
        date: commitDate(c.commit?.author?.date),
        htmlUrl: c.html_url,
      }))
    : [];

  const branchRaws = branchesRes.ok && Array.isArray(branchesRes.data) ? branchesRes.data.filter((b) => b && typeof b === "object") : [];
  const branches: GitBranchSummary[] = branchRaws.map((b) => ({
    repo: repo.fullName,
    name: b.name,
    commitDate: b.commit?.timestamp ?? null,
    isDefault: b.name === repo.defaultBranch,
  }));

  const pulls: GitPullRequest[] = pullsRes.ok && Array.isArray(pullsRes.data)
    ? pullsRes.data.filter((p) => p && typeof p === "object").map((p) => ({
        repo: repo.fullName,
        number: p.number,
        title: p.title,
        author: p.user?.login ?? null,
        createdAt: p.created_at ?? null,
        htmlUrl: p.html_url,
      }))
    : [];

  let mirror: GitMirror | null = null;
  const mirrorRaws = mirrorsRes.ok && Array.isArray(mirrorsRes.data) ? mirrorsRes.data.filter((m) => m && typeof m === "object") : [];
  if (mirrorRaws.length > 0) {
    // A repo's push_mirrors list is effectively 0-or-1 for this dashboard's
    // use case (one local repo mirroring to one GitHub remote) — the first
    // entry is the one worth surfacing rather than fanning the UI out to N.
    const pm = mirrorRaws[0];
    const target = maskCredentials(pm.remote_address ?? "");
    const forgejoHead = branchRaws.find((b) => b.name === repo.defaultBranch)?.commit?.id ?? null;

    let defaultBranch: GitMirrorDefaultBranch = { state: "unknown" };
    const ghRepo = ghToken ? parseGithubRepo(target) : null;
    if (ghToken && ghRepo && forgejoHead) {
      defaultBranch = await compareGithubDefaultBranch(ghToken, ghRepo, repo.defaultBranch, forgejoHead);
    }

    mirror = {
      repo: repo.fullName,
      target,
      lastSync: pm.last_update ?? null,
      lastError: pm.last_error?.trim() ? maskCredentials(pm.last_error).slice(0, 300) : null,
      interval: pm.interval || null,
      defaultBranch,
    };
  }

  // Forgejo answers 409 for a repo with no commits: that is an empty list, not a failure.
  const failed = [branchesRes, pullsRes, mirrorsRes].some((r) => !r.ok) || (!commitsRes.ok && commitsRes.status !== 409);
  return { commits, branches, pulls, mirror, failed };
}

// --- snapshot assembly + cache ------------------------------------------------

/**
 * The URL the currently-cached snapshot was built against. Retargeting Forgejo
 * in Settings must not serve the old instance's repos out of a 30s cache, so
 * the URL is part of the validity test, not just the age — see the `isValid`
 * on gitSnapshotMemo below.
 */
let cachedForUrl: string | null = null;
/** The credentials the next load will use — see docker.ts's requestedRuntimeIds
 *  for the same handover pattern and why module scope is safe here. */
let pendingCreds: ForgejoCredentials | null = null;

function unconfiguredSnapshot(): GitSnapshot {
  return {
    status: "unconfigured",
    forgejoUrl: null,
    // Prose only; the page no longer shows this detail (the connection head says what to do).
    detail: unconfiguredDetail(
      "No Forgejo connection configured. Create the admin account at http://homelab.local:3010, " +
        "then mint an access token in Settings → Applications (read scopes cover everything this page " +
        "shows) and add this block to data/config.json on the server:",
    ),
    repos: [],
    stream: [],
    pulls: [],
    branches: [],
    mirrors: [],
  };
}

export async function buildGitSnapshot(creds: ForgejoCredentials): Promise<GitSnapshot> {
  const searchRes = await fetchAllPages(async (p) => {
    const r = await forgejoFetch<ForgejoSearchReposResponse>(creds.url, creds.token, `/api/v1/repos/search?limit=50&page=${p}`);
    return r.ok ? { ok: true as const, data: r.data.data ?? [] } : r;
  });
  if (!searchRes.ok) {
    return {
      // Folds forgejoFetch's generic "error" kind (a non-2xx status that
      // isn't 401/403, or an unparsable body) into "unreachable" — the /git
      // contract only has room for the four statuses in GitStatus, and
      // "Forgejo answered but something is wrong" reads closer to
      // unreachable than to either of the setup states.
      status: searchRes.kind === "unauthorized" ? "unauthorized" : "unreachable",
      forgejoUrl: maskCredentials(creds.url),
      detail: searchRes.detail,
      repos: [],
      stream: [],
      pulls: [],
      branches: [],
      mirrors: [],
    };
  }

  const repos: GitRepoSummary[] = [];
  for (const r of searchRes.data) {
    const owner = r.owner?.login;
    if (!owner) continue;
    repos.push({
      id: r.id,
      owner,
      name: r.name,
      fullName: r.full_name,
      private: Boolean(r.private),
      htmlUrl: r.html_url,
      defaultBranch: r.default_branch || "main",
      updatedAt: r.updated_at ?? null,
    });
  }

  const ghToken = githubToken();
  const bundles = await mapWithConcurrency(repos, REPO_CONCURRENCY, (repo) =>
    fetchRepoBundle(creds.url, creds.token, repo, ghToken),
  );

  const stream = bundles
    .flatMap((b) => b.commits)
    .sort(newestFirst())
    .slice(0, STREAM_CAP);

  const allBranches = bundles.flatMap((b) => b.branches);
  const offDefaultCount = allBranches.filter((b) => !b.isDefault).length;
  const branches = allBranches
    .sort((a, b) => (Date.parse(b.commitDate ?? "") || -Infinity) - (Date.parse(a.commitDate ?? "") || -Infinity) || 0)
    .slice(0, BRANCH_CAP);

  // Oldest first: a PR open for three weeks is the one worth noticing, not
  // the one opened five minutes ago.
  // A missing or unparseable date is Infinity, so it sorts last (still a strict order).
  const when = (d: string | null) => Date.parse(d ?? "") || Infinity;
  const pulls = bundles.flatMap((b) => b.pulls).sort((a, b) => (when(a.createdAt) - when(b.createdAt)) || 0);

  const mirrors = bundles.map((b) => b.mirror).filter((m): m is GitMirror => m !== null);

  return { status: "ok", partial: bundles.filter((b) => b.failed).length, forgejoUrl: maskCredentials(creds.url), repos, stream, pulls, branches, offDefaultCount, mirrors };
}

/** GET /api/git's data source. Cached ~30s server-side (per the spec's
 *  "server-side cache ~30s") so the ~60s client poll and any manual refresh
 *  don't both re-fan-out N*4 Forgejo calls plus GitHub enrichment back to
 *  back. */
const gitSnapshotMemo = new Memo<GitSnapshot>({
  key: "forgejo.snapshot",
  ttlMs: SNAPSHOT_TTL_MS,
  load: async () => {
    const creds = pendingCreds!;
    const data = await buildGitSnapshot(creds);
    cachedForUrl = creds.url;
    return data;
  },
  // A still-fresh snapshot built against a different Forgejo URL is not this
  // Forgejo's snapshot. Preserves the `cached.url === creds.url` guard the
  // hand-rolled cache carried.
  isValid: () => cachedForUrl === pendingCreds?.url,
});

export async function getGitSnapshot(): Promise<GitSnapshot> {
  const creds = forgejoCredentials();
  if (!creds) return unconfiguredSnapshot();

  pendingCreds = creds;
  return gitSnapshotMemo.get();
}

/** POST /api/git/sync's action: triggers Forgejo's own push-mirror job,
 *  which runs asynchronously on Forgejo's side — this only confirms Forgejo
 *  accepted the request, not that the sync has finished. Busts the snapshot
 *  cache so the next poll isn't stuck serving up to 30s of pre-sync state. */
export async function triggerPushMirrorSync(
  owner: string,
  repo: string,
): Promise<{ ok: true } | { ok: false; status: number; detail: string }> {
  const creds = forgejoCredentials();
  if (!creds) return { ok: false, status: 400, detail: "Forgejo is not configured." };

  let res: Response;
  try {
    res = await fetch(`${creds.url}/api/v1/repos/${enc(owner)}/${enc(repo)}/push_mirrors-sync`, {
      method: "POST",
      headers: { Authorization: `token ${creds.token}` },
      signal: AbortSignal.timeout(FORGEJO_TIMEOUT_MS),
    });
  } catch (e) {
    const detail = isTimeout(e) ? `Forgejo did not respond to the sync request within ${FORGEJO_TIMEOUT_MS / 1000}s.` : "Forgejo is not reachable.";
    return { ok: false, status: 502, detail };
  }

  await res.body?.cancel(); // status is all we need; free the socket
  if (res.ok) {
    gitSnapshotMemo.invalidate();
    return { ok: true };
  }
  if (res.status === 401 || res.status === 403) {
    // 502, not 401: the client reads any 401 as "your session ended" (client.ts redirectOn401) and bounces to /login.
    return { ok: false, status: 502, detail: "Forgejo refused the saved token. Check the Forgejo token in Settings." };
  }
  if (res.status === 404) {
    return { ok: false, status: 404, detail: "That repo or mirror no longer exists." };
  }
  return { ok: false, status: res.status, detail: `Forgejo returned HTTP ${res.status}.` };
}
