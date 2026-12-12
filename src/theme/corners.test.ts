// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyCorners,
  CORNER_COMP_SQUIRCLE,
  CORNER_ENGINE_ATTR,
  CORNER_K,
  CORNER_SHAPE_KEY,
  CORNERS_ATTR,
  maskVars,
  parseCornerShape,
  RADIUS_BASE_PX,
  RADIUS_ROLES,
  readCornerShape,
  roleByName,
  rolePx,
  squircleEngine,
  writeCornerShape,
} from "./corners";

// The style sheet as text (vitest drops CSS imports, so read the file).
let css = "";
beforeAll(async () => {
  // @ts-expect-error Node fs — vitest runtime, not in app tsconfig libs
  const { readFileSync } = await import("fs");
  css = readFileSync("src/styles/corners.css", "utf8") as string;
});
const html = () => document.documentElement;

/** A role's declaration in corners.css's :root block. */
function decl(name: string): string | undefined {
  return css.match(new RegExp(`^\\s*--radius-${name}:\\s*([^;]+);`, "m"))?.[1];
}

beforeEach(() => {
  localStorage.clear();
  html().removeAttribute(CORNERS_ATTR);
  html().removeAttribute(CORNER_ENGINE_ATTR);
  html().removeAttribute("style");
});
afterEach(() => vi.unstubAllGlobals());

describe("radius roles", () => {
  it("guard: Round is today, every role at the default base is the px it replaced", () => {
    for (const role of RADIUS_ROLES) {
      if (role.factor === null) continue;
      expect(rolePx(role, "round"), role.name).toBe(role.px);
    }
    expect(RADIUS_BASE_PX).toBe(16);
    expect(css).toMatch(/--radius-base: 16px;/);
  });

  it("guard: corners.css declares every role as the table says", () => {
    for (const role of RADIUS_ROLES) {
      const v = decl(role.name);
      expect(v, role.name).toBeDefined();
      if (role.factor === null) {
        expect(v).toBe(String(role.px));
      } else if (role.name === "field-multiline") {
        expect(v).toBe("calc(var(--radius-base) * var(--corner-multiline-factor))");
        expect(css).toMatch(/--corner-multiline-factor: 0\.75;/);
      } else if (role.kind === "container") {
        expect(v).toBe(`calc(var(--radius-base) * ${role.factor} * var(--corner-comp))`);
      } else {
        expect(v).toBe(`calc(var(--radius-base) * ${role.factor})`);
      }
    }
    expect(css).toMatch(new RegExp(`--corner-k: ${CORNER_K};`));
    expect(css).toMatch(new RegExp(`--corner-comp-squircle: ${CORNER_COMP_SQUIRCLE};`));
    expect(css).toMatch(/--corner-comp: 1;/);
  });

  it("guard: every role has a Tailwind class, and every squircled role a hook", () => {
    for (const role of RADIUS_ROLES) {
      expect(css, role.name).toContain(`@utility rounded-${role.name} {\n  border-radius: var(--radius-${role.name});`);
      const hook = css.includes(`[style*="var(--radius-${role.name})"],\n.rounded-${role.name} {`);
      expect(hook, role.name).toBe(!role.staysRound);
    }
  });

  it("Squircle: containers grow by the comp, text boxes to 16, controls and menus keep their size", () => {
    expect(rolePx(roleByName("box")!, "squircle")).toBe(24);
    expect(rolePx(roleByName("card")!, "squircle")).toBe(18);
    expect(rolePx(roleByName("sheet")!, "squircle")).toBe(21);
    expect(rolePx(roleByName("field-multiline")!, "squircle")).toBe(16);
    expect(rolePx(roleByName("menu")!, "squircle")).toBe(22);
    expect(rolePx(roleByName("button")!, "squircle")).toBe(12);
    expect(rolePx(roleByName("pill")!, "squircle")).toBeNull();
  });

  it("guard: the Squircle radii are switched by the root attribute only", () => {
    expect(css).toMatch(/html\[data-corners="squircle"\] \{\n {2}--corner-comp: var\(--corner-comp-squircle\);\n {2}--corner-multiline-factor: 1;\n\}/);
    // Every squircle drawing rule is gated by the engine attribute.
    const ungated = css
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .split("}")
      .filter((block: string) => /-webkit-mask-box-image|corner-shape:/.test(block))
      .filter((block: string) => !/data-corner-engine="(?:mask|native)"/.test(block));
    expect(ungated).toEqual([]);
  });
});

