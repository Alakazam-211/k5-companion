// MIT License
//
// Copyright (c) 2025-2026 Alakazam Labs
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all
// copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
// SOFTWARE.
//
// Shape calculator, version 1.2.1
//   1.2.1  CURVE_SHAPE_CONDITION tries every form the outlines use, not only
//          that shape() exists. Pictures: `opaque: false` for a photo with
//          see-through parts, and any size.
//   1.2.0  curveShape: the trim (one clip on a box itself, with a focus ring if
//          asked) and the edge patch. The rule: every shape takes the true
//          curve unless it is marked. TRUE_CURVE_MIN_PX is only for an
//          engine that can't cut shapes.
//   1.1.1  curveShape: at a radius of 0 every layer has square corners, and a
//          radius under a layer's inset no longer turns its corner inside out.
//   1.1.0  curveShape: the true curve on any box, as a CSS shape() string, with
//          the condition for an engine that reads it. Errors say "shape-calc:".
//   1.0.0  The first version.
//
// The maths for continuous ("squircle") corners, in one file with no
// dependencies: the curve and its constants, the plain corner that matches it,
// which shapes take the true curve, the curve as an SVG path and as a CSS
// shape() string, a picture drawn with it, and the conditions for an engine
// that draws the curve itself or reads shape().
//
// One bundle: shape-calc.mjs, shape-calc.d.mts, shape-calc.golden.json and
// shape-calc.test.ts. Copy all four together, unedited; the test needs only
// vitest. Change a number here and the golden numbers must change with it, in
// every copy.
//
// The curve, in a unit corner square with the sharp vertex at the origin and
// x and y measured inward along the two edges:
//     |1 - x|^n + |1 - y|^n = 1,   n = 2^k,   k = 1.6
// which is CSS `corner-shape: superellipse(1.6)`. It runs from (0, 1) to
// (1, 0) and crosses the diagonal at (m, m), with m = 1 - 2^(-1/n). It is
// drawn as two mirrored cubic Beziers meeting there:
//     (0, 1) (0, a) (0, 2m) (m, m)   then   (m, m) (2m, 0) (a, 0) (1, 0)
// The first and last handles lie on the edges, so the curve is tangent to the
// sides, and (0, 2m), (m, m), (2m, 0) lie on one line, so the two join
// smoothly. a = 0.7211 gives the least distance to the true curve: under
// 0.0002 of the corner's radius, 0.0083px at a radius of 42.

// -- Constants ---------------------------------------------------------------

/** The superellipse() parameter: 1 is a circular arc, 2 a full squircle. */
export const K = 1.6
/** The curve's exponent. */
export const N = Math.pow(2, K)
/** The 45 degree point of a unit corner is (M, M). */
export const M = 1 - Math.pow(2, -1 / N)
/** The Bezier handle along each edge of a unit corner. */
export const A = 0.7211
/** The matched corner: a plain round corner of this many curve radii is the
 *  circle nearest the curve, never more than 0.0105 of a radius from it (a
 *  quarter of a pixel at a radius of 24). */
export const MATCH = 0.723

// -- The rule: which shapes take the true curve ------------------------------

/**
 * How a shape's corners are drawn in an engine that has no corner-shape but
 * reads curveShape's string (CURVE_SHAPE_CONDITION). Every shape takes the true
 * curve unless something is said about it:
 *   'circle'      a signal with no text (status, unread, presence) and a radio
 *                 button, at any size: as squircles they read as small squares
 *                 and as checkboxes;
 *   'matched'     a shape marked `keepMatched`: one whose height isn't known, so
 *                 its radius can't be held to half of it, or that a clip would
 *                 spoil;
 *   'true-curve'  everything else.
 * Only a classification: it draws nothing.
 */
export function classifyShape({ isSignal, hasText, isRadio, keepMatched } = {}) {
  if (isRadio || (isSignal && !hasText)) return 'circle'
  return keepMatched ? 'matched' : 'true-curve'
}

/** In an engine that can't cut shapes at all: the size, px, from which a picture
 *  is still drawn on the true curve, another way (avatarSvg, or a polygon).
 *  Below it the matched corner passes for the curve. classifyShape doesn't ask:
 *  where the engine can cut, every size takes the curve. */
export const TRUE_CURVE_MIN_PX = 48

// -- Engines that draw the curve themselves ----------------------------------

/** HOLD: Apple's engine keeps matched corners even where it has corner-shape,
 *  until its own corners have been looked at. To lift it, set this to false
 *  and change every stylesheet that writes the condition out, in one change. */
