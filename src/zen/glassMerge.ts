// Merged glass: several glass pieces drawn as ONE frosted layer whose
// outline is their union, so a pill melts into a button it comes close to,
// like SwiftUI's glassEffectUnion. Standalone: no imports, so another app
// can copy this one file (HeaderGlass.tsx is how this one uses it, for a
// chat's header: the back button, the name pill, the right buttons).
//
// Each piece is a signed distance field: a rounded box, or the same box
// with squircle corners. The pill joins the buttons with a smooth minimum
// (Inigo Quilez's smin, as LiquidGlassJS's metaballs do) within MERGE_K px,
// and the buttons keep their own outlines among themselves (a plain min).
// Fill, edge, light and shadow are all read from that one distance, so they
// follow whatever outline the pieces have.
//
// Output is two alpha masks: the fill (the frosted layer) and the rim,
// which draws a lone piece's own edge along the merged outline: a 0.5px
// border at white 22% and an `inset 0 1px 0` light catch at white 28%. In
// the light style it's one even line around the whole merged outline, necks
// included, painted dark by CSS; no light catch. Pure apart from
// `renderGlassMasks` (canvas).

/** How far apart (px) the pill starts to flow into a button. */
export const MERGE_K = 16;
const EDGE_ALPHA = 0.22;
const SHEEN_ALPHA = 0.28;
/** The light style's even dark line (the dark one's 0.22 white, mirrored). */
const LIGHT_EDGE_ALPHA = 0.16;

export type GlassMaskStyle = "dark" | "light";

/** A rounded box in the layer's own px: centre, half size, corner radius.
 *  With `strength`, its corners are squircles, CSS `superellipse(strength)`
 *  (1 is a circle's arc); without it, plain round ones. */
export type GlassShape = { cx: number; cy: number; hx: number; hy: number; r: number; strength?: number };

