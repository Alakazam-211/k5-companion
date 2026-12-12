import type { ThreadMessage } from "./threadModel";
import type { LinkPreviewIntent } from "../api/linkPreviewPure";
import type { ThreadAttachment } from "../api/threadAttachmentPure";
import { dedentReplyWords, parseThreadReply, threadReplyWords } from "./threadReply";

/** A Thread send the user tapped but the server has not confirmed yet
 *  (iMessage-style optimistic bubble). Lives beside `thread`, never in
 *  it: `thread` stays server truth, so a re-read or a socket echo cannot
 *  drop or double it. A failed one stays until it is retried, put back
 *  into the composer, or lands after all. */
export type OutgoingMessage = {
  /** Temp id (`local-…`); never a server id. */
  localId: string;
  /** The room it was typed in (`threadRoomKey`). Shown only there. */
  roomKey: string;
  /** What was typed (the caption when files ride along). */
  text: string;
  /** Files picked with it, kept for retry and for putting back. */
  files: File[];
  /** Uploaded path per file (index-aligned); null = not uploaded yet. */
  paths: (string | null)[];
  attachWorkspace: string | null;
  attachDir: string | null;
  /** `queued`: typed while its server was down; goes out on its own once
   *  the server is back (auto reconnect, `sendQueue.ts`). */
  status: "sending" | "failed" | "queued";
  error: string | null;
  /** Unix seconds when Send was tapped. */
  at: number;
  /** Thread ids on screen when Send was tapped: an echo is a NEW id. */
  beforeIds: string[];
  /** The body actually POSTed (caption + paths), once known. */
  body: string | null;
  /** The server's id for it, once the POST answered. */
  serverId: string | null;
  /** K2 0.46.8 `post-idempotency-v1`: one id for every try of this send,
   *  so a retry after a lost answer never posts twice (the server answers
   *  `duplicate:true` with the stored item). */
  clientMsgId?: string;
  /** A Voice & Chat only login's post K2 did not take for one of its
   *  limits (`agent_busy`, `rate_limited`, `daily_limit`, `too_large`…):
   *  the words go back into the composer (api/shared, zen/sharedChat). */
  sharedCode?: string;
  /** A reply: the replied-to seq (a part reply only with `replyQuote`).
   *  `text` keeps the reply's text
   *  (the bubble draws its quote strip from it); a server with
   *  `thread-reply-to-v1` is sent the words and this seq instead. */
  replyTo?: number;
  /** A reply to part of the message: the selected words, once the phone
   *  checked they are in the target's quotable words (`quoteInTarget`).
   *  Sent as `replyQuote` beside `replyTo` (rev 2). */
  replyQuote?: string;
  /** The replied-to message was not found (or was deleted) when posted:
   *  `text` is the words alone now, and they go back into the composer. */
  replyGone?: true;
  /** K2 0.46.19 `link-preview-v1`: the card the composer showed for the
   *  first URL, or that URL to fetch on Send (capped). Once resolved it is
   *  the card (or gone), so a retry never fetches again. */
  linkPreview?: LinkPreviewIntent;
  /** Retry on a "Not delivered" message: that message's id (deliveryState).
   *  The failed one stays; this is a new message. */
  resendOf?: string;
  /** Its files, already in the agent's workspace: posted by their paths. */
  sentFiles?: ThreadAttachment[];
};

/** The room an outgoing message belongs to: server + project group or addr. */
export function threadRoomKey(
  serverId: string | null | undefined,
  groupId: string | null | undefined,
  addr: string | null | undefined
): string {
  const g = (groupId || "").trim();
  return `${serverId || ""}|${g ? `g:${g}` : `t:${(addr || "").trim()}`}`;
}

/** A send's idempotency id: 32 hex chars (inside the server's 1–64
 *  `[A-Za-z0-9_-]`). */
export function newClientMsgId(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID().replace(/-/g, "");
    }
  } catch {
    /* fall through */
  }
  let out = "";
  for (let i = 0; i < 32; i++) out += Math.floor(Math.random() * 16).toString(16);
  return out;
}

let nextLocal = 0;
export function newLocalId(): string {
  nextLocal += 1;
  return `local-${Date.now().toString(36)}-${nextLocal}`;
}

/** The server message this send became, once it shows up in the thread
 *  (POST answer, socket echo or a re-read): by server id when known, else
 *  a new message of mine with the same body. Null = not landed yet. */
