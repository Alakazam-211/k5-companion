// The Agents pin grid's measures, shared with the Home list's first nine.

export const ZEN_LIST_EDGE_INSET = 4;
export const ZEN_LIST_EDGE_PAD = 2;
export const ZEN_PIN_COL_GAP = 37;
export const ZEN_PIN_ROW_GAP = 14;
export const ZEN_PIN_AVATAR_PX = 74;

/** Space under the pin grid, above the first list row (was 8; +6 asked). */
export const ZEN_PIN_GRID_BOTTOM_PX = 14;

/**
 * The closest the first pinned avatar (and so the list inset) comes to the
 * screen edge. The unread dot sits left of the avatar (14px on a pin, 16px
 * on a list row) and is 10px wide, so 17 keeps both dots wholly on screen.
 * The full 37px gap already gives at least this from 374px up; narrower
 * phones (320) shrink the gap instead of pushing the dots off the edge.
 */
export const ZEN_PIN_MIN_INSET_PX = 17;

const PIN_SIDE_PX = ZEN_LIST_EDGE_INSET + ZEN_LIST_EDGE_PAD;

/** The narrowest pin cell: an avatar with ZEN_PIN_MIN_INSET_PX outside it. */
export const ZEN_PIN_MIN_CELL_PX = ZEN_PIN_AVATAR_PX + 2 * (ZEN_PIN_MIN_INSET_PX - PIN_SIDE_PX);

/**
 * The pin grid's column gap as CSS, `100%` = the grid's content box:
 * ZEN_PIN_COL_GAP, or less when three cells of ZEN_PIN_MIN_CELL_PX would
 * not fit beside it.
 */
export const ZEN_PIN_COL_GAP_CSS = `min(${ZEN_PIN_COL_GAP}px, calc((100% - ${3 * ZEN_PIN_MIN_CELL_PX}px) / 2))`;

/**
 * Pin grid columns for `count` pins. Three or more: three equal columns,
 * a partial last row left-justified. One or two: that many columns of the
 * same 3-column cell width (same gap), centred as a group. `100%` here is
 * the grid's content box, so the cell matches the 3-column `1fr` exactly
 * and the list inset (which assumes three columns) never moves.
 */
export function zenPinGridColumns(count: number): string {
  if (count >= 3) return "repeat(3, minmax(0, 1fr))";
  const n = Math.max(1, count);
  return `repeat(${n}, calc((100% - 2 * ${ZEN_PIN_COL_GAP_CSS}) / 3))`;
}
