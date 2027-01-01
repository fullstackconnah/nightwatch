/* Standard view board (direction B): the pure layout choices, kept out of the components so they are unit-tested.
 * The 12-column board puts Today (with Scenes under it) beside Climate (row 1), then Lights, then Switches. */
/** Row 1 spans at `lg` by the number of climate zones; `tileColumns` is the Climate tile grid at `lg`. 0 zones: no Climate cell. */
export function rowOneSpans(zones: number): { today: number; climate: number; tileColumns: number } {
  if (zones <= 0) return { today: 12, climate: 0, tileColumns: 0 };
  if (zones === 1) return { today: 7, climate: 5, tileColumns: 1 };
  if (zones === 2) return { today: 5, climate: 7, tileColumns: 2 };
  return { today: 4, climate: 8, tileColumns: 3 }; // 4+ zones wrap and the page scrolls
}

/** Rows 2 and 3 at `lg` (lights shape 4): `lights` and `chips` (the Switches cell) spans, their columns, and `side` (Sensors,
 *  plus Scenes when they are not under Today). With no lights the board is the old one: Switches beside the side panel. */
export function rowTwoLayout({ lights, switches, scenes, sensors }: { lights: number; switches: number; scenes: number; sensors: number }) {
  const underToday = lights > 0 && scenes > 0 && scenes <= 4;
  const hasChips = switches > 0;
  const hasSide = sensors > 0 || (scenes > 0 && !underToday);
  const out = { lights: 0, lightColumns: 0, chips: 0, chipColumns: 0, side: 0, sceneColumns: 0, underToday };
  if (lights === 1 && hasChips) {
    Object.assign(out, { lights: 4, chips: 8, chipColumns: 3, side: hasSide ? 12 : 0, sceneColumns: hasSide ? 4 : 0 });
  } else {
    out.lights = lights === 0 ? 0 : !hasChips && hasSide ? 8 : 12;
    out.chips = !hasChips ? 0 : hasSide ? 8 : 12;
    out.chipColumns = !hasChips ? 0 : hasSide ? 3 : 4;
    // Alone on the board the side panel takes the row; beside anything else it is 4 wide.
    out.side = !hasSide ? 0 : hasChips || lights > 0 ? 4 : 12;
    out.sceneColumns = !hasSide ? 0 : out.side === 4 ? 2 : 4;
  }
  // A single light fills a 4-wide cell; 8 wide keeps tiles wide enough for a name; 2 or 4 lights leave no orphan in 2 columns.
  out.lightColumns = out.lights === 0 ? 0 : out.lights === 4 ? 1 : out.lights === 8 || lights === 2 || lights === 4 ? 2 : 3;
  return out;
}

// Whole class strings, because Tailwind only emits classes it can read in the source.
export const LG_COL_SPAN: Record<number, string> = {
  4: "lg:col-span-4",
  5: "lg:col-span-5",
  7: "lg:col-span-7",
  8: "lg:col-span-8",
  12: "lg:col-span-12",
};

/** The count beside a cell heading. */
export function onNote(items: { on: boolean }[]): string {
  return `${items.filter((i) => i.on).length} of ${items.length} on`;
}

// Grid columns inside the cells, by the counts above. Below 641 px every grid is 2 columns (tiles 1); 641 to 1023 px the cells are 6 or 12 wide.
export const TILE_COLS: Record<number, string> = {
  1: "grid-cols-1 min-[641px]:grid-cols-2 lg:grid-cols-1",
  2: "grid-cols-1 min-[641px]:grid-cols-2",
  3: "grid-cols-1 min-[641px]:grid-cols-2 lg:grid-cols-3",
};
export const CHIP_COLS: Record<number, string> = {
  3: "grid-cols-2 min-[641px]:grid-cols-4 lg:grid-cols-3",
  4: "grid-cols-2 min-[641px]:grid-cols-4",
};
export const SCENE_COLS: Record<number, string> = {
  2: "grid-cols-2 min-[641px]:grid-cols-4 lg:grid-cols-2",
  4: "grid-cols-2 min-[641px]:grid-cols-4",
};