export function landedId(o: OutgoingMessage, thread: ThreadMessage[]): string | null {
  if (o.serverId && thread.some((m) => m.id === o.serverId)) return o.serverId;
  const body = (o.body || "").trim();
  if (!body) return null;
  const before = new Set(o.beforeIds);
  const hit = thread.find((m) => m.mine && !before.has(m.id) && sentAs(m, body, o.replyTo));
  return hit ? hit.id : null;
}

/** Is `m` the server's copy of a send of `body`? The same text, or (a
 *  `replyTo` send) a reply to the same seq whose words are the same: the
 *  server wrote its own header and quote, and indented the words. */
export function sentAs(m: ThreadMessage, body: string, replyTo?: number | null): boolean {
  const text = (m.text || "").trim();
  if (text === body.trim()) return true;
  if (!replyTo || m.replyTo?.seq !== replyTo) return false;
  const got = parseThreadReply(text);
  return !!got && dedentReplyWords(got.rest).trim() === threadReplyWords(body);
}

/** Has this send already shown up in the server's thread? */
export function hasLanded(o: OutgoingMessage, thread: ThreadMessage[]): boolean {
  return landedId(o, thread) != null;
}

/** `landedKeys` key: a server message id within its room. */
export function landedKey(roomKey: string, messageId: string): string {
  return `${roomKey}\n${messageId}`;
}

/** How many landed sends keep their row key (only the recent ones matter:
 *  the swap happens once, right after Send). */
export const LANDED_KEYS_MAX = 64;

/** Remember that `messageId` in `roomKey` is the send `localId`, so its row
 *  keeps the optimistic bubble's React key (and DOM node) after the
 *  outbox entry is gone. Oldest entries fall off past the cap. */
export function rememberLanded(
  keys: Record<string, string>,
  roomKey: string,
  messageId: string | null | undefined,
  localId: string
): Record<string, string> {
  if (!messageId) return keys;
  const k = landedKey(roomKey, messageId);
  if (keys[k] === localId) return keys;
  const entries = Object.entries(keys).filter(([key]) => key !== k);
  entries.push([k, localId]);
  return Object.fromEntries(entries.slice(-LANDED_KEYS_MAX));
}

/** Row keys for the thread's messages that began as a send in this room:
 *  server id → the send's `localId`. Covers an echo that landed while its
 *  outbox entry is still there and one whose entry was already dropped
 *  (`landed`). A send's bubble is then one element from tap to delivered:
 *  no remount, never two of it, never none. */
export function landedRowKeys(
  outbox: OutgoingMessage[],
  thread: ThreadMessage[],
  roomKey: string,
  landed: Record<string, string>
): Map<string, string> {
  const keys = new Map<string, string>();
  for (const m of thread) {
    const local = m.id ? landed[landedKey(roomKey, m.id)] : undefined;
    if (local) keys.set(m.id, local);
  }
  for (const o of outbox) {
    if (o.roomKey !== roomKey) continue;
    const id = landedId(o, thread);
    if (id) keys.set(id, o.localId);
  }
  return keys;
}

/** The optimistic bubbles to draw in this room: its own, minus any the
 *  thread already shows (so a send is exactly one bubble). */
export function visibleOutgoing(
  outbox: OutgoingMessage[],
  thread: ThreadMessage[],
  roomKey: string
): OutgoingMessage[] {
  return outbox.filter((o) => o.roomKey === roomKey && !hasLanded(o, thread));
}

/** A send in flight in this room (the double-send guard). */
export function sendInFlight(
  outbox: OutgoingMessage[],
  thread: ThreadMessage[],
  roomKey: string
): boolean {
  return visibleOutgoing(outbox, thread, roomKey).some((o) => o.status === "sending");
}

/** The bubble shape for an outgoing message. */
export function outgoingBubble(o: OutgoingMessage): ThreadMessage {
  return {
    id: o.localId,
    seq: null,
    text: o.text,
    from: "owner",
    at: o.at,
    mine: true,
    kind: "text",
    choice: null,
    pending: o.status === "sending" || o.status === "queued",
    failed: o.status === "failed",
    ...(o.linkPreview?.kind === "card" ? { linkPreview: o.linkPreview.preview } : null),
    ...(o.sentFiles?.length ? { files: o.sentFiles } : null),
  };
}