export const HOLD_APPLE_NATIVE = true

/** Apple's engine, told by two declarations only it knows: its font keyword,
 *  and a prefix it alone kept (its Linux builds have only that one). Either is
 *  enough. */
export const APPLE_SIGNS = '(font: -apple-system-body) or (-webkit-initial-letter: 1)'

/** The @supports condition for drawing with the engine's own corner-shape.
 *  Held, it leaves out Apple's engine. It asks for the functional form: an
 *  engine that knew only the `squircle` keyword would drop superellipse(). */
export function nativeCondition(hold = HOLD_APPLE_NATIVE) {
  const native = '(corner-shape: superellipse(2))'
  return hold ? `${native} and (not (${APPLE_SIGNS}))` : native
}

// -- The outline of a box, as an SVG path ------------------------------------

/** squirclePath's box and corner unless told otherwise: four 48 unit corners
 *  with 4 unit straight runs between them, so one unit is radius / 48 px. */
export const PATH_SIZE = 100
export const PATH_SPAN = 48

/** A coordinate as the path writes it: at most 3 decimals, no -0. */
function fmt(v) {
  const r = Math.round(v * 1000) / 1000
  return Object.is(r, -0) ? '0' : String(r)
}

/**
 * The outline of a size x size box whose four corners each span `span`
 * units, drawn `inset` units in from the box's edge: the top-left corner is
 * the unit corner scaled by span - inset and moved (inset, inset); the other
 * three are its mirror images, joined by straight lines.
 */
export function squirclePath({ size = PATH_SIZE, span = PATH_SPAN, inset = 0, a = A, m = M } = {}) {
  const h = inset
  const s = span - inset
  /** The top-left corner, from the left edge to the top edge. */
  const tl = [
    [h, h + s],
    [h, h + s * a],
    [h, h + s * 2 * m],
    [h + s * m, h + s * m],
    [h + s * 2 * m, h],
    [h + s * a, h],
    [h + s, h],
  ]
  const W = size
  const corners = [
    tl,
    tl.map(([x, y]) => [W - x, y]).reverse(),
    tl.map(([x, y]) => [W - x, W - y]),
    tl.map(([x, y]) => [x, W - y]).reverse(),
  ]
  const pt = ([x, y]) => `${fmt(x)} ${fmt(y)}`
  const parts = []
  corners.forEach((c, i) => {
    parts.push(`${i === 0 ? 'M' : 'L'} ${pt(c[0])}`)
    parts.push(`C ${pt(c[1])} ${pt(c[2])} ${pt(c[3])}`)
    parts.push(`C ${pt(c[4])} ${pt(c[5])} ${pt(c[6])}`)
  })
  return `${parts.join(' ')} Z`
}

// -- The outline of any box, as CSS shape() ----------------------------------
//
// For `clip-path`, in an engine that reads shape() and has no corner-shape.
// One string fits every size: the far sides count from 100%, and the radius
// may be a custom property, so the shape follows a box that grows with no
// script.
//
// Two ways to draw a surface with it.
//
// The trim: one clip on the box itself. The box keeps a plain round corner of
// hostRatio() of the radius, which runs just outside the curve, and the clip
// cuts only the sliver between the two. Everything else is kept, inside the box
// and out, so its fill, border, shadow, badges and states stay ordinary CSS.
//   - Its border's inner edge is still the plain corner's. The patch, on a layer
//     over the box's padding and in the border's colour, brings it to the curve.
//   - A focus ring is the box's outline, 1px wider on each side than the ring;
//     the trim cuts it to an even band on the curve.
//   - Clip only a box that paints a fill or an edge. A clip makes a stacking
//     context and ends what a backdrop blur inside can see, so on a see-through
//     box a menu slides under the next box and frost loses its blur.
//
// Layers: for a box that can't be clipped. Only the layers are cut.
//   1. the box    its fill, on a plain round corner of underlayRatio() of the
//                 radius, starting half a px in. That runs just inside the
//                 curve, so nothing shows past it;
//   2. a layer    the highlight, if there is one, tucked under the rim;
//   3. a layer    the rim, painted opaque (a see-through edge colour over the
//                 fill's), which hides the edges of 1 and 2.
// A shadow comes from the box, or from a plain round corner of matchedRatio()
// of the radius, 1px in, where the fill is light and a gap would show. The rim
// lies on the border, so the box can't have overflow: hidden.

/** The @supports condition for an engine that reads curveShape's strings: samples
 *  with every form they use, and arcs. An engine that reads shape() but not one
 *  of these would pass a simpler test and then drop the real clip, and a layer
 *  that is a solid colour with its middle cut out would cover the whole shape. No
 *  custom properties: nothing can judge those before they have a value. */
