// Markdown cases for chat bodies: lists (A-G), line breaks (H-Q) and task
// boxes, as the desktop's case sheets lay them out (made-up text). The theme
// preview shows them in a Thread (`md=lists|breaks|boxes`, `mine=1` in your
// own bubble), and the tests render the same strings.

/** A-G: how numbered and bulleted lists sit in a bubble. A blank line
 *  after each title: a list that starts past 1 can't break into a
 *  paragraph (CommonMark). */
export const LIST_CASES: readonly string[] = [
  "**A. Simple list**\n\n1. First item\n2. Second item\n3. Third item",
  "**B. Numbers split by a paragraph**\n\n1. Set up the server\n\nThis paragraph sits between items one and two, not indented.\n\n2. Add the domain\n\nAnother paragraph in between.\n\n3. Turn on backups",
  "**C. Description inside the item**\n\n1. Set up the server\n   This description is indented under item one.\n2. Add the domain\n   This one belongs to item two, with a second line\n   that wraps onto another line in the source.\n3. Turn on backups",
  "**D. Nested list under a number**\n\n1. Plan the release\n   - write the notes\n   - run the checks\n2. Ship it\n   1. tag the version\n   2. publish",
  "**E. Starting at 8 and running into two digits**\n\n8. Eighth\n9. Ninth\n10. Tenth\n11. Eleventh",
  "**F. A long item that wraps**\n\n1. This item is deliberately long so that it wraps onto a second line in the bubble, which shows whether the wrapped text lines up with the first line's text or tucks back under the number.\n2. Short one.",
  "**G. Starting at 98 and running into three digits**\n\n98. Ninety-eighth\n99. Ninety-ninth\n100. Hundredth\n101. Hundred and first",
];

/** H-Q: single Enters, backslashes and what must stay as typed. */
export const BREAK_CASES: readonly string[] = [
  "**H.** First line of a paragraph\nsecond line, typed after a single Enter.",
  "**I.** First line\\\nsecond line after a backslash break.",
  "**J.** Two spaces at the end  \nbreak the line too.",
  "**K.** Here are the steps:\n1. Open the app\n2. Pick a server",
  "**L.** An escaped backslash stays: ends in \\\\\nnext line.",
  "**M.** Open C:\\Users\\sample\\notes here\nand the path stays as typed.",
  "**N.** Run `dir C:\\Users\\sample\\`\nand the code keeps its backslash.",
  "**O.**\n1. Run this:\n   ```\n   tool open notes.md --tab\n   ```\n2. Then read this:\n   > A quote inside item two.\n3. Done.",
  "**P.**\n- dash item\n- dash item\n\n* star item\n\n+ plus item",
  "**Q.** A fenced block keeps its trailing backslash:\n```\ncopy C:\\a \\\nb\n```\n1) first\n2) second",
];

/** Task boxes: an agent's checklist and your own plan. */
export const BOX_AGENT = "Sample checklist\n- [x] Sample: write the notes\n- [x] Sample: run the checks\n- [ ] Sample: send the build\n- [ ] Sample: tell the team";
export const BOX_MINE = "Sample plan\n- [x] Sample: book the room\n- [ ] Sample: bring the slides";
/** Bullets, numbers and boxes side by side: where each list's words start. */
export const BOX_MIXED = "Mixed lists\n- a bullet\n1. a number\n- [x] a done box\n- [ ] an open box";

export type MarkdownPreview = "lists" | "breaks" | "boxes";

/** The cases a `md=<name>` preview shows, each as one message: `mine`
 *  for your own bubble (`null`: the set's own mix). */
export function markdownCases(name: string): { text: string; mine: boolean | null }[] {
  if (name === "lists") return LIST_CASES.map((text) => ({ text, mine: null }));
  if (name === "breaks") return BREAK_CASES.map((text) => ({ text, mine: null }));
  if (name === "boxes") {
    return [
      { text: BOX_AGENT, mine: false },
      { text: BOX_MINE, mine: true },
      { text: BOX_MIXED, mine: false },
      { text: BOX_MIXED, mine: true },
    ];
  }
  return [];
}
