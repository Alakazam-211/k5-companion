import { describe, expect, it } from "vitest";
import { squirclePathD } from "./squircleSvg";

// The curve's own numbers are tested in src/shared/shape-calc.test.ts.
describe("squircleSvg: a box as an SVG path", () => {
  it("guard: a drawn box, exactly", () => {
    expect(squirclePathD(100, 100, 48)).toBe(
      "M 0 48 C 0 34.613 0 19.622 9.811 9.811 C 19.622 0 34.613 0 48 0 L 52 0 C 65.387 0 80.378 0 90.189 9.811 C 100 19.622 100 34.613 100 48 L 100 52 C 100 65.387 100 80.378 90.189 90.189 C 80.378 100 65.387 100 52 100 L 48 100 C 34.613 100 19.622 100 9.811 90.189 C 0 80.378 0 65.387 0 52 Z"
    );
  });

  it("paths close, and every corner meets its straight edges", () => {
    const d = squirclePathD(200, 80, 20);
    expect(d.startsWith("M 0 20 C")).toBe(true);
    expect(d).toContain("L 180 0 C");
    expect(d).toContain("L 200 60 C");
    expect(d).toContain("L 20 80 C");
    expect(d.endsWith("Z")).toBe(true);
  });
});