export const CURVE_SHAPE_CONDITION =
  '(clip-path: shape(evenodd from -1px -1px, hline to calc(100% + 1px), vline to calc(100% + 1px), hline to -1px, close, move to 0px max(0px, min(4px, 50%) * 0.7 - 1px), curve to min(4px, 50%) 0px with 0px calc(0.3px + max(min(4px, 50%), 1px) * 0.4) / calc(min(4px, 50%) * 0.4) 0px, line to calc(100% - 1px - min(4px, 50%) * 0.7) 0px, close)) and (clip-path: shape(from 0px 4px, arc to 4px 0px of 4px cw, close))'

/** The strength used unless told otherwise: superellipse()'s parameter. */
export const DEFAULT_STRENGTH = K

const exponent = (k) => Math.pow(2, k)

/** How far the 45 degree point sits in from the vertex, on each axis. */
export function diagonal(k = DEFAULT_STRENGTH) {
  return 1 - Math.pow(2, -1 / exponent(k))
}

/** How far a point in the unit corner is outside the true curve (below 0:
 *  inside), along the curve's normal, in radii. */
export function offCurve([x, y], k = DEFAULT_STRENGTH) {
  const n = exponent(k)
  const u = Math.max(0, 1 - x)
  const v = Math.max(0, 1 - y)
  const s = Math.pow(u, n) + Math.pow(v, n)
  const f = Math.pow(s, 1 / n)
  const g = Math.pow(s, 1 / n - 1)
  return (f - 1) / Math.hypot(g * Math.pow(u, n - 1), g * Math.pow(v, n - 1))
}

const cornerWith = (m, a) => [[0, 1], [0, a], [0, 2 * m], [m, m], [2 * m, 0], [a, 0], [1, 0]]

/** The first cubic's point at t (the second is its mirror image). */
export function cubicPoint(c, t) {
  const s = 1 - t
  const at = (i) => s * s * s * c[0][i] + 3 * s * s * t * c[1][i] + 3 * s * t * t * c[2][i] + t * t * t * c[3][i]
  return [at(0), at(1)]
}

/** The cubics' largest distance from the true curve, in radii. */
export function worstError(c, k = DEFAULT_STRENGTH) {
  let worst = 0
  for (let i = 1; i < 400; i++) worst = Math.max(worst, Math.abs(offCurve(cubicPoint(c, i / 400), k)))
  return worst
}

/** Where a one-dip function is smallest between lo and hi (golden section). */
function smallest(cost, lo, hi) {
  const g = (Math.sqrt(5) - 1) / 2
  for (let i = 0; i < 40; i++) {
    const p = hi - g * (hi - lo)
    const q = lo + g * (hi - lo)
    if (cost(p) < cost(q)) hi = q
    else lo = p
  }
  return (lo + hi) / 2
}

/** Corners by strength. The usual one is written down (M and A); any other is
 *  found once, by a search on the worst error. */
const corners = new Map([[K, cornerWith(M, A)]])

/** The unit corner at a strength, as two cubics sharing the fourth point. */
export function corner(k = DEFAULT_STRENGTH) {
  const known = corners.get(k)
  if (known) return known
  const m = diagonal(k)
  const a = smallest((v) => worstError(cornerWith(m, v), k), 2 * m, 1)
  const c = cornerWith(m, Number(a.toFixed(4)))
  corners.set(k, c)
  return c
}

/** The radius, as a share of the curve's, of the plain round corner closest to
 *  it: what a shadow behind the shape is cast from. MATCH at the usual
 *  strength. */
export function matchedRatio(k = DEFAULT_STRENGTH) {
  if (k === K) return MATCH
  const worst = (share) => {
    let off = 0
    for (let i = 1; i < 200; i++) {
      const t = (i / 200) * (Math.PI / 2)
      off = Math.max(off, Math.abs(offCurve([share * (1 - Math.cos(t)), share * (1 - Math.sin(t))], k)))
    }
    return off
  }
  return Number(smallest(worst, 0.4, 1).toFixed(3))
}

/** The radius, as a share of the curve's, of a plain round corner that runs
 *  just inside the curve: never past it, and within 1px of it up to a 24px
 *  radius. A fill behind the layers takes it, and a 1px rim hides its edge. */
export function underlayRatio(k = DEFAULT_STRENGTH) {
  return Number(((diagonal(k) + 0.0275) / (1 - Math.SQRT1_2)).toFixed(3))
}

