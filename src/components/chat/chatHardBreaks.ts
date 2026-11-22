// A single newline in a chat message is a line break (thread rendering
// spec §2). GFM reads one `\n` as a space, so before parsing each line gets
// two trailing spaces (a hard break). Agents write line by line, and a soft
// wrap joining their lines into one paragraph reads wrong. Left alone:
//   - lines inside a fenced (``` or ~~~) or 4-space indented code block:
//     there the two spaces would be part of the code (and of what its Copy
//     button copies);
//   - a line that already ends in two spaces or a backslash;
//   - a reply's header block (`↩ …:` and its `> ` lines), which the bubble
//     reads from the raw text first (zen/threadReply).
// The same rules as the desktop's `chatHardBreaks`.

/** A list item's first line: a bullet or a number, then a space. */
const LIST_ITEM = /^ {0,3}(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/;
/** Indented code's indent: four spaces or a tab. */
const CODE_INDENT = /^(?: {4}|\t)/;

/** How many lines at the start of `lines` are a reply's header block (the
 *  `↩ …:` line, its `> ` quote and the one blank line after it), else 0. */
function replyHeaderLines(lines: readonly string[]): number {
  const first = lines[0] ?? "";
  if (!/^↩ .+:$/.test(first) && !/^Replying to .+:$/.test(first)) return 0;
  let i = 1;
  while (i < lines.length && (lines[i] === ">" || lines[i].startsWith("> "))) i++;
  if (i === 1) return 0;
  return i < lines.length && lines[i] === "" ? i + 1 : i;
}

/** Does `line` already end in a hard break: two spaces, or one backslash
 *  (an odd run: two backslashes are a literal one)? */
function endsInBreak(line: string): boolean {
  if (/ {2,}$/.test(line)) return true;
  const slashes = /\\+$/.exec(line)?.[0].length ?? 0;
  return slashes % 2 === 1;
}

/** `text` with a hard break at each single newline outside code. */
export function chatHardBreaks(text: string): string {
  const lines = text.split("\n");
  let fence: { char: string; len: number } | null = null;
  let indented = false;
  let inList = false;
  let prevBlank = true;
  const skip = replyHeaderLines(lines);
  let out = "";
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const blank = line.trim() === "";
    // CommonMark fences: up to 3 spaces, then 3+ backticks or tildes; a
    // backtick fence's info string has no backtick; the closing fence is the
    // same character, at least as long, and nothing after it but spaces.
    const m = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    let inCode = fence !== null;
    if (fence) {
      if (m && m[1][0] === fence.char && m[1].length >= fence.len && m[2].trim() === "") fence = null;
    } else if (m && !(m[1][0] === "`" && m[2].includes("`"))) {
      fence = { char: m[1][0], len: m[1].length };
      indented = false;
      inCode = true;
    } else if (indented) {
      // Indented code runs on through indented and blank lines.
      if (blank || CODE_INDENT.test(line)) inCode = true;
      else indented = false;
    } else if (!blank && CODE_INDENT.test(line) && prevBlank && !inList) {
      // It can't break into a paragraph, and under a list item the indent
      // is the item's own text.
      indented = true;
      inCode = true;
    }
    if (!inCode && !blank) {
      if (LIST_ITEM.test(line)) inList = true;
      else if (prevBlank && !/^[ \t]/.test(line)) inList = false;
    }
    prevBlank = blank;
    if (i === lines.length - 1) out += line;
    else if (inCode || i < skip || endsInBreak(line)) out += `${line}\n`;
    else out += `${line}  \n`;
  }
  return out;
}
