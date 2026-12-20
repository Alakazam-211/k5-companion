// @vitest-environment jsdom
// Chat markdown, the desktop's three fixes on the phone:
//   - list room: each list keeps exactly the room its own markers need
//     (`--md-ol-digits`, read by index.css);
//   - a line ending in a backslash breaks there and the backslash is not
//     shown (chatHardBreaks leaves an odd run to CommonMark);
//   - task boxes are the app's own box: filled like the primary button,
//     the on-accent tick, full strength while read-only, and turned over on
//     your own bubble.
// jsdom has no layout, so the room and the box are read from the rules; the
// preview pictures (scripts/theme-shots.mjs md-*) show them drawn.
import { beforeAll, afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import remarkGfm from "remark-gfm";

vi.mock("../lib/clipboard", () => ({ copyPlainText: vi.fn(async () => "written") }));

import Markdown, { TASK_BOX_CLASS, orderedListDigits } from "./Markdown";
import { ChatMessageBody } from "./ChatMessage";
import { chatHardBreaks } from "./chat/chatHardBreaks";
import { BOX_AGENT, BOX_MINE, BREAK_CASES, LIST_CASES } from "../preview/markdownCases";
import { PALETTES, themeVars, type PaletteId } from "../theme/palettes";

let css = "";
beforeAll(async () => {
  // @ts-expect-error Node fs — vitest runtime, not in app tsconfig libs
  const fs = await import("fs");
  css = (fs.readFileSync("src/styles/index.css", "utf8") as string).replace(/\/\*[\s\S]*?\*\//g, " ");
});

afterEach(cleanup);

/** The body of the rule whose selector list is exactly `sel`. */
function rule(sel: string): string {
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (m[1].trim().replace(/\s+/g, " ") === sel) return m[2];
  }
  throw new Error(`no rule for ${sel}`);
}

const digitsOf = (ol: Element): string => (ol as HTMLElement).style.getPropertyValue("--md-ol-digits").trim();

const body = (text: string) => render(<ChatMessageBody text={text} />).container;

// ── List room ───────────────────────────────────────────────────────────

describe("list room", () => {
  it("guard: the widest number counts the list's own items, and the way it counts", () => {
    expect(orderedListDigits(1, 3)).toBe(1);
    expect(orderedListDigits(1, 9)).toBe(1);
    expect(orderedListDigits(1, 10)).toBe(2);
    expect(orderedListDigits(8, 4)).toBe(2);
    expect(orderedListDigits(9, 1)).toBe(1);
    expect(orderedListDigits(9, 2)).toBe(2);
    expect(orderedListDigits(98, 4)).toBe(3);
    expect(orderedListDigits(99, 3)).toBe(3);
    expect(orderedListDigits(0, 1)).toBe(1);
    expect(orderedListDigits(1, 0)).toBe(1);
    expect(orderedListDigits(Number.NaN, 2)).toBe(1);
    expect(orderedListDigits(10, 3, true)).toBe(2);
    expect(orderedListDigits(2, 4, true)).toBe(2); // 2, 1, 0, -1
  });

  it("guard: cases A-G: each numbered list carries its widest number's digits", () => {
    const want: string[][] = [
      ["1"], // A: 1-3
      ["1", "1", "1"], // B: split by paragraphs, three lists (1, 2, 3)
      ["1"], // C
      ["1", "1"], // D: the outer list and the nested 1-2
      ["2"], // E: 8-11
      ["1"], // F
      ["3"], // G: 98-101
    ];
    LIST_CASES.forEach((text, i) => {
      const ols = [...body(text).querySelectorAll("ol")];
      expect(ols.map(digitsOf), text.split("\n")[0]).toEqual(want[i]);
      cleanup();
    });
  });

  it("guard: the numbering itself is still the list's own (start), and a bullet list carries no count", () => {
    const c = body(LIST_CASES[4] + "\n\n" + "- a\n- b");
    expect(c.querySelector("ol")?.getAttribute("start")).toBe("8");
    expect((c.querySelector("ul") as HTMLElement).style.getPropertyValue("--md-ol-digits")).toBe("");
    // D: a nested bullet list carries none either; the nested numbers their own.
    cleanup();
    const d = body(LIST_CASES[3]);
    expect((d.querySelector("ol li ul") as HTMLElement).style.getPropertyValue("--md-ol-digits")).toBe("");
    expect(digitsOf(d.querySelector("ol li ol")!)).toBe("1");
  });

  it("guard: a nested list counts only its own items", () => {
    const c = body("8. a\n9. b\n10. c\n    1. x\n    2. y");
    const [outer, inner] = [...c.querySelectorAll("ol")];
    expect(digitsOf(outer)).toBe("2");
    expect(digitsOf(inner)).toBe("1");
  });

  it("guard: every Markdown body gets it (the file viewer's too)", () => {
    const { container } = render(<Markdown remarkPlugins={[remarkGfm]}>{"99. x\n100. y"}</Markdown>);
    expect(digitsOf(container.querySelector("ol")!)).toBe("3");
  });

  it("guard: the room is the digits plus \". \" in the font's own digit width, for bullets and numbers alike", () => {
    const room = rule(".markdown-content ul, .markdown-content ol, .chat-markdown ul, .chat-markdown ol");
    expect(room).toMatch(/--md-ol-digits: 1;/);
    expect(room).toMatch(/padding-left: calc\(var\(--md-ol-digits\) \* 1ch \+ 2ch\);/);
    // The old fixed rooms are gone: 1.2em clipped "10." in a bubble.
    expect(rule(".chat-markdown ul, .chat-markdown ol")).not.toMatch(/padding-left/);
    // Nothing after the room rule sets a chat or document list's left room,
    // but a task list (a class: it keeps its own).
    const at = css.indexOf(".markdown-content ul,\n.markdown-content ol,\n.chat-markdown ul,");
    expect(at).toBeGreaterThan(0);
    for (const m of css.slice(css.indexOf("}", at) + 1).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const sel = m[1].trim();
      if (!/padding-left/.test(m[2]) || !/(markdown-content|chat-markdown)/.test(sel) || !/\b(ul|ol)\b/.test(sel)) continue;
      throw new Error(`${sel} sets a list's room after the room rule`);
    }
    expect(rule(".markdown-content .contains-task-list, .chat-markdown .contains-task-list")).toMatch(/padding-left: 0;/);
  });
});

// ── Backslash hard break ────────────────────────────────────────────────

describe("backslash hard break", () => {
  it("guard: a line ending in one backslash (an odd run) is left to CommonMark: no two spaces after it", () => {
    expect(chatHardBreaks("First line\\\nsecond line")).toBe("First line\\\nsecond line");
    expect(chatHardBreaks("three \\\\\\\nnext")).toBe("three \\\\\\\nnext");
    // Two (an escaped one, shown as one) get the chat's own break.
    expect(chatHardBreaks("ends in \\\\\nnext")).toBe("ends in \\\\  \nnext");
    expect(chatHardBreaks("four \\\\\\\\\nnext")).toBe("four \\\\\\\\  \nnext");
    // A plain line still gets the break; a fenced block's backslash is code.
    expect(chatHardBreaks("one\ntwo")).toBe("one  \ntwo");
    expect(chatHardBreaks("```\na \\\nb\n```")).toBe("```\na \\\nb\n```");
  });

  it("guard: case I: the line breaks and the backslash is not shown", () => {
    const c = body(BREAK_CASES[1]);
    expect(c.querySelectorAll("br")).toHaveLength(1);
    expect(c.textContent).not.toContain("\\");
    expect(c.textContent).toContain("First line");
    expect(c.textContent).toContain("second line after a backslash break.");
  });

  it("guard: cases H, J: a single Enter and two trailing spaces still break", () => {
    for (const text of [BREAK_CASES[0], BREAK_CASES[2]]) {
      const c = body(text);
      expect(c.querySelectorAll("p br"), text).toHaveLength(1);
      cleanup();
    }
  });

  it("guard: cases L, M, N, Q: other backslashes stay as typed", () => {
    const l = body(BREAK_CASES[4]);
    expect(l.textContent).toContain("ends in \\");
    expect(l.textContent).not.toContain("\\\\");
    expect(l.querySelectorAll("br")).toHaveLength(1);
    cleanup();
    const m = body(BREAK_CASES[5]);
    expect(m.textContent).toContain("Open C:\\Users\\sample\\notes here");
    expect(m.querySelectorAll("br")).toHaveLength(1);
    cleanup();
    const n = body(BREAK_CASES[6]);
    expect(n.querySelector("code")?.textContent).toBe("dir C:\\Users\\sample\\");
    expect(n.querySelectorAll("br")).toHaveLength(1);
    cleanup();
    const q = body(BREAK_CASES[9]);
    expect(q.querySelector("pre")?.textContent).toContain("copy C:\\a \\\nb");
    // 1) still numbers.
    expect(q.querySelectorAll("ol > li")).toHaveLength(2);
  });

  it("guard: cases K, O, P: steps, items with code and a quote, and every bullet mark still list", () => {
    expect(body(BREAK_CASES[3]).querySelectorAll("ol > li")).toHaveLength(2);
    cleanup();
    const o = body(BREAK_CASES[7]);
    expect(o.querySelectorAll("ol > li")).toHaveLength(3);
    expect(o.querySelector("ol li pre")?.textContent).toContain("tool open notes.md --tab");
    expect(o.querySelector("ol li blockquote")?.textContent).toContain("A quote inside item two.");
    cleanup();
    expect(body(BREAK_CASES[8]).querySelectorAll("ul > li")).toHaveLength(4);
  });
});

// ── Task boxes ──────────────────────────────────────────────────────────

describe("task boxes", () => {
  it("guard: every task box is marked as the app's box, disabled, checked as written", () => {
    const c = body(BOX_AGENT);
    const boxes = [...c.querySelectorAll<HTMLInputElement>("input[type=checkbox]")];
    expect(boxes).toHaveLength(4);
    for (const b of boxes) {
      expect(b.classList.contains(TASK_BOX_CLASS)).toBe(true);
      expect(b.hasAttribute("data-k2-task")).toBe(true);
      expect(b.disabled).toBe(true);
    }
    expect(boxes.map((b) => b.checked)).toEqual([true, true, false, false]);
    // The space after a box goes: its margin is the gap, so the words start
    // where a wrapped line does.
    expect(boxes.map((b) => b.closest("li")?.textContent)).toEqual([
      "Sample: write the notes",
      "Sample: run the checks",
      "Sample: send the build",
      "Sample: tell the team",
    ]);
    cleanup();
    // A loose list (each item a paragraph) too.
    const loose = body("- [x] one\n\n- [ ] two");
    expect([...loose.querySelectorAll("li")].map((li) => li.textContent?.trim())).toEqual(["one", "two"]);
    expect(loose.querySelector("li p")?.textContent).toBe("one");
    cleanup();
    const mine = [...body(BOX_MINE).querySelectorAll<HTMLInputElement>("input")];
    expect(mine.map((b) => b.checked)).toEqual([true, false]);
    cleanup();
    // The file viewer's Markdown too.
    const { container } = render(<Markdown remarkPlugins={[remarkGfm]}>{"- [x] done"}</Markdown>);
    expect(container.querySelector("input")?.classList.contains(TASK_BOX_CLASS)).toBe(true);
  });

  it("guard: the box draws no system box or accent: appearance none, the control edge", () => {
    const box = rule(".k2-task-box");
    expect(box).toMatch(/-webkit-appearance: none;/);
    expect(box).toMatch(/(^|\s)appearance: none;/);
    expect(box).toMatch(/--task-edge: var\(--color-control-edge\);/);
    expect(box).toMatch(/border: 1px solid var\(--task-edge\);/);
    // Never the system accent anywhere in the stylesheet.
    expect(css).not.toMatch(/accent-color/);
  });

  it("guard: the box takes the words' size, and a wrapped item's lines start under its words", () => {
    const box = rule(".k2-task-box");
    expect(box).toMatch(/font: inherit;/);
    expect(box).toMatch(/width: var\(--task-box-size\);/);
    expect(box).toMatch(/margin: 0 var\(--task-box-gap\) 0 calc\(-1 \* \(var\(--task-box-size\) \+ var\(--task-box-gap\)\)\);/);
    expect(rule(".markdown-content .contains-task-list > li, .chat-markdown .contains-task-list > li")).toMatch(
      /padding-left: calc\(var\(--task-box-size\) \+ var\(--task-box-gap\)\);/
    );
  });

  it("guard: checked = the primary button's fill and edge, under the on-accent tick", () => {
    const box = rule(".k2-task-box");
    expect(box).toMatch(/--task-fill: var\(--color-accent-fill\);/);
    expect(box).toMatch(/--task-fill-edge: var\(--color-accent-edge, var\(--color-accent-fill\)\);/);
    expect(box).toMatch(/--task-tick: var\(--color-on-accent\);/);
    const checked = rule(".k2-task-box:checked");
    expect(checked).toMatch(/background-color: var\(--task-fill\);/);
    expect(checked).toMatch(/border-color: var\(--task-fill-edge\);/);
    // The tick: one stroke (a mask) in the tick color, shown only when checked.
    expect(css).toMatch(/\.k2-task-box::before \{[^}]*background-color: var\(--task-tick\);[^}]*mask: var\(--task-tick-shape\)/);
    expect(css).toMatch(/\.k2-task-box:checked::before \{\s*visibility: visible;/);
    // The primary button wears the same pair.
    const button = rule(".k2-filled-button");
    expect(button).toMatch(/--k2-button: var\(--color-accent-fill\);/);
    expect(button).toMatch(/--k2-button-ink: var\(--color-on-accent\);/);
  });

  it("guard: read-only stays at full strength, with the default cursor", () => {
    expect(rule(".k2-task-box")).toMatch(/cursor: default;/);
    expect(rule(".k2-task-box")).toMatch(/opacity: 1;/);
    expect(rule(".k2-task-box:disabled")).toMatch(/opacity: 1;/);
    expect(css).not.toMatch(/\.k2-task-box:hover/);
  });

  it("guard: in a bubble the edge is its quieter words; on your own bubble the box turns over", () => {
    expect(rule("[data-bubble-body] .k2-task-box")).toMatch(/--task-edge: var\(--color-text-muted\);/);
    const mine = rule('[data-mine]:not([data-mine="0"]) [data-bubble-body] .k2-task-box');
    expect(mine).toMatch(/--task-edge: var\(--color-on-accent\);/);
    expect(mine).toMatch(/--task-fill: var\(--color-on-accent\);/);
    expect(mine).toMatch(/--task-fill-edge: var\(--color-on-accent\);/);
    expect(mine).toMatch(/--task-tick: var\(--color-accent-fill\);/);
  });
});

// ── Contrast ────────────────────────────────────────────────────────────

type Rgb = [number, number, number];

function hex(value: string): Rgb {
  const m = /^#([0-9a-f]{6})$/i.exec(value.trim());
  if (!m) throw new Error(`not a #rrggbb color: ${value}`);
  return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16)) as Rgb;
}