/** A number as shape() takes it: at most 4 decimals, no -0. Not the picture's
 *  rounding: the two differ by 0.0001 on an exact half, and each one's output
 *  is pinned as text. */
const dec = (v) => String(Number(v.toFixed(4)) || 0)

/** The radius, as a share of the curve's, of the plain round corner a trimmed
 *  box keeps: the largest one that never runs inside the curve, so the trim has
 *  something to cut everywhere. A circle's 45 degree point sits 1 - sqrt(1/2) of
 *  its radius in, and the two are closest there, so it is where they meet. */
export function hostRatio(k = DEFAULT_STRENGTH) {
  return Number((diagonal(k) / (1 - Math.SQRT1_2)).toFixed(3))
}
/** How much further out than that corner the trim starts cutting, in radii, so
 *  the two soft edges don't share a line and leave a trace of the corner. A
 *  safety margin: 0.03px on the diagonal at a radius of 8, 0.16px at 42. */
export const TRIM_MARGIN = 0.013
/** How far outside the box the trim keeps what is drawn, px: shadows, badges.
 *  Not thousands: that upsets drawing beside a backdrop blur in one engine. */
const REACH = 140

/** `off` px plus `t` radii from a side (`far`: the right or bottom one). */
function along(off, t, r, far) {
  const px = dec(typeof r === 'number' ? off + r * t : off)
  const part = typeof r === 'number' || t === 0 ? '' : dec(t) === '1' ? r : `${r} * ${dec(t)}`
  if (far) return px === '0' && !part ? '100%' : `calc(100%${px === '0' ? '' : ` - ${px}px`}${part && ` - ${part}`})`
  if (!part) return `${px}px`
  return px === '0' ? (part === r ? r : `calc(${part})`) : `calc(${px}px + ${part})`
}

/** The corners clockwise from the top left: [right?, bottom?, the unit corner
 *  walked backwards to go clockwise?]. */
const PLACES = [
  [false, false, false],
  [true, false, true],
  [true, true, false],
  [false, true, true],
]

/** The radius an outline `inset` px in is drawn from; its own corner is this
 *  less the inset. Never under the inset, so that corner stops at square. An
 *  outline outside the box (inset below 0) grows its corner by the distance,
 *  but not at 0: a square box keeps a square ring, as an outline does. The * 99
 *  makes that jump while the radius is a few hundredths of a px. */
function held(r, inset) {
  if (!inset) return r
  if (typeof r === 'number') return inset > 0 ? Math.max(r, inset) : Math.min(r, r * 99 + inset)
  return inset > 0 ? `max(${r}, ${dec(inset)}px)` : `min(${r}, ${r} * 99 - ${dec(-inset)}px)`
}

/** One corner's seven points, of the box inset by `inset` and moved down by
 *  `down`, clockwise (`back`: anticlockwise). */
function cornerPoints(c, i, radius, inset, grow, down = 0, back = false) {
  const [right, bottom, turned] = PLACES[i]
  const r = held(radius, inset)
  const pts = c.map(([u, v]) => {
    // Inset by h: h + (r - h) * t.
    const x = along(grow + inset * (1 - u), u, r, right)
    const off = grow + inset * (1 - v)
    const y = along(bottom ? off - down : off + down, v, r, bottom)
    return `${x} ${y}`
  })
  return turned !== back ? pts.reverse() : pts
}

/** `r` times `k`, less `less`, never under 0: a number, or a CSS length. */
function share(r, k, less) {
  if (typeof r === 'number' && typeof less !== 'string') return Math.max(0, r * k - (less || 0))
  const radius = typeof r === 'number' ? `${dec(r)}px` : r
  const times = k === 1 ? radius : `${radius} * ${dec(k)}`
  if (less === undefined) return `calc(${times})`
  return `max(0px, ${times} - ${typeof less === 'number' ? `${dec(less)}px` : less})`
}

/** A quarter circle as one cubic, in a unit corner. */
const ARC = 1 - (4 / 3) * (Math.SQRT2 - 1)
const QUARTER = [[0, 1], [0, ARC], [ARC, 0], [1, 0]]

/** The outline of the box with plain round corners, one radius each. Cubics,
 *  not arcs: a radius given as a percentage then stretches with each axis, as
 *  the curve and border-radius do. */
