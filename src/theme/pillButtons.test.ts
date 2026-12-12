// The owner's rule (2026-12-12): a button you press and a field of one line
// are pills at every size, in Round and Squircle; a text box of several lines
// keeps its softer corner. docs/radius-tokens.md.
import { describe, expect, it } from "vitest";

const files = import.meta.glob("/src/**/*.tsx", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const screens = Object.entries(files).filter(([path]) => !/\.test\.|^\/src\/(preview|test)\/|\/voice\/kit\//.test(path));

/** Pressed, but not a button: [file, what it is]. These keep their corner. */
const NOT_BUTTONS: readonly [string, RegExp][] = [
  // Rows, in a list or a menu.
  ["AgentIconSheet.tsx", /agent-icon-settings/],
  ["AgentMenu.tsx", /menu-\$\{e\.key/],
  ["ChatsList.tsx", /focus-option-/],
  ["ProjectsOverlay.tsx", /project-row/],
  ["ThreadViewPanes.tsx", /chatter-row/],
  ["TicketsOverlay.tsx", /ticket-card/],
  ["HomeMenu.tsx", /--radius-row/],
  ["ThreadNoticeGroup.tsx", /thread-notice-group/],
  ["ThreadWorkingStrip.tsx", /thread-strip-toggle/],
  ["UnreadMarks.tsx", /menu-(?:un)?mute/],
  // One of a set: two-line choices, chips, a grid of icons or emoji.
  ["GitAccessSetupSheet.tsx", /git-access-kind-/],
  ["NewWorkspaceSheet.tsx", /new-workspace-group-/],
  ["GroupsSheet.tsx", /aria-pressed=\{selected\}/],
  ["HomeChatReactions.tsx", /data-testid="home-chat-emoji"/],
  // Pictures, and a notice you tap away.
  ["ThreadImages.tsx", /thread-image/],
  ["HomeChatAttachments.tsx", /home-chat-image/],
  ["VoiceRooms.tsx", /voice-notice/],
  ["videoLayer.tsx", /voice-video-tile/],
  // The terminal's own marks, at its own size.
  ["TerminalGridParts.tsx", /--term-pill-radius/],
];
/** Round as it is: pills, circles, round icon buttons, segments in a pill. */
const ROUND = /var\(--radius-(?:pill|avatar|circle)\)|\brounded-(?:pill|avatar|circle)\b|zen-glass-(?:pill|round)|zen-seg-btn/;
const CORNER = /border(?:Top|Bottom)?(?:Left|Right)?Radius: [^\n]*|\brounded-[\w-]+/g;

type Tag = { file: string; line: number; text: string };

/** The opening tags of `<name`, with the shared style objects they use. */
function tags(name: string): Tag[] {
  const out: Tag[] = [];
  for (const [path, text] of screens) {
    for (const m of text.matchAll(new RegExp(`<${name}(?=[\\s>])`, "g"))) {
      let depth = 0;
      let end = m.index! + m[0].length;
      for (; end < text.length; end++) {
        const c = text[end];
        if (c === "{") depth++;
        else if (c === "}") depth--;
        else if (c === ">" && depth === 0 && text[end - 1] !== "=") break;
      }
      let tag = text.slice(m.index!, end);
      for (const u of tag.matchAll(/style=\{(\w+)\}|\.\.\.(\w+)/g)) {
        const at = text.search(new RegExp(`const ${u[1] ?? u[2]}\\b[^=\\n]*= \\{`));
        // What the tag says itself comes last and wins.
        if (at >= 0) tag = `${text.slice(at, text.indexOf("}", at))}\n${tag}`;
      }
      out.push({ file: path.split("/").pop()!, line: text.slice(0, m.index).split("\n").length, text: tag });
    }
  }
  return out;
}

/** The corner that wins: the last one said. */
const corner = (t: Tag) => [...t.text.matchAll(CORNER)].map((m) => m[0]).pop();

describe("pills (guard)", () => {
  it("a button you press has no other corner; what isn't a button is listed by name", () => {
    const buttons = tags("button");
    expect(buttons.length).toBeGreaterThan(200);
    const used = new Set<number>();
    const bad: string[] = [];
    for (const b of buttons) {
      const c = corner(b);
      if (!c || ROUND.test(c)) continue;
      const i = NOT_BUTTONS.findIndex(([file, what]) => file === b.file && what.test(b.text));
      if (i < 0) bad.push(`${b.file}:${b.line} ${c.trim()}`);
      else used.add(i);
    }
    expect(bad).toEqual([]);
    expect(NOT_BUTTONS.filter((_, i) => !used.has(i)).map(([file, what]) => `${file} ${what}`)).toEqual([]);
  });

  it("a field of one line has no other corner, and its words start 16px in", () => {
    const fields = tags("input").filter((t) => !/type="(?:file|color|range|checkbox)"/.test(t.text));
    const own = fields.filter((t) => corner(t));
    expect(own.length).toBeGreaterThan(18);
    expect(own.filter((t) => !ROUND.test(corner(t)!)).map((t) => `${t.file}:${t.line} ${corner(t)}`)).toEqual([]);
    expect(own.filter((t) => !/padding: "(?:0|10px) 16px"|\bpx-4\b/.test(t.text)).map((t) => `${t.file}:${t.line}`)).toEqual([]);
  });

  it("every text box of several lines has the same corner, never a pill", () => {
    const boxes = tags("textarea").filter((t) => corner(t));
    expect(boxes.length).toBeGreaterThan(2);
    expect(boxes.filter((t) => !/var\(--radius-field-multiline\)/.test(corner(t)!)).map((t) => `${t.file}:${t.line} ${corner(t)}`)).toEqual([]);
  });

  it("the old button and one-line field roles stay gone", () => {
    for (const [path, text] of screens) expect(text, path).not.toMatch(/--radius-(?:button|field)(?!-)|rounded-(?:button|field)(?!-)|zen-glass-field/);
  });
});
