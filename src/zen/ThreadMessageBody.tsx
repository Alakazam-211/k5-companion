import { createContext, memo, useContext, useMemo, type CSSProperties, type ReactNode } from "react";
import { ChatMessageBody } from "../components/ChatMessage";
import { presentEmoji } from "../shared/emoji-presentation";
import { ReplyIcon } from "./icons";
import { useFittedLine } from "./ThreadReplyBar";
import { parseThreadReply, threadReplyFirstLine, type ParsedThreadReply } from "./threadReply";
import type { ThreadReplyRef } from "./threadModel";

// A Thread message's words (thread rendering spec §6). A reply (`↩ #N
// name:` + quote, the desktop's wire format) is read off the raw text first
// and draws as a one-line strip above the words:
//   - a reply arrow (an SVG, not the ↩ character);
//   - `from:` (or `from (part):`), at most 55% of the width;
//   - the quote's first non-blank line, cut at whole words, then "…";
//   - a 2px bar in the text colour, at 0.82em of the bubble's text size
//     (so it follows Settings → Text Size).
// Tapping the strip jumps to the quoted message (loading older pages if it
// isn't loaded: ThreadPane's focus seq): the doc's `replyTo.seq` (K2
// thread-reply-to-v1) when it has one, else the header's `#N`. Its hit
// area is at least 44pt (`.thread-reply-strip::before` in index.css),
// while it draws small.

/** Jump to the quoted message by its seq; ThreadPane provides it. */
export const ThreadReplyJumpContext = createContext<((seq: number) => void) | null>(null);

/** The strip's text size: 0.82 of the bubble's. */
function stripFontSize(bodyFontSize: string | number | undefined): string {
  if (typeof bodyFontSize === "number") return `${bodyFontSize * 0.82}px`;
  return bodyFontSize ? `calc(${bodyFontSize} * 0.82)` : "0.82em";
}

export const ThreadReplyStrip = memo(function ThreadReplyStrip({
  reply,
  fontSize,
}: {
  reply: Pick<ParsedThreadReply, "seq" | "part" | "from" | "quote">;
  fontSize?: string | number;
}) {
  const jump = useContext(ThreadReplyJumpContext);
  const line = threadReplyFirstLine(reply.quote);
  const fitted = useFittedLine(line);
  const canJump = !!jump && reply.seq > 0;
  // Read aloud, a part reply says so ("part of").
  const said = reply.part ? `Reply to part of ${reply.from}` : `Reply to ${reply.from}`;
  const go = () => {
    if (canJump && jump) jump(reply.seq);
  };
  return (
    <div
      className="thread-reply-strip flex items-center gap-1.5 min-w-0"
      data-thread-reply-quote=""
      data-reply-seq={reply.seq > 0 ? reply.seq : undefined}
      data-reply-part={reply.part ? "true" : undefined}
      data-testid="reply-quote"
      role={canJump ? "button" : undefined}
      tabIndex={canJump ? 0 : undefined}
      aria-label={canJump ? `${said}: ${line}. Show the original` : undefined}
      onClick={
        canJump
          ? (e) => {
              e.stopPropagation();
              go();
            }
          : undefined
      }
      onKeyDown={
        canJump
          ? (e) => {
              if (e.key !== "Enter" && e.key !== " ") return;
              e.preventDefault();
              go();
            }
          : undefined
      }
      style={{ fontSize: stripFontSize(fontSize), lineHeight: 1.4 }}
    >
      <ReplyIcon size={12} strokeWidth={2} className="shrink-0" style={{ width: "1em", height: "1em" }} />
      <span data-reply-quote-who="" className="min-w-0 shrink-0 truncate" style={{ maxWidth: "55%" }}>
        {reply.part ? `${reply.from} (part): ` : `${reply.from}: `}
      </span>
      {/* The slot's natural width is the whole line (a hidden, zero-height
          ::before holds it), never the cut text: a short reply grows the
          bubble up to its max width before the line is cut. */}
      <span
        data-reply-quote-text=""
        data-reply-quote-line={line}
        ref={fitted.ref}
        className="thread-reply-line min-w-0 flex-1 overflow-hidden"
      >
        {presentEmoji(fitted.text)}
      </span>
    </div>
  );
});

/** A message's words, with its reply strip when it is a reply. The strip
 *  sits outside `wrapBody` (the bubble's See more fold), so it never folds
 *  and its hit area isn't clipped by the fold. */
export function ThreadMessageBody({
  text,
  partial,
  style,
  wrapBody,
  replyTo,
}: {
  text: string;
  /** The doc's `replyTo`: the jump's target over the header's `#N`. */
  replyTo?: ThreadReplyRef | null;
  /** Cut short to fit its push: the rest comes with the server's copy. */
  partial?: boolean;
  /** The markdown body's style (ThreadPane's `bubbleBodyStyle()`). */
  style?: CSSProperties;
  /** Wraps the words (not the strip): the bubble's fold. */
  wrapBody?: (body: ReactNode) => ReactNode;
}) {
  const parsed = useMemo(() => parseThreadReply(text), [text]);
  const replySeq = replyTo?.seq ?? 0;
  const replyPart = replyTo?.part === true;
  const replyQuote = replyTo?.quote ?? "";
  // The doc's replyTo wins: its seq, a part reply (rev 2) and its quote.
  const reply = useMemo(() => {
    if (!parsed || replySeq <= 0) return parsed;
    if (parsed.seq === replySeq && (!replyPart || parsed.part) && !replyQuote) return parsed;
    return {
      ...parsed,
      seq: replySeq,
      part: parsed.part || replyPart,
      quote: replyPart && replyQuote ? replyQuote : parsed.quote,
    };
  }, [parsed, replySeq, replyPart, replyQuote]);
  const words = reply ? reply.rest : text;
  const shown = partial ? `${words.trimEnd()}…` : words;
  const body = shown.trim() ? <ChatMessageBody text={shown} className="!p-0" style={style} /> : null;
  return (
    <>
      {reply ? <ThreadReplyStrip reply={reply} fontSize={style?.fontSize} /> : null}
      {body && wrapBody ? wrapBody(body) : body}
    </>
  );
}