function plain(radii, start) {
  const parts = radii.map((r, i) => {
    const [right, bottom, turned] = PLACES[i]
    const p = QUARTER.map(([u, v]) => `${along(0, u, r, right)} ${along(0, v, r, bottom)}`)
    if (turned) p.reverse()
    return `${i ? 'line to' : start} ${p[0]}, curve to ${p[3]} with ${p[1]} / ${p[2]}`
  })
  return `${parts.join(', ')}, close`
}

const curves = (p) => `curve to ${p[3]} with ${p[1]} / ${p[2]}, curve to ${p[6]} with ${p[4]} / ${p[5]}`

/**
 * One layer of a box with squircle corners, as a CSS shape() string. Every
 * length is px, counted inwards from the box's edge, so an inset below 0 is
 * outside it; an inset outline's corner is smaller by the inset.
 *
 * Cap the radius yourself. border-radius scales a radius down to half the
 * shorter side; shape() doesn't, and a bigger one draws a pointed lens. Pass
 * `min(var(--r), 20px)` for a box that can be as short as 40px. Where the
 * height isn't known, `min(var(--r), 50%)`: a percentage is of each axis in
 * turn, so the curve is exact on a box twice the radius tall and wide, and on a
 * smaller one the corner is an oval, not a lens. border-radius reads a
 * percentage the same way, so for the trim give it the same value.
 *
 * A small radius is safe. An inset outline's corner is square once the radius
 * is no bigger than the inset, and at 0, as a number or a variable that holds
 * 0px, every layer is square, a ring outside the box too.
 *
 * @param {object} o
 * @param {number|string|(number|string)[]} o.radius  px, or a CSS length
 *   (`var(--r)`; a sum needs its own calc()), for all four corners, or an
 *   array: top left, top right, bottom right, bottom left
 * @param {object} o.layer
 *   {kind: 'body', inset?}: the whole shape;
 *   {kind: 'highlight', inset, offset, tuck?}: light along the top, the shape
 *   at `inset` less itself moved down by `offset`. `tuck` runs its upper edge
 *   on under the rim above it;
 *   {kind: 'rim', width, inset?}: an even band along the edge (a focus ring:
 *   inset below 0);
 *   {kind: 'trim', reach?, ring?: {gap, width}}: for the box itself, with a
 *   border-radius of hostRatio() of the radius. `ring` keeps that band of its
 *   outline: outline-offset gap - 1, outline-width width + 2. `reach`: how far
 *   outside the box things still show, px;
 *   {kind: 'patch', width}: for a layer over the box's padding, in the border's
 *   colour; `width` is the border's, px or a CSS length
 * @param {number} [o.strength]  superellipse()'s parameter
 * @param {number} [o.grow]      how far the cut element's own box reaches past
 *   the box whose corners these are, on every side: a ring outside the box
 *   needs an element at least that much bigger
 */
export function curveShape({ radius, layer, strength = DEFAULT_STRENGTH, grow = 0 }) {
  const c = corner(strength)
  const r = Array.isArray(radius) ? radius : [radius, radius, radius, radius]
  const outline = (inset, start, radii = r) => {
    const parts = radii.map((ri, i) => {
      const p = cornerPoints(c, i, ri, inset, grow)
      return `${i ? 'line to' : start} ${p[0]}, ${curves(p)}`
    })
    return `${parts.join(', ')}, close`
  }
  if (layer.kind === 'body') return `shape(${outline(layer.inset ?? 0, 'from')})`
  if (layer.kind === 'rim') {
    const inset = layer.inset ?? 0
    return `shape(evenodd ${outline(inset, 'from')}, ${outline(inset + layer.width, 'move to')})`
  }
  if (layer.kind === 'trim') {
    const reach = dec(layer.reach ?? REACH)
    const all = `from -${reach}px -${reach}px, hline to calc(100% + ${reach}px), vline to calc(100% + ${reach}px), hline to -${reach}px, close`
    const { ring } = layer
    // Cut from 2px past the ring to it, keep the ring, cut the gap, keep the box.
    const edges = ring
      ? [ring.gap + ring.width + 2, ring.gap + ring.width, ring.gap].map((out) => outline(-out, 'move to'))
      : [plain(r.map((x) => share(x, hostRatio(strength) - TRIM_MARGIN)), 'move to')]
    return `shape(evenodd ${[all, ...edges, outline(0, 'move to')].join(', ')})`
  }
  if (layer.kind === 'patch') {
    const { width } = layer
    const inner = r.map((x) => share(x, 1, width))
    return `shape(evenodd ${plain(r.map((x) => share(x, hostRatio(strength), width)), 'from')}, ${outline(0, 'move to', inner)})`
  }
  // One closed crescent: over the top, and back along itself lower down.
  const top = layer.inset - (layer.tuck ?? 0)
  const over = [cornerPoints(c, 0, r[0], top, grow), cornerPoints(c, 1, r[1], top, grow)]
  const under = [cornerPoints(c, 1, r[1], layer.inset, grow, layer.offset, true), cornerPoints(c, 0, r[0], layer.inset, grow, layer.offset, true)]
  const [first, ...rest] = [...over, ...under]
  return `shape(from ${first[0]}, ${curves(first)}, ${rest.map((p) => `line to ${p[0]}, ${curves(p)}`).join(', ')}, close)`
}

