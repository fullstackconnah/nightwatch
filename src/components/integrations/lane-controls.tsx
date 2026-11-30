"use client";

/* One lane's Start / Stop / Restart. The house WriteAction holds the trigger, the question, the flight line and the
   failure; this file only decides which verbs show, what they say, and how the write settles. While a write is open the
   button set is held from the moment its frame opened: a Restart's settle snapshot reads "stopped" for a moment and
   must not swap the strip to Start under the flight line. */

import { useEffect, useRef, useState } from "react";
import { WriteAction } from "@/components/strips/write-action";
import { redirectOn401 } from "@/lib/client";
import { actionCopy, confirmSay, flightText, forceFor, isUnknownWrite, laneButtons, noteFor, outcomeFor, settle, type LaneAction, type LaneOutcome } from "@/lib/lane-action";
import { refreshOrchestraStatus } from "@/lib/use-orchestra";
import type { OrchestratorRunState, OrchestratorSummary } from "@/lib/types/orchestra";

const LABEL: Record<LaneAction, string> = { start: "Start", stop: "Stop", restart: "Restart" };
// B1's upstream 30 s + the 20 s settle deadline + slack, so the route's answer always lands before the house failure frame.
const WRITE_TIMEOUT_MS = 55_000;
// A refusal that changed what the strip should show: read the status again.
const REFRESH_ON = new Set(["already-running", "not-running", "controls-off"]);

class Refusal extends Error {
  constructor(readonly code: string | undefined, readonly status: number, readonly agents: string[]) {
    super(code ?? "refused");
  }
}

export function LaneControls({ o, control }: { o: OrchestratorSummary; control: "live" | "frozen" }) {
  const [busy, setBusy] = useState<{ action: LaneAction; state: OrchestratorRunState } | null>(null);
  const [note, setNote] = useState<{ text: string; visible: boolean } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const retried = useRef<Partial<Record<LaneAction, boolean>>>({});
  const wasBusy = useRef(false);
  // The settle poll outlives the strip by up to 20 s; a result after leaving must not touch state.
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const names = o.inFlight.map((a) => a.name);

  // The pressed trigger can unmount with the state change (Stop to Start); focus never falls to the page.
  useEffect(() => {
    if (busy) {
      wasBusy.current = true;
      return;
    }
    if (!wasBusy.current) return;
    wasBusy.current = false;
    retried.current = {};
    const at = document.activeElement;
    if (!at || at === document.body) root.current?.querySelector("button")?.focus();
  }, [busy]);

  // A matched result is spoken only; the S9 and S10 lines stay on screen until the next action.
  useEffect(() => {
    if (!note || note.visible) return;
    const t = setTimeout(() => setNote(null), 10_000);
    return () => clearTimeout(t);
  }, [note]);

  async function run(action: LaneAction, force: boolean) {
    setNote(null);
    const res = await fetch(`/api/orchestra/orchestrators/${encodeURIComponent(o.name)}/action`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(action === "start" ? { action } : { action, force }),
    });
    redirectOn401(res);
    const body = (await res.json().catch(() => ({}))) as { error?: unknown; agents?: unknown };
    const code = typeof body.error === "string" ? body.error : undefined;
    // The write may still land: wait for the strip to show it instead of calling it a failure.
    const unknown = isUnknownWrite(res.ok, res.status, code);
    if (!res.ok && !unknown) {
      if (code && REFRESH_ON.has(code) && alive.current) void refreshOrchestraStatus();
      if (code === "in-flight") retried.current[action] = true;
      const agents = Array.isArray(body.agents) ? body.agents.filter((a): a is string => typeof a === "string") : [];
      throw new Refusal(code, res.status, agents);
    }
    const want = action !== "stop";
    const matched = await settle(async () => (await refreshOrchestraStatus())?.orchestrators.find((l) => l.name === o.name)?.live, want, { stop: () => !alive.current });
    if (!alive.current) return;
    const outcome: LaneOutcome = outcomeFor(unknown, matched, action);
    setNote({ text: noteFor(outcome, action, o.name), visible: outcome !== "matched" });
  }

  const buttons = laneButtons(busy?.state ?? o.state);
  return (
    <div ref={root} className="ol-ctrl">
      {buttons.map((a) =>
        busy && busy.action !== a ? null : (
          <WriteAction
            key={a}
            label={LABEL[a]}
            ariaLabel={`${LABEL[a]} ${o.name}`}
            confirm={a !== "start"}
            say={a === "start" ? undefined : confirmSay(a, o.name, names)}
            yes={`Yes, ${a}`}
            danger
            flight={flightText(a)}
            failure={`Couldn’t ${a} ${o.name}`}
            disabled={control === "frozen"}
            describedBy="ol-guard"
            triggerClassName="md:w-full"
            timeoutMs={WRITE_TIMEOUT_MS}
            onActive={(on) => setBusy((p) => (on ? (p ?? { action: a, state: o.state }) : p?.action === a ? null : p))}
            softFailure={(e) => (e instanceof Refusal ? actionCopy(e.code, { status: e.status, agents: e.agents, action: a }) : actionCopy(undefined))}
            run={() => run(a, a !== "start" && forceFor(names.length, retried.current[a] === true))}
          />
        ),
      )}
      <span className="sr-only" role="status">{note?.text ?? ""}</span>
      {note?.visible && (
        <p className="ol-ctrl-note" aria-hidden="true">
          {note.text}
        </p>
      )}
    </div>
  );
}
