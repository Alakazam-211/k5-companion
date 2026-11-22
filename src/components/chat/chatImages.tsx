// Images in chat markdown never load (thread rendering spec §3, a hard
// rule). A remote image is a tracking pixel: it tells the sender when and
// where the message was read. So `![alt](url)` draws as a link,
// "🖼︎ <alt or file name>", that opens the URL the way any chat link does
// (./chatCopy), and nothing is fetched. No setting turns this off.
//   - A `data:` source is emptied by the markdown URL transform: the label
//     draws as plain text.
//   - Under a FileLinkProvider (the Thread), an image that points at a
//     workspace path (`./shot.png`, `/abs/shot.png`) is a file-link candidate
//     (./fileLinks). Once the server confirms it, it draws as a file link
//     that opens in the file viewer; until then, and if it's refused, it
//     follows the rule above.

import { createContext, useContext, type ReactNode } from "react";
import { ChatLink } from "./chatCopy";
import { safeUrlTransform } from "../Markdown";

/** The picture glyph, pinned to text presentation. */
const PICTURE = "\u{1F5BC}︎";

interface HastElement {
  type: "element";
  tagName: string;
  properties?: Record<string, unknown>;
  children: HastNode[];
}
type HastNode = HastElement | { type: string; value?: string; children?: HastNode[] };

/** The last path segment of `src` (no query or fragment), decoded. */
export function imageFileName(src: string): string {
  const path = src.split(/[?#]/)[0];
  const seg = path.split("/").filter(Boolean).pop() ?? "";
  if (/^[a-z][a-z0-9+.-]*:$/i.test(seg)) return "";
  try {
    return decodeURIComponent(seg);
  } catch {
    return seg;
  }
}

/** What an image draws as: "🖼︎ " and its alt text, else its file name. */
export function imageLabel(src: string, alt: string): string {
  return `${PICTURE} ${alt.trim() || imageFileName(src) || "image"}`;
}

function stringProp(v: unknown): string {
  return typeof v === "string" ? v : "";
}

/** rehype plugin: every `img` becomes a marked span holding its label. */
export function rehypeChatImages() {
  return (tree: { children?: HastNode[] }): void => {
    const walk = (parent: { children?: HastNode[] }): void => {
      const kids = parent.children;
      if (!kids) return;
      for (let i = 0; i < kids.length; i++) {
        const node = kids[i];
        if (node.type !== "element") continue;
        const el = node as HastElement;
        if (el.tagName === "img") {
          // The markdown URL transform runs after rehype: apply it here.
          const src = safeUrlTransform(stringProp(el.properties?.src));
          const alt = stringProp(el.properties?.alt);
          kids[i] = {
            type: "element",
            tagName: "span",
            properties: { dataChatImage: src, dataChatImageAlt: alt },
            children: [{ type: "text", value: imageLabel(src, alt) }],
          };
          continue;
        }
        walk(el);
      }
    };
    walk(tree);
  };
}

/** True inside a confirmed file link: an image there is the link's label. */
export const InsideFileLinkContext = createContext(false);

/** The drawn image: its label as a chat link to its URL (plain text when
 *  the URL can't open), or just the label inside a confirmed file link. */
export function ChatImageLink({ src, alt, children }: { src: string; alt: string; children?: ReactNode }) {
  const inFileLink = useContext(InsideFileLinkContext);
  if (inFileLink) return <>{children}</>;
  return (
    <span data-chat-image={src} data-chat-image-alt={alt}>
      <ChatLink href={src}>{children}</ChatLink>
    </span>
  );
}
