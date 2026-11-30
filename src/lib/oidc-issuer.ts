/** Discovery-document issuer check: trailing slashes are ignored on both sides
 *  (providers like Authentik publish `.../app/`), and scheme and host case and a default port (:443 https, :80 http)
 *  are normalised by URL. Path (case-sensitive), query and any other port must still match exactly. */
import { httpUrlError } from "./settings-checks.ts";

/** The env/config issuer gate: a plain http(s) URL (no login, query or fragment), trailing slashes dropped. */
export function checkedIssuer(raw: string): { issuer: string } | { error: string } {
  const error = httpUrlError("oidcIssuer", raw);
  return error ? { error } : { issuer: raw.replace(/\/+$/, "") };
}

export function sameIssuer(docIssuer: string, savedIssuer: string): boolean {
  const norm = (s: string) => {
    try {
      s = new URL(s).href; // lowercases scheme and host, drops a default port
    } catch {
      /* unparsable: compare as written */
    }
    return s.replace(/\/+$/, "");
  };
  return norm(docIssuer) === norm(savedIssuer);
}
