// The call screen's tiles fill the space between the header and the call
// bar, split by how many people are in the call (the owner 2026-11-25: "as
// people join, consume the available space"; a 1:1 call the same way).
// KitCall reads the count from the kit's roster, and whether the area is
// wider than tall, and puts the answer on the people area (`data-*` and
// CSS variables); sewKit.css lays the kit's tiles out from it.
//
//   1        one tile, the whole area
//   2        stacked (tall area) / side by side (wide)
//   3–4      2 × 2
//   5–6      2 columns × 3 rows (tall) / 3 × 2 (wide)
//   7–9      3 × 3
//   10+      3 columns (tall) / 4 (wide), rows of CALL_GRID_MIN_ROW, the
//            area scrolls down (never sideways)
//
// Someone else's screen share: their tile across the top, two rows tall,
// everyone else in a row (or two, tall area) under it; more than fits, the
// area scrolls.
//
// Whatever the count, a row is never shorter than CALL_GRID_MIN_READABLE_ROW
// (room for the avatar and the name) in the measured area: when the split
// would make it so (a phone on its side with 3 or more, a share there), the
// area scrolls instead, rows of CALL_GRID_MIN_ROW, as many columns as the
// scrolling grid (3 tall, 4 wide, never more than the people).

export type CallGridLayout = "grid" | "share";

export type CallGrid = {
  layout: CallGridLayout;
  /** Columns the area is split into. */
  cols: number;
  /** Rows the area is split into (the share's two included). With `scroll`,
   *  the rows there are, each at least CALL_GRID_MIN_ROW. */
  rows: number;
  /** More people than fit: rows of a minimum height, the area scrolls. */
  scroll: boolean;
  /** A tile's avatar, px: bigger in bigger tiles, never absurd alone. */
  avatar: number;
  /** A tile's name, px. */
  name: number;
};

/** A row's least height once the area scrolls, px (also in sewKit.css's
 *  fallback). */
export const CALL_GRID_MIN_ROW = 140;

/** Below this a row can't hold a tile's avatar and name, px: the area
 *  scrolls instead. */
export const CALL_GRID_MIN_READABLE_ROW = 120;

/** The space between tiles, px (sewKit.css `.sv-tiles` gap). */
export const CALL_GRID_GAP = 8;

/** Above this many, the area scrolls. */
const FITS = 9;

/** The area is landscape-shaped (wider than tall); an unmeasured area is
 *  taken as portrait, the phone's usual way up. */
export function isWide(width: number, height: number): boolean {
  return width > 0 && height > 0 && width > height;
}

function sizes(count: number): Pick<CallGrid, "avatar" | "name"> {
  if (count <= 1) return { avatar: 96, name: 14 };
  if (count === 2) return { avatar: 80, name: 13 };
  if (count <= 4) return { avatar: 64, name: 12 };
  if (count <= FITS) return { avatar: 52, name: 11 };
  return { avatar: 46, name: 11 };
}

/** Columns × rows for `count` tiles in an area that is `wide` or not, with
 *  `share` when someone else's screen share is one of them, and the area's
 *  measured `height` (px; 0 or absent: unmeasured, the count alone). */
export function callGrid(count: number, wide: boolean, share = false, height = 0): CallGrid {
  const g = splitByCount(count, wide, share);
  if (g.scroll || !(height > 0)) return g;
  const row = (height - CALL_GRID_GAP * (g.rows - 1)) / g.rows;
  if (row >= CALL_GRID_MIN_READABLE_ROW) return g;
  // Too short to read: the scrolling grid instead.
  if (g.layout === "share") return { ...g, scroll: true };
  const n = Math.max(1, Math.floor(Number.isFinite(count) ? count : 1));
  const cols = Math.max(g.cols, Math.min(n, wide ? 4 : 3));
  return { ...g, cols, rows: Math.ceil(n / cols), scroll: true };
}

function splitByCount(count: number, wide: boolean, share: boolean): CallGrid {
  const n = Math.max(1, Math.floor(Number.isFinite(count) ? count : 1));
  if (share && n >= 2) {
    const others = n - 1;
    const cols = Math.min(others, wide ? 4 : 3);
    const rest = Math.ceil(others / cols);
    return {
      layout: "share",
      cols,
      rows: rest + 2,
      scroll: rest > (wide ? 1 : 2),
      // The people under a share are small tiles, whatever the count.
      avatar: 46,
      name: 11,
    };
  }
  const grid = (cols: number, rows: number, scroll = false): CallGrid => ({ layout: "grid", cols, rows, scroll, ...sizes(n) });
  if (n === 1) return grid(1, 1);
  if (n === 2) return wide ? grid(2, 1) : grid(1, 2);
  if (n <= 4) return grid(2, 2);
  if (n <= 6) return wide ? grid(3, 2) : grid(2, 3);
  if (n <= FITS) return grid(3, 3);
  const cols = wide ? 4 : 3;
  return grid(cols, Math.ceil(n / cols), true);
}
