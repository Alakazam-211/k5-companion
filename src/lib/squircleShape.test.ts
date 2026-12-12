import { describe, expect, it } from "vitest";
import { CORNER_PLAIN } from "../theme/corners";
import { corner, curveShape, diagonal, matchedRatio, offCurve, underlayRatio, worstError, type Layer } from "./squircleShape";
import { CUBIC_A, curvePoint, SUPERELLIPSE_K, unitCorner } from "./squircleSvg";

type P = [number, number];

/** One CSS length from a shape() string, in px. */
function px(text: string, size: number, r: number): number {
  const sum = text.replace(/calc/g, "").replace(/var\(--r\)/g, String(r)).replace(/100%/g, String(size)).replace(/px/g, "");
  expect(sum).toMatch(/^[\d\s.()+*-]+$/);
  return Number(new Function(`return ${sum}`)());
}

/** The string as outlines of points, its curves sampled, for a W×H box. */
function outlines(shape: string, W: number, H: number, r: number, steps = 64): P[][] {
  const body = shape.replace(/^shape\((evenodd )?/, "").replace(/\)$/, "");
  const len = String.raw`(100%|var\(--r\)|[\d.-]+px|calc\((?:[^()]|\([^()]*\))*\))`;
  const pt = `${len} ${len}`;
  const out: P[][] = [];
  let at: P = [0, 0];
  for (const m of body.matchAll(new RegExp(`(?:(from|move to|line to) ${pt}|curve to ${pt} with ${pt} / ${pt}|close)(?:, |$)`, "g"))) {
    const p = (i: number): P => [px(m[i], W, r), px(m[i + 1], H, r)];
    if (m[1]) {
      at = p(2);
      if (m[1] === "line to") out[out.length - 1].push(at);
      else out.push([at]);
    } else if (m[4]) {
      const [end, a, b] = [p(4), p(6), p(8)];
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        const s = 1 - t;
        const f = (j: 0 | 1) => s * s * s * at[j] + 3 * s * s * t * a[j] + 3 * s * t * t * b[j] + t * t * t * end[j];
        out[out.length - 1].push([f(0), f(1)]);
      }
      at = end;
    }
  }
  return out;
}

/** The largest distance (px) of an outline from the true shape: the box
 *  inset by `inset`, its corners superellipses of radius r − inset. */
function error(line: P[], W: number, H: number, r: number, inset: number, k: number): number {
  const q = r - inset;
  let worst = 0;
  for (const [x, y] of line) {
    const u = Math.min(x, W - x) - inset;
    const v = Math.min(y, H - y) - inset;
    worst = Math.max(worst, u < q && v < q ? Math.abs(offCurve([u / q, v / q], k)) * q : Math.abs(Math.min(u, v)));
  }
  return worst;
}

const STRENGTHS = [SUPERELLIPSE_K, 1.8, 2];
const SIZES: readonly [number, number, number][] = [
  [38, 30, 15],
  [369, 40, 20],
  [369, 142, 20],
  [300, 90, 24],
];

describe("the curve, from its strength", () => {
  it("guard: at 1.6 it is squircleSvg.ts's corner, number for number", () => {
    const mine = corner(SUPERELLIPSE_K);
    unitCorner().forEach((p, i) => p.forEach((v, j) => expect(mine[i][j]).toBeCloseTo(v, 9)));
    expect(mine[1][1]).toBe(CUBIC_A);
    expect(diagonal(1)).toBeCloseTo(1 - Math.SQRT1_2, 9);
  });

  it("the handle is the best one: a little more or less is worse", () => {
    for (const k of STRENGTHS) {
      const c = corner(k);
      const best = worstError(c, k);
      expect(best, `k ${k}`).toBeLessThan(k === SUPERELLIPSE_K ? 0.00021 : 0.00085);
      for (const d of [-0.004, 0.004]) {
        const a = c[1][1] + d;
        expect(worstError([c[0], [0, a], c[2], c[3], c[4], [a, 0], c[6]], k)).toBeGreaterThan(best);
      }
    }
  });

  it("guard: the closest round corner at 1.6 is Plain's", () => {
    expect(matchedRatio()).toBeCloseTo(CORNER_PLAIN, 2);
    expect(matchedRatio(1)).toBeCloseTo(1, 2);
  });

  it("offCurve reads the true curve as 0, outside above it and inside below", () => {
    for (const k of STRENGTHS) for (const t of [0.2, 0.7, 1.1]) expect(Math.abs(offCurve(curvePoint(t, k), k))).toBeLessThan(1e-9);
    expect(offCurve([0.01, 0.01])).toBeGreaterThan(0);
    expect(offCurve([0.5, 0.5])).toBeLessThan(0);
  });
});