// -- A picture ----------------------------------------------------------------
//
// A profile picture drawn as one inline SVG: a continuous corner (or a true
// circle) with a glass edge. No masks, no filters.
//
//   <span style="position: relative; width: 74px; height: 74px">
//     <span style={avatarShadowBox(shape, shadow)}></span>
//     ...the SVG from avatarSvg()...
//     initials, status dot: positioned, or they end up under the SVG
//   </span>
//
// Back to front:
//   1. the shadow     an ordinary box-shadow on an empty box behind the SVG.
//                     Not in the SVG: SVG and CSS blurs paint and scroll far
//                     slower, and a filter can stop a frosted parent's blur;
//   2. the body       a colour, with a photo over it, cropped to fill. The
//                     colour shows while a photo loads. Under a photo it
//                     stops at the rim's inner edge, so none of it shows
//                     through the photo's soft edge;
//   3. the highlight  the outline inset by the rim, minus itself moved down by
//                     the highlight's offset: what `inset 0 1px 0` covers. It
//                     fades out down the sides by itself;
//   4. the rim        everything between the outline and the outline inset by
//                     the rim's width: what a border over the picture covers.
// 2 to 4 share one clip, the outline, so they share one soft outer edge. The
// rim and the highlight are see-through and lie on top of the body.
//
// Colours are any CSS colour, var(--x) included, written as CSS, so a theme
// change repaints them with no redraw. Sizes are numbers in the paths: draw
// again when those change. The host must not clip (no overflow: hidden).
//
// SVG paints a colour that is empty or can't be read black. Nothing here checks
// one: give a fallback where a colour can be missing.
//
// If a photo fails to load, draw again without it: an engine may cover the
// colour with its broken-image mark. The <image> gets an `error` event, which
// doesn't bubble, so listen on the element itself.
//
// Two ways to use it: avatarSvg() returns markup; avatarLayers() returns the
// pieces, for an app that renders its own elements and wants to change one (a
// ring on select) without rebuilding the photo.
//
// Old engines: colours must be ones the engine can read. Safari before 16.2
// has no color-mix(), and before 15.4 no oklch() or oklab(); a colour it can't
// read paints nothing. A <base href> on the page breaks url(#id) in Safari.

/** A number as the drawing writes it: at most 4 decimals. */
const num = (v) => String(Math.round(v * 10000) / 10000)

/** How far the highlight runs under the rim, px. They share an edge, and an
 *  engine may soften each side of it separately, so without an overlap a
 *  hairline of the picture can show between them. */
export const SEAM = 0.1

/** The shadow box's border-radius: the matched corner (a percentage of the
 *  box's side, so half of MATCH), or a circle. */
const RADIUS = { squircle: `${num(MATCH * 50)}%`, round: '50%' }
/** The shadow box sits this far inside the picture, px, so its plain corner
 *  never shows past the curve; its shadow spreads by the same to make up. */
export const TUCK = 1

const esc = (v) => String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
/** A colour going into a style attribute can't end it or start another rule. */
const css = (v) => esc(String(v).replace(/[;{}]/g, ''))

/** Half an outline: from the left side over the top (or under the bottom, with
 *  `down`) to the right side, for a size x size box, `inset` px in from its
 *  edge and moved down by `dy`. `back` runs it right to left. The caller
 *  writes the start point. */
function half(size, round, inset, dy, down, back) {
  const c = size / 2
  const r = c - inset
  const X = (v) => num(back ? size - v : v)
  const Y = (v) => num((down ? size - v : v) + dy)
  if (round) return `A ${num(r)} ${num(r)} 0 0 ${down === back ? 1 : 0} ${X(size - inset)} ${num(c + dy)}`
  const at = (u) => inset + r * u
  const far = (u) => size - at(u)
  const p = (x, y) => `${X(x)} ${Y(y)}`
  return [
    `C ${p(inset, at(A))} ${p(inset, at(2 * M))} ${p(at(M), at(M))}`,
    `C ${p(at(2 * M), inset)} ${p(at(A), inset)} ${p(c, inset)}`,
    `C ${p(far(A), inset)} ${p(far(2 * M), inset)} ${p(far(M), at(M))}`,
    `C ${p(size - inset, at(2 * M))} ${p(size - inset, at(A))} ${p(size - inset, c)}`,
  ].join(' ')
}

