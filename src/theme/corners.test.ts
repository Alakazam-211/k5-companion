// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CORNER_FIT_SHEET } from "./cornerFit";
import {
  applyCorners,
  CORNER_COMP_SQUIRCLE,
  CORNER_CURVE_ATTR,
  CORNER_CURVE_KEY,
  CORNER_ENGINE_ATTR,
  CORNER_K,
  CORNER_MASK_KEY,
  CORNER_PLAIN,
  CORNER_SHAPE_KEY,
  CORNERS_ATTR,
  HOLD_APPLE_NATIVE,
  APPLE_NATIVE_KEY,
  appleNativeAvailable,
  writeAppleNativeOn,
  maskVars,
  parseCornerShape,
  RADIUS_BASE_PX,
  RADIUS_ROLES,
  readCornerShape,
  readCurveChoice,
  roleByName,
  rolePx,
  squircleEngine,
  writeCornerShape,
  writeCurveChoice,
  writeMaskOn,
} from "./corners";
import { cssEngine } from "../test/cssEngine";

// The style sheet as text (vitest drops CSS imports, so read the file).
const tsx = import.meta.glob("/src/**/*.tsx", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
let css = "";
let fit = "";
const sheets: Record<string, string> = {};
beforeAll(async () => {
  // @ts-expect-error Node fs — vitest runtime, not in app tsconfig libs
  const { readFileSync, readdirSync } = await import("fs");
  css = readFileSync("src/styles/corners.css", "utf8") as string;
  fit = readFileSync("src/styles/cornerFit.css", "utf8") as string;
  for (const f of readdirSync("src", { recursive: true }) as string[]) if (f.endsWith(".css")) sheets[`src/${f}`] = readFileSync(`src/${f}`, "utf8") as string;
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
      if (role.inner) {
        expect(v).toBe(`calc(var(--radius-${role.inner.of}) - ${role.inner.gap}px)`);
      } else if (role.factor === null) {
        // An avatar is 50% at --corner-fit 1 (Round, native, mask).
        expect(v).toBe(role.name === "avatar" ? "calc(50% * var(--corner-fit))" : String(role.px));
      } else if (role.kind === "container") {
        expect(v).toBe(`calc(var(--radius-base) * ${role.factor} * var(--corner-comp) * var(--corner-fit))`);
      } else {
        expect(v).toBe(`calc(var(--radius-base) * ${role.factor} * var(--corner-fit))`);
      }
    }
    expect(css).toMatch(new RegExp(`--corner-k: ${CORNER_K};`));
    expect(css).toMatch(new RegExp(`--corner-comp-squircle: ${CORNER_COMP_SQUIRCLE};`));
    expect(css).toMatch(/--corner-comp: 1;/);
    expect(css).toMatch(/--corner-fit: 1;/);
    expect(fit).toContain(`--corner-fit-plain: ${CORNER_PLAIN};`);
  });

  it("guard: cornerFit.css is what scripts/gen-curve-css.ts writes, and index.css loads it", () => {
    expect({ "src/styles/cornerFit.css": fit }, "run node --experimental-strip-types scripts/gen-curve-css.ts").toEqual(CORNER_FIT_SHEET);
    expect(sheets["src/styles/index.css"]).toContain('@import "./cornerFit.css";');
  });

  it("guard: every role has a Tailwind class; a hook exists for each way a role is used, and no other", () => {
    const source = Object.entries(tsx)
      .filter(([path]) => !/\.test\.|^\/src\/(preview|test)\//.test(path))
      .map(([, text]) => text)
      .join("\n");
    for (const role of RADIUS_ROLES) {
      expect(css, role.name).toContain(`@utility rounded-${role.name} {\n  border-radius: var(--radius-${role.name});`);
      const inline = source.includes(`var(--radius-${role.name})`) && !role.staysRound;
      const asClass = new RegExp(`(?<![\\w-])rounded-${role.name}(?![\\w-])`).test(source) && !role.staysRound;
      expect(new RegExp(`^\\[style\\*="var\\(--radius-${role.name}\\)"\\](,\\n\\.rounded-${role.name})? \\{`, "m").test(css), `${role.name} inline`).toBe(inline);
      expect(new RegExp(`^\\.rounded-${role.name} \\{`, "m").test(css), `${role.name} class`).toBe(asClass);
    }
  });

  it("Squircle: containers (text boxes too) grow by the comp, controls and menus keep their size", () => {
    expect(rolePx(roleByName("box")!, "squircle")).toBe(24);
    expect(rolePx(roleByName("card")!, "squircle")).toBe(18);
    expect(rolePx(roleByName("sheet")!, "squircle")).toBe(21);
    expect(rolePx(roleByName("field-multiline")!, "squircle")).toBe(18);
    expect(rolePx(roleByName("menu")!, "squircle")).toBe(22);
    expect(rolePx(roleByName("button")!, "squircle")).toBe(12);
    expect(rolePx(roleByName("pill")!, "squircle")).toBeNull();
  });

  it("guard: the Squircle radii are switched by the root attribute only", () => {
    expect(css).toMatch(/html\[data-corners="squircle"\] \{\n {2}--corner-comp: var\(--corner-comp-squircle\);\n\}/);
    // Every squircle drawing rule is gated by the engine attribute.
    const ungated = css
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .split("}")
      .filter((block: string) => /-webkit-mask-box-image|corner-shape:/.test(block))
      .filter((block: string) => !/data-corner-engine="(?:mask|native|plain)"/.test(block));
    expect(ungated).toEqual([]);
  });
});

