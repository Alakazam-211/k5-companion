import { beforeAll, describe, expect, it } from "vitest";
import { curveShape, DEFAULT_STRENGTH } from "../lib/squircleShape";
import { SUPERELLIPSE_K } from "../lib/squircleSvg";
import { CURVE_STRENGTH } from "./corners";
import { CURVE_SHEETS, CURVED_TILES, COMPARED_STRENGTHS, curveSheet, VEIL_SHADOW } from "./curveSheet";

const files: Record<string, string> = {};
let index = "";
let composer = "";
beforeAll(async () => {
  // @ts-expect-error Node fs — vitest runtime, not in app tsconfig libs
  const { readFileSync } = await import("fs");
  for (const f of Object.keys(CURVE_SHEETS)) files[f] = readFileSync(f, "utf8") as string;
  index = readFileSync("src/styles/index.css", "utf8") as string;
  composer = readFileSync("src/zen/GlassComposer.tsx", "utf8") as string;
});

/** The sheet's rules as [selector, declarations], at-rules opened up. */
function rules(css: string): [string, string][] {
  return Array.from(css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g), (m) => [m[1].trim(), m[2].trim()]);
}

describe("the generated curve sheets", () => {
  it("guard: the files are what scripts/gen-curve-css.ts writes, and index.css loads them", () => {
    for (const [f, css] of Object.entries(CURVE_SHEETS)) {
      expect(files[f], `${f}: run node --experimental-strip-types scripts/gen-curve-css.ts`).toBe(css);
      expect(index).toContain(`@import "./${f.split("/").pop()}";`);
    }
  });

  it("guard: their strengths are the ones corners.ts stamps, and the shared curve's", () => {
    expect(DEFAULT_STRENGTH).toBe(SUPERELLIPSE_K);
    expect(CURVE_STRENGTH).toEqual({ curve: SUPERELLIPSE_K, between: COMPARED_STRENGTHS[0], stronger: COMPARED_STRENGTHS[1] });
  });

  it("guard: every rule needs Squircle, drawn Plain, with the curve on: never Round, native or the mask", () => {
    for (const k of [DEFAULT_STRENGTH, ...COMPARED_STRENGTHS]) {
      const all = rules(curveSheet(k));
      expect(all.length).toBeGreaterThan(8);
      for (const [selector] of all) {
        for (const one of selector.split(/,(?![^()]*\))/)) expect(one.trim()).toMatch(new RegExp(`^html\\[data-corner-engine="plain"\\]\\[data-corner-curve="${k}"\\]`));
      }
    }
  });

  it("guard: without clip-path: shape() nothing of Plain's changes", () => {
    const css = curveSheet();
    const at = css.indexOf("@supports (clip-path: shape(");
    expect(at).toBeGreaterThan(0);
    // Before it, only the layers' containing block, which draws nothing.
    expect(rules(css.slice(0, at)).map(([, d]) => d)).toEqual(["position: relative;"]);
    // And everything after is inside it.
    let depth = 0;
    const body = css.slice(css.indexOf("{", css.indexOf("px))", at)));
    for (let i = 0; i < body.length; i++) {
      if (body[i] === "{") depth++;
      else if (body[i] === "}" && --depth === 0) return expect(body.slice(i + 1).trim()).toBe("");
    }
    throw new Error("unbalanced");
  });

  it("guard: the element itself is never clipped, masked or filtered; only its two layers are cut, and they take no taps", () => {
    for (const [selector, body] of rules(curveSheet())) {
      expect(body).not.toMatch(/mask|filter/);
      if (body.includes("clip-path")) expect(selector).toMatch(/::(before|after)$/);
    }
    expect(curveSheet()).toMatch(/::after \{\n\s+content: "";[^}]*pointer-events: none;/);
  });

  it("guard: no outline is written by hand: each comes from curveShape", () => {
    const R = "var(--k2-cr)";
    const made = new Set([
      curveShape({ radius: R, layer: { kind: "highlight", inset: 1, offset: 1, tuck: 0.5 } }),
      curveShape({ radius: R, layer: { kind: "rim", width: 1 } }),
      curveShape({ radius: R, layer: { kind: "rim", width: 1, inset: -1 }, grow: 1 }),
      curveShape({ radius: R, layer: { kind: "rim", width: 2, inset: -2 }, grow: 2 }),
    ]);
    const used = Array.from(curveSheet().matchAll(/^\s+clip-path: (shape\([^;]+\));$/gm), (m) => m[1]);
    expect(used.length).toBe(4);
    for (const s of used) expect(made).toContain(s);
  });

  it("guard: a new role needs no new outline: the radius is the role's own (--k2-r), never a number", () => {
    const css = curveSheet();
    expect(css).toContain("--k2-cr: calc(var(--k2-r) / var(--corner-fit));");
    for (const d of css.matchAll(/(?:border-radius|--k2-cr): ([^;]+);/g)) expect(d[1]).toMatch(/var\(--k2-(?:r|cr)\)|^0$/);
    for (const k of COMPARED_STRENGTHS) expect(css).not.toContain(`"${k}"`);
  });

  it("guard: Veil's shadow is the tile's own, with 1px of spread for its box 1px in", () => {
    const own = index.match(/:root\[data-scheme="light"\] \.k2-tile \{[^}]*box-shadow: ([^;]+);/)?.[1] ?? "";
    expect(own).toMatch(/px/);
    expect(VEIL_SHADOW.replace(/(\d+px \d+px) 1px rgba/g, "$1 rgba")).toBe(own);
  });

  it("guard: the message box and Send are what it draws, by their markup", () => {
    expect(CURVED_TILES).toEqual(["[data-composer-field]", '[data-composer-field] > [type="submit"]']);
    expect(curveSheet()).toContain('.k2-tile:where([data-composer-field], [data-composer-field] > [type="submit"])');
    expect(composer).toContain('data-composer-field=""');
    expect(composer).toContain('type="submit"');
  });
});
