// Squircle SVGs for a 9-slice mask (`-webkit-mask-box-image`), where an
// engine has no CSS `corner-shape`. Pure and standalone: no app imports,
// so the desktop app can copy this file as it is and both draw the same
// curve. It implements the shared continuous-corner curve spec (v0.2):
//
//   the curve  |1 − x|^n + |1 − y|^n = 1, n = 2^k, k 1.6 (CSS Borders 4
//              `superellipse(k)`), in a unit corner: the vertex at the
//              origin, the curve from (0, 1) to (1, 0);
//   drawn as   two symmetric cubics meeting at the 45° point (m, m):
//              P0 (0,1) P1 (0,a) P2 (0,2m) P3 (m,m) P4 (2m,0) P5 (a,0) P6 (1,0).
//
// A uniform-angle polyline is never used: by the straight edges it leaves
// a flat chord of about 0.085 r. Everything is generated from K and
// CUBIC_A; never hand-edit a path.

export type Point = readonly [number, number];

/** superellipse(k): 1 is a circle's arc, 2 a full squircle. */
export const SUPERELLIPSE_K = 1.6;
/** The cubics' edge handle (spec v0.2 §4.1, final): 0.000199 r off the
 *  true curve, 0.0083 px at r 42 (the earlier 0.725 was 0.0167 px). */
export const CUBIC_A = 0.7211;

/** n = 2^k. */
export function exponent(k = SUPERELLIPSE_K): number {
  return Math.pow(2, k);
}

/** The 45° point's inset in a unit corner: m = 1 − 2^(−1/n). */
export function diagonalInset(k = SUPERELLIPSE_K): number {
  return 1 - Math.pow(2, -1 / exponent(k));
}

/** A point on the true curve, for tests (spec §3): t in [0, π/2]. */
export function curvePoint(t: number, k = SUPERELLIPSE_K): Point {
  const e = 2 / exponent(k);
  return [1 - Math.pow(Math.max(0, Math.cos(t)), e), 1 - Math.pow(Math.max(0, Math.sin(t)), e)];
}

/** One corner in a unit box (seven points, two cubics through P3). */
export type UnitCorner = readonly [Point, Point, Point, Point, Point, Point, Point];

export function unitCorner(k = SUPERELLIPSE_K, a = CUBIC_A): UnitCorner {
  const m = diagonalInset(k);
  return [
    [0, 1],
    [0, a],
    [0, 2 * m],
    [m, m],
    [2 * m, 0],
    [a, 0],
    [1, 0],
  ];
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
