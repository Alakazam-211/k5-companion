import { afterEach, describe, expect, it, vi } from "vitest";
import { trueDistance, MERGE_K, mergedDistance, renderGlassMasks, sdBox, sdShape, sdSquircle, shapeFromRect, smin, type GlassShape } from "./glassMerge";
import { cubicPoint, corner, offCurve } from "../lib/squircleShape";

const circle = (cx: number, cy: number, r: number): GlassShape => ({ cx, cy, hx: r, hy: r, r });

describe("merged header glass (SDF)", () => {
  it("rounded box: negative inside, zero on the edge, distance outside", () => {
    const s = circle(0, 0, 18);
    expect(sdBox(0, 0, s)).toBeCloseTo(-18);
    expect(sdBox(18, 0, s)).toBeCloseTo(0);
    expect(sdBox(30, 0, s)).toBeCloseTo(12);
    const pill: GlassShape = { cx: 0, cy: 0, hx: 100, hy: 25, r: 25 };
    expect(sdBox(0, 25, pill)).toBeCloseTo(0);
    expect(sdBox(110, 0, pill)).toBeCloseTo(10);
  });

  it("smin: a plain min when far apart, a deeper join within k", () => {
    expect(smin(5, 40, MERGE_K)).toBe(5);
    expect(smin(5, 5, MERGE_K)).toBeLessThan(5);
    expect(smin(3, 7, 0)).toBe(3);
  });

  it("the pill grows a neck into a button it nears; buttons never merge with each other", () => {
    const a = circle(0, 0, 18);
    const b = circle(44, 0, 18); // 8px apart, as the header's right buttons
    // Midway between two buttons: outside (no button-to-button merge).
    expect(mergedDistance(22, 0, [a, b], null)).toBeCloseTo(4);
    // A pill 6px below button a: the gap is bridged (inside the union).
    const near: GlassShape = { cx: 0, cy: 18 + 6 + 25, hx: 120, hy: 25, r: 25 };
    expect(mergedDistance(0, 21, [a], near)).toBeLessThan(0);
    // 30px below: no bridge, the gap stays outside.
    const far: GlassShape = { cx: 0, cy: 18 + 30 + 25, hx: 120, hy: 25, r: 25 };
    expect(mergedDistance(0, 33, [a], far)).toBeGreaterThan(0);
    // Far from both: plain distance.
    expect(mergedDistance(0, -100, [a], near)).toBeCloseTo(82);
  });

  it("shapes come from element boxes relative to the layer", () => {
    const base = { left: 10, top: 20 } as DOMRect;
    const r = { left: 20, top: 30, width: 36, height: 36 } as DOMRect;
    expect(shapeFromRect(r, base)).toEqual({ cx: 28, cy: 28, hx: 18, hy: 18, r: 18 });
  });

  it("a shape takes a squircle's strength only when it's given one", () => {
    const r = { left: 0, top: 0, width: 36, height: 36 } as DOMRect;
    expect(shapeFromRect(r, r)).not.toHaveProperty("strength");
    expect(shapeFromRect(r, r, 1.6)).toEqual({ cx: 18, cy: 18, hx: 18, hy: 18, r: 18, strength: 1.6 });
  });
});

