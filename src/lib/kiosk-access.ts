// Exactly what an elevated kiosk calls (kiosk-admin-panel):
// the container list and container lifecycle actions (the route itself accepts only
// start/stop/restart/pause/unpause — no remove or kill).
// Everything else needs a real session.
const ELEVATED_KIOSK_ALLOWED: ReadonlyArray<readonly [method: string, path: RegExp]> = [
  ["GET", /^\/api\/docker\/containers$/],
  ["POST", /^\/api\/docker\/containers\/[^/]+\/action$/],
];

export function kioskMayCall(method: string, pathname: string): boolean {
  return ELEVATED_KIOSK_ALLOWED.some(([m, re]) => m === method && re.test(pathname));
}
