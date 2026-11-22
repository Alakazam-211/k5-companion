// Code blocks and links in chat markdown (Thread bubbles, project chat,
// tickets, Home chat: everything that renders through `ChatMessageBody`).
//   - A fenced code block gets a Copy button at its top right, always
//     visible (touch has no hover). Drawn small, its hit area is 44pt
//     (`.chat-md-copy::before` in index.css). It copies the block's raw
//     text: no fence, and the one trailing newline markdown adds to every
//     block trimmed. "Copied" shows for about 1.5s.
//   - A link opens in the system handler (http, https, mailto, tel), or in
//     the app for its own scheme (lib/appDeepLink). A link that can't open
//     (any other scheme, an emptied `javascript:`/`data:`/`vbscript:` href,
//     a relative one) draws as plain text, not a link: it shouldn't look
//     tappable.

import { useCallback, useEffect, useRef, useState, type HTMLAttributes, type AnchorHTMLAttributes, type MouseEvent, type ReactNode } from "react";
import { copyPlainText } from "../../lib/clipboard";
import { openExternal } from "../../lib/openExternal";
import { isAppDeepLink, openAppDeepLink } from "../../lib/appDeepLink";
import { isWebUrl } from "../../zen/chatLinks";

/** How long the button says "Copied". */
export const COPIED_MS = 1500;

/** The text a code block's Copy puts on the clipboard: the code as written,
 *  minus the single trailing newline markdown ends every block with. */
export function codeBlockCopyText(raw: string): string {
  return raw.endsWith("\n") ? raw.slice(0, -1) : raw;
}

interface HastLike {
  type?: string;
  value?: unknown;
  children?: unknown;
}

/** The plain text under a hast node (the `<pre>` react-markdown hands us). */
export function hastText(node: unknown): string {
  if (!node || typeof node !== "object") return "";
  const n = node as HastLike;
  if (n.type === "text" && typeof n.value === "string") return n.value;
  if (!Array.isArray(n.children)) return "";
  let out = "";
  for (const child of n.children) out += hastText(child);
  return out;
}

/** Copy `text`, then report "copied" for a moment. */
function useCopied(): [boolean, (text: string) => void] {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    []
  );
  const copy = useCallback((text: string) => {
    void copyPlainText(text).then(
      () => {
        setCopied(true);
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(false), COPIED_MS);
      },
      () => {}
    );
  }, []);
  return [copied, copy];
}

/** `pre` for react-markdown: the block plus its Copy button. */
export function ChatCodeBlock({
  node,
  children,
  ...props
}: { node?: unknown; children?: ReactNode } & HTMLAttributes<HTMLPreElement>) {
  const [copied, copy] = useCopied();
  return (
    <div className="chat-md-code" data-chat-code="">
      <pre {...props}>{children}</pre>
      <button
        type="button"
        className="chat-md-copy"
        data-chat-copy="code"
        data-copied={copied ? "" : undefined}
        aria-label={copied ? "Copied" : "Copy code"}
        // A tap here is not a press on the bubble (its hold menu).
        onPointerDown={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          copy(codeBlockCopyText(hastText(node)));
        }}
      >
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

/** What a chat link does: open outside the app (http, https, mailto, tel),
 *  open inside it (the app's own scheme), or nothing (it draws as text). */
export function chatLinkKind(href: string): "external" | "app" | null {
  const h = href.trim();
  if (!h) return null;
  if (isWebUrl(h)) return "external";
  if (isAppDeepLink(h)) return "app";
  return null;
}

/** `a` for react-markdown: the link, or its text when it can't open. */
export function ChatLink({
  node: _node,
  children,
  ...props
}: { node?: unknown; children?: ReactNode } & AnchorHTMLAttributes<HTMLAnchorElement>) {
  const href = typeof props.href === "string" ? props.href : "";
  const kind = chatLinkKind(href);
  if (!kind) return <>{children}</>;
  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (kind === "app") openAppDeepLink(href);
    else void openExternal(href);
  };
  return (
    <a href={href} title={props.title} onClick={onClick} rel="noopener noreferrer" data-chat-link="" data-testid="chat-web-link">
      {children}
    </a>
  );
}
