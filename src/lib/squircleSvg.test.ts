import { describe, expect, it } from "vitest";
import {
  CUBIC_A,
  curvePoint,
  diagonalInset,
  exponent,
  squirclePathD,
  unitCorner,
  type Point,
} from "./squircleSvg";

// The shared continuous-corner curve spec v0.2, §7: points on the true
// curve at t = iπ/16, i = 0…8, in px from the corner vertex.
const GOLDEN: Record<number, readonly Point[]> = {
  16: [
    [0, 16],
    [0.2035, 10.5569],
    [0.8143, 7.5102],
    [1.8343, 5.143],
    [3.2703, 3.2703],
    [5.143, 1.8343],
    [7.5102, 0.8143],
    [10.5569, 0.2035],
    [16, 0],
  ],
  24: [
    [0, 24],
    [0.3053, 15.8353],
    [1.2215, 11.2653],
    [2.7514, 7.7145],
    [4.9055, 4.9055],
    [7.7145, 2.7514],
    [11.2653, 1.2215],
    [15.8353, 0.3053],
    [24, 0],
  ],
  42: [
    [0, 42],
    [0.5342, 27.7117],
    [2.1376, 19.7143],
    [4.815, 13.5003],
    [8.5846, 8.5846],
    [13.5003, 4.815],
    [19.7143, 2.1376],
    [27.7117, 0.5342],
    [42, 0],
  ],
};

function cubicAt(p: readonly Point[], t: number): Point {
  const u = 1 - t;
  const f = (i: 0 | 1) => u * u * u * p[0][i] + 3 * u * u * t * p[1][i] + 3 * u * t * t * p[2][i] + t * t * t * p[3][i];
  return [f(0), f(1)];
}

/** The corner's two cubics at radius r as a polyline, 1000 samples each. */
function cornerPolyline(r: number): Point[] {
  const c = unitCorner();
  const out: Point[] = [];
  for (const seg of [c.slice(0, 4), c.slice(3, 7)]) {
    for (let i = 0; i <= 1000; i++) {
      const [x, y] = cubicAt(seg, i / 1000);
      out.push([x * r, y * r]);
    }
  }
  return out;
}

function distanceToPolyline(p: Point, line: readonly Point[]): number {
  let best = Infinity;
  for (let i = 0; i < line.length - 1; i++) {
    const [ax, ay] = line[i];
    const dx = line[i + 1][0] - ax;
    const dy = line[i + 1][1] - ay;
    const len = dx * dx + dy * dy;
    const q = len ? Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / len)) : 0;
    best = Math.min(best, Math.hypot(ax + q * dx - p[0], ay + q * dy - p[1]));
  }
  return best;
}

describe("squircleSvg: the shared curve spec", () => {
  it("guard: the constants (n = 2^1.6, m = 1 − 2^(−1/n))", () => {
    expect(exponent()).toBeCloseTo(3.031433133, 9);
    expect(Math.abs(diagonalInset() - 0.2043956759)).toBeLessThan(1e-10);
  });

  it("guard §7.1: the 27 golden points from the true curve, ±0.0001", () => {
    for (const r of [16, 24, 42]) {
      GOLDEN[r].forEach(([gx, gy], i) => {
        const [x, y] = curvePoint((i * Math.PI) / 16);
        expect(Math.abs(x * r - gx), `r ${r} i ${i} x`).toBeLessThanOrEqual(0.0001);
        expect(Math.abs(y * r - gy), `r ${r} i ${i} y`).toBeLessThanOrEqual(0.0001);
      });
    }
    expect(curvePoint(Math.PI / 16)[0]).toBeCloseTo(0.0127187865, 8);
    expect(curvePoint(Math.PI / 16)[1]).toBeCloseTo(0.6598032091, 8);
  });

  for (const r of [16, 24, 42]) {
    it(`guard §7.2: every golden point is within 0.01 px of the drawn corner at r ${r}`, () => {
      const line = cornerPolyline(r);
      for (const g of GOLDEN[r]) expect(distanceToPolyline(g, line), `${g}`).toBeLessThanOrEqual(0.01);
    });
  }

  it("guard: the handle the desktop app uses, and a drawn box", () => {
    expect(CUBIC_A).toBe(0.7211);
    expect(squirclePathD(100, 100, 48)).toBe(
      "M 0 48 C 0 34.613 0 19.622 9.811 9.811 C 19.622 0 34.613 0 48 0 L 52 0 C 65.387 0 80.378 0 90.189 9.811 C 100 19.622 100 34.613 100 48 L 100 52 C 100 65.387 100 80.378 90.189 90.189 C 80.378 100 65.387 100 52 100 L 48 100 C 34.613 100 19.622 100 9.811 90.189 C 0 80.378 0 65.387 0 52 Z"
    );
  });
});
