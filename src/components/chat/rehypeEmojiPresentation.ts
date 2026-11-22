// Chat bodies pin emoji presentation where they draw prose (thread
// rendering spec §7): text-default emoji (⏸, ⏭, ▶ …) draw as emoji and the
// text set (©, ™, ↩ …) stays text (`presentEmoji`, vendored in src/shared).
// This rehype step runs it on the rendered prose's text nodes only, after
// parsing. It never touches attributes (a link's href stays as sent; its
// text is prose), code (inline spans and fenced blocks keep the characters
// as sent), or a file-link candidate (its text is the path the server
// resolves). The message itself is not changed, so Copy, replies, search
// and the stash still see what was sent.

import { presentEmoji } from "../../shared/emoji-presentation";

interface HastText {
  type: "text";
  value: string;
}
interface HastElement {
  type: "element";
  tagName: string;
  properties?: Record<string, unknown>;
  children: HastNode[];
}
interface HastParent {
  type: string;
  children?: HastNode[];
}
type HastNode = HastText | HastElement | HastParent;

/** Elements whose text is code or literal, never prose. */
const CODE_TAGS = new Set(["pre", "code", "kbd", "samp", "script", "style"]);

function walk(parent: HastParent): void {
  const kids = parent.children;
  if (!kids) return;
  for (const node of kids) {
    if (node.type === "text") {
      const t = node as HastText;
      t.value = presentEmoji(t.value);
    } else if (node.type === "element") {
      const el = node as HastElement;
      if (CODE_TAGS.has(el.tagName) || el.properties?.dataK2FileCandidate != null) continue;
      walk(el);
    } else {
      walk(node as HastParent);
    }
  }
}

export function rehypeEmojiPresentation() {
  return (tree: HastParent): void => walk(tree);
}
