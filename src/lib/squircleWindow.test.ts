import { describe, expect, it } from "vitest";
import { offCurve } from "./squircleShape";
import { OPEN_RATIO, windowPatch, windowShape } from "./squircleWindow";

describe("the window: an element's own corner, cut to the curve", () => {
  it("guard: the element's corner is outside the curve everywhere, by less than 2% of the radius", () => {
    for (let i = 1; i < 400; i++) {
      const t = (i / 400) * (Math.PI / 2);
      const off = offCurve([OPEN_RATIO * (1 - Math.cos(t)), OPEN_RATIO * (1 - Math.sin(t))]);
      expect(off).toBeGreaterThan(-0.0005);
      expect(off).toBeLessThan(0.02);
    }
  });

  it("stays open around the element, then a round hole, then the curve in it", () => {
    const s = windowShape("var(--r)");
    expect(s).toMatch(/^shape\(evenodd from -140px -140px, line to calc\(100% \+ 140px\) -140px,/);
    expect(s.match(/move to /g)).toHaveLength(2);
    expect(s.match(/arc to /g)).toHaveLength(4);
    expect(s.match(/curve to /g)).toHaveLength(8);
    expect(s.match(/close/g)).toHaveLength(3);
  });

  it("a square corner is a point in every outline", () => {
    const s = windowShape(["var(--r)", "var(--r)", 0, 0]);
    expect(s.match(/arc to /g)).toHaveLength(2);
    expect(s).toContain("line to 100% calc(100% - 0px)");
    const p = windowPatch(["var(--r)", "var(--r)", 0, 0], 1);
    expect(p.match(/arc to /g)).toHaveLength(2);
    expect(p).toContain("calc(var(--r) - 1px)");
    // A length in brackets alone is not valid CSS, and the patch would cover the box.
    expect(p).not.toMatch(/(?<!calc|max)\((?!evenodd)var/);
  });
});