describe("squircle pieces", () => {
  const K = 1.6;
  const n = 2 ** K;
  const button: GlassShape = { cx: 0, cy: 0, hx: 18, hy: 18, r: 18, strength: K };
  const pill: GlassShape = { cx: 0, cy: 0, hx: 80, hy: 25, r: 25, strength: K };
  /** Points on the true curve, in the bottom right corner of `s`. */
  const onCurve = (s: GlassShape, steps: number) =>
    Array.from({ length: steps + 1 }, (_, i) => {
      const t = (i / steps) * (Math.PI / 2);
      const f = (Math.cos(t) ** n + Math.sin(t) ** n) ** (1 / n);
      return [s.cx + s.hx - s.r + (s.r * Math.cos(t)) / f, s.cy + s.hy - s.r + (s.r * Math.sin(t)) / f] as const;
    });

  it("is zero exactly on the curve, in all four corners", () => {
    for (const s of [button, pill]) {
      for (const [x, y] of onCurve(s, 60)) {
        for (const [sx, sy] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) expect(sdSquircle(x * sx, y * sy, s, K)).toBeCloseTo(0, 9);
      }
    }
  });

  it("is the curve the message box and Send are cut to, within their own fit", () => {
    const c = corner(K);
    for (let i = 0; i <= 20; i++) {
      const [x, y] = cubicPoint(c, i / 20);
      const d = sdSquircle(-18 + x * 18, -18 + y * 18, button, K);
      expect(d).toBeCloseTo(offCurve([x, y], K) * 18, 6);
      expect(Math.abs(d)).toBeLessThan(0.1);
    }
  });

  it("stays close to the true distance: exact enough for the edge, and for the merge", () => {
    for (const s of [{ ...button, hx: 16, hy: 16, r: 16 }, button, pill]) {
      const curve = onCurve(s, 2000);
      const x0 = s.hx - s.r;
      for (let x = x0 + 0.5; x < s.hx + 16; x += 1.5) {
        for (let y = s.hy - s.r + 0.5; y < s.hy + 16; y += 1.5) {
          const d = sdSquircle(x, y, s, K);
          const near = Math.min(...curve.map(([px, py]) => Math.hypot(px - x, py - y)));
          if (near <= 2) expect(Math.abs(Math.abs(d) - near)).toBeLessThan(0.01);
          else if (d > 0 && near <= MERGE_K) expect(Math.abs(d - near)).toBeLessThan(0.22);
          else if (d < 0) expect(d).toBeLessThan(-1.9);
        }
      }
    }
  });

  it("has straight sides like the round piece's, and a fuller corner", () => {
    expect(sdSquircle(0, 25, pill, K)).toBeCloseTo(0);
    expect(sdSquircle(90, 0, pill, K)).toBeCloseTo(10);
    // Where the round corner crosses 45°, the squircle is still inside.
    const at = 18 * Math.SQRT1_2;
    expect(sdBox(at, at, button)).toBeCloseTo(0);
    expect(sdSquircle(at, at, button, K)).toBeLessThan(-2);
    // superellipse(1) is the circle's arc.
    expect(sdSquircle(14, 9, button, 1)).toBeCloseTo(sdBox(14, 9, button), 9);
  });

  it("still merges: a neck into a button it nears, none between buttons, and a smooth one", () => {
    const b = { ...button, cx: 44 };
    expect(mergedDistance(22, 0, [button, b], null)).toBeCloseTo(4);
    const near = { ...pill, hx: 120, cy: 18 + 6 + 25 };
    expect(mergedDistance(0, 21, [button], near)).toBeLessThan(0);
    const far = { ...pill, hx: 120, cy: 18 + 30 + 25 };
    expect(mergedDistance(0, 33, [button], far)).toBeGreaterThan(0);
    // Across the neck the distance has no step or kink: its slope never
    // jumps by more than a little between neighbouring samples.
    let last = NaN;
    for (let x = 10; x < 40; x += 0.05) {
      const slope = (mergedDistance(x + 0.05, 21, [button], near) - mergedDistance(x, 21, [button], near)) / 0.05;
      if (!Number.isNaN(last)) expect(Math.abs(slope - last)).toBeLessThan(0.03);
      last = slope;
    }
  });
});

describe("the masks", () => {
  afterEach(() => vi.unstubAllGlobals());
  type Pixels = Uint8ClampedArray;
  /** A canvas whose data URL is its pixels' hash (the alpha channel). */
  function fakeCanvas() {
    vi.stubGlobal("document", {
      createElement: () => {
        let data: Pixels = new Uint8ClampedArray(0);
        return {
          getContext: () => ({
            createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
            putImageData: (i: { data: Pixels }) => (data = i.data),
          }),
          toDataURL: () => {
            let h = 0x811c9dc5;
            for (let i = 3; i < data.length; i += 4) h = Math.imul(h ^ data[i], 0x01000193);
            return (h >>> 0).toString(16);
          },
        };
      },
    });
  }
  const at = (x: number, y: number, w: number, h: number, strength?: number) =>
    shapeFromRect({ left: x, top: y, width: w, height: h } as DOMRect, { left: 0, top: 0 } as DOMRect, strength);
  const header = (strength?: number, style: "dark" | "light" = "dark") =>
    renderGlassMasks(306, 109, 2, [at(12, 11, 52, 36, strength), at(104, 11, 62, 32, strength), at(258, 11, 36, 36, strength)], at(90, 47, 150, 50, strength), undefined, style);

  it("guard: Round draws the pixels it drew before there were squircles", () => {
    fakeCanvas();
    // Hashes from the module as it was before sdSquircle.
    expect(header()).toEqual({ fill: "ddb4f67a", rim: "3952a154" });
    expect(header(undefined, "light")).toEqual({ fill: "ddb4f67a", rim: "9ed2d35c" });
    expect(sdShape(14, 9, at(0, 0, 36, 36))).toBe(sdBox(14, 9, at(0, 0, 36, 36)));
  });

  it("hands the canvases' memory back once the masks are made", () => {
    fakeCanvas();
    const made: Array<{ width: number; height: number }> = [];
    const create = document.createElement;
    vi.stubGlobal("document", {
      createElement: (tag: string) => {
        const c = (create as (t: string) => { width: number; height: number })(tag);
        made.push(c);
        return c;
      },
    });
    expect(header()).toEqual({ fill: "ddb4f67a", rim: "3952a154" });
    expect(made).toHaveLength(2);
    for (const c of made) expect([c.width, c.height]).toEqual([0, 0]);
  });

  it("squircle pieces draw another outline; superellipse(1) draws the round one", () => {
    fakeCanvas();
    expect(header(1.6)!.fill).not.toBe("ddb4f67a");
    expect(header(1.6)!.rim).not.toBe("3952a154");
    expect(header(1)).toEqual({ fill: "ddb4f67a", rim: "3952a154" });
  });
});

