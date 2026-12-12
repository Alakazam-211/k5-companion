// The squircle's curve as an SVG path. The curve and its numbers are the shared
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
