// Replying to one Thread message, the desktop's format (K2 0.46.7
// prd-thread-message-menu-v1, `src/renderer/lib/thread-reply.ts`, the owner
// 2026-10-30). The reply rides the message TEXT, so every server and agent
// already carries it; agents read message N with `k2 thread <addr> --seq N`:
//
//   ↩ #42 sales:
//   > the quoted words (the whole message up to 600 characters, else its
//   > first 600 and "…"; a selection: exactly the selection)
//
//   the person's own words
//
// A reply to a selection says `↩ part of #42 sales:`. The first desktop
// build's long header (`Replying to Thread message 42 from sales (id …):`)
// still reads back. Keep this file in step with the desktop's.

/** A whole message is quoted in full up to this many characters. */
export const THREAD_REPLY_QUOTE_MAX = 600;

export const THREAD_REPLY_MARK = "↩";

export interface ThreadReplyTarget {
  /** The Thread message's id. */
  id: string;
  /** Its seq in the Thread (0 when unknown: no `#N`). */
  seq: number;
  /** Who wrote it, as the agent knows them (an agent's address, a person's login). */
  from: string;
  /** The quoted words: the message's text, or the selected piece. */
  text: string;
  /** A reply to a selected piece of the message. */
  part: boolean;
}

export function threadReplyQuote(target: Pick<ThreadReplyTarget, "text" | "part">): string {
  const text = target.text.replace(/\r\n?/g, "\n").replace(/^\s*\n/, "").replace(/\s+$/, "");
  if (target.part) return text;
  const chars = Array.from(text);
  if (chars.length <= THREAD_REPLY_QUOTE_MAX) return text;
  return `${chars.slice(0, THREAD_REPLY_QUOTE_MAX).join("").trimEnd()}…`;
}

/** `↩ #42 sales:`, `↩ part of #42 sales:`. */
export function threadReplyHeader(target: Pick<ThreadReplyTarget, "seq" | "from" | "part">): string {
  const part = target.part ? "part of " : "";
  const num = target.seq > 0 ? `#${target.seq} ` : "";
  const from = target.from.trim().replace(/\s+/g, " ") || "someone";
  return `${THREAD_REPLY_MARK} ${part}${num}${from}:`;
}

/** The text a reply sends: the marker line, the quote as `> ` lines, a
 *  blank line, then the person's words (none: the quote alone). */
export function formatThreadReply(target: ThreadReplyTarget, text: string): string {
  const quote = threadReplyQuote(target)
    .split("\n")
    .map((l) => (l ? `> ${l}` : ">"))
    .join("\n");
  const words = text.trim();
  return `${threadReplyHeader(target)}\n${quote}${words ? `\n\n${words}` : ""}`;
}

export interface ParsedThreadReply {
  part: boolean;
  /** 0 when the reply named no `#N`. */
  seq: number;
  from: string;
  /** Only the first desktop build's long header carried it ("" otherwise). */
  id: string;
  /** The quoted words (the `> ` taken off). */
  quote: string;
  /** The person's own words after the quote. */
  rest: string;
}

