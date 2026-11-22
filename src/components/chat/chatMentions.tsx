// Mention tokens drawn in a chat body (Home chat; api/homeChatMentions has
// the rules). A message drawn under a `ChatMentionsProvider` gets its
// tokens as accent text at weight 600 with no chip (`[data-chat-mention]`
// in index.css), plus a faint accent wash on one that mentions the viewer.
// The bubble's mention ring is separate: it comes only from the server's
// `mentions` / `mentions_me`. Thread messages have no provider, so
// `@handle` there stays plain text.

import { createContext, useContext, useMemo, type ReactNode } from "react";
import { escapedOffsets, findMentions, type MentionDirectory } from "../../api/homeChatMentions";

export interface ChatMentionsValue {
  directory: MentionDirectory;
  /** The viewer sent this message: no token in it mentions them. */
  mine: boolean;
}

const DirectoryContext = createContext<MentionDirectory | null>(null);
const MineContext = createContext(false);

/** Who this conversation's mention tokens can name (a Home chat view). */
export function ChatMentionsProvider({ directory, children }: { directory: MentionDirectory; children: ReactNode }) {
  return <DirectoryContext.Provider value={directory}>{children}</DirectoryContext.Provider>;
}

/** One message's side: whether the viewer sent it. */
export function ChatMentionsMine({ mine, children }: { mine: boolean; children: ReactNode }) {
  return <MineContext.Provider value={mine}>{children}</MineContext.Provider>;
}

/** The tokens' directory and side for the message being drawn, or null (no
 *  mention tokens here). Stable while neither changes. */
export function useChatMentions(): ChatMentionsValue | null {
  const directory = useContext(DirectoryContext);
  const mine = useContext(MineContext);
  return useMemo(() => (directory ? { directory, mine } : null), [directory, mine]);
}

// ── The rehype step ──────────────────────────────────────────────────────

interface Position {
  start?: { offset?: number };
  end?: { offset?: number };
}
interface HastText {
  type: "text";
  value: string;
  position?: Position;
}
interface HastElement {
  type: "element";
  tagName: string;
  properties?: Record<string, unknown>;
  children: HastNode[];
}
type HastNode = HastText | HastElement | { type: string; children?: HastNode[] };

/** Never inside code, a link, or script and style. */
const SKIP_TAGS = new Set(["pre", "code", "a", "script", "style"]);

/** rehype plugin: each mention token in prose becomes a marked span. */
export function rehypeChatMentions(options: ChatMentionsValue) {
  return (tree: { children?: HastNode[] }, file?: { value?: unknown }): void => {
    const source = typeof file?.value === "string" ? file.value : "";
    const walk = (parent: { children?: HastNode[] }): void => {
      const kids = parent.children;
      if (!kids) return;
      const next: HastNode[] = [];
      for (const node of kids) {
        if (node.type === "element") {
          const el = node as HastElement;
          if (!SKIP_TAGS.has(el.tagName)) walk(el);
          next.push(el);
          continue;
        }
        if (node.type !== "text") {
          next.push(node);
          continue;
        }
        const t = node as HastText;
        const from = t.position?.start?.offset;
        const to = t.position?.end?.offset;
        const escaped = source && from !== undefined && to !== undefined ? escapedOffsets(t.value, source.slice(from, to)) : undefined;
        const found = findMentions(t.value, options.directory, { escaped, mine: options.mine });
        if (found.length === 0) {
          next.push(t);
          continue;
        }
        let at = 0;
        for (const m of found) {
          if (m.start > at) next.push({ type: "text", value: t.value.slice(at, m.start) });
          next.push({
            type: "element",
            tagName: "span",
            properties: { dataChatMention: "", ...(m.me ? { dataMentionMe: "" } : {}) },
            children: [{ type: "text", value: m.label }],
          });
          at = m.end;
        }
        if (at < t.value.length) next.push({ type: "text", value: t.value.slice(at) });
      }
      parent.children = next;
    };
    walk(tree);
  };
}