describe("curveShape", () => {
  it("body and rim follow the true superellipse within 0.02px at r 15, 20 and 24, at every strength", () => {
    for (const k of STRENGTHS) {
      for (const [W, H, r] of SIZES) {
        const [body] = outlines(curveShape({ radius: "var(--r)", layer: { kind: "body" }, strength: k }), W, H, r);
        expect(error(body, W, H, r, 0, k), `k ${k} r ${r}`).toBeLessThan(k === SUPERELLIPSE_K ? 0.005 : 0.02);
        const rim = outlines(curveShape({ radius: "var(--r)", layer: { kind: "rim", width: 1 }, strength: k }), W, H, r);
        expect(rim).toHaveLength(2);
        expect(error(rim[0], W, H, r, 0, k)).toBeLessThan(0.02);
        expect(error(rim[1], W, H, r, 1, k)).toBeLessThan(0.02);
      }
    }
  });

  it("a px radius and a custom property draw the same", () => {
    const layers: Layer[] = [{ kind: "body" }, { kind: "rim", width: 1 }, { kind: "highlight", inset: 1, offset: 1 }];
    for (const layer of layers) {
      const a = outlines(curveShape({ radius: 20, layer }), 200, 60, 20).flat();
      const b = outlines(curveShape({ radius: "var(--r)", layer }), 200, 60, 20).flat();
      expect(a).toHaveLength(b.length);
      a.forEach((p, i) => p.forEach((v, j) => expect(v).toBeCloseTo(b[i][j], 2)));
    }
  });

  it("a ring outside the box: `grow` is how far the element reaches past it", () => {
    const [outer, inner] = outlines(curveShape({ radius: "var(--r)", layer: { kind: "rim", width: 2, inset: -2 }, grow: 2 }), 104, 44, 20);
    // In the element's own box: 100×40 at (2, 2), and the ring's outside at 0.
    expect(error(outer, 104, 44, 22, 0, 1.6)).toBeLessThan(0.005);
    expect(error(inner.map(([x, y]) => [x - 2, y - 2]), 100, 40, 20, 0, 1.6)).toBeLessThan(0.005);
  });

  it("the highlight is one closed crescent along the top, as deep as its offset", () => {
    const all = outlines(curveShape({ radius: 20, layer: { kind: "highlight", inset: 1, offset: 1 } }), 200, 60, 20);
    expect(all).toHaveLength(1);
    const ys = all[0].filter(([x]) => x > 90 && x < 110).map(([, y]) => y);
    for (const y of ys) expect([1, 2]).toContain(y);
    expect(Math.max(...all[0].map(([, y]) => y))).toBe(21);
    // The tuck lifts only its upper edge.
    const tucked = outlines(curveShape({ radius: 20, layer: { kind: "highlight", inset: 1, offset: 1, tuck: 0.5 } }), 200, 60, 20)[0];
    expect(Math.min(...tucked.map(([, y]) => y))).toBe(0.5);
    expect(Math.max(...tucked.map(([, y]) => y))).toBe(21);
  });

  it("each corner can have its own radius; 0 is square (a sheet's bottom)", () => {
    const [line] = outlines(curveShape({ radius: [20, 20, 0, 0], layer: { kind: "body" } }), 100, 80, 20);
    expect(line).toContainEqual([100, 80]);
    expect(line).toContainEqual([0, 80]);
    expect(line).not.toContainEqual([0, 0]);
  });

  it("the round corner behind the layers stays inside the curve, and under a 1px rim, up to r 24", () => {
    for (const k of STRENGTHS) {
      for (const r of [10, 15, 20, 24]) {
        const R = underlayRatio(k) * r;
        for (let i = 1; i < 200; i++) {
          const t = (i / 200) * (Math.PI / 2);
          // The fill starts half a px in.
          const x = Math.max(R * (1 - Math.cos(t)), 0.5);
          const y = Math.max(R * (1 - Math.sin(t)), 0.5);
          expect(offCurve([x / r, y / r], k) * r, `k ${k} r ${r} outside`).toBeLessThan(0.001);
          expect(offCurve([(x - 1) / (r - 1), (y - 1) / (r - 1)], k) * (r - 1), `k ${k} r ${r} gap`).toBeGreaterThan(0);
        }
      }
    }
  });
});
