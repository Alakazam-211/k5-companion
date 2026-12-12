// The squircle's maths is one file, shared with the desktop app word for
// word: src/shared/shape-calc.mjs. These guards keep it that way. How to take
// a new version: docs/radius-tokens.md.

import { describe, expect, it } from "vitest";
import * as shared from "../shared/shape-calc.mjs";
import * as shape from "../lib/squircleShape";
import { CUBIC_A, SUPERELLIPSE_K, unitCorner } from "../lib/squircleSvg";
import { CORNER_FIT_SHEET } from "./cornerFit";
import { CORNER_K, CORNER_PLAIN, HOLD_APPLE_NATIVE } from "./corners";
import { CURVE_SHEETS } from "./curveSheet";

const BUNDLE = ["shape-calc.d.mts", "shape-calc.golden.json", "shape-calc.mjs", "shape-calc.test.ts"];

describe("the shared shape calculator", () => {
  it("guard: the four files are the ones that were handed over, byte for byte", async () => {
    // @ts-expect-error Node fs: vitest runtime, not in app tsconfig libs
    const { readFileSync } = await import("fs");
    // @ts-expect-error Node crypto: vitest runtime, not in app tsconfig libs
    const { createHash } = await import("crypto");
    const recorded = (readFileSync("src/shared/shape-calc.sums", "utf8") as string).trim().split("\n").map((l) => l.trim().split(/\s+/));
    expect(recorded.map(([, file]) => file).sort()).toEqual(BUNDLE);
    for (const [sum, file] of recorded) {
      expect(createHash("sha256").update(readFileSync(`src/shared/${file}`)).digest("hex"), `${file} was edited: take the whole bundle again`).toBe(sum);
    }
  });

  it("guard: the app's names are the shared file's own", () => {
    for (const name of ["corner", "cubicPoint", "curveShape", "DEFAULT_STRENGTH", "diagonal", "matchedRatio", "offCurve", "underlayRatio", "worstError"] as const) {
      expect(shape[name], name).toBe(shared[name]);
    }
    expect([CORNER_K, SUPERELLIPSE_K, CUBIC_A, CORNER_PLAIN, HOLD_APPLE_NATIVE]).toEqual([shared.K, shared.K, shared.A, shared.MATCH, shared.HOLD_APPLE_NATIVE]);
    expect(unitCorner()).toEqual(shared.corner());
  });

  it("guard: the curve's numbers are typed nowhere else in src, generated CSS aside", async () => {
    // @ts-expect-error Node fs: vitest runtime, not in app tsconfig libs
    const { readFileSync, readdirSync } = await import("fs");
    const generated = new Set([...Object.keys(CURVE_SHEETS), ...Object.keys(CORNER_FIT_SHEET)]);
    const bundle = new Set(BUNDLE.map((f) => `src/shared/${f}`));
    // The handle and the matched corner as they are; the 45 degree point from
    // its first four decimals on.
    const decimals = (v: number, n?: number) => String(v).slice(2, n && n + 2);
    const typed = new RegExp(`(?<![\\d.])0?\\.(?:${decimals(shared.A)}0*(?!\\d)|${decimals(shared.MATCH)}0*(?!\\d)|${decimals(shared.M, 4)})`);
    for (const v of [shared.A, shared.MATCH, shared.M]) expect(`x * ${v};`).toMatch(typed);
    const files = (readdirSync("src", { recursive: true }) as string[]).map((f) => `src/${f}`).filter((f) => /\.(?:[cm]?[jt]sx?|css|json|html)$/.test(f));
    expect(files.length).toBeGreaterThan(500);
    const bad: string[] = [];
    for (const f of files) {
      if (generated.has(f) || bundle.has(f)) continue;
      (readFileSync(f, "utf8") as string).split("\n").forEach((line, i) => {
        if (typed.test(line)) bad.push(`${f}:${i + 1}`);
      });
    }
    expect(bad, "import it from src/shared/shape-calc.mjs").toEqual([]);
  });
});
