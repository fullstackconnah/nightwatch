// Fixtures for scripts/settings-shots.mjs: GET /api/settings bodies, one per capture state. Placeholders only (the repo is
// public): hosts are homelab.local, secrets are the word "set". NOW pins the page clock; the stamps are offsets from it.
export const NOW = Date.parse("2026-11-05T01:00:00Z");
const ago = (days) => new Date(NOW - days * 86_400_000).toISOString();

const config = () => ({
  homeassistant: { url: "http://homelab.local:8123" },
  npm: { url: "http://homelab.local:81", email: "admin@example.com" },
  forgejo: { url: "http://homelab.local:3010" },
  minecraft: { managerUrl: "http://homelab.local:8090", rconHost: "homelab.local", rconPort: 25575 },
  system: { oidcIssuer: "http://homelab.local:9091", oidcClientId: "nightwatch", orchestraUrl: "http://homelab.local:7420" },
  urls: {}, icons: {}, hidden: [], groups: [],
  widgets: [{ id: "w1", type: "generic", container: "sonarr", url: "http://homelab.local:8989", keySet: true, passwordSet: false, paths: "Queued:queue.total" }],
});

const calm = () => ({
  config: config(),
  meta: {
    widgetTypes: ["generic"], publicHost: "homelab.local", dockgeUrl: "http://homelab.local:5001", authConfigured: true,
    dataDir: "/data", mcpEnabled: true, mcpEndpoint: "http://homelab.local:3005/api/mcp",
    kioskPinConfigured: true, orchestraConfigured: true, orchestraTokenSet: true, orchestraTokenSaved: true, orchestraWriteTokenSet: false, orchestraWriteTokenSaved: false, ssoConfigured: true, ssoIssuerHost: "homelab.local",
  },
  integrations: {
    homeassistant: { configured: true, updatedAt: ago(9) },
    npm: { configured: true, updatedAt: ago(9) },
    forgejo: { configured: true, updatedAt: ago(9) },
    github: { configured: true, updatedAt: ago(9) },
    media: { configured: true, updatedAt: ago(9) },
    minecraft: { configured: true, updatedAt: ago(5), curseforgeKeySet: true, rconPasswordSet: true },
    calendar: { configured: false, updatedAt: null, lastSyncAt: null, eventsThisWeek: null, problem: null },
  },
  system: { mcpTokenConfigured: true, kioskPinConfigured: true, kioskPinSaved: true, oidcClientSecretConfigured: true, updatedAt: ago(7) },
});

const none = () => {
  const f = calm();
  for (const k of ["homeassistant", "npm", "forgejo", "github", "media", "minecraft"]) f.integrations[k] = { configured: false };
  f.integrations.minecraft = { configured: false };
  f.system = { ...f.system, mcpTokenConfigured: false, kioskPinConfigured: false, kioskPinSaved: false, oidcClientSecretConfigured: false };
  return f;
};

const partial = () => {
  const f = calm();
  f.integrations.npm = { configured: false };
  f.integrations.github = { configured: false };
  return f;
};

const noPassword = () => {
  const f = calm();
  f.meta.authConfigured = false;
  return f;
};

// The Orchestra token comes only from the server environment: configured, but nothing saved to Clear.
const orchestraEnvOnly = () => {
  const f = calm();
  f.meta.orchestraTokenSaved = false;
  return f;
};

// key: fixture name. `get` is what GET /api/settings answers; "hang" never answers (loading); "fail" answers 500.
export const FIXTURES = {
  calm: { get: calm() },
  partial: { get: partial() },
  none: { get: none() },
  loading: { get: "hang" },
  loadError: { get: "fail" },
  noPassword: { get: noPassword() },
  orchestraEnvOnly: { get: orchestraEnvOnly() },
  // Opens fine, then every later GET fails: the refresh-failed look.
  refreshFailed: { get: calm(), failAfter: 1 },
  // Same body as calm; the save routes answer 500, so a typed draft meets a failed save.
  saveFailed: { get: calm(), saveStatus: 500 },
  // MCP off and no Dockge link: the Access rows that only show in that condition.
  mcpOff: { get: (() => { const f = calm(); f.meta.mcpEnabled = false; f.system.mcpTokenConfigured = false; f.meta.dockgeUrl = ""; return f; })() },
};

// A plain-words list of the containers the Dashboard strip counts (names only).
export const CONTAINERS = { containers: ["sonarr", "radarr", "jellyfin"].map((name) => ({ id: name, name, state: "running", status: "Up 2 days", image: "example/" + name, ports: [], labels: {} })), groups: [], counts: { total: 3, running: 3, paused: 0, stopped: 0, restarting: 0, unhealthy: 0 } };
