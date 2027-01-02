// W1b: the ledge under a picture clock. Nothing here applies off a scene.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { KIOSK_ACCENTS } from "../../../lib/kiosk-accent.ts";
import { SUNROOM_STOPS, sunroomStateAt } from "../../../lib/sunroom-light.ts";
import { fitChips, limitBesidePill } from "../glance-fit.ts";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r/g, "");
const surface = () => read("../kiosk-surface.tsx");
const glance = () => read("../kiosk-glance.tsx");
const css = () => read("../../../app/kiosk/sunroom/surface.css");

describe("A: no lift on a scene", () => {
  it("lifts neither cluster while a scene is up, and still does without one", () => {
    assert.match(surface(), /lifted=\{npOn && !sceneUp\}/);
    assert.match(surface(), /data-lifted=\{\(npOn && !sceneUp\) \|\| undefined\}/);
  });
});

describe("B: lights fold beside the pill", () => {
  it("stops 12 px short of the centred pill", () => {
    assert.equal(limitBesidePill(1180, 448, 20, 12), 334);
    assert.equal(limitBesidePill(1024, 448, 20, 12), 256);
  });
  it("keeps timers, six lights and the +n chip inside that at both sizes", () => {
    const widths = [90, 120, 160, 100, 140, 110];
    for (const vw of [1180, 1024]) {
      const limit = limitBesidePill(vw, 448, 20, 12);
      const k = fitChips(widths, limit - 44 - 12, 12, 56);
      const used = 44 + 12 + widths.slice(0, k).reduce((s, w) => s + w + 12, 0) + 56;
      assert.ok(k < widths.length && used <= limit, `${vw}: ${used} > ${limit}`);
    }
  });
  it("measures the pill on a scene and refits when it or a chip changes size", () => {
    assert.match(surface(), /besidePill=\{npOn && sceneUp\}/);
    assert.match(glance(), /\[key, entities, lifted, besidePill, tick, fit, lights\]/);
    assert.match(glance(), /limitBesidePill\(window\.innerWidth, pill\.offsetWidth/);
    assert.match(glance(), /new ResizeObserver/);
  });
});

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const lum = (c: number[]) => {
  const [r, g, b] = c.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: number[], b: number[]) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};
const mix = (a: string, share: number, b: string) => rgb(a).map((v, i) => v * share + rgb(b)[i] * (1 - share));

