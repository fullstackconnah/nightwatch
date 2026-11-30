import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { publicSystem } from "./orchestra-settings.ts";

// The route and middleware need @/ aliases and next/server, so they are pinned as source (precedent: middleware-matcher.test.ts).
const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const route = read("../app/api/desk/glance/route.ts");
const mw = read("../middleware.ts");

test("route exports only GET and dynamic", () => {
  const exported = [...route.matchAll(/^export\s+(?:async\s+)?(?:function|const)\s+(\w+)/gm)].map((m) => m[1]).sort();
  assert.deepEqual(exported, ["GET", "dynamic"]);
  assert.match(route, /^export const dynamic = "force-dynamic";/m);
});

test("every response path is no-store", () => {
  assert.match(route, /^const NO_STORE = \{ "Cache-Control": "no-store" \};/m);
  const responses = [...route.matchAll(/NextResponse\.json\(/g)].length;
  const withHeader = [...route.matchAll(/NextResponse\.json\([^;]*headers: NO_STORE/g)].length;
  assert.equal(responses, 1);
  assert.equal(withHeader, responses);
});

test("route reads both settings per request and hands the check order to deskGlanceResponse", () => {
  assert.match(route, /^\s+deskToken: systemSetting\("deskToken", "DESK_TOKEN"\),/m);
  assert.match(route, /^\s+mcpToken: systemSetting\("mcpToken", "MCP_TOKEN"\),/m);
  assert.doesNotMatch(route, /^const \w+ = systemSetting/m);
  assert.match(route, /await deskGlanceResponse\(/);
  assert.match(route, /build: buildReport,/);
  assert.match(route, /buildGlance\(/);
});

test("route falls back to null vitals on failure", () => {
  assert.match(route, /try \{[^}]*kioskVitals\(host\)[^}]*\} catch/);
});

test("route gives the attention report and host vitals one shared 8 s deadline, started together", () => {
  assert.match(route, /^const REPORT_MS = 8000;/m);
  assert.match(route, /const reportP = within\(getAttentionReport\(null\), REPORT_MS, null\);/);
  assert.match(route, /const hostP = within\(getHostVitals\(\), REPORT_MS, null\);/);
  assert.ok(route.indexOf("hostP = within(") < route.indexOf("await reportP"));
  assert.match(route, /if \(!report\) throw new Error/);
});

test("middleware: exact path check before the cross-site and public-path checks, not in PUBLIC_PATHS", () => {
  assert.match(mw, /^\s+if \(isDeskGlancePath\(pathname\)\) return NextResponse\.next\(\);/m);
  assert.ok(mw.indexOf("isDeskGlancePath(pathname)") < mw.indexOf("crossSiteWriteRefused(req.method"));
  const list = /const PUBLIC_PATHS = \[([^\]]*)\]/.exec(mw)?.[1] ?? "";
  assert.doesNotMatch(list, /desk/);
});

test("publicSystem drops deskToken", () => {
  const out = publicSystem({ deskToken: "x".repeat(40), hermesApiUrl: "http://h" });
  assert.equal(JSON.stringify(out).includes("deskToken"), false);
  assert.equal(out?.hermesApiUrl, "http://h");
});

test("settings/system POST keeps an unknown existing field (so deskToken) and never names it", () => {
  const r = read("../app/api/settings/system/route.ts");
  assert.match(r, /^\s+\.\.\.existing,/m);
  assert.doesNotMatch(r, /deskToken/);
});

test("no console. in the new files, the middleware or mcp auth", () => {
  for (const p of ["./bearer.ts", "./desk-auth.ts", "./desk-glance.ts", "./desk-glance-response.ts", "./now-playing.ts", "./container-counts.ts", "../app/api/desk/glance/route.ts", "../middleware.ts", "./mcp/auth.ts"]) {
    assert.doesNotMatch(read(p), /console\./, p);
  }
});

test("mcp auth delegates to bearerMatches", () => {
  const a = read("./mcp/auth.ts");
  assert.match(a, /^import \{ bearerMatches \} from "@\/lib\/bearer";/m);
  assert.doesNotMatch(a, /timingSafeEqual/);
});

test("glance route races its weather and camera extras and reads the flag as a strict boolean", () => {
  assert.match(route, /glanceWeatherExtras\(getWeather, EXTRA_MS, displayTimeZone\(\)\)/);
  assert.match(route, /within\(cameraAvailable\(\), EXTRA_MS, false\)/);
  assert.match(route, /loadConfig\(\)\.system\?\.deskCamera === true/);
  assert.match(route, /^const EXTRA_MS = 1500;/m);
});

test("glance route races its media extras before the attention report", () => {
  assert.match(route, /glanceMediaExtras\(\(\) => pickNowPlaying\(ha, getJellyfinNowPlaying\), getKioskDownloads, EXTRA_MS\)/);
  assert.ok(route.indexOf("glanceMediaExtras(") < route.indexOf("getAttentionReport(null)"));
});

test("glance route shares one lazy HA call per request and races the home extras before the attention report", () => {
  assert.match(route, /let haP: Promise<HaStatesResponse> \| undefined;/);
  assert.match(route, /const ha = \(\) => \(haP \?\?= getHaStates\(\)\);/);
  assert.equal(route.match(/getHaStates\(\)/g)?.length, 1);
  assert.match(route, /glanceHomeExtras\(ha, getHiddenSettingsIds, \(\) => collectCounts\(listContainers\), EXTRA_MS\)/);
  assert.ok(route.indexOf("glanceHomeExtras(") < route.indexOf("getAttentionReport(null)"));
  assert.ok(route.indexOf("const ha =") > route.indexOf("async function buildReport"), "the shared call lives inside the request, never at module level");
});
