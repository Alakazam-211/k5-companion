import { describe, expect, it } from "vitest";
import { MASK_SLICE, SUPERELLIPSE_1_6, squircleMaskSvg, squirclePathD, squircleRingSvg, svgUrl, type UnitCorner } from "./squircleSvg";

/** A point on cubic (a, b, c, d) at t. */
function cubic(a: readonly number[], b: readonly number[], c: readonly number[], d: readonly number[], t: number): [number, number] {
  const m = 1 - t;
  const f = (i: number) => m * m * m * a[i] + 3 * m * m * t * b[i] + 3 * m * t * t * c[i] + t * t * t * d[i];
  return [f(0), f(1)];
}

/** How far (in r) a unit corner strays from superellipse(k): the curve,
 *  measured from the corner's centre (1,1), should sit on |x|^n+|y|^n = 1. */
function worstError(corner: UnitCorner, k: number, r: number): number {
  const n = Math.pow(2, k);
  let worst = 0;
  for (const [a, b, c, d] of [corner.slice(0, 4), corner.slice(3, 7)]) {
    for (let i = 0; i <= 200; i++) {
      const [x, y] = cubic(a, b, c, d, i / 200);
      const dx = 1 - x;
      const dy = 1 - y;
      // Radial distance to the superellipse along this direction.
      const len = Math.hypot(dx, dy);
      const onCurve = 1 / Math.pow(Math.pow(dx / len, n) + Math.pow(dy / len, n), 1 / n);
      worst = Math.max(worst, Math.abs(len - onCurve) * r);
    }
  }
  return worst;
}

describe("squircleSvg (shared with K2 desktop)", () => {
  it("guard: the k 1.6 corner is superellipse(1.6) within 0.015px at r 24 (measured along the radius)", () => {
    expect(worstError(SUPERELLIPSE_1_6, 1.6, 24)).toBeLessThan(0.015);
  });

  it("guard: the fill mask for k 1.6, exactly (K5 Design copies it)", () => {
    expect(squircleMaskSvg()).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="100" height="100"><path fill="#000" d="M 0 48 C 0 34.8 0 19.622 9.811 9.811 C 19.622 0 34.8 0 48 0 L 52 0 C 65.2 0 80.378 0 90.189 9.811 C 100 19.622 100 34.8 100 48 L 100 52 C 100 65.2 100 80.378 90.189 90.189 C 80.378 100 65.2 100 52 100 L 48 100 C 34.8 100 19.622 100 9.811 90.189 C 0 80.378 0 65.2 0 52 Z"/></svg>'
    );
    expect(MASK_SLICE).toBe(48);
  });

  it("a ring is a stroke at its radius, inset half the stroke", () => {
    const ring = squircleRingSvg(24, 1);
    expect(ring).toContain('viewBox="0 0 52 52"');
    expect(ring).toContain('fill="none" stroke="#000" stroke-width="1"');
    expect(ring).toContain('d="M 0.5 24 C');
  });

  it("paths close, and every corner meets its straight edges", () => {
    const d = squirclePathD(200, 80, 20);
    expect(d.startsWith("M 0 20 C")).toBe(true);
    expect(d).toContain("L 180 0 C");
    expect(d).toContain("L 200 60 C");
    expect(d).toContain("L 20 80 C");
    expect(d.endsWith("Z")).toBe(true);
  });

  it("svgUrl encodes for a CSS url()", () => {
    expect(svgUrl("<svg a='1'/>")).toBe(`url("data:image/svg+xml,${encodeURIComponent("<svg a='1'/>")}")`);
  });
});
