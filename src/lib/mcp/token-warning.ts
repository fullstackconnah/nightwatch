import { MCP_TOKEN_MIN } from "@/lib/settings-checks";

let warned = false;
/** One warning per process for a token under MCP_TOKEN_MIN; never logs the token, its length or a prefix. */
export function warnIfShortToken(token: string | undefined): void {
  if (!token || token.length >= MCP_TOKEN_MIN || warned) return;
  warned = true;
  console.warn(`MCP token is shorter than ${MCP_TOKEN_MIN} characters; generate a new one in Settings.`);
}

/** Test seam: lets a test see the once-per-process warning again. */
export function resetShortTokenWarning(): void {
  warned = false;
}
