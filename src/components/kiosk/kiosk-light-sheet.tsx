"use client";

/* One lamp's sheet (Sunroom): on or off, brightness and three levels, with chips for the other lamps. Opened by holding
   a lamp key or by "Adjust"; KioskHub owns it, so it stays up while Home Assistant is away. The shell is the timers and
   auto-off sheet; the write rules are the key's own (lampGesture) through the same useLampHolds. */

import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type RefObject } from "react";
import { X } from "lucide-react";
import { KioskPortal } from "@/components/kiosk/kiosk-overlay-host";
import { SunSheetGrabber, slideSheetOut } from "@/components/kiosk/kiosk-sheet-grabber";
import { SunCatch, SunSwitchTrack, aimCatch } from "@/components/kiosk/kiosk-sun-catch";
import { LampFailed, UNKNOWN_PAINT, WRITE_AFTER_MS, paintVars, type Lamps } from "@/components/kiosk/kiosk-light-tile";
import { LAMP_LEVELS, gestureBusy, lampGesture, lampStatus, levelLit, type Gesture, type GestureEvent } from "@/lib/kiosk-lamp";
import type { HaLight } from "@/lib/types/ha";

const CHIP = "sr-chip sr-chip-sm kiosk-press flex h-11 min-w-11 max-w-full items-center justify-center rounded-md border border-line px-3 text-sm outline-none focus-visible:ring-1 focus-visible:ring-accent";

interface Props {
  lamps: Lamps;
  /** The open lamp; it is in `lamps.shown` (KioskHub closes the sheet otherwise). */
  id: string;
  /** Selector of the key that opened the sheet: focus goes back there. Looked up on close, the node may be a new one. */
  from: string;
  /** Home Assistant is not answering: the last known state stays, nothing can be sent. */
  down: boolean;
  failed: boolean;
  onPick: (id: string) => void;
  onClose: () => void;
}

export function KioskLightSheet({ lamps, id, from, down, failed, onPick, onClose }: Props) {
  const { shown } = lamps;
  const light = shown.find((l) => l.entityId === id)!;
  const dialogRef = useRef<HTMLDivElement>(null);
  const closing = useRef(false);
  const fromBackdrop = useRef(false);
  /** Sends the slider's waiting level, once. */
  const flush = useRef(() => {});

  useEffect(() => {
    dialogRef.current?.focus();
    return () => document.querySelector<HTMLElement>(from)?.focus();
  }, [from]);
  // A control that goes disabled drops focus to <body>, where Escape and the Tab trap no longer hear it.
  useEffect(() => {
    const box = dialogRef.current;
    if (box && !box.contains(document.activeElement)) box.focus();
  }, [down, light.available, id]);

  function requestClose(v?: number) {
    if (closing.current) return;
    closing.current = true;
    flush.current();
    const node = dialogRef.current;
    if (node && slideSheetOut(node, onClose, v)) return;
    onClose();
  }

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === "Escape") {
      e.preventDefault();
      requestClose();
      return;
    }
    const box = dialogRef.current;
    if (e.key !== "Tab" || !box) return;
    const focusable = Array.from(box.querySelectorAll<HTMLElement>("button:not([disabled]), input:not([disabled])"));
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;
    if (e.shiftKey ? active === first || active === box : active === last) {
      e.preventDefault();
      (e.shiftKey ? last : first)?.focus();
    }
  }

  const trouble = down ? "Home Assistant isn't answering." : light.available ? null : "This light isn't answering. Check it has power.";

  return (
    <KioskPortal>
      <div
        data-sr-overlay="sheet"
        className="fixed inset-0 z-50 flex items-center justify-center bg-bg/90 px-4 py-6 backdrop-blur-sm"
        // The sheet opens under a finger that is still down: its release must not close it.
        onPointerDown={(e) => {
          fromBackdrop.current = e.target === e.currentTarget;
          if (fromBackdrop.current) e.preventDefault();
        }}
        onClick={(e) => {
          if (fromBackdrop.current && e.target === e.currentTarget) requestClose();
        }}
      >
        <div
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby="kiosk-light-title"
          tabIndex={-1}
          onKeyDown={onKeyDown}
          onContextMenu={(e) => e.preventDefault()}
          data-sr-face="float"
          className="panel flex max-h-full w-full max-w-[720px] flex-col overflow-hidden outline-none"
        >
          <SunSheetGrabber panelRef={dialogRef} onDismiss={requestClose} />
          <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
            <h2 id="kiosk-light-title" data-sr-title className="min-w-0 truncate text-sm font-semibold tracking-tight" title={light.name}>
              {light.name}
            </h2>
            <button
              type="button"
              onClick={() => requestClose()}
              aria-label="Close"
              className="-mr-2.5 flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-ink-dim outline-none hover:text-ink focus-visible:ring-1 focus-visible:ring-accent"
            >
              <X size={16} />
            </button>
          </div>

          <div data-sr-sheet-body className="space-y-4 overflow-y-auto px-4 py-4">
            {shown.length > 1 && (
              <div role="group" aria-label="Lamps" className="flex flex-wrap gap-2">
                {shown.map((l) => (
                  <button key={l.entityId} type="button" aria-pressed={l.entityId === id} title={l.name} onPointerDown={aimCatch} onClick={() => onPick(l.entityId)} className={CHIP}>
                    <SunCatch />
                    <span className="truncate">{l.name}</span>
                  </button>
                ))}
              </div>
            )}
            <SheetStatus key={id} failed={failed} name={light.name} status={trouble ?? lampStatus(light)} />
            <LampControls key={id} lamps={lamps} light={light} disabled={trouble !== null} flush={flush} />
          </div>
        </div>
      </div>
    </KioskPortal>
  );
}

