import { describe, expect, it } from "vitest";
import { pictureCurve, squirclePicture } from "./squirclePicture";
import { squirclePathD } from "./squircleSvg";

const GLASS = { rim: "var(--rim)", highlight: "rgba(255, 255, 255, 0.22)" };

/** Every number in a path, so two spellings compare. */
const nums = (d: string) => Array.from(d.matchAll(/-?[\d.]+/g), (m) => Number(m[0]));

describe("squirclePicture (shared drawing)", () => {
  it("guard: S(h) is the shared squircle inset by h, its radius less h", () => {
    for (const [size, h] of [
      [74, 0],
      [74, 1],
      [50, 0],
    ]) {
      // squirclePathD also writes the zero-length straight runs: drop them.
      const shared = nums(squirclePathD(size, size, size / 2 - h, h).replace(/L [\d.]+ [\d.]+ /g, ""));
      const own = nums(pictureCurve(size, h));
      expect(own.length).toBe(shared.length);
      own.forEach((v, i) => expect(Math.abs(v - shared[i])).toBeLessThan(0.001));
    }
    expect(nums(pictureCurve(74, 1, 1))[1] - nums(pictureCurve(74, 1))[1]).toBeCloseTo(1, 6);
  });

  it("back to front: colour, photo, highlight, rim", () => {
    const svg = squirclePicture({ id: "a", size: 74, fill: "#ff9f0a", image: "https://x/p.png?a=1&b=2", ...GLASS })!;
    const at = ["fill:#ff9f0a", "<image", "fill:rgba(255, 255, 255, 0.22)", "fill:var(--rim)"].map((s) => svg.indexOf(s));
    expect(at.every((i) => i > 0)).toBe(true);
    expect([...at].sort((x, y) => x - y)).toEqual(at);
    expect(svg).toContain('clip-path="url(#a-o)"');
    expect(svg).toContain('preserveAspectRatio="xMidYMid slice"');
    expect(svg).toContain("p.png?a=1&amp;b=2");
    // The highlight runs a hair under the rim: from S(0.9), not S(1).
    expect(svg).toContain(`<clipPath id="a-i"><path d="${pictureCurve(74, 0.9)}"/>`);
  });

  it("no photo, no glass: only the colour", () => {
    const svg = squirclePicture({ id: "a", size: 50, fill: "red" })!;
    expect(svg).not.toContain("<image");
    expect(svg.match(/<path/g)).toHaveLength(1);
  });

  it("a value that makes no sense draws nothing (the caller has its own fallback)", () => {
    const ok = { id: "a", size: 74, fill: "#fff" };
    for (const bad of [{ size: NaN }, { size: 0 }, { size: Infinity }, { fill: "" }, { fill: 'red"><script>' }, { fill: "red;background:url(x)" }, { id: "a b" }, { id: "" }, { image: "javascript:alert(1)" }, { image: "k2-picture:x" }])
      expect(squirclePicture({ ...ok, ...bad }), JSON.stringify(bad)).toBeNull();
    expect(squirclePicture({ ...ok, image: 'https://x/"><script>' })).not.toContain("<script>");
  });
});