/** Signed distance to a rounded box (negative inside). */
export function sdBox(px: number, py: number, s: GlassShape): number {
  const r = Math.min(s.r, s.hx, s.hy);
  const qx = Math.abs(px - s.cx) - s.hx + r;
  const qy = Math.abs(py - s.cy) - s.hy + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

/** sdSquircle works the curve out only this near it (px): the edge and the
 *  light reach 2.5px in, a merge MERGE_K px out. */
const NEAR_INSIDE = 3;
const FAR = 2 * MERGE_K;

/** The same box with squircle corners: |x|^n + |y|^n = 1 in each corner,
 *  n = 2^strength. Zero exactly on the curve; off it, the curve's own
 *  function over its slope, which is close to the true distance without a
 *  search for the nearest point: at 16 to 25px radii, within 0.01px for the
 *  2px where the edge and the light are drawn and 0.22px as far out as
 *  pieces reach for each other. */
export function sdSquircle(px: number, py: number, s: GlassShape, strength: number): number {
  const r = Math.min(s.r, s.hx, s.hy);
  const qx = Math.abs(px - s.cx) - s.hx + r;
  const qy = Math.abs(py - s.cy) - s.hy + r;
  // Along a straight side: the box's own distance.
  if (qx <= 0 || qy <= 0) return Math.max(qx, qy) - r;
  // The round corner will do where nobody looks closely: well inside, and
  // farther out than a merge reaches. Most of a drawing is one or the other.
  const round = Math.sqrt(qx * qx + qy * qy) - r;
  if (round < -NEAR_INSIDE || round > FAR) return round;
  const n = Math.pow(2, strength);
  const u = qx / r;
  const v = qy / r;
  const a = Math.pow(u, n - 1);
  const b = Math.pow(v, n - 1);
  const sum = a * u + b * v;
  const f = Math.pow(sum, 1 / n);
  return (r * (f - 1) * sum) / (f * Math.sqrt(a * a + b * b));
}

/** Signed distance to a piece, whichever corners it has. */
export function sdShape(px: number, py: number, s: GlassShape): number {
  return s.strength === undefined ? sdBox(px, py, s) : sdSquircle(px, py, s, s.strength);
}

/** Smooth minimum: within `k` of each other the two shapes join with a
 *  rounded neck; `k <= 0` is a plain union. */
export function smin(a: number, b: number, k: number): number {
  if (k <= 0) return Math.min(a, b);
  const h = Math.max(0, Math.min(1, 0.5 + (0.5 * (b - a)) / k));
  return b + (a - b) * h - k * h * (1 - h);
}

/** The merged outline's distance at (x, y). */
export function mergedDistance(x: number, y: number, buttons: GlassShape[], pill: GlassShape | null, k = MERGE_K): number {
  let db = Infinity;
  for (const s of buttons) db = Math.min(db, sdShape(x, y, s));
  return pill ? smin(sdShape(x, y, pill), db, k) : db;
}

/** How far each way (px) trueDistance looks for the slope. */
const SLOPE_STEP = 0.25;

/** mergedDistance in real px near the outline. Where two pieces reach for
 *  each other the smooth minimum stretches its distances, so a line drawn
 *  from them comes out thicker on the sides that face each other, before the
 *  pieces even touch. Dividing by the slope undoes it. The outline itself
 *  (distance 0) stays where it is. */
export function trueDistance(x: number, y: number, buttons: GlassShape[], pill: GlassShape | null, k = MERGE_K): number {
  const d = mergedDistance(x, y, buttons, pill, k);
  if (!pill || Math.abs(d) > 4) return d;
  let db = Infinity;
  for (const s of buttons) db = Math.min(db, sdShape(x, y, s));
  // Out of reach of each other: nothing is stretched.
  if (Math.abs(db - sdShape(x, y, pill)) >= k + 1) return d;
  const at = (px: number, py: number) => mergedDistance(px, py, buttons, pill, k);
  const gx = (at(x + SLOPE_STEP, y) - at(x - SLOPE_STEP, y)) / (2 * SLOPE_STEP);
  const gy = (at(x, y + SLOPE_STEP) - at(x, y - SLOPE_STEP)) / (2 * SLOPE_STEP);
  // Between two pieces the slope runs out; keep the line from vanishing.
  return d / Math.min(1, Math.max(0.35, Math.hypot(gx, gy)));
}

/** A shape from an element's box, relative to the layer's box. Pills and
 *  circles: the radius is half the short side. `strength`: squircles. */
export function shapeFromRect(r: DOMRect, base: DOMRect, strength?: number): GlassShape {
  return {
    cx: r.left + r.width / 2 - base.left,
    cy: r.top + r.height / 2 - base.top,
    hx: r.width / 2,
    hy: r.height / 2,
    r: Math.min(r.width, r.height) / 2,
    ...(strength === undefined ? null : { strength }),
  };
}

/** Fill and rim masks as PNG data URLs (null where a canvas is missing,
 *  e.g. jsdom: the pieces then keep their own glass). */
export function renderGlassMasks(
  width: number,
  height: number,
  dpr: number,
  buttons: GlassShape[],
  pill: GlassShape | null,
  k = MERGE_K,
  style: GlassMaskStyle = "dark"
): { fill: string; rim: string } | null {
  if (typeof document === "undefined" || width <= 0 || height <= 0) return null;
  const cw = Math.round(width * dpr);
  const ch = Math.round(height * dpr);
  const cf = document.createElement("canvas");
  const cr = document.createElement("canvas");
  cf.width = cr.width = cw;
  cf.height = cr.height = ch;
  let fctx: CanvasRenderingContext2D | null = null;
  let rctx: CanvasRenderingContext2D | null = null;
  try {
    fctx = cf.getContext("2d");
    rctx = cr.getContext("2d");
  } catch {
    return null;
  }
  if (!fctx || !rctx) return null;
  const fimg = fctx.createImageData(cw, ch);
  const rimg = rctx.createImageData(cw, ch);
  const fd = fimg.data;
  const rd = rimg.data;
  // Only rows and columns near a shape can be inside (k past the farthest
  // reach of the neck).
  const all = pill ? [...buttons, pill] : buttons;
  const pad = k + 2;
  const x0 = Math.max(0, Math.floor((Math.min(...all.map((s) => s.cx - s.hx)) - pad) * dpr));
  const x1 = Math.min(cw, Math.ceil((Math.max(...all.map((s) => s.cx + s.hx)) + pad) * dpr));
  const y0 = Math.max(0, Math.floor((Math.min(...all.map((s) => s.cy - s.hy)) - pad) * dpr));
  const y1 = Math.min(ch, Math.ceil((Math.max(...all.map((s) => s.cy + s.hy)) + pad) * dpr));
  const cov = (d: number) => Math.max(0, Math.min(1, 0.5 - d * dpr));
  // Round pieces keep the edge they have always had.
  const distance = all.some((s) => (s.strength ?? 1) > 1) ? trueDistance : mergedDistance;
  for (let j = y0; j < y1; j++) {
    const y = (j + 0.5) / dpr;
    for (let i = x0; i < x1; i++) {
      const x = (i + 0.5) / dpr;
      const d = distance(x, y, buttons, pill, k);
      const a = cov(d);
      const o = (j * cw + i) * 4;
      fd[o + 3] = a * 255;
      if (d > 1.5 || d < -2.5) continue;
      if (style === "light") {
        // The dark edge, mirrored: the same thin line (the outer half
        // pixel) all the way round the merged outline, necks included.
        const inner = cov(d + 0.5);
        rd[o + 3] = Math.min(1, (a - inner) * 2 * LIGHT_EDGE_ALPHA) * 255;
        continue;
      }
      const inner = cov(d + 0.5);
      const edge = (a - inner) * EDGE_ALPHA;
      const sheen = Math.max(0, inner - cov(distance(x, y - 1, buttons, pill, k) + 0.5)) * SHEEN_ALPHA;
      rd[o + 3] = Math.min(1, edge + sheen) * 255;
    }
  }
  fctx.putImageData(fimg, 0, 0);
  rctx.putImageData(rimg, 0, 0);
  const out = { fill: cf.toDataURL(), rim: cr.toDataURL() };
  // Give the canvases' memory back now, not whenever they are collected.
  cf.width = cf.height = cr.width = cr.height = 0;
  return out;
}
