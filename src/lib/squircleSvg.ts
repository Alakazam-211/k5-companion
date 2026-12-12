// Squircle SVGs for a 9-slice mask (`-webkit-mask-box-image`), where an
// engine has no CSS `corner-shape`. Pure and standalone: no app imports,
// so K2 desktop can copy this file as it is and both apps draw the same
// curve.
//
// The corner is CSS's superellipse(k) (W3C Borders 4: |x|^(2^k) +
// |y|^(2^k) = 1), drawn as two symmetric cubic Béziers per corner. For
// k 1.6 the fit's largest error is 0.0038 px at r 24 (K2's squircle
// research, research-squircles-everywhere-v1). A uniform-angle polyline is
// not used: it leaves a ~2 px flat chord by the straight edges.

export type Point = readonly [number, number];

/** One corner in a unit box: the corner itself at the origin, the curve
 *  from the vertical edge's tangent point (0,1) to the horizontal edge's
 *  (1,0). Seven points: P0, two cubics through P3 (the 45° point), P6. */
export type UnitCorner = readonly [Point, Point, Point, Point, Point, Point, Point];

/** superellipse(1.6), K5 Design's Glass tuning. */
export const SUPERELLIPSE_1_6: UnitCorner = [
  [0, 1],
  [0, 0.725],
  [0, 0.4088],
  [0.2044, 0.2044],
  [0.4088, 0],
  [0.725, 0],
  [1, 0],
];

const num = (v: number): string => String(Number(v.toFixed(3)));

/** A W×H rect with corner radius r, its edge `inset` in from the box, as
 *  an SVG path (clockwise from the top-left corner's left tangent). */
export function squirclePathD(W: number, H: number, r: number, inset = 0, corner: UnitCorner = SUPERELLIPSE_1_6): string {
  const a = inset;
  const at = (map: (u: number, v: number) => Point, order: readonly Point[]) => order.map(([u, v]) => map(u, v));
  const fwd = corner;
  const rev = [...corner].reverse();
  const tl = at((u, v) => [a + u * r, a + v * r], fwd);
  const tr = at((u, v) => [W - a - u * r, a + v * r], rev);
  const br = at((u, v) => [W - a - u * r, H - a - v * r], fwd);
  const bl = at((u, v) => [a + u * r, H - a - v * r], rev);
  const p = ([x, y]: Point) => `${num(x)} ${num(y)}`;
  const curve = (c: Point[]) => `C ${p(c[1])} ${p(c[2])} ${p(c[3])} C ${p(c[4])} ${p(c[5])} ${p(c[6])}`;
  return [`M ${p(tl[0])}`, curve(tl), `L ${p(tr[0])}`, curve(tr), `L ${p(br[0])}`, curve(br), `L ${p(bl[0])}`, curve(bl), "Z"].join(" ");
}

/** The fill mask: a 100×100 squircle with radius 48 (slice 48, 4 units of
 *  straight edge between). Sliced at 48 and drawn at width r, every corner
 *  scales to r, so one image serves every size; a 999px pill or 9999px
 *  avatar clamps to half its short side, as border-radius does. */
export const MASK_SIZE = 100;
export const MASK_SLICE = 48;

export function squircleMaskSvg(corner: UnitCorner = SUPERELLIPSE_1_6): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${MASK_SIZE} ${MASK_SIZE}" width="${MASK_SIZE}" height="${MASK_SIZE}">` +
    `<path fill="#000" d="${squirclePathD(MASK_SIZE, MASK_SIZE, MASK_SLICE, 0, corner)}"/></svg>`
  );
}

/** A hollow ring (an edge `stroke` px wide) for a corner of radius r:
 *  slice r, drawn at width r. A 9-slice scales the stroke with the
 *  corner, so a ring is made for the radius it is drawn at. */
export function squircleRingSvg(r: number, stroke = 1, corner: UnitCorner = SUPERELLIPSE_1_6): string {
  const W = 2 * r + 4;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${W}" width="${W}" height="${W}">` +
    `<path fill="none" stroke="#000" stroke-width="${num(stroke)}" d="${squirclePathD(W, W, r - stroke / 2, stroke / 2, corner)}"/></svg>`
  );
}

/** An SVG as a CSS `url(...)`. */
export function svgUrl(svg: string): string {
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}
