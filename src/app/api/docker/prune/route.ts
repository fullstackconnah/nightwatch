import { NextRequest, NextResponse } from "next/server";
import { PRUNE_TARGETS, pruneReclaimable, type PruneTarget } from "@/lib/docker";
import { PRUNE_NOT_STARTED_MESSAGE, PRUNE_TIMEOUT_MESSAGE, isDeadlineError } from "@/lib/docker-deadline";
import { VolumePruneError, parseVolumeNames } from "@/lib/orphan-volumes";

export const dynamic = "force-dynamic";

// Auth: like every other /api/docker/* write (see containers/[id]/action/route.ts),
// this route carries no auth check of its own — src/middleware.ts already gates
// every /api/* path behind the admin session cookie except /api/auth/login, so a
// per-route check here would be redundant, not additional safety.

function isPruneTarget(value: unknown): value is PruneTarget {
  return PRUNE_TARGETS.includes(value as PruneTarget);
}

/**
 * Mirrors containers/[id]/action/route.ts's explain(): the socket-proxy's own
 * errors are correct but not actionable on their own, so translate the ones an
 * operator can actually do something about.
 */
function explain(e: unknown, target: PruneTarget): string {
  const message = e instanceof Error ? e.message : String(e);
  const status = (e as { statusCode?: number }).statusCode;

  if (e instanceof VolumePruneError && e.deadline) return e.message;
  if (isDeadlineError(e)) return (e as { phase?: string }).phase === "list" ? PRUNE_NOT_STARTED_MESSAGE : PRUNE_TIMEOUT_MESSAGE;
  if (/ENOTFOUND|ECONNREFUSED|EHOSTUNREACH|ETIMEDOUT|ECONNRESET/.test(message)) {
    return "Can't reach the Docker socket proxy — check that the sidecar container is up.";
  }
  if (status === 403) {
    const scope = target === "images" ? "IMAGES=1" : "VOLUMES=1";
    return `The socket proxy refused to prune ${target}. It needs POST=1 and ${scope} to allow this.`;
  }
  console.error("docker prune failed", e);
  if (e instanceof VolumePruneError) return e.message;
  return `Docker failed to prune ${target}.`;
}

export async function POST(req: NextRequest) {
  const { target, names } = ((await req.json().catch(() => null)) ?? {}) as { target?: unknown; names?: unknown };
  if (!isPruneTarget(target)) {
    return NextResponse.json(
      { error: `target must be one of ${PRUNE_TARGETS.join("|")}` },
      { status: 400 },
    );
  }
  // Trust boundary: Clear deletes data, so it removes only the volume names the panel showed.
  const shown = target === "volumes" ? parseVolumeNames(names) : [];
  if (!shown) {
    return NextResponse.json(
      { error: "names must list 1 to 500 volume names (letters, digits, _ . -). Nothing was removed." },
      { status: 400 },
    );
  }
  try {
    const result = await pruneReclaimable(target, shown);
    return NextResponse.json(result);
  } catch (e) {
    const status = (e as { statusCode?: number }).statusCode;
    return NextResponse.json(
      { error: explain(e, target) },
      { status: isDeadlineError(e) || (e instanceof VolumePruneError && e.deadline) ? 504 : status === 403 ? status : 500 },
    );
  }
}