/** The whole outline, `inset` px in from the edge (negative: outside it). */
export function avatarPath(size, shape = 'squircle', inset = 0) {
  const round = shape === 'round'
  return `M ${num(inset)} ${num(size / 2)} ${half(size, round, inset, 0, false, false)} ${half(size, round, inset, 0, true, true)} Z`
}

/** A hollow band from `inset` to `inset + width` px in. Fill it evenodd.
 *  Negative insets sit outside the picture. */
export function avatarBand(size, shape, inset, width) {
  return `${avatarPath(size, shape, inset)} ${avatarPath(size, shape, inset + width)}`
}

/** The highlight of an inset shadow moved `dy` px down (up, if negative):
 *  one closed crescent over the top half, from the outline `inset` px in to
 *  the same outline moved by dy. The two cross at the widest point, so it
 *  needs no clip. Its outer side sits `seam` px further out, under the rim. */
export function avatarHighlight(size, shape, inset, dy, seam = SEAM) {
  if (!dy) return ''
  const round = shape === 'round'
  const c = size / 2
  const down = dy < 0
  const out = Math.max(0, inset - seam)
  return `M ${num(out)} ${num(c)} ${half(size, round, out, 0, down, false)} L ${num(size - inset)} ${num(c + dy)} ${half(size, round, inset, dy, down, true)} Z`
}

/** Split at the top level: not inside brackets. */
function split(text, sep) {
  const out = []
  let depth = 0
  let cur = ''
  for (const ch of String(text).trim()) {
    if (ch === '(') depth++
    if (ch === ')') depth--
    if (!depth && sep.test(ch)) {
      out.push(cur.trim())
      cur = ''
    } else cur += ch
  }
  out.push(cur.trim())
  return out.filter(Boolean)
}

const isLength = (w) => /^[-+]?(\d+\.?\d*|\.\d+)(px)?$/.test(w)
/** CSS box-shadow text as layers of lengths (px) and a colour, front one
 *  first. The text must be resolved: a var() is fine as the colour, but one
 *  that stands for lengths or a whole shadow can't be read here. */
function parse(text) {
  const all = split(text || '', /,/).map((layer) => split(layer, /\s/)).filter((words) => words[0] !== 'none')
  return all.map((words) => {
    const len = words.filter(isLength)
    const rest = words.filter((w) => w !== 'inset' && !isLength(w))
    if (len.length < 2 || rest.length > 1) {
      throw new Error(`shape-calc: can't read the shadow "${words.join(' ')}". Pass resolved box-shadow text with px lengths, e.g. "0 1px 3px rgba(0, 0, 0, 0.18)"; readAvatarGlass() resolves a theme's var()s.`)
    }
    return { inset: words.indexOf('inset') >= 0, len, color: rest[0] || 'currentColor' }
  })
}

/** The style of the empty box behind the SVG that casts the shadow. `shadow`
 *  is the theme's box-shadow text (its outer layers are used): everything in
 *  it is kept, and each layer's spread grows by what the box is tucked in. */
export function avatarShadowBox(shape, shadow) {
  const grown = parse(shadow).filter((l) => !l.inset).map(({ len, color }) =>
    `${len[0]} ${len[1]} ${len[2] || '0'} ${num(parseFloat(len[3] || '0') + TUCK)}px ${color}`)
  const at = `${TUCK}px`
  return { position: 'absolute', top: at, right: at, bottom: at, left: at, borderRadius: RADIUS[shape || 'squircle'], boxShadow: grown.join(', ') || 'none', pointerEvents: 'none' }
}