/** Every opening JSX tag in a file that reads the avatar role, as text. */
function avatarTags(src: string): string[] {
  const out: string[] = [];
  for (const m of src.matchAll(/<[A-Za-z][\w.]*(?=[\s>])/g)) {
    let depth = 0;
    let i = m.index! + m[0].length;
    for (; i < src.length && i - m.index! < 5000; i++) {
      if (src[i] === "{") depth++;
      else if (src[i] === "}") depth--;
      else if (src[i] === ">" && depth === 0 && src[i - 1] !== "=") break;
    }
    const tag = src.slice(m.index!, i);
    // Not one that only holds the element in a prop: the inner tag is its own match.
    if (/var\(--radius-avatar\)|\brounded-avatar\b/.test(tag.replace(/(?!^)<[A-Za-z][\s\S]*$/, ""))) out.push(tag);
  }
  return out;
}

describe("the avatar role is for squares (a percentage on anything else is an oval)", () => {
  /** Wrappers with no size of their own: a button around one avatar. */
  const AROUND_AN_AVATAR: Readonly<Record<string, RegExp>> = {
    "/src/pages/Zen.tsx": /data-testid="chat-header-avatar"/,
    "/src/zen/AgentDrawerSheet.tsx": /data-testid="agent-drawer-picture"/,
  };

  it("guard: the same width and height, or a listed wrapper around an avatar", () => {
    const bad: string[] = [];
    let seen = 0;
    for (const [path, text] of Object.entries(tsx)) {
      if (/\.test\.|^\/src\/(preview|test)\//.test(path)) continue;
      for (const tag of avatarTags(text)) {
        seen++;
        const w = tag.match(/\bwidth: ([^,\n}]+)/)?.[1].trim();
        const h = tag.match(/\bheight: ([^,\n}]+)/)?.[1].trim();
        if (w && w === h) continue;
        if (!w && !h && AROUND_AN_AVATAR[path]?.test(tag)) continue;
        bad.push(`${path}: ${tag.slice(0, 90).replace(/\s+/g, " ")} (width ${w}, height ${h})`);
      }
    }
    expect(seen).toBeGreaterThan(15);
    expect(bad).toEqual([]);
  });

  it("guard: no style sheet rule uses it (a rule can't show that it is square)", () => {
    for (const [path, text] of Object.entries(sheets)) if (!path.endsWith("/corners.css")) expect(text, path).not.toContain("var(--radius-avatar)");
    expect(Object.keys(sheets).length).toBeGreaterThan(3);
  });

  it("guard: a mark with no text (14px or less) is a circle in every setting", () => {
    const bad: string[] = [];
    for (const [path, text] of Object.entries(tsx)) {
      if (/\.test\.|^\/src\/(preview|test)\//.test(path)) continue;
      for (const tag of avatarTags(text)) if (/\/$/.test(tag.trim()) && Number(tag.match(/\bwidth: (\d+)/)?.[1] ?? 99) <= 14) bad.push(`${path}: ${tag.slice(0, 80)}`);
    }
    expect(bad).toEqual([]);
  });
});