describe("Corner shape (per device)", () => {
  it("defaults to Round; junk reads as Round", () => {
    expect(readCornerShape()).toBe("round");
    expect(parseCornerShape("oval")).toBe("round");
    expect(parseCornerShape("squircle")).toBe("squircle");
  });

  it("saves under desktop's key; the default saves nothing", () => {
    expect(writeCornerShape("squircle")).toBe(true);
    expect(localStorage.getItem(CORNER_SHAPE_KEY)).toBe("squircle");
    expect(readCornerShape()).toBe("squircle");
    expect(writeCornerShape("round")).toBe(true);
    expect(localStorage.getItem(CORNER_SHAPE_KEY)).toBeNull();
  });

  it("a storage failure says so and reads as Round", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });
    expect(writeCornerShape("squircle")).toBe(false);
    expect(readCornerShape()).toBe("round");
    vi.restoreAllMocks();
  });
});

describe("the root attribute", () => {
  it("Round: data-corners=round, no engine, nothing stamped", () => {
    expect(applyCorners("round", undefined, "mask")).toBe("round");
    expect(html().getAttribute(CORNERS_ATTR)).toBe("round");
    expect(html().hasAttribute(CORNER_ENGINE_ATTR)).toBe(false);
    expect(html().style.getPropertyValue("--k2-sq-mask")).toBe("");
  });

  it("Squircle on the mask path: the engine and the mask and rings on <html>", () => {
    expect(applyCorners("squircle", undefined, "mask")).toBe("squircle");
    expect(html().getAttribute(CORNERS_ATTR)).toBe("squircle");
    expect(html().getAttribute(CORNER_ENGINE_ATTR)).toBe("mask");
    expect(html().style.getPropertyValue("--k2-sq-mask")).toMatch(/^url\("data:image\/svg\+xml,/);
    expect(html().style.getPropertyValue("--k2-sq-ring-box")).toMatch(/^url\(/);
    expect(html().style.getPropertyValue("--k2-sq-ring-box-s")).toBe("24");
    expect(html().style.getPropertyValue("--k2-sq-ring-circle")).toBe("");
  });

  it("Squircle with native corner-shape stamps no mask; back to Round clears it all", () => {
    applyCorners("squircle", undefined, "mask");
    applyCorners("squircle", undefined, "native");
    expect(html().getAttribute(CORNER_ENGINE_ATTR)).toBe("native");
    expect(html().style.getPropertyValue("--k2-sq-mask")).toBe("");
    applyCorners("squircle", undefined, "mask");
    applyCorners("round", undefined, "mask");
    for (const name of Object.keys(maskVars())) expect(html().style.getPropertyValue(name)).toBe("");
    expect(html().hasAttribute(CORNER_ENGINE_ATTR)).toBe(false);
  });

  it("Squircle where neither path works shows Round", () => {
    expect(applyCorners("squircle", undefined, null)).toBe("round");
    expect(html().getAttribute(CORNERS_ATTR)).toBe("round");
  });

  it("never throws, even when stamping fails", () => {
    const el = { style: { removeProperty: () => {}, setProperty: () => {} }, setAttribute: () => { throw new Error("x"); }, removeAttribute: () => {} } as unknown as HTMLElement;
    expect(() => applyCorners("squircle", el, "mask")).not.toThrow();
  });

  it("squircleEngine: native corner-shape first, then the mask, else none", () => {
    vi.stubGlobal("CSS", { supports: (p: string) => p === "corner-shape" || p === "-webkit-mask-box-image" });
    expect(squircleEngine()).toBe("native");
    vi.stubGlobal("CSS", { supports: (p: string) => p === "-webkit-mask-box-image" });
    expect(squircleEngine()).toBe("mask");
    vi.stubGlobal("CSS", { supports: () => false });
    expect(squircleEngine()).toBeNull();
    vi.stubGlobal("CSS", { supports: () => { throw new Error("old engine"); } });
    expect(squircleEngine()).toBeNull();
  });
});