const MARK_HEADER = /^↩ (part of )?(?:#(\d+) )?(.+):$/;
const LONG_HEADER =
  /^Replying to (part of )?Thread message(?: (\d+))? from (.+?) \(id ([^\s;()]+)(?:; read it whole: k2 thread .+? --before-seq \d+ --limit 1)?\):$/;

function readHeader(line: string): { part: boolean; seq: number; from: string; id: string } | null {
  const m = MARK_HEADER.exec(line);
  if (m) return { part: !!m[1], seq: m[2] ? Number(m[2]) : 0, from: m[3], id: "" };
  const l = LONG_HEADER.exec(line);
  if (l) return { part: !!l[1], seq: l[2] ? Number(l[2]) : 0, from: l[3], id: l[4] };
  return null;
}

/** The reply at the start of `body`, else null (any other message). */
export function parseThreadReply(body: string): ParsedThreadReply | null {
  if (!body.startsWith(`${THREAD_REPLY_MARK} `) && !body.startsWith("Replying to ")) return null;
  const lines = body.replace(/\r\n?/g, "\n").split("\n");
  const head = readHeader(lines[0]);
  if (!head) return null;
  let i = 1;
  const quoted: string[] = [];
  while (i < lines.length && (lines[i] === ">" || lines[i].startsWith("> "))) {
    quoted.push(lines[i] === ">" ? "" : lines[i].slice(2));
    i += 1;
  }
  if (quoted.length === 0) return null;
  if (i < lines.length && lines[i] === "") i += 1;
  return { ...head, quote: quoted.join("\n"), rest: lines.slice(i).join("\n") };
}

/** The first non-blank line of `text` (the chip's and the quote line's preview). */
export function threadReplyFirstLine(text: string): string {
  return text.split("\n").find((l) => l.trim())?.trim() ?? "";
}

// ── thread-reply-to-v1 (K2 0.46.18) ──────────────────────────────────────
//
// On a server that lists `thread-reply-to-v1`, a whole-message reply posts
// only the person's words plus `replyTo: N`, and the server writes the
// header and quote itself (each line of the words indented two spaces).
// Rev 2: a reply to part of a message adds `replyQuote` (the selected
// words); K2 squashes whitespace on both sides and takes it only when it
// is a substring of the target's quotable words as stored (raw markdown),
// else 400 `reply_quote_not_in_target`. The phone checks first
// (`quoteInTarget`); a selection that isn't there (say, across rendered
// markdown) keeps the text format above, with no `replyTo`.

export const FEATURE_THREAD_REPLY_TO = "thread-reply-to-v1" as const;

/** The post's error codes when the replied-to message can't be found. */
export const REPLY_GONE_CODES: ReadonlySet<string> = new Set(["reply_not_found", "reply_deleted"]);

/** What the composer says when the replied-to message is gone. */
export const REPLY_GONE_TEXT = "That message is gone";

/** `text` with any leading reply-header lines taken off (the server
 *  refuses words that start with `↩` while `replyTo` is set). */
export function stripReplyHeaderLines(text: string): string {
  let t = text.replace(/\r\n?/g, "\n").trim();
  while (t.startsWith(THREAD_REPLY_MARK)) {
    const nl = t.indexOf("\n");
    t = nl < 0 ? "" : t.slice(nl + 1).trim();
  }
  return t;
}

/** The person's own words of a reply's text: after the header, the quote
 *  and the blank line. Text that is no reply comes back as it is (with any
 *  stray header line taken off). */
export function threadReplyWords(text: string): string {
  const reply = parseThreadReply(text.trim());
  return stripReplyHeaderLines(reply ? reply.rest : text);
}

/** A server-written reply's words without the two-space lead K2 puts on
 *  each line (only when every non-blank line has it). */
export function dedentReplyWords(rest: string): string {
  const lines = rest.split("\n");
  if (!lines.some((l) => l.trim()) || !lines.every((l) => !l.trim() || l.startsWith("  "))) return rest;
  return lines.map((l) => (l.startsWith("  ") ? l.slice(2) : l)).join("\n");
}

/** The post's error code when `replyQuote` isn't in the target. */
export const REPLY_QUOTE_NOT_IN_TARGET = "reply_quote_not_in_target";

/** K2's squash: every run of whitespace (spaces, line breaks) one space,
 *  trimmed. */
export function squashQuote(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** What a target looks like to the quote check. */
export type QuoteTarget = {
  text: string;
  kind?: string;
  choice?: { prompt?: string | null } | null;
  secret?: { name: string; prompt?: string | null } | null;
};

/** A target's quotable words, as K2 reads them from the stored doc: a
 *  choice card's question, a secret card's prompt (else "Secret NAME"),
 *  else the message's own words (a reply's words without its header and
 *  quote). Raw markdown, as stored. */
export function quotableWords(m: QuoteTarget): string {
  const prompt = m.choice?.prompt?.trim();
  if (m.kind === "choice" && prompt) return m.choice?.prompt ?? "";
  if (m.kind === "secret" && m.secret) {
    return m.secret.prompt?.trim() ? m.secret.prompt : `Secret ${m.secret.name}`;
  }
  if (m.text.startsWith(`${THREAD_REPLY_MARK} `)) {
    const reply = parseThreadReply(m.text);
    if (reply) return reply.rest;
  }
  return m.text;
}

/** Would K2 take `selection` as a part quote of `m`? Squashed, it must be
 *  a non-empty substring of the squashed quotable words. */
export function quoteInTarget(selection: string, m: QuoteTarget): boolean {
  const q = squashQuote(selection);
  return !!q && squashQuote(quotableWords(m)).includes(q);
}

/** What a reply's post sends. */
export type ThreadPostBody = { text: string; replyTo?: number; replyQuote?: string };

/** What `POST /cli/thread/post` sends for `text`, a reply to `replySeq`
 *  (0 / undefined: no reply). With `replyToOn` (the server lists the
 *  feature) a whole-message reply goes as its words and `replyTo`, and a
 *  part reply as its words, `replyTo` and `replyQuote` (only with a
 *  `quote` that passed `quoteInTarget`); otherwise, or with no words left,
 *  the text as typed. */
export function threadPostReply(
  text: string,
  replySeq: number | null | undefined,
  replyToOn: boolean,
  quote?: string | null
): ThreadPostBody {
  const t = text.trim();
  if (!replyToOn || !replySeq || replySeq <= 0) return { text: t };
  const reply = parseThreadReply(t);
  // Only the reply this send was made as.
  if (!reply || reply.seq !== replySeq) return { text: t };
  const q = quote?.trim() ?? "";
  if (reply.part && !q) return { text: t };
  const words = stripReplyHeaderLines(reply.rest);
  if (!words) return { text: t };
  return reply.part ? { text: words, replyTo: replySeq, replyQuote: q } : { text: words, replyTo: replySeq };
}

/** How a reply can go as `replyTo` (thread-reply-to-v1): a whole-message
 *  reply by its seq; a part reply also with its selection, only when the
 *  selection is in the target's quotable words as stored (a selection
 *  across rendered markdown isn't: it stays in the text format). */
export function replyFields(
  reply: ThreadReplyTarget | null,
  thread: readonly (QuoteTarget & { id: string; seq: number | null })[]
): { replyTo?: number; replyQuote?: string } {
  if (!reply || reply.seq <= 0) return {};
  if (!reply.part) return { replyTo: reply.seq };
  const target = thread.find((m) => m.id === reply.id) ?? thread.find((m) => m.seq === reply.seq);
  if (!target || target.seq !== reply.seq || !quoteInTarget(reply.text, target)) return {};
  return { replyTo: reply.seq, replyQuote: reply.text };
}