function luminance([r, g, b]: Rgb): number {
  const lin = (v: number): number => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** A theme property as the color it paints, following var() references. */
function color(vars: Record<string, string>, name: string, depth = 0): Rgb {
  const v = (vars[name] ?? "").trim();
  if (depth > 8) throw new Error(`${name}: too deep`);
  const ref = /^var\((--[\w-]+)(?:,\s*(.+))?\)$/.exec(v);
  if (ref) return vars[ref[1]] !== undefined ? color(vars, ref[1], depth + 1) : hex(ref[2] ?? "");
  return hex(v);
}

/** The palettes and the accents each look ships with (its own, Yellow). */
const LOOKS: [PaletteId, string | null][] = PALETTES.flatMap((p) => [
  [p.id, null],
  [p.id, "yellow"],
]) as [PaletteId, string | null][];

describe("task box contrast", () => {
  it("covers Obsidian, Veil and Dusk", () => {
    expect(PALETTES.map((p) => p.id)).toEqual(["obsidian", "veil", "yellow"]);
  });

  it.each(LOOKS)("guard: %s (%s accent): tick on the fill and the unchecked edge read", (id, accent) => {
    const v = themeVars(id, accent);
    const fill = color(v, "--color-accent-fill");
    const tick = color(v, "--color-on-accent");
    const agent = color(v, "--color-bubble-agent");
    const rows = {
      // Checked: the tick on the primary button's fill (the agent's bubble,
      // a card, the file viewer); on your own bubble the same pair turns
      // over (the words' fill, the bubble's tick).
      tick: contrast(tick, fill),
      // Unchecked: the edge on what it sits on.
      edgeAgentBubble: contrast(color(v, "--color-text-muted"), agent),
      edgeOwnBubble: contrast(tick, fill),
      edgePage: contrast(color(v, "--color-control-edge"), color(v, "--color-bg")),
      edgeCard: contrast(color(v, "--color-control-edge"), color(v, "--color-bg-surface")),
      // Before: the control edge on the agent's bubble.
      controlEdgeOnAgentBubble: contrast(color(v, "--color-control-edge"), agent),
    };
    console.info(`task box contrast ${id}${accent ? ` + ${accent}` : ""}: ${Object.entries(rows).map(([k, n]) => `${k} ${n.toFixed(2)}`).join(", ")}`);
    expect(rows.tick).toBeGreaterThanOrEqual(5);
    for (const k of ["edgeAgentBubble", "edgeOwnBubble", "edgePage", "edgeCard"] as const) {
      expect(rows[k], k).toBeGreaterThanOrEqual(3.5);
    }
  });
});