/**
 * The drawing's pieces, back to front. Every `d` is path data for a size x
 * size box and every `fill` a CSS colour. `body`, `photo`, `highlights` and
 * `rim` go in one group clipped to `clip`; `ring` goes after it, unclipped.
 *
 * @param {object} o
 * @param {number} o.size            px, any size
 * @param {'squircle'|'round'} [o.shape]
 * @param {string} o.fill            CSS colour, also painted under a photo: pass
 *                                   `transparent` for a see-through photo
 * @param {string} [o.photo]         data: or http(s) URL, cropped to fill
 *                                   (preserveAspectRatio="xMidYMid slice")
 * @param {boolean} [o.opaque]       false for a photo with see-through parts, such
 *                                   as a logo on its own colour: the colour then runs
 *                                   to the edge, under the rim too. Left out, it stops
 *                                   at the rim, so none shows through a photo's soft edge
 * @param {{width: number, color: string}} [o.rim]
 * @param {string} [o.highlight]     box-shadow text, e.g. `inset 0 1px 0 var(--x)`:
 *                                   its inset layers' vertical offset and colour.
 *                                   Blur, spread and a sideways offset aren't drawn
 * @param {{color: string, gap?: number, width?: number}} [o.ring]
 *                                   a selected or focus ring outside the picture (2px, 2px out)
 * @param {number} [o.seam]          the highlight's overlap with the rim, px
 * @returns {{size: number, clip: string, body: {d: string, fill: string},
 *   photo: string|null, highlights: {d: string, fill: string}[],
 *   rim: {d: string, fill: string}|null, ring: {d: string, fill: string}|null}}
 *   `rim` and `ring` need fill-rule="evenodd".
 */
export function avatarLayers({ size, shape = 'squircle', fill, photo, opaque = true, rim, highlight, ring, seam }) {
  const width = (rim && rim.width) || 0
  const ringWidth = (ring && ring.width) || 2
  const gap = ring && ring.gap !== undefined ? ring.gap : 2
  return {
    size,
    clip: avatarPath(size, shape),
    // Past the clip, so the clip alone cuts its edge. Under a photo that hides
    // it, it stops short of the edge instead, at the rim or 1px in.
    body: { d: avatarPath(size, shape, photo && opaque ? Math.max(1, width) : -1), fill },
    photo: photo || null,
    highlights: parse(highlight)
      .filter((l) => l.inset && parseFloat(l.len[1]))
      .reverse()
      .map((l) => ({ d: avatarHighlight(size, shape, width, parseFloat(l.len[1]), seam), fill: l.color })),
    rim: width > 0 ? { d: avatarBand(size, shape, -1, width + 1), fill: rim.color } : null,
    ring: ring ? { d: avatarBand(size, shape, -(gap + ringWidth), ringWidth), fill: ring.color } : null,
  }
}

/**
 * The drawing, as SVG markup of size x size px. Takes what avatarLayers()
 * takes, and `id`: unique on the page; letters, digits, - and _ only.
 */
export function avatarSvg(o) {
  const id = o.id
  if (!id || /[^\w-]/.test(id)) throw new Error(`shape-calc: the id may hold only letters, digits, - and _ (got ${JSON.stringify(id)})`)
  const l = avatarLayers(o)
  const s = num(l.size)
  const path = (p, evenodd) => (p ? `<path d="${p.d}"${evenodd ? ' fill-rule="evenodd"' : ''} style="fill:${css(p.fill)}"/>` : '')
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${s}" height="${s}" viewBox="0 0 ${s} ${s}" aria-hidden="true" focusable="false" style="position:absolute;top:0;left:0;overflow:visible;pointer-events:none">` +
    `<clipPath id="${id}"><path d="${l.clip}"/></clipPath>` +
    `<g clip-path="url(#${id})">${path(l.body)}` +
    (l.photo ? `<image href="${esc(l.photo)}" width="${s}" height="${s}" preserveAspectRatio="xMidYMid slice"/>` : '') +
    `${l.highlights.map((h) => path(h)).join('')}${path(l.rim, true)}</g>${path(l.ring, true)}</svg>`
  )
}

/**
 * The glass a theme gives `el`, from its own CSS variables, ready to spread
 * into avatarLayers() or avatarSvg(), with the shadow for avatarShadowBox().
 * The rim's colour stays a live var(); the rest is read once (nested var()s
 * resolved).
 *
 * Call it once per theme, and again when the theme changes, and pass the
 * result down. Never once per avatar in a list: each call makes the browser
 * work out styles on the spot.
 *
 * @param {Element} el
 * @param {{rim: string, highlight: string, shadow?: string, rimWidth?: string|number}} names
 *   Variable names. `rimWidth` is a variable holding a px length, or a number.
 */
export function readAvatarGlass(el, names) {
  const cs = getComputedStyle(el)
  const read = (name) => cs.getPropertyValue(name).trim()
  const w = typeof names.rimWidth === 'string' ? parseFloat(read(names.rimWidth)) : names.rimWidth
  return { rim: { width: w >= 0 ? w : 1, color: `var(${names.rim})` }, highlight: read(names.highlight), shadow: names.shadow ? read(names.shadow) : 'none' }
}
