import { describe, expect, it } from "vitest";
import { MASK_SLICE, squircleMaskSvg, squirclePathD, squircleRingSvg, svgUrl } from "./squircleSvg";

// The curve's own numbers are tested in src/shared/shape-calc.test.ts.
describe("squircleSvg: the mask and its rings", () => {
  it("guard: the fill mask, exactly", () => {
    expect(MASK_SLICE).toBe(48);
    expect(squircleMaskSvg()).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="100" height="100"><path fill="#000" d="M 0 48 C 0 34.613 0 19.622 9.811 9.811 C 19.622 0 34.613 0 48 0 L 52 0 C 65.387 0 80.378 0 90.189 9.811 C 100 19.622 100 34.613 100 48 L 100 52 C 100 65.387 100 80.378 90.189 90.189 C 80.378 100 65.387 100 52 100 L 48 100 C 34.613 100 19.622 100 9.811 90.189 C 0 80.378 0 65.387 0 52 Z"/></svg>'
    );
  });

  it("guard §6: one ring per radius, w = stroke·48/r and h = inset·48/r + w/2", () => {
    // The box at 24: w 2, h 1, and the spec's first segment.
    const box = squircleRingSvg(24);
    expect(box).toContain('fill="none" stroke="#000" stroke-width="2"');
    expect(box).toContain('d="M 1 48 C 1 34.892 1 20.213 10.607 10.607 C 20.213 1 34.892 1 48 1 L 52 1 C 65.108 1 79.787 1 89.393 10.607 C 99 20.213 99 34.892 99 48 L 99 52 C 99 65.108 99 79.787 89.393 89.393 C 79.787 99 65.108 99 52 99 L 48 99 C 34.892 99 20.213 99 10.607 89.393 C 1 79.787 1 65.108 1 52 Z');
    // The spec's table: (r, w, h) at 1px, inset 0.
    for (const [r, w, h] of [
      [18, 2.667, 1.333],
      [16, 3, 1.5],
      [10, 4.8, 2.4],
      [8, 6, 3],
    ]) {
      const ring = squircleRingSvg(r);
      expect(ring, `r ${r}`).toContain(`stroke-width="${w}"`);
      expect(ring, `r ${r}`).toContain(`d="M ${h} 48 C`);
    }
    // A 2px focus ring on a control at 10: w 9.6, h 4.8.
    expect(squircleRingSvg(10, 2)).toContain('stroke-width="9.6"');
    expect(squircleRingSvg(10, 2)).toContain('d="M 4.8 48 C');
  });

  it("guard §6: an edge is within ±0.25 px of its target at the role's radius", () => {
    for (const r of [8, 10, 12, 14, 16, 18, 21, 22, 24]) {
      const w = Number(squircleRingSvg(r).match(/stroke-width="([\d.]+)"/)![1]);
      expect(Math.abs((w * r) / MASK_SLICE - 1), `r ${r}`).toBeLessThanOrEqual(0.25);
    }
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
