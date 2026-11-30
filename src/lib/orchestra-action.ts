import { BODY_OVER_CAP, readJsonCapped } from "./read-capped.ts";
import { ORCHESTRA_ACTIONS, ORCHESTRA_NAME, orchestraWriteCredentials, postOrchestraAction, type OrchestraAction } from "./orchestra.ts";

const REQUEST_MAX = 1024;
const json = (status: number, error: string) => Response.json({ error }, { status });

/**
 * The checks and the call behind POST /api/orchestra/orchestrators/[name]/action. The route has already run
 * requireFullSession; everything here is cheap validation first, then the one upstream call with the write token.
 * Our own refusals use 400/403/413/415, never 401 (client.ts logs the browser out on 401).
 */
export async function orchestraActionResponse(req: Request, name: string): Promise<Response> {
  if (!(req.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) return json(415, "Send application/json.");
  if (!ORCHESTRA_NAME.test(name)) return json(400, "Invalid orchestrator name.");
  let body: unknown;
  try {
    body = await readJsonCapped(req, REQUEST_MAX);
  } catch (e) {
    return e instanceof Error && e.message === BODY_OVER_CAP ? json(413, "Request too large.") : json(400, "Invalid request body.");
  }
  const b = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  const action = b?.action;
  if (!b || !ORCHESTRA_ACTIONS.includes(action as OrchestraAction)) return json(400, "Unknown action.");
  if ("force" in b && typeof b.force !== "boolean") return json(400, "force must be true or false.");
  const creds = orchestraWriteCredentials();
  if (!creds) return json(403, "controls-off");
  const reply = await postOrchestraAction(creds, name, action as OrchestraAction, b.force === true);
  return Response.json(reply.body, { status: reply.status });
}
