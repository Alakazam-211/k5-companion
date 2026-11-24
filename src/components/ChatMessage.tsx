// Shared thread body for Thread bubbles, Home chat, project chat and
// tickets. Port of K2 `src/renderer/components/common/ChatMessage.tsx`:
// full-width attributed cards (not left/right bubbles) + GFM markdown.
//
// The chat body follows the thread rendering spec, so one message draws
// the same way as on the desktop:
//   - A single newline is a line break (./chat/chatHardBreaks).
//   - Images never load: each draws as a "🖼︎ name" link (./chat/chatImages).
//   - Links open in the system handler or, on the app's own scheme, in the
//     app; one that can't open draws as plain text (./chat/chatCopy).
//   - Fenced code gets a Copy button (./chat/chatCopy).
//   - Under a FileLinkProvider (the Thread), paths the server confirms are
//     file links (./chat/fileLinks); under a ChatMentionsProvider (Home
//     chat), mention tokens are drawn (./chat/chatMentions); under a
//     ThreadRefProvider (an agent's Thread), a `#N` that names one of its
//     messages is a link to it (./chat/threadRefs).
//   - Emoji presentation is pinned in prose after parsing
//     (./chat/rehypeEmojiPresentation); a copy of a selection takes the
//     added selectors back out (`onBodyCopy`).

import { memo, useMemo, type ClipboardEvent, type CSSProperties, type ReactNode } from "react";
import remarkGfm from "remark-gfm";
import type { Components, Options } from "react-markdown";
import Markdown from "./Markdown";
import { BalancedTable } from "./BalancedTable";
import { authorTint } from "../lib/authorTint";
import { chatHardBreaks } from "./chat/chatHardBreaks";
import { ChatCodeBlock, ChatLink } from "./chat/chatCopy";
import { ChatImageLink, rehypeChatImages } from "./chat/chatImages";
import { FileLink, rehypeFileLinks, useFileLinkPrefixes } from "./chat/fileLinks";
import { rehypeChatMentions, useChatMentions } from "./chat/chatMentions";
import { ThreadRef, rehypeThreadRefs, useThreadRefsOn } from "./chat/threadRefs";
import { rehypeEmojiPresentation } from "./chat/rehypeEmojiPresentation";
import { stripPresentation } from "../shared/emoji-presentation";

/** One plugin list for every body: a new array each render would rebuild
 *  ReactMarkdown's processor for nothing. */
const REMARK_PLUGINS = [remarkGfm];
/** Images draw as links, then emoji presentation is pinned in prose. */
const REHYPE_PLUGINS: Options["rehypePlugins"] = [rehypeChatImages, rehypeEmojiPresentation];

/** `span` for react-markdown: an image (./chat/chatImages), a file-link
 *  candidate (./chat/fileLinks: a link only under a FileLinkProvider), or a
 *  plain span. */
function ChatSpan(props: Record<string, unknown> & { children?: ReactNode }) {
  const { children } = props;
  // Everything but react-markdown's `node` and the children: the span's own.
  const rest: Record<string, unknown> = { ...props };
  delete rest.node;
  delete rest.children;
  const src = rest["data-chat-image"];
  if (typeof src === "string") {
    const alt = rest["data-chat-image-alt"];
    return (
      <ChatImageLink src={src} alt={typeof alt === "string" ? alt : ""}>
        {children}
      </ChatImageLink>
    );
  }
  const threadRef = rest["data-thread-ref-seq"];
  if (typeof threadRef === "string" && /^\d+$/.test(threadRef)) {
    return <ThreadRef seq={Number(threadRef)}>{children}</ThreadRef>;
  }
  const candidate = rest["data-k2-file-candidate"];
  if (typeof candidate === "string") {
    const line = Number(rest["data-k2-file-line"]) || undefined;
    const col = Number(rest["data-k2-file-col"]) || undefined;
    return (
      <FileLink path={candidate} line={line} col={col}>
        {children}
      </FileLink>
    );
  }
  return <span {...(rest as Record<string, string>)}>{children}</span>;
}

