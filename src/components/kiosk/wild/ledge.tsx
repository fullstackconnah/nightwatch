"use client";

/** The ledge's note under a picture clock: the one thing the hidden resting view would have said (noteFor), as a button
 *  that opens the board. A child of the corner cluster: centred on the screen when 448 px are free there (else
 *  between the clusters), or a 56 px icon beside them while
 *  music plays. Nothing here is mounted without a scene. */
import { useLayoutEffect, useState } from "react";
import { CloudOff, Newspaper, ShieldAlert, Trash } from "lucide-react";
import { useKioskBriefing, useWeatherView, type KioskPeriod } from "@/components/kiosk/kiosk-display";
import { useBinNight } from "@/components/kiosk/kiosk-bins";
import { binLineSegments } from "@/lib/bin-night";
import { useFreshness, useKioskHealth } from "@/lib/kiosk-client";
import { noteFor, noteInsets, settled } from "@/lib/kiosk-scene-day";
import { isFailureText } from "@/lib/kiosk-widgets";
import { cn } from "@/lib/utils";
import { useSceneUp } from "./state";

const ICONS = { server: ShieldAlert, bins: Trash, weather: CloudOff, briefing: Newspaper, headline: Newspaper };

interface NoteProps { period: KioskPeriod; playing: boolean; news: boolean; pollMs: number; onOpen: () => void }

function useSettled<T extends string>(status: T): T {
  const [last, setLast] = useState(status);
  const now = settled(last, status);
  if (now !== last) setLast(now);
  return now;
}

export function LedgeNote(props: NoteProps) {
  return useSceneUp() ? <Note {...props} /> : null;
}

function Note({ period, playing, news, pollMs, onOpen }: NoteProps) {
  const server = useSettled(useFreshness(useKioskHealth(pollMs)).status);
  const weather = useSettled(useWeatherView().status);
  const bins = useBinNight(period);
  const briefing = useKioskBriefing(news || period === "morning");
  const first = (briefing.data?.status === "ok" && briefing.data.news?.headlines.find((l) => !isFailureText(l))) || null;
  const note = noteFor({
    server,
    weather,
    bins: bins && binLineSegments(bins).map((s) => s.text).join(""),
    briefing: period === "morning" ? first : null,
    headline: news ? first : null,
  });
  // A note that clears under the finger stays until the press ends, or the press would open nothing.
  const [held, setHeld] = useState<typeof note>(null);
  const shown = note ?? held;
  const [edges, setEdges] = useState({ from: 0, to: 0 });

  useLayoutEffect(() => {
    const [tiles, corner] = ["tiles", "corner"].map((z) => document.querySelector(`[data-rain-zone="${z}"]`));
    const read = () => setEdges({ from: tiles?.getBoundingClientRect().right ?? 0, to: corner?.getBoundingClientRect().left ?? window.innerWidth });
    const ro = new ResizeObserver(read);
    [tiles, corner].forEach((n) => n && ro.observe(n));
    window.addEventListener("resize", read);
    read();
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", read);
    };
  }, []);

  const Icon = ICONS[shown?.kind ?? "server"];
  return (
    <>
      <span role="status" className="sr-only">
        {shown?.trouble ? shown.text.split(" · ")[0] : ""}
      </span>
      {shown && (
        <div
          className={playing ? "contents" : "pointer-events-none fixed bottom-[calc(1rem+env(safe-area-inset-bottom))] flex justify-center"}
          style={noteInsets(edges.from, window.innerWidth - edges.to, window.innerWidth)}
        >
          <button
            type="button"
            data-ledge-note
            aria-label={playing ? shown.text : undefined}
            onPointerDown={(e) => {
              e.stopPropagation();
              setHeld(shown);
            }}
            // After the click, which follows at once.
            onPointerUp={() => setTimeout(() => setHeld(null), 400)}
            onPointerCancel={() => setHeld(null)}
            onClick={() => onOpen()}
            className={cn(
              "pointer-events-auto flex h-14 items-center justify-center gap-2 rounded-md text-xl font-semibold outline-none kiosk-press focus-visible:ring-1 focus-visible:ring-accent",
              playing ? "w-14 shrink-0" : "min-w-0 max-w-md px-4",
              shown.trouble ? "border-2 border-warn text-warn" : "border border-line text-ink",
            )}
          >
            {(playing || shown.trouble) && <Icon size={playing ? 24 : 20} aria-hidden className="shrink-0" />}
            {!playing && <span className="truncate">{shown.text}</span>}
          </button>
        </div>
      )}
    </>
  );
}