/** Keyed by lamp. A failure already showing when its view opened was announced by the board. */
function SheetStatus({ failed, name, status }: { failed: boolean; name: string; status: string }) {
  const [old, setOld] = useState(failed);
  if (old && !failed) setOld(false);
  return failed ? (
    <LampFailed name={name} quiet={old} className="sr-lamp-line" />
  ) : (
    <p role="status" className="text-ink">
      {status}
    </p>
  );
}

/** Keyed by lamp: leaving it (another chip, or the sheet closing) sends what was waiting. */
function LampControls({ lamps, light, disabled, flush }: { lamps: Lamps; light: HaLight; disabled: boolean; flush: RefObject<() => void> }) {
  const id = light.entityId;
  const gesture = useRef<Gesture | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** The level under a finger: no feed update moves the thumb while it is held. Null `pct` is off. */
  const [grab, setGrab] = useState<{ pct: number | null } | null>(null);

  const feed = (e: GestureEvent) => {
    const [next, effects] = lampGesture(gesture.current, e);
    gesture.current = next;
    for (const effect of effects) {
      if (effect.type === "ask") lamps.ask(id, true, effect.pct);
      else if (effect.type === "write") lamps.send({ entityId: id, action: "set_light", on: true, brightnessPct: effect.pct });
      else if (effect.type === "toggle") lamps.send({ entityId: id, action: "toggle", on: !light.on });
      else if (effect.type === "revert") lamps.revert(id);
      else if (effect.type === "arm" || effect.type === "disarm") {
        clearTimeout(timer.current);
        if (effect.type === "arm") timer.current = setTimeout(() => feedRef.current({ type: "rest" }), WRITE_AFTER_MS);
      }
    }
  };
  const feedRef = useRef(feed);
  feedRef.current = feed;

  const sendNow = () => {
    clearTimeout(timer.current);
    feedRef.current({ type: "rest" });
  };
  const drop = () => {
    if (gestureBusy(gesture.current)) feedRef.current({ type: "cancel" });
  };
  const release = () => {
    setGrab(null);
    lamps.setHeld(id, false);
  };
  useEffect(() => {
    flush.current = sendNow;
    return () => {
      sendNow();
      lamps.setHeld(id, false);
    };
    // Mount-only: everything here reads refs and the stable hook callbacks.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (disabled) drop();
  }, [disabled]); // eslint-disable-line react-hooks/exhaustive-deps

  const seen = lamps.seen.get(id);
  const level = light.on ? (light.brightnessPct ?? seen?.pct ?? 100) : null;
  const pct = grab ? grab.pct : level;
  const word = pct === null ? "Off" : `${pct}%`;

  return (
    <>
      <button
        type="button"
        role="switch"
        aria-checked={light.on}
        aria-label="Light"
        disabled={disabled}
        onPointerDown={aimCatch}
        // A click with `keyboard` is a tap that no slide can swallow; it also drops a waiting level.
        onClick={() => feed({ type: "click", keyboard: true })}
        className={`sr-switch kiosk-press flex h-11 w-full items-center justify-between rounded-md border px-3 outline-none focus-visible:ring-1 focus-visible:ring-accent ${light.on ? "border-accent-dim text-accent" : "border-line text-ink-dim"}`}
      >
        <span className="text-sm font-semibold">Light</span>
        <SunSwitchTrack />
        <span className="sr-state font-mono text-xs">{light.on ? "on" : "off"}</span>
      </button>

      {light.dimmable && (
        <div className="space-y-2">
          <div className="flex items-baseline justify-between">
            <h3 className="microlabel" data-sr-group>
              Brightness
            </h3>
            <span className="text-sm tabular-nums text-ink">{word}</span>
          </div>
          <input
            type="range"
            className="sr-dimmer"
            min={1}
            max={100}
            step={1}
            value={pct ?? 1}
            disabled={disabled}
            aria-label="Brightness"
            aria-valuetext={pct === null ? "Off" : `${pct} percent`}
            style={
              {
                ...paintVars(seen?.paint ?? UNKNOWN_PAINT),
                // Ends under the middle of the 12 px thumb; off is empty.
                "--dim-fill": pct === null ? "0%" : `calc(6px + (100% - 12px) * ${((pct - 1) / 99).toFixed(4)})`,
              } as CSSProperties
            }
            onPointerDown={() => {
              setGrab({ pct: level });
              lamps.setHeld(id, true);
            }}
            onPointerUp={release}
            onPointerCancel={() => {
              // The sheet took the swipe for scrolling.
              drop();
              release();
            }}
            onChange={(e) => {
              const next = Number(e.target.value);
              if (grab) setGrab({ pct: next });
              feed({ type: "key", pct: next });
            }}
          />
          <div className="flex flex-wrap gap-2">
            {LAMP_LEVELS.map(([name, to]) => (
              <button
                key={name}
                type="button"
                disabled={disabled}
                aria-pressed={levelLit(pct, to)}
                onPointerDown={aimCatch}
                onClick={() => {
                  feed({ type: "key", pct: to });
                  sendNow();
                }}
                className={CHIP}
              >
                <SunCatch />
                <span>
                  {name} {to}%
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