describe("C: chip surface", () => {
  const block = () => css().slice(css().indexOf("/* Ledge chips"), css().indexOf("/* T1 glance type"));
  it("fills both clusters with --sr-panel and the chip shadow, only on a scene", () => {
    const rules = block().match(/^\[data-kiosk-theme[^{]*\{/gm) ?? [];
    assert.ok(rules.length >= 5);
    for (const r of block().split("}").filter((r) => r.includes("{"))) assert.match(r, /:has\(\[data-scene="on"\]\)/);
    assert.match(block(), /background-color: var\(--sr-panel\);/);
    assert.match(block(), /box-shadow: var\(--sr-shadow-bevel\), var\(--sr-shadow-control\);/);
    assert.match(block(), /color-mix\(in srgb, var\(--sr-accent\) 8%, var\(--sr-panel\)\)/);
    assert.match(block(), /color-mix\(in srgb, var\(--sr-warn\) 10%, var\(--sr-panel\)\)/);
    assert.match(block(), /:disabled[^{]*\{[^}]*color: var\(--sr-ink-faint\);[^}]*opacity: 1;/);
    assert.doesNotMatch(block(), /^\s*background:/m);
  });
  it("gives a running timer the lit mix, not its own 10 % wash", () => {
    assert.match(block(), /:is\(\[class\*="bg-accent\/10"\], \[class\*="from-accent\/10"\]\) \{[^}]*8%[^}]*background-image: none;/);
  });
  it("narrows the pill so the note icon stays 12 px clear of it at 1024 with two-digit counts", () => {
    assert.match(block(), /\[data-sr-np\] \{\s*max-width: 26rem;\s*min-height: 56px;/);
    // inset, alerts, downloads, note and their gaps, from the buttons' own classes
    assert.ok(1024 - (20 + 92 + 12 + 94 + 12 + 56) - (512 + (26 * 16) / 2) >= 12);
  });
  it("keeps every ink at 4.5:1 or more, all day, in any weather and accent", () => {
    let low = Infinity;
    let where = "";
    for (const sw of [null, ...KIOSK_ACCENTS])
      for (let t = 0; t < SUNROOM_STOPS.length; t += 0.1)
        for (const over of [{}, { cloud01: 1 }, { cloud01: 1, rain01: 1 }]) {
          const p = sunroomStateAt(t, { ...over, accent: sw }).palette;
          const pairs: [string, string, number[]][] = [
            ["ink-dim", p.inkDim, rgb(p.panel)],
            ["ink-faint (disabled)", p.inkFaint, rgb(p.panel)],
            ["accent on lit", p.accent, mix(p.accent, 0.08, p.panel)],
            ["warn on warn", p.warn, mix(p.warn, 0.1, p.panel)],
            ["warn on panel (note)", p.warn, rgb(p.panel)],
            ["bg on bad", p.bg, rgb(p.bad)],
            ["ink-faint on lit (pending)", p.inkFaint, mix(p.accent, 0.08, p.panel)],
          ];
          for (const [name, ink, fill] of pairs) {
            const r = ratio(rgb(ink), fill);
            if (r < low) [low, where] = [r, `${name} t=${t.toFixed(1)} ${JSON.stringify(over)} ${sw?.id}`];
          }
        }
    assert.ok(low >= 4.5, `${low.toFixed(2)} ${where}`);
  });
});

const note = () => read("./ledge.tsx");

describe("E and F: the note chip", () => {
  it("keeps the last answer while a dead feed is asked again", () => {
    assert.match(note(), /useSettled\(useFreshness\(useKioskHealth\(pollMs\)\)\.status\)/);
    assert.match(note(), /useSettled\(useWeatherView\(\)\.status\)/);
  });
  it("sits first in the corner cluster, told about the pill and the stored strip", () => {
    assert.match(surface(), /data-lifted=[\s\S]{0,80}>\s*<LedgeNote [^>]*playing=\{npOn\} news=\{glanceBandIds\.includes\("news"\)\}[^>]*onOpen=\{onInteraction\}/);
  });
  it("mounts its feeds only while a scene is up, and reuses their hooks", () => {
    assert.match(note(), /useSceneUp\(\) \? <Note \{\.\.\.props\} \/> : null/);
    for (const h of [/useKioskHealth\(pollMs\)/, /useWeatherView\(\)/, /useBinNight\(period\)/, /useKioskBriefing\(news \|\| period === "morning"\)/]) assert.match(note(), h);
    assert.doesNotMatch(note(), /useSWR|fetch\(|dangerouslySetInnerHTML|animate-|kiosk-breathe/);
  });
  it("is one button, 56 px, at most 448, one line; an icon with the full text as its label while music plays", () => {
    assert.equal(note().match(/<button/g)?.length, 1);
    assert.match(note(), /h-14/);
    assert.match(note(), /max-w-md/);
    assert.match(note(), /truncate/);
    assert.match(note(), /aria-label=\{playing \? shown\.text : undefined\}/);
    assert.match(note(), /playing \? "w-14/);
  });
  it("keeps 12 px clear of both clusters, following their size", () => {
    assert.match(note(), /style=\{noteInsets\(edges\.from, window\.innerWidth - edges\.to, window\.innerWidth\)\}/);
    assert.match(note(), /new ResizeObserver/);
  });
  it("opens the board on click, not on the press, and holds its text while pressed", () => {
    assert.match(note(), /e\.stopPropagation\(\);\s*setHeld\(shown\)/);
    assert.match(note(), /onOpen\(\)/);
    assert.match(note(), /const shown = note \?\? held/);
  });
  it("announces server trouble once, politely, and no headline", () => {
    assert.match(note(), /<span role="status" className="sr-only">\s*\{shown\?\.trouble \? shown\.text\.split\(" · "\)\[0\] : ""\}/);
  });
  it("reads from across the room, and trouble carries a shield and a warn border", () => {
    assert.match(note(), /text-xl font-semibold/);
    assert.match(note(), /shown\.trouble \? "border-2 border-warn text-warn" : "border border-line text-ink"/);
    assert.match(note(), /<Icon size=\{playing \? 24 : 20\} aria-hidden/);
    assert.match(note(), /server: ShieldAlert, bins: Trash, weather: CloudOff, briefing: Newspaper, headline: Newspaper/);
    assert.match(note(), /\(playing \|\| shown\.trouble\) && <Icon/);
  });
});
