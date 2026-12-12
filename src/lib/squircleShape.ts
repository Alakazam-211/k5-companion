// A squircle's outline as CSS `clip-path: shape(...)`, for an engine that has
// shape() (iOS 18.4) and no `corner-shape`. Pure and standalone: no imports,
// so another app can copy this one file. In: the corner's radius, the layer
// and the curve's strength. Out: the shape() string.
//
//   the curve  |1 − x|^n + |1 − y|^n = 1, n = 2^k (CSS Borders 4
//              `superellipse(k)`), in a unit corner: the vertex at the
//              origin, the curve from (0, 1) to (1, 0);
//   drawn as   two symmetric cubics meeting at the 45° point (m, m):
//              (0,1) (0,a) (0,2m) (m,m) (2m,0) (a,0) (1,0),
//              m = 1 − 2^(−1/n), a fitted so the worst error is smallest.
//
// The radius may be any CSS length, so one string follows a custom property,
// and the far sides count from 100%, so it follows any width and height.
// shape() doesn't clamp as border-radius does: a radius of more than half
// the shorter side draws a pointed lens. The caller keeps it under that.

/** superellipse(k): 1 is a circle's arc, 2 a full squircle. */
export const DEFAULT_STRENGTH = 1.6;

type Point = readonly [number, number];
/** One corner in a unit box: two cubics sharing the fourth point. */
export type Corner = readonly [Point, Point, Point, Point, Point, Point, Point];

/** A length: a number of px, or any CSS length (`var(--r)`). */
export type Length = number | string;
/** All four corners, or top-left, top-right, bottom-right, bottom-left. The
 *  number 0 is a square corner. */
export type Radius = Length | readonly [Length, Length, Length, Length];

/** What to outline. px, counted inwards from the box's edge (so an `inset`
 *  below 0 is outside it). An inset outline's corner is smaller by the inset. */
export type Layer =
  /** The whole shape. */
  | { kind: "body"; inset?: number }
  /** Light along the top: the shape at `inset`, less itself moved down by
   *  `offset`. `tuck` runs its upper edge on under the rim above it. */
  | { kind: "highlight"; inset: number; offset: number; tuck?: number }
  /** An even band along the edge, `width` wide (a focus ring: inset below 0). */
  | { kind: "rim"; width: number; inset?: number };

export type CurveShape = {
  radius: Radius;
  layer: Layer;
  strength?: number;
  /** How far (px) the clipped element's own box reaches past the box whose
   *  corners these are, on every side. */
  grow?: number;
};

const exponent = (k: number) => Math.pow(2, k);

/** How far the 45° point sits in from the vertex, on each axis. */
export function diagonal(k = DEFAULT_STRENGTH): number {
  return 1 - Math.pow(2, -1 / exponent(k));
}

/** How far a point in the unit corner is outside the true curve (− inside),
 *  along the curve's normal, in radii. */
export function offCurve([x, y]: Point, k = DEFAULT_STRENGTH): number {
  const n = exponent(k);
  const u = Math.max(0, 1 - x);
  const v = Math.max(0, 1 - y);
  const s = Math.pow(u, n) + Math.pow(v, n);
  const f = Math.pow(s, 1 / n);
  const g = Math.pow(s, 1 / n - 1);
  return (f - 1) / Math.hypot(g * Math.pow(u, n - 1), g * Math.pow(v, n - 1));
}

function cornerWith(m: number, a: number): Corner {
  return [[0, 1], [0, a], [0, 2 * m], [m, m], [2 * m, 0], [a, 0], [1, 0]];
}

/** The first cubic's point at t (the second is its mirror image). */
export function cubicPoint(c: Corner, t: number): Point {
  const s = 1 - t;
  const at = (i: 0 | 1) => s * s * s * c[0][i] + 3 * s * s * t * c[1][i] + 3 * s * t * t * c[2][i] + t * t * t * c[3][i];
  return [at(0), at(1)];
}

/** The cubics' largest distance from the true curve, in radii. */
export function worstError(c: Corner, k = DEFAULT_STRENGTH): number {
  let worst = 0;
  for (let i = 1; i < 400; i++) worst = Math.max(worst, Math.abs(offCurve(cubicPoint(c, i / 400), k)));
  return worst;
}

const fitted = new Map<number, Corner>();

/** Where a one-dip function is smallest between lo and hi (golden section). */
function smallest(cost: (v: number) => number, lo: number, hi: number): number {
  const g = (Math.sqrt(5) - 1) / 2;
  for (let i = 0; i < 40; i++) {
    const p = hi - g * (hi - lo);
    const q = lo + g * (hi - lo);
    if (cost(p) < cost(q)) hi = q;
    else lo = p;
  }
  return (lo + hi) / 2;
}

