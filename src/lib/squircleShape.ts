// The squircle's outline as CSS `clip-path: shape(...)`. The maths is the
// shared shape calculator's (src/shared/shape-calc.mjs, the same file as the
// desktop app's); this keeps its names where the app already imports them.
// The limits on a radius, which are the caller's to keep, are in its comments.

export { corner, cubicPoint, curveShape, DEFAULT_STRENGTH, diagonal, matchedRatio, offCurve, underlayRatio, worstError } from "../shared/shape-calc.mjs";
export type { Corner, CurveShape, Layer, Length, Radius } from "../shared/shape-calc.mjs";
