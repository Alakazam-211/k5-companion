// The squircle's outline as CSS `clip-path: shape(...)`. The maths is the
// shared shape calculator's (src/shared/shape-calc.mjs, the same file as the
// desktop app's); this keeps its names where the app already imports them.
// It does not cap the radius at half the shorter side: the caller does.

export { corner, cubicPoint, CURVE_SHAPE_CONDITION, curveShape, DEFAULT_STRENGTH, diagonal, hostRatio, matchedRatio, offCurve, underlayRatio, worstError } from "../shared/shape-calc.mjs";
export type { Corner, CurveShape, Layer, Length, Radius } from "../shared/shape-calc.mjs";