/** Tables get column widths that make them as short as possible; code
 *  blocks a Copy button; links open (or draw as text); spans carry images
 *  and file links. */
const COMPONENTS: Components = {
  table: BalancedTable as Components["table"],
  pre: ChatCodeBlock as Components["pre"],
  a: ChatLink as Components["a"],
  span: ChatSpan as Components["span"],
};

/** A copy of a selection that holds drawn emoji selectors puts the text as
 *  sent on the clipboard, plain text only (the HTML flavour would carry the
 *  selectors). Anything else copies as the webview does. */
function onBodyCopy(e: ClipboardEvent<HTMLDivElement>) {
  const sel = window.getSelection?.();
  if (!sel || sel.isCollapsed) return;
  const text = sel.toString();
  const plain = stripPresentation(text);
  if (plain === text) return;
  e.preventDefault();
  e.clipboardData.setData("text/plain", plain);
}

/** A message body. Memoized: the markdown is parsed again only when its
 *  text (or its file-link or mention setting) changes, not on every
 *  re-render of the list around it (typing, the keyboard, activity
 *  frames). Pass a stable `style` object to skip the re-render altogether. */
export const ChatMessageBody = memo(function ChatMessageBody({
  text,
  className = "",
  style,
}: {
  text: string;
  className?: string;
  style?: CSSProperties;
}) {
  const fileLinks = useFileLinkPrefixes();
  const mentions = useChatMentions();
  const threadRefs = useThreadRefsOn();
  // Images, then file links (an image's source may be a workspace path),
  // mention tokens and `#N` references (never inside the ones before), then
  // emoji, so that step can leave a path's text as sent.
  const rehypePlugins = useMemo<Options["rehypePlugins"]>(() => {
    if (!fileLinks.enabled && !mentions && !threadRefs) return REHYPE_PLUGINS;
    return [
      rehypeChatImages,
      ...(fileLinks.enabled ? [[rehypeFileLinks, { prefixes: fileLinks.prefixes }] as const] : []),
      ...(mentions ? [[rehypeChatMentions, mentions] as const] : []),
      ...(threadRefs ? [rehypeThreadRefs] : []),
      rehypeEmojiPresentation,
    ] as Options["rehypePlugins"];
  }, [fileLinks.enabled, fileLinks.prefixes, mentions, threadRefs]);
  const body = useMemo(
    () => (
      <Markdown remarkPlugins={REMARK_PLUGINS} rehypePlugins={rehypePlugins} components={COMPONENTS}>
        {chatHardBreaks(text)}
      </Markdown>
    ),
    [text, rehypePlugins]
  );
  return (
    <div className={`markdown-content chat-markdown ${className}`.trim()} style={style} onCopy={onBodyCopy}>
      {body}
    </div>
  );
});

export function ChatMessage({
  author,
  isOwner,
  timeLabel,
  body,
  footer,
  /** Stable key for the per-person wash (the stored author, not "You"). */
  tintKey,
}: {
  author: string;
  isOwner: boolean;
  timeLabel: string;
  body: string;
  footer?: ReactNode;
  tintKey?: string;
}) {
  const tint = authorTint(tintKey ?? author, isOwner);
  return (
    <div
      className="flex flex-col border"
      style={{
        background: tint.background,
        borderColor: tint.border,
        padding: "12px 16px 14px",
      }}
    >
      <div className="flex items-baseline gap-2 min-w-0" style={{ marginBottom: 8 }}>
        <span
          className="text-[12px] font-semibold truncate"
          style={{ color: tint.name }}
        >
          {author}
        </span>
        <span className="text-[10px] text-[var(--color-text-muted)] tabular-nums shrink-0">
          {timeLabel}
        </span>
      </div>
      <ChatMessageBody text={body} className="text-[var(--color-text-primary)]" />
      {footer ? <div style={{ marginTop: 8 }}>{footer}</div> : null}
    </div>
  );
}