describe("the mask path (Diagnostics, to compare)", () => {
  const rules = () =>
    css
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .split("}")
      .filter((r: string) => r.includes('data-corner-engine="mask"'));

  it("guard: what can't be masked cleanly stays round, at its Round size", () => {
    // The default for every role; masks opt in after it.
    expect(rules().find((r: string) => /\{\s*border-radius/.test(r))).toContain("border-radius: var(--k2-round-r) !important");
    const own = rules().find((r: string) => r.includes("border-radius: 0 !important"))!;
    for (const out of ["input, textarea, select", ":focus-visible", '[style*="box-shadow"]', ".k2-tile, .zen-glass", ".k2-bubble"]) expect(own).toContain(out);
  });

  it("guard: a tile or glass host is never masked itself (its shadow, blur and badges survive)", () => {
    for (const r of rules().filter((x: string) => /-webkit-mask-box-image/.test(x))) {
      const [sel] = r.split("{");
      if (/:where\(\.k2-tile, \.zen-glass/.test(sel)) expect(sel).toMatch(/::(before|after)/);
    }
  });

  it("guard: nothing draws with a filter (a drop-shadow above frost stops its blur)", () => {
    expect(rules().join("")).not.toMatch(/filter:/);
  });

  it("a role's containers fall back to their Round px: the Squircle size over the comp", () => {
    expect(css).toContain("--k2-round-r: calc(var(--radius-card) / var(--corner-comp));");
    expect(css).toContain("--k2-round-r: var(--radius-button);");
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
    applyCorners("round", undefined, "mask");
    expect(html().getAttribute(CORNERS_ATTR)).toBe("round");
    expect(html().hasAttribute(CORNER_ENGINE_ATTR)).toBe(false);
    expect(html().style.getPropertyValue("--k2-sq-mask")).toBe("");
  });

  it("Squircle on the mask path: the engine and the mask and rings on <html>", () => {
    applyCorners("squircle", undefined, "mask");
    expect(html().getAttribute(CORNERS_ATTR)).toBe("squircle");
    expect(html().getAttribute(CORNER_ENGINE_ATTR)).toBe("mask");
    expect(html().style.getPropertyValue("--k2-sq-mask")).toMatch(/^url\("data:image\/svg\+xml,/);
    expect(html().style.getPropertyValue("--k2-sq-ring-box")).toMatch(/^url\(/);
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

  it("never throws, even when stamping fails", () => {
    const el = { style: { removeProperty: () => {}, setProperty: () => {} }, setAttribute: () => { throw new Error("x"); }, removeAttribute: () => {} } as unknown as HTMLElement;
    expect(() => applyCorners("squircle", el, "mask")).not.toThrow();
  });

  it("squircleEngine: native corner-shape wherever it exists, else Plain; the mask only by the diagnostics switch", () => {
    vi.stubGlobal("CSS", { supports: () => true });
    expect(squircleEngine(true)).toBe("native");
    vi.stubGlobal("CSS", { supports: (p: string) => p === "-webkit-mask-box-image" || p === "clip-path" });
    expect(squircleEngine()).toBe("curve");
    expect(squircleEngine(true)).toBe("mask");
    vi.stubGlobal("CSS", { supports: (p: string) => p === "-webkit-mask-box-image" });
    expect(squircleEngine()).toBe("plain");
    expect(squircleEngine(true)).toBe("mask");
    writeMaskOn(true);
    expect(squircleEngine()).toBe("mask");
    writeMaskOn(false);
    expect(localStorage.getItem(CORNER_MASK_KEY)).toBeNull();
    vi.stubGlobal("CSS", { supports: () => { throw new Error("old engine"); } });
    expect(squircleEngine(true)).toBe("plain");
  });
});

describe("Apple's own corner-shape (iOS 27.3)", () => {
  const NEW = ["corner-shape", "clip-path", "-webkit-mask-box-image"];
  const iphone = () => vi.stubGlobal("CSS", cssEngine(NEW, true));

  it("guard: an iPhone keeps its own drawing while it is held, even when its engine has corner-shape", () => {
    iphone();
    expect(HOLD_APPLE_NATIVE).toBe(true);
    expect(squircleEngine(false)).toBe("curve");
  });

  it("the Diagnostics switch lifts the hold on this phone, and only where the engine can", () => {
    iphone();
    expect(appleNativeAvailable()).toBe(true);
    writeAppleNativeOn(true);
    expect(squircleEngine(false)).toBe("native");
    writeAppleNativeOn(false);
    expect(localStorage.getItem(APPLE_NATIVE_KEY)).toBeNull();
    expect(squircleEngine(false)).toBe("curve");
    vi.stubGlobal("CSS", cssEngine([], true));
    expect(appleNativeAvailable()).toBe(false);
    expect(squircleEngine(false, true)).toBe("plain");
  });

  it("guard: Android's Chromium still draws its own, and has no switch", () => {
    vi.stubGlobal("CSS", cssEngine(NEW));
    expect(squircleEngine(false)).toBe("native");
    expect(appleNativeAvailable()).toBe(false);
  });
});

describe("the true curve (clip-path: shape())", () => {
  const shapes = () => vi.stubGlobal("CSS", { supports: (p: string, v: string) => p === "clip-path" && v.startsWith("shape(") });

  it("is stamped as Plain plus its strength, so what it doesn't draw stays Plain's", () => {
    applyCorners("squircle", undefined, "curve", "curve");
    expect(html().getAttribute(CORNER_ENGINE_ATTR)).toBe("plain");
    expect(html().getAttribute(CORNER_CURVE_ATTR)).toBe("1.6");
    applyCorners("squircle", undefined, "curve", "between");
    expect(html().getAttribute(CORNER_CURVE_ATTR)).toBe("1.8");
    applyCorners("squircle", undefined, "curve", "stronger");
    expect(html().getAttribute(CORNER_CURVE_ATTR)).toBe("2");
  });

  it("guard: the order is native, then shape(), then Plain", () => {
    const has = (...props: string[]) => vi.stubGlobal("CSS", cssEngine(props));
    has("corner-shape", "clip-path");
    expect(squircleEngine()).toBe("native");
    has("clip-path");
    expect(squircleEngine()).toBe("curve");
    has();
    expect(squircleEngine()).toBe("plain");
  });

  it("guard: Round, native, Plain and the mask never carry it", () => {
    for (const [shape, engine] of [["round", "curve"], ["squircle", "native"], ["squircle", "plain"], ["squircle", "mask"]] as const) {
      applyCorners("squircle", undefined, "curve", "stronger");
      applyCorners(shape, undefined, engine, "stronger");
      expect(html().hasAttribute(CORNER_CURVE_ATTR), `${shape} ${engine}`).toBe(false);
    }
  });

  it("used where shape() is, unless Simple is picked; without shape() it is Plain", () => {
    shapes();
    expect(squircleEngine()).toBe("curve");
    writeCurveChoice("simple");
    expect(squircleEngine()).toBe("plain");
    writeCurveChoice("stronger");
    expect(readCurveChoice()).toBe("stronger");
    expect(squircleEngine()).toBe("curve");
    vi.stubGlobal("CSS", { supports: () => false });
    expect(squircleEngine()).toBe("plain");
    writeCurveChoice("curve");
    expect(localStorage.getItem(CORNER_CURVE_KEY)).toBeNull();
    localStorage.setItem(CORNER_CURVE_KEY, "oval");
    expect(readCurveChoice()).toBe("curve");
  });
});

describe("Plain (border-radius alone)", () => {
  it("stamps its engine and no images", () => {
    applyCorners("squircle", undefined, "plain");
    expect(html().getAttribute(CORNER_ENGINE_ATTR)).toBe("plain");
    for (const name of Object.keys(maskVars())) expect(html().style.getPropertyValue(name)).toBe("");
  });

  it("guard: its rules only set radii (no mask, layer, filter or clip)", () => {
    const rules = css
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .split("}")
      .filter((r: string) => r.includes('data-corner-engine="plain"'));
    expect(rules.length).toBeGreaterThan(5);
    for (const r of rules) for (const d of r.slice(r.lastIndexOf("{") + 1).split(";").map((x: string) => x.trim()).filter(Boolean)) expect(d).toMatch(/^(--corner-fit|--k2-pill-h|--radius-pill|--radius-avatar|border-radius):/);
  });

  it("guard: every pill with a literal height is one Plain knows", () => {
    const known = new Set(Array.from(css.matchAll(/--k2-pill-h: (\d+)px;/g), (m: RegExpMatchArray) => Number(m[1])));
    const missing: string[] = [];
    for (const [path, text] of Object.entries(tsx)) {
      if (/\.test\.|^\/src\/(preview|test)\//.test(path)) continue;
      for (const [style] of text.matchAll(/\{[^{}]*radius-pill[^{}]*\}/g)) {
        // One inside a track takes the track's corner, not its own height's.
        if (style.includes("--k2-gap")) continue;
        for (const m of style.matchAll(/\b(?:height|minHeight): (\d+)\b/g)) if (Number(m[1]) >= 12 && !known.has(Number(m[1]))) missing.push(`${path}: ${m[1]}`);
      }
    }
    expect(missing).toEqual([]);
  });
});