describe("trueDistance: an edge line of one width", () => {
  const K = 1.6;
  const base = { left: 0, top: 0, width: 393, height: 88 } as DOMRect;
  const at = (left: number, top: number, width: number, height: number) =>
    shapeFromRect({ left, top, width, height } as DOMRect, base, K);
  const button = at(257.5, 8, 36, 36);
  // A name close to the button, nearly touching it, and just joined to it.
  const names = [117, 121, 128].map((w) => at(196.5 - w / 2, 39, w, 41));

  /** How wide the edge line (0.5 deep) is, straight across it, where the
   *  outline is met going from (x, y) along (ux, uy). */
  function lineWidth(dist: typeof trueDistance, name: ReturnType<typeof at>, x: number, y: number, ux: number, uy: number): number {
    const d = (px: number, py: number) => dist(px, py, [button], name);
    let t = 0;
    while (t < 30 && d(x + ux * t, y + uy * t) < 0) t += 0.005;
    const ex = x + ux * t;
    const ey = y + uy * t;
    const gx = d(ex + 0.1, ey) - d(ex - 0.1, ey);
    const gy = d(ex, ey + 0.1) - d(ex, ey - 0.1);
    const g = Math.hypot(gx, gy);
    let w = 0;
    while (w < 5 && d(ex - (gx / g) * w, ey - (gy / g) * w) > -0.5) w += 0.005;
    return w;
  }

  it("guard: the corners that face each other have the line the others have, where they used to be thicker", () => {
    const d = Math.SQRT1_2;
    const far = lineWidth(trueDistance, names[0], 275.5, 26, d, -d);
    expect(far).toBeCloseTo(0.5, 1);
    // Close: the button's corner, then the name's.
    expect(lineWidth(trueDistance, names[0], 275.5, 26, -d, d) - far).toBeLessThan(0.08);
    expect(lineWidth(trueDistance, names[0], 235, 60, d, -d) - far).toBeLessThan(0.08);
    expect(lineWidth(mergedDistance, names[0], 275.5, 26, -d, d) - far).toBeGreaterThan(0.3);
    // Nearly touching: three times as thick before.
    expect(lineWidth(trueDistance, names[1], 275.5, 26, -d, d) - far).toBeLessThan(0.2);
    expect(lineWidth(mergedDistance, names[1], 275.5, 26, -d, d)).toBeGreaterThan(3 * far);
  });

  it("the outline stays where it was, and nothing changes out of reach", () => {
    for (const name of names)
      for (let x = 180; x < 300; x += 1.7)
        for (let y = 2; y < 86; y += 1.3) {
          const a = mergedDistance(x, y, [button], name);
          const b = trueDistance(x, y, [button], name);
          expect(Math.sign(a)).toBe(Math.sign(b));
          expect(Math.abs(b)).toBeGreaterThanOrEqual(Math.abs(a) - 1e-9);
        }
    const far = at(60, 39, 78, 41);
    for (let x = 250; x < 300; x += 1.1) expect(trueDistance(x, 20, [button], far)).toBe(mergedDistance(x, 20, [button], far));
  });
});
