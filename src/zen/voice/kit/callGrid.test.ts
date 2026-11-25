import { describe, expect, it } from "vitest";
import { callGrid, isWide } from "./callGrid";

const shape = (count: number, wide: boolean, share = false) => {
  const g = callGrid(count, wide, share);
  return [g.cols, g.rows, g.scroll];
};

describe("the call screen's grid: tiles fill the area by how many are in the call", () => {
  it("alone: one tile, the whole area, either way up", () => {
    expect(shape(1, false)).toEqual([1, 1, false]);
    expect(shape(1, true)).toEqual([1, 1, false]);
    expect(callGrid(1, false).layout).toBe("grid");
  });

  it("two (a 1:1 call too): stacked when tall, side by side when wide", () => {
    expect(shape(2, false)).toEqual([1, 2, false]);
    expect(shape(2, true)).toEqual([2, 1, false]);
  });

  it("three and four: 2 × 2", () => {
    for (const n of [3, 4]) {
      expect(shape(n, false)).toEqual([2, 2, false]);
      expect(shape(n, true)).toEqual([2, 2, false]);
    }
  });

  it("five and six: 2 × 3 when tall, 3 × 2 when wide", () => {
    for (const n of [5, 6]) {
      expect(shape(n, false)).toEqual([2, 3, false]);
      expect(shape(n, true)).toEqual([3, 2, false]);
    }
  });

  it("seven to nine: 3 × 3", () => {
    for (const n of [7, 8, 9]) {
      expect(shape(n, false)).toEqual([3, 3, false]);
      expect(shape(n, true)).toEqual([3, 3, false]);
    }
  });

  it("more than nine: 3 columns (tall) or 4 (wide), as many rows as it takes, and the area scrolls", () => {
    expect(shape(10, false)).toEqual([3, 4, true]);
    expect(shape(10, true)).toEqual([4, 3, true]);
    expect(shape(13, false)).toEqual([3, 5, true]);
    expect(shape(16, true)).toEqual([4, 4, true]);
    expect(shape(17, true)).toEqual([4, 5, true]);
  });

  it("every tile has a cell: the cells cover the count, and never a whole empty row", () => {
    for (const wide of [false, true])
      for (let n = 1; n <= 30; n++) {
        const g = callGrid(n, wide);
        expect(g.cols * g.rows).toBeGreaterThanOrEqual(n);
        expect(g.cols * (g.rows - 1)).toBeLessThan(n);
      }
  });

  it("an empty or odd count is one tile (the call screen before the roster)", () => {
    expect(shape(0, false)).toEqual([1, 1, false]);
    expect(shape(-3, true)).toEqual([1, 1, false]);
    expect(shape(Number.NaN, false)).toEqual([1, 1, false]);
  });

  it("the avatar and name grow with the tile, with a ceiling for one alone", () => {
    const sizes = [1, 2, 4, 9, 12].map((n) => callGrid(n, false).avatar);
    expect(sizes).toEqual([...sizes].sort((a, b) => b - a));
    expect(callGrid(1, false).avatar).toBeLessThanOrEqual(96);
    expect(callGrid(12, false).avatar).toBe(46);
    expect(callGrid(1, false).name).toBeGreaterThan(callGrid(9, false).name);
  });
});

describe("someone else's screen share", () => {
  it("their tile across the top, two rows tall, the others in a row under it", () => {
    const g = callGrid(2, false, true);
    expect(g.layout).toBe("share");
    expect([g.cols, g.rows, g.scroll]).toEqual([1, 3, false]);
    expect(shape(4, false, true)).toEqual([3, 3, false]);
    expect(shape(5, true, true)).toEqual([4, 3, false]);
  });

  it("two rows of others when tall, one when wide; more than that scrolls", () => {
    expect(shape(7, false, true)).toEqual([3, 4, false]);
    expect(shape(8, false, true)).toEqual([3, 5, true]);
    expect(shape(6, true, true)).toEqual([4, 4, true]);
  });

  it("nobody else to show it to: the plain grid", () => {
    expect(callGrid(1, false, true).layout).toBe("grid");
    expect(shape(1, false, true)).toEqual([1, 1, false]);
  });
});

describe("which way up the area is", () => {
  it("wide only when measured and wider than tall", () => {
    expect(isWide(800, 300)).toBe(true);
    expect(isWide(390, 600)).toBe(false);
    expect(isWide(400, 400)).toBe(false);
    expect(isWide(0, 0)).toBe(false);
    expect(isWide(500, 0)).toBe(false);
  });
});
