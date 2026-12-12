// Squircle SVGs for a 9-slice mask (`-webkit-mask-box-image`), where an
// engine has no CSS `corner-shape`. The curve and its numbers are the shared
// shape calculator's (src/shared/shape-calc.mjs): a unit corner, the vertex
// at the origin, as two cubics from (0, 1) to (1, 0). Never hand-edit a path.

import { A, corner, K } from "../shared/shape-calc.mjs";
import type { Corner, Point as SharedPoint } from "../shared/shape-calc.mjs";

export type Point = SharedPoint;

/** superellipse(k): 1 is a circle's arc, 2 a full squircle. */
export const SUPERELLIPSE_K = K;
/** The cubics' handle along each edge. */
export const CUBIC_A = A;

/** One corner in a unit box (seven points, two cubics through the fourth). */
export type UnitCorner = Corner;

export function unitCorner(): UnitCorner {
  return corner();
}

const num = (v: number): string => String(Number(v.toFixed(3)));

/** A W×H rect whose corners are the unit corner scaled by `span` and
 *  offset by `inset` (spec §5's generator), as an SVG path, clockwise from
 *  the top-left corner's left tangent. */
export function squirclePathD(W: number, H: number, span: number, inset = 0, corner: UnitCorner = unitCorner()): string {
  const h = inset;
  const at = (map: (u: number, v: number) => Point, order: readonly Point[]) => order.map(([u, v]) => map(u, v));
  const fwd = corner;
  const rev = [...corner].reverse();
  const tl = at((u, v) => [h + u * span, h + v * span], fwd);
  const tr = at((u, v) => [W - h - u * span, h + v * span], rev);
  const br = at((u, v) => [W - h - u * span, H - h - v * span], fwd);
  const bl = at((u, v) => [h + u * span, H - h - v * span], rev);
  const p = ([x, y]: Point) => `${num(x)} ${num(y)}`;
  const curve = (c: Point[]) => `C ${p(c[1])} ${p(c[2])} ${p(c[3])} C ${p(c[4])} ${p(c[5])} ${p(c[6])}`;
  return [`M ${p(tl[0])}`, curve(tl), `L ${p(tr[0])}`, curve(tr), `L ${p(br[0])}`, curve(br), `L ${p(bl[0])}`, curve(bl), "Z"].join(" ");
}

/** The 9-slice image: 100×100, each corner 48 units, 4-unit straight runs.
 *  Sliced at 48 and drawn at width r, one unit is r/48 px, so one image
 *  serves every size; a 999px pill or 9999px avatar clamps to half its
 *  short side, as border-radius does. */
export const MASK_SIZE = 100;
export const MASK_SLICE = 48;

const svg = (d: string, paint: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${MASK_SIZE} ${MASK_SIZE}" width="${MASK_SIZE}" height="${MASK_SIZE}"><path ${paint} d="${d}"/></svg>`;

/** The fill mask. */
export function squircleMaskSvg(corner: UnitCorner = unitCorner()): string {
  return svg(squirclePathD(MASK_SIZE, MASK_SIZE, MASK_SLICE, 0, corner), 'fill="#000"');
}

/** An inset ring for a corner of radius r (spec §6): `strokePx` wide,
 *  `insetPx` in from the edge. A 9-slice scales the stroke with r, so each
 *  role radius gets its own ring: w = strokePx·48/r, centreline inset
 *  h = insetPx·48/r + w/2, the corner scaled into the span 48 − h. */
export function squircleRingSvg(r: number, strokePx = 1, insetPx = 0, corner: UnitCorner = unitCorner()): string {
  const w = (strokePx * MASK_SLICE) / r;
  const h = (insetPx * MASK_SLICE) / r + w / 2;
  return svg(squirclePathD(MASK_SIZE, MASK_SIZE, MASK_SLICE - h, h, corner), `fill="none" stroke="#000" stroke-width="${num(w)}"`);
}

/** An SVG as a CSS `url(...)`. */
export function svgUrl(svgText: string): string {
  return `url("data:image/svg+xml,${encodeURIComponent(svgText)}")`;
}
