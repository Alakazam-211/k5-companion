import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { CURVE_SHAPE_CONDITION, DEFAULT_STRENGTH } from "../lib/squircleShape";
import { SUPERELLIPSE_K } from "../lib/squircleSvg";
import { CORNER_K, curveAvailable } from "./corners";
import { cssEngine } from "../test/cssEngine";
import { ACCENT_LIGHT_PX, CURVE_SHEETS, curveSheet, DRAWN, HOOK_KEYS, LEFT_OUT, MIN_RADIUS_PX, VEIL_SHADOW } from "./curveSheet";

const files: Record<string, string> = {};
let index = "";
let corners = "";
let composer = "";
beforeAll(async () => {
  // @ts-expect-error Node fs — vitest runtime, not in app tsconfig libs
  const { readFileSync } = await import("fs");
  for (const f of Object.keys(CURVE_SHEETS)) files[f] = readFileSync(f, "utf8") as string;
  index = readFileSync("src/styles/index.css", "utf8") as string;
  corners = readFileSync("src/styles/corners.css", "utf8") as string;
  composer = readFileSync("src/zen/GlassComposer.tsx", "utf8") as string;
});

const css = curveSheet();
const tsx = import.meta.glob("/src/**/*.tsx", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const screens = Object.entries(tsx).filter(([path]) => !/\.test\.|^\/src\/(preview|test)\//.test(path));

/** The sheet's rules as [selector, declarations], at-rules opened up
 *  (@property, which is no rule, left out). */
function rules(text: string): [string, string][] {
  return Array.from(text.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g), (m): [string, string] => [m[1].trim(), m[2].trim()]).filter(([s]) => !s.startsWith("@property"));
}
/** A selector list's parts (its commas outside brackets). */
function parts(selector: string): string[] {
  const out = [""];
  let depth = 0;
  for (const c of selector) {
    if (c === "(" || c === "[") depth++;
    if (c === ")" || c === "]") depth--;
    if (c === "," && !depth) out.push("");
    else out[out.length - 1] += c;
  }
  return out.map((s) => s.trim());
}

describe("the generated curve sheet", () => {
  it("guard: the file is what scripts/gen-curve-css.ts writes, and index.css loads it", () => {
    for (const [f, text] of Object.entries(CURVE_SHEETS)) {
      expect(files[f], `${f}: run node --experimental-strip-types scripts/gen-curve-css.ts`).toBe(text);
      expect(index).toContain(`@import "./${f.split("/").pop()}";`);
    }
  });

  it("guard: its strength is the one corners.ts stamps, and the shared curve's", () => {
    expect(DEFAULT_STRENGTH).toBe(SUPERELLIPSE_K);
    expect(CORNER_K).toBe(SUPERELLIPSE_K);
  });

  it("guard: every rule needs Squircle, drawn Plain, with the curve on: never Round or native", () => {
    const all = rules(css);
    expect(all.length).toBeGreaterThan(20);
    for (const [selector] of all) for (const one of parts(selector)) expect(one).toMatch(/^html\[data-corner-engine="plain"\]\[data-corner-curve="1\.6"\]/);
  });

  it("guard: without clip-path: shape() nothing of Plain's changes", () => {
    const asked = `@supports ${CURVE_SHAPE_CONDITION} `;
    const at = css.indexOf(asked);
    expect(at).toBeGreaterThan(0);
    // Before it, only the layers' containing block, which draws nothing.
    expect(rules(css.slice(0, at)).map(([, d]) => d)).toEqual(["position: relative;"]);
    // And everything after is inside it.
    let depth = 0;
    const body = css.slice(at + asked.length);
    for (let i = 0; i < body.length; i++) {
      if (body[i] === "{") depth++;
      else if (body[i] === "}" && --depth === 0) return expect(body.slice(i + 1).trim()).toBe("");
    }
    throw new Error("unbalanced");
  });

  it("guard: it covers every way corners.css hooks a role, and leaves out the same things", () => {
    const native = Array.from(corners.matchAll(/^html\[data-corner-engine="native"\] (.+?):where\(:not\((.+)\)\),$/gm));
    expect(native.map((m) => m[1])).toEqual(HOOK_KEYS);
    for (const m of native) expect(m[2]).toBe(LEFT_OUT);
  });

  it("guard: the radius is registered once, inside the @supports, and every value reads --k2-cr before --k2-crp", () => {
    const at = css.indexOf("@supports ");
    expect(css.match(/@property --k2-crp \{[^}]*\}/g)).toEqual(['@property --k2-crp {\n    syntax: "<length-percentage>";\n    inherits: true;\n    initial-value: 0px;\n  }']);
    expect(css.indexOf("@property")).toBeGreaterThan(at);
    // Set wherever --k2-cr is, from it.
    expect(css.match(/--k2-cr: /g)?.length).toBe(css.match(/--k2-crp: var\(--k2-cr\);/g)?.length);
    // A value with --k2-crp in it reads --k2-cr first, so it is dropped, as
    // before, where --k2-cr is missing (never drawn at 0px).
    let seen = 0;
    for (const [, body] of rules(css)) {
      for (const d of body.split(";")) {
        if (!d.includes("var(--k2-crp)")) continue;
        seen++;
        expect(d.indexOf("var(--k2-cr)"), d.slice(0, 80)).toBeGreaterThan(-1);
        expect(d.indexOf("var(--k2-cr)")).toBeLessThan(d.indexOf("var(--k2-crp)"));
      }
    }
    expect(seen).toBeGreaterThan(20);
  });

  it("guard: no mask, and no filter over anything (it would stop a blur); every layer takes no taps", () => {
    for (const [, body] of rules(css)) expect(body).not.toMatch(/mask|(?<!backdrop-)filter: /);
    for (const [selector, body] of rules(css)) if (body.includes('content: ""')) expect(body, selector).toContain("pointer-events: none;");
  });

  it("guard: no shape can turn inside out: no radius is drawn smaller than a rim's inset", () => {
    expect(css).toContain(`--k2-cr: max(${MIN_RADIUS_PX}px, `);
    // Every other radius is a fixed share of a role or half a picture.
    for (const m of css.matchAll(/--k2-cr: ([^;]+);/g)) expect(m[1]).toMatch(/^(max\(2px, |50%$|min\((?:var\(--k2-r\)|50cqh))/);
    // A square corner is the number 0, never a custom property: a custom
    // property is only ever --k2-cr, or a bubble's own corners in its fill.
    for (const [, body] of rules(css)) {
      const shape = body.match(/clip-path: (shape\([^;]+\));/)?.[1];
      if (!shape) continue;
      const used = new Set(Array.from(shape.matchAll(/var\((--[\w-]+)\)/g), (m) => m[1]));
      used.delete("--k2-cr");
      used.delete("--k2-crp");
      if (used.size) {
        expect([...used].sort()).toEqual(["--k2-crl", "--k2-crr"]);
        // That one isn't inset: no `px` beside the radius.
        expect(shape).not.toMatch(/calc\([\d.]+px/);
      }
    }
  });

  it("guard: Veil's shadow is the tile's own, with 1px of spread for its box 1px in", () => {
    const own = index.match(/:root\[data-scheme="light"\] \.k2-tile \{[^}]*box-shadow: ([^;]+);/)?.[1] ?? "";
    expect(own).toMatch(/px/);
    expect(VEIL_SHADOW.replace(/(\d+px \d+px) 1px rgba/g, "$1 rgba")).toBe(own);
  });

  it("guard: an accent tile's light: the same width in both drawings, on every accent tile, and no light of its own beside it", () => {
    expect(index).toContain(`--accent-light-width: ${ACCENT_LIGHT_PX}px;`);
    expect(css).toContain("background: var(--accent-light), var(--k2-fill);");
    expect(index).toContain("html:not([data-corner-curve]) .k2-accent-tile::before,\nhtml:not([data-corner-curve]) .k2-filled-button::before {");
    // The old inset light goes with --tile-sheen.
    expect(index.match(/:root:not\(\[data-scheme="light"\]\) \.k2-tile\.k2-accent-flat \{([^}]*)\}/)?.[1].trim()).toBe("box-shadow: var(--tile-shadow);");
  });

  it("guard: filled with the accent or with red and you press it: it has the light; what stays flat is listed here", () => {
    // [file, what it is]. The chosen part of a set, a mark, your own bubble.
    const FLAT: readonly [string, RegExp][] = [
      ["ChatsList.tsx", /badge: \{/],
      ["AgentDrawerSheet.tsx", /agent-drawer-tab-/],
      ["HomeMenu.tsx", /home-grid-/],
      ["HomeChatNotifySetting.tsx", /home-chat-notify-/],
      ["AddToHomePanels.tsx", /new-channel-server-/],
      ["AddToHomePanels.tsx", /<CheckIcon|radius-circle/],
      ["HomeChatMembersSheet.tsx", /radius-circle/],
      ["ThreadPane.tsx", /k2-bubble/],
      ["HomeChatMessageRow.tsx", /k2-bubble/],
      ["TicketView.tsx", /--k2-bubble/],
      // The wheel of colors behind a custom accent.
      ["ThemesPage.tsx", /conic-gradient/],
      // The call's round buttons: the hang-up has its own rim and shade.
      ["DmCallLayer.tsx", /kind === "decline"/],
      ["callTile.tsx", /DANGER_SHEEN/],
    ];
    const bad: string[] = [];
    let seen = 0;
    for (const [path, text] of screens) {
      const file = path.split("/").pop()!;
      for (const m of text.matchAll(/background: [^,\n}]*(?:accent-fill|color-danger\b|#ff453a)|"var\(--color-danger\)"/g)) {
        const tag = text.slice(Math.min(text.lastIndexOf("<", m.index), m.index! - 60), m.index! + 700);
        seen++;
        if (!FLAT.some(([f, what]) => f === file && what.test(tag))) bad.push(`${file}: ${tag.slice(0, 90).replace(/\s+/g, " ")}`);
      }
    }
    expect(bad).toEqual([]);
    expect(seen).toBeGreaterThanOrEqual(FLAT.length);
    const uses = (c: string) => screens.filter(([, text]) => text.includes(c)).map(([path]) => path.split("/").pop()).sort();
    expect(uses("k2-accent-tile")).toEqual(["AccessoryBar.tsx", "GlassComposer.tsx", "RearrangeBits.tsx"]);
    expect(uses("k2-accent-flat")).toEqual(["NewWorkspaceSheet.tsx"]);
    expect(uses("k2-filled-button").length).toBeGreaterThan(18);
    expect(uses("k2-danger")).toEqual(["GroupsSheet.tsx", "HomeChatConfirmSheet.tsx", "HomeSyncSection.tsx", "OverlayAddServer.tsx", "ServerSettingsPage.tsx", "ServerUpdateSection.tsx"]);
    // The light is written once, for both fills.
    expect(index.match(/var\(--accent-light\) border-box/g)).toHaveLength(1);
    expect(index).toContain(".k2-filled-button.k2-danger {\n  --k2-button: var(--color-danger);\n  --k2-button-ink: var(--color-on-danger);\n}");
  });

  it("a material can be held back: its rules then match nothing", () => {
    for (const m of DRAWN) {
      const without = curveSheet(DEFAULT_STRENGTH, DRAWN.filter((x) => x !== m));
      expect(without, m).not.toBe(css);
      expect(without, m).toContain(".k2-not-drawn");
    }
    expect(css).not.toContain("k2-not-drawn");
  });

  it("guard: a tile clips only where its content paints its corners (the cut shows a hairline in Veil's shadow)", () => {
    const clips = screens.flatMap(([path, text]) => (text.match(/className=[^\n]*k2-tile[^\n]*overflow-hidden|className=[^\n]*overflow-hidden[^\n]*k2-tile/g) ?? []).map(() => path.split("/").pop()));
    // The brief's card and reader (a web page in them), a file's menu, a
    // ticket's menu, the drawer behind the message box, the message box.
    expect(clips.sort()).toEqual(["FileViewer.tsx", "GlassComposer.tsx", "ThreadWorkingStrip.tsx", "TicketBrief.tsx", "TicketBrief.tsx", "TicketView.tsx"]);
  });

  it("guard: a tile or a shadowed fill with its own background says it as --k2-fill, or it would keep Plain's corners", () => {
    const bad: string[] = [];
    for (const [path, text] of screens) {
      for (const [style] of text.matchAll(/className="[^"]*k2-tile[^"]*"\s+style=\{\{[^}]*\}\}/g)) {
        if (/\bbackground(?:Color)?:/.test(style) && !style.includes("--k2-fill")) bad.push(`${path}: ${style.slice(0, 80)}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("guard: a menu's scroll is inside its glass, so its rim's layer doesn't scroll away", () => {
    for (const [path, text] of screens) {
      for (const [style] of text.matchAll(/className="zen-glass[^"]*"[^>]*?style=\{\{[^}]*\}\}/g)) expect(style, path).not.toContain("overflowY");
    }
  });

  it("guard: a frame around a picture is never cut: it would take the picture's shadow off", () => {
    const frames = screens.filter(([path]) => /\/(Zen|AgentDrawerSheet)\.tsx$/.test(path)).flatMap(([, text]) => text.match(/<button(?:(?!<\/?button)[\s\S])*?borderRadius: "var\(--radius-avatar\)"(?:(?!<\/?button)[\s\S])*?>/g) ?? []);
    const around = frames.filter((t) => /chat-header-avatar|agent-drawer-picture/.test(t));
    expect(around).toHaveLength(2);
    for (const t of around) expect(t).toContain("data-corner-bare");
    expect(css).toContain("[data-corner-bare]");
  });

  it("guard: the Text Size slider's knob is a squircle at its own size, as the switch knobs are", () => {
    const knob = index.match(/\.zen-text-slider::-webkit-slider-thumb \{[^}]*\}/)?.[0] ?? "";
    expect(knob).toContain("width: 28px;");
    const mine = rules(css).find(([s]) => s.endsWith(".zen-text-slider::-webkit-slider-thumb"))?.[1] ?? "";
    expect(mine).toContain("move to 0px 14px, curve to");
    expect(corners).toContain('html[data-corner-engine="native"] .zen-text-slider::-webkit-slider-thumb {');
  });

  it("guard: the fading frost at the top and bottom of a chat is never cut (a cut on its wrapper stops all its blur)", () => {
    expect(css).not.toMatch(/blur-|-blur|glass-merged/);
    let seen = 0;
    for (const [path, text] of screens) {
      for (const [tag] of text.matchAll(/<(?:div|span)[^>]*zen-(?:header|footer)-blur[^>]*>/g)) {
        seen++;
        // Nothing that reads a role, so no rule of the sheet can match.
        expect(tag, path).not.toMatch(/--radius-|rounded-|zen-glass|k2-/);
      }
    }
    expect(seen).toBeGreaterThan(15);
  });

  it("guard: the message box is found by its markup", () => {
    expect(composer).toContain('data-composer-field=""');
    expect(composer).toContain('type="submit"');
  });
});

describe("the app asks for every form the sheet draws with", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("guard: no word or function in a drawn shape is missing from the condition, which the app and the sheet both ask", () => {
    const forms = (t: string) => new Set(t.replace(/var\([^()]*\)/g, "20px").match(/[a-z]+\(?/g)!.filter((w) => w !== "px"));
    const asked = forms(CURVE_SHAPE_CONDITION);
    const drawn = Array.from(css.matchAll(/^\s*clip-path: (shape\(.*\));$/gm), (m) => m[1]);
    expect(drawn.length).toBeGreaterThan(10);
    for (const w of forms(drawn.join(" "))) expect(asked, w).toContain(w);
    // An engine accepts anything with a var() in it, so it has none.
    expect(CURVE_SHAPE_CONDITION).not.toContain("var(");
  });

  it("an engine that can't read one of them gets Plain", () => {
    vi.stubGlobal("CSS", cssEngine(["clip-path"]));
    expect(curveAvailable()).toBe(true);
    for (const form of ["evenodd", "curve to", "arc to", "hline to", "min(", "max(", "calc("]) {
      vi.stubGlobal("CSS", cssEngine(["clip-path"], false, form));
      expect(curveAvailable(), form).toBe(false);
    }
  });
});