/** The unit corner at a strength: `a` by a search on the worst error. */
export function corner(k = DEFAULT_STRENGTH): Corner {
  const known = fitted.get(k);
  if (known) return known;
  const m = diagonal(k);
  const a = smallest((v) => worstError(cornerWith(m, v), k), 2 * m, 1);
  const c = cornerWith(m, Number(a.toFixed(4)));
  fitted.set(k, c);
  return c;
}

/** The radius, as a share of the curve's, of the plain round corner closest
 *  to it: what a shadow behind the shape is cast from. */
export function matchedRatio(k = DEFAULT_STRENGTH): number {
  const worst = (share: number) => {
    let off = 0;
    for (let i = 1; i < 200; i++) {
      const t = (i / 200) * (Math.PI / 2);
      off = Math.max(off, Math.abs(offCurve([share * (1 - Math.cos(t)), share * (1 - Math.sin(t))], k)));
    }
    return off;
  };
  return Number(smallest(worst, 0.4, 1).toFixed(3));
}

/** The radius, as a share of the curve's, of a plain round corner that runs
 *  just inside the curve: never past it, and within 1px of it up to a 24px
 *  radius. A fill behind the layers takes it, and a 1px rim hides its edge. */
export function underlayRatio(k = DEFAULT_STRENGTH): number {
  return Number(((diagonal(k) + 0.0275) / (1 - Math.SQRT1_2)).toFixed(3));
}

const num = (v: number): string => String(Number(v.toFixed(4)) || 0);

/** `off` px plus `t` radii from a side (`far`: the right or bottom one). */
function along(off: number, t: number, r: Length, far: boolean): string {
  const px = num(typeof r === "number" ? off + r * t : off);
  const part = typeof r === "number" || t === 0 ? "" : num(t) === "1" ? r : `${r} * ${num(t)}`;
  if (far) return px === "0" && !part ? "100%" : `calc(100%${px === "0" ? "" : ` - ${px}px`}${part && ` - ${part}`})`;
  if (!part) return `${px}px`;
  return px === "0" ? (part === r ? r : `calc(${part})`) : `calc(${px}px + ${part})`;
}

/** Corners clockwise from the top left: [right?, bottom?, the unit corner
 *  walked backwards to go clockwise?]. */
const PLACES = [
  [false, false, false],
  [true, false, true],
  [true, true, false],
  [false, true, true],
] as const;

/** One corner's seven points, of the box inset by `inset` and moved down by
 *  `down`, clockwise (`back`: anticlockwise). */
function cornerPoints(c: Corner, i: number, r: Length, inset: number, grow: number, down = 0, back = false): string[] {
  const [right, bottom, turned] = PLACES[i];
  const square = r === 0;
  const pts = c.map(([u, v]) => {
    // Inset by h: h + (r − h)·t. A square corner stays a point.
    const x = along(grow + (square ? inset : inset * (1 - u)), square ? 0 : u, r, right);
    const yOff = grow + (square ? inset : inset * (1 - v));
    const y = along(bottom ? yOff - down : yOff + down, square ? 0 : v, r, bottom);
    return `${x} ${y}`;
  });
  return turned !== back ? pts.reverse() : pts;
}

const curves = (p: string[]) => `curve to ${p[3]} with ${p[1]} / ${p[2]}, curve to ${p[6]} with ${p[4]} / ${p[5]}`;

/** The shape() string for one layer of a box with squircle corners. */
export function curveShape({ radius, layer, strength = DEFAULT_STRENGTH, grow = 0 }: CurveShape): string {
  const c = corner(strength);
  const r = (Array.isArray(radius) ? radius : [radius, radius, radius, radius]) as readonly Length[];
  const outline = (inset: number, start: string) => {
    const parts = r.map((ri, i) => {
      const p = cornerPoints(c, i, ri, inset, grow);
      return `${i ? "line to" : start} ${p[0]}, ${curves(p)}`;
    });
    return `${parts.join(", ")}, close`;
  };
  if (layer.kind === "body") return `shape(${outline(layer.inset ?? 0, "from")})`;
  if (layer.kind === "rim") {
    const inset = layer.inset ?? 0;
    return `shape(evenodd ${outline(inset, "from")}, ${outline(inset + layer.width, "move to")})`;
  }
  // One closed crescent: over the top, and back along itself lower down.
  const top = layer.inset - (layer.tuck ?? 0);
  const over = [cornerPoints(c, 0, r[0], top, grow), cornerPoints(c, 1, r[1], top, grow)];
  const under = [cornerPoints(c, 1, r[1], layer.inset, grow, layer.offset, true), cornerPoints(c, 0, r[0], layer.inset, grow, layer.offset, true)];
  const [first, ...rest] = [...over, ...under];
  return `shape(from ${first[0]}, ${curves(first)}, ${rest.map((p) => `line to ${p[0]}, ${curves(p)}`).join(", ")}, close)`;
}
