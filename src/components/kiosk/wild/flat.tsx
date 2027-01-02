"use client";

/** The one renderer of a picture clock's flat numerals. Loaded with the face, never in the first load. */
import type { CSSProperties } from "react";
import type { FlatLayout } from "./engine";

export function FlatClock({ id, layout, time, style }: { id: string; layout: FlatLayout; time: string; style: CSSProperties }) {
  return (
    <>
      <span className="sr-only">{time}</span>
      {/* data-clock-face: the board's travel anchors on it. */}
      <svg aria-hidden data-clock-face={id} viewBox={layout.box.join(" ")} fill={layout.filled ? "currentColor" : "none"} stroke={layout.filled && !layout.stroke ? "none" : "currentColor"} strokeLinejoin={layout.filled ? "round" : undefined} strokeWidth={layout.stroke} strokeMiterlimit={6} style={style}>
        {layout.glyphs.map((g, i) => (
          <path key={i} d={g.d} transform={`translate(${g.x} ${g.y}) scale(${g.sx} ${g.sy}) translate(-50 -150)`} />
        ))}
        {layout.dots.map(([x, y, width, height]) => (
          <rect key={y} x={x} y={y} width={width} height={height} fill="currentColor" stroke="none" />
        ))}
      </svg>
    </>
  );
}
