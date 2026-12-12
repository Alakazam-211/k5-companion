import { describe, expect, it } from "vitest";
import { CORNER_PLAIN } from "../theme/corners";
import { corner, curveShape, DEFAULT_STRENGTH, matchedRatio, worstError } from "./squircleShape";
import { SUPERELLIPSE_K, unitCorner } from "./squircleSvg";

// The curve itself is tested beside it (src/shared/shape-calc.test.ts); here,
// only how the app uses it.
describe("the squircle's outline", () => {
  it("guard: the mask, the CSS outlines and Plain all come from one corner", () => {
    expect(DEFAULT_STRENGTH).toBe(SUPERELLIPSE_K);
    expect(corner()).toEqual(unitCorner());
    expect(matchedRatio()).toBe(CORNER_PLAIN);
  });

  it("the in-between strength Diagnostics compares (1.8) has its own fitted corner", () => {
    expect(worstError(corner(1.8), 1.8)).toBeLessThan(0.00085);
    expect(corner(1.8)).not.toEqual(corner());
    const body = (strength?: number) => curveShape({ radius: 20, layer: { kind: "body" }, strength });
    expect(body(1.8)).not.toBe(body());
  });
});
