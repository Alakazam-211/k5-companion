// Where a Thread message is on its way to the agent (K2
// `thread-delivery-state-v1`). While the agent has a question or a
// permission prompt open, a message sent to it waits; the doc then says so:
//
//   "delivery": {"state": "held_at_prompt", "since": <unix ms>}
//                          "held_in_turn"  the agent is mid-turn (K2
//                                          0.47.7); its line comes after 2s
//                          "in_inbox"   after 24 hours; final
//                          "failed"     final
//
// "in_inbox" and "failed" may say why: "reason", a short plain sentence,
// drawn on a line under the words.
//
// The field is there only while there is something to say: once the message
// was typed in it is gone, and no "delivered" is ever sent. `state` is an
// open set: a state this app doesn't know shows nothing (and still holds
// the receipt back). A change comes as the whole doc again at the same seq
// (a live frame, a read, a delta's `changed`), so a copy without the field
// always clears it: nothing here ever carries an old one over.
//
// Agent Threads only (not project chats, Home chat or tickets), and only on
// a server that lists the feature: without it the field draws nothing.

import { useEffect, useMemo, useReducer, useRef } from "react";
import { create } from "zustand";
import type { ThreadAttachment } from "../api/threadAttachmentPure";
import type { LinkPreviewIntent } from "../api/linkPreviewPure";
import { hasLanded, type OutgoingMessage } from "./outbox";
import type { ThreadMessage } from "./threadModel";
import { dedentReplyWords, parseThreadReply } from "./threadReply";

export const FEATURE_THREAD_DELIVERY_STATE = "thread-delivery-state-v1" as const;

/** `doc.delivery` as read: the state as sent ("" when it has none this app
 *  can read), and when it began (unix ms) if that made sense. */
export type ThreadDelivery = { state: string; since: number | null; reason?: string };

/** The longest `reason` drawn (the server's own limit). */
export const REASON_MAX = 200;

/** `reason` as one plain line, or undefined. Only a final state has one. */
function reasonOf(state: string, raw: unknown): string | undefined {
  if ((state !== "failed" && state !== "in_inbox") || typeof raw !== "string") return undefined;
  // Line breaks and spaces as one space; no control or text-direction marks.
  const line = raw.slice(0, REASON_MAX * 4).replace(/\s+/g, " ").replace(/[\p{Cc}\p{Cf}]/gu, "").trim();
  const chars = Array.from(line);
  return (chars.length > REASON_MAX ? `${chars.slice(0, REASON_MAX - 1).join("").trimEnd()}…` : line) || undefined;
}

/** The states with a line. */
export type DeliveryLine = "held_at_prompt" | "held_in_turn" | "in_inbox" | "failed";

export const DELIVERY_WORDS: Readonly<Record<DeliveryLine, string>> = {
  held_at_prompt: "Waiting: the agent has a question open",
  held_in_turn: "Waiting: the agent is still working",
  in_inbox: "In the agent's inbox",
  failed: "Not delivered",
};

/** The last moment a JS Date can hold (ms). */
const MAX_DATE_MS = 8.64e15;

/** `doc.delivery`, read defensively. Absent, null or not an object: null
 *  (nothing to say). An object without a usable state is kept as "". */
export function parseThreadDelivery(raw: unknown): ThreadDelivery | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as { state?: unknown; since?: unknown; reason?: unknown };
  const state = typeof r.state === "string" ? r.state.trim().slice(0, 64) : "";
  const since =
    typeof r.since === "number" && Number.isFinite(r.since) && r.since > 0 && r.since <= MAX_DATE_MS ? r.since : null;
  const reason = reasonOf(state, r.reason);
  return { state, since, ...(reason ? { reason } : {}) };
}

export function sameDelivery(a: ThreadDelivery | undefined, b: ThreadDelivery | undefined): boolean {
  return (a?.state ?? null) === (b?.state ?? null) && (a?.since ?? null) === (b?.since ?? null) && a?.reason === b?.reason;
}

/** The line a message's state has, or null (none, or one not known here). */
export function deliveryLineOf(d: ThreadDelivery | null | undefined): DeliveryLine | null {
  const s = d?.state;
  return s === "held_at_prompt" || s === "held_in_turn" || s === "in_inbox" || s === "failed" ? s : null;
}

// ── Merging ──────────────────────────────────────────────────────────────

/** Take a message's delivery from `held` (its field, or its absence). */
function withDeliveryOf(m: ThreadMessage, held: ThreadMessage): ThreadMessage {
  if (sameDelivery(m.delivery, held.delivery)) return m;
  const next = { ...m };
  if (held.delivery) next.delivery = held.delivery;
  else delete next.delivery;
  return next;
}

/** A read's messages (`next`) against the live frames that came in while it
 *  ran (`arrivedLive`, on screen in `current`). The answer may have been
 *  taken before a frame, so it must not put back a "Waiting" the frame just
 *  cleared: the frame's delivery stands. (Were the answer the newer one,
 *  its own frame follows and says so.) Same array when nothing changes. */
export function keepLiveDelivery(
  current: readonly ThreadMessage[],
  next: ThreadMessage[],
  arrivedLive: ReadonlySet<string> | undefined
): ThreadMessage[] {
  if (!arrivedLive?.size) return next;
  const live = new Map(current.filter((m) => m.id && arrivedLive.has(m.id)).map((m) => [m.id, m]));
  if (!live.size) return next;
  let changed = false;
  const out = next.map((m) => {
    const held = m.id ? live.get(m.id) : undefined;
    const kept = held && !held.deleted && !m.deleted ? withDeliveryOf(m, held) : m;
    if (kept !== m) changed = true;
    return kept;
  });
  return changed ? out : next;
}

/** A held message older than a newest-page read: the read says nothing
 *  about it, and a change it missed is never sent again once the cursor
 *  moves on. "Waiting" is only for now, so it isn't kept on trust; the
 *  final states stay. */
export function dropUnconfirmedWait(m: ThreadMessage): ThreadMessage {
  if (m.delivery?.state !== "held_at_prompt" && m.delivery?.state !== "held_in_turn") return m;
  const next = { ...m };
  delete next.delivery;
  return next;
}

// ── held_in_turn: no line for a quick turn ───────────────────────────────

/** How long a message has waited for a turn before it says so. */
export const TURN_WAIT_MS = 2000;

/** When each held_in_turn message may have its line (id → ms, this
 *  device's clock): once this app has had the state for TURN_WAIT_MS, or
 *  `since` is that old already (a chat just opened, a phone that woke up).
 *  A server whose clock is off can't hide it longer than that. */
export function turnWaits(
  prev: ReadonlyMap<string, number>,
  thread: readonly ThreadMessage[],
  now: number
): ReadonlyMap<string, number> {
  const out = new Map<string, number>();
  for (const m of thread) {
    if (!m.id || m.delivery?.state !== "held_in_turn") continue;
    const had = prev.get(m.id) ?? now + TURN_WAIT_MS;
    const since = m.delivery.since;
    out.set(m.id, since === null ? had : Math.min(had, since + TURN_WAIT_MS));
  }
  return out;
}

const NO_WAITS: ReadonlyMap<string, number> = new Map();

/** `thread` as its lines are drawn and said: a message held for a turn
 *  under TURN_WAIT_MS has a state without words. It still has one, so
 *  neither "Delivered" nor "Read" shows meanwhile. Same array when no
 *  message is in that wait. */
export function useDeliveryThread(chat: string, on: boolean, thread: ThreadMessage[]): ThreadMessage[] {
  const last = useRef<{ chat: string; waits: ReadonlyMap<string, number> }>({ chat, waits: NO_WAITS });
  const [tick, again] = useReducer((n: number) => n + 1, 0);
  const waits = useMemo(
    () => (on ? turnWaits(last.current.chat === chat ? last.current.waits : NO_WAITS, thread, Date.now()) : NO_WAITS),
    [chat, on, thread]
  );
  useEffect(() => {
    last.current = { chat, waits };
  }, [chat, waits]);
  useEffect(() => {
    const now = Date.now();
    const next = Math.min(...Array.from(waits.values()).filter((t) => t > now));
    if (!Number.isFinite(next)) return;
    const t = setTimeout(again, next - now);
    return () => clearTimeout(t);
  }, [waits, tick]);
  return useMemo(() => {
    const now = Date.now();
    const quiet = (m: ThreadMessage) => (waits.get(m.id) ?? 0) > now;
    return thread.some(quiet) ? thread.map((m) => (quiet(m) ? { ...m, delivery: { state: "", since: null } } : m)) : thread;
  }, [thread, waits, tick]);
}

// ── Which rows have a line ───────────────────────────────────────────────

export type DeliveryRowInput = {
  mine: boolean;
  from: string;
  delivery?: ThreadDelivery;
  /** Not drawn at all: never between two messages. */
  hidden?: boolean;
};

/** Each row's line. Messages from one person waiting in a row share one,
 *  under the last of them; another state or reason, or anything else in
 *  between, starts a new one. "Not delivered" is always under its own message. */
export function deliveryLines(rows: readonly DeliveryRowInput[]): (DeliveryLine | null)[] {
  return rows.map((r, i) => {
    const line = r.hidden ? null : deliveryLineOf(r.delivery);
    if (!line || line === "failed") return line;
    let n = i + 1;
    while (n < rows.length && rows[n].hidden) n++;
    const next = rows[n];
    const shared =
      !!next && next.mine === r.mine && (r.mine || next.from === r.from) && deliveryLineOf(next.delivery) === line && next.delivery?.reason === r.delivery?.reason;
    return shared ? null : line;
  });
}

// ── VoiceOver ────────────────────────────────────────────────────────────

/** This person's own messages with a line, and the newest seq held. */
export type DeliverySnapshot = { lines: ReadonlyMap<string, DeliveryLine>; ids: ReadonlySet<string>; newest: number };

export function deliverySnapshot(thread: readonly ThreadMessage[]): DeliverySnapshot {
  const lines = new Map<string, DeliveryLine>();
  const ids = new Set<string>();
  let newest = 0;
  for (const m of thread) {
    if (m.seq != null && m.seq > newest) newest = m.seq;
    if (!m.mine || !m.id) continue;
    ids.add(m.id);
    const line = deliveryLineOf(m.delivery);
    if (line) lines.set(m.id, line);
  }
  return { lines, ids, newest };
}

/** What to say for the step from `prev` to `thread`: each state an own
 *  message just came into, once however many did. An older page loading in
 *  is no change, and a state going away says nothing. */
export function deliveryNews(prev: DeliverySnapshot, thread: readonly ThreadMessage[]): string {
  const said: string[] = [];
  for (const m of thread) {
    const line = m.mine && m.id ? deliveryLineOf(m.delivery) : null;
    if (!line || prev.lines.get(m.id) === line) continue;
    if (!prev.ids.has(m.id) && (m.seq ?? 0) <= prev.newest) continue;
    const why = m.delivery?.reason;
    const words = why ? `${DELIVERY_WORDS[line]}. ${why}` : DELIVERY_WORDS[line];
    if (!said.includes(words)) said.push(words);
  }
  return said.join(". ");
}

// ── Retry on "Not delivered" ─────────────────────────────────────────────

/** What Retry posts: a new message with all of the failed one. */
export type ResendPlan = Pick<OutgoingMessage, "text" | "replyTo" | "replyQuote" | "linkPreview" | "sentFiles">;

/** A failed message of this person's as a new send, or null when this app
 *  can't send all of it again: not plain words, or files that changed, are
 *  gone or can't go as attachments here. */
export function resendPlan(m: ThreadMessage, opts: { filesOn: boolean; linkPreviewOn: boolean }): ResendPlan | null {
  if (!m.mine || deliveryLineOf(m.delivery) !== "failed") return null;
  if (m.kind !== "text" || m.pending || m.failed || m.deleted || m.provisional || m.partial) return null;
  if (m.choice || m.secret || m.approval || m.cardStub || m.stashOffer || m.unsupportedCard || m.systemNotice) return null;
  const files: readonly ThreadAttachment[] = m.files ?? [];
  if (files.length && (!opts.filesOn || !files.every(sendableAgain))) return null;
  const text = resendText(m);
  if (!text && !files.length) return null;
  const card: LinkPreviewIntent | undefined =
    opts.linkPreviewOn && m.linkPreview ? { kind: "card", preview: m.linkPreview } : undefined;
  return {
    text,
    ...(m.replyTo ? { replyTo: m.replyTo.seq } : {}),
    ...(m.replyTo?.part && m.replyTo.quote ? { replyQuote: m.replyTo.quote } : {}),
    ...(card ? { linkPreview: card } : {}),
    ...(files.length ? { sentFiles: [...files] } : {}),
  };
}

/** Still the same file in the workspace, as the server last said. */
function sendableAgain(a: ThreadAttachment): boolean {
  return a.kind === "file" && a.state === "ok" && !a.stateMissing && !!a.path && a.line == null;
}

/** The words as they were typed. A reply the server wrote (`replyTo`) has
 *  its words indented two spaces: without that, under the same header. */
function resendText(m: ThreadMessage): string {
  const text = m.text.replace(/\r\n?/g, "\n").trim();
  const reply = m.replyTo ? parseThreadReply(text) : null;
  if (!reply || !reply.rest) return text;
  return text.slice(0, text.length - reply.rest.length) + dedentReplyWords(reply.rest).trim();
}

/** Failed messages already sent again from this device (server id + message
 *  id): their Retry stays away, after a relaunch too. */
export const RESENT_KEY = "k2.zen.resent.v1";
export const RESENT_MAX = 300;

export function resentKey(serverId: string, messageId: string): string {
  return `${serverId}|${messageId}`;
}

function readResent(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RESENT_KEY) ?? "[]") as unknown;
    return Array.isArray(v) ? v.filter((k): k is string => typeof k === "string" && !!k).slice(-RESENT_MAX) : [];
  } catch {
    return [];
  }
}

type ResentState = { keys: readonly string[]; note: (key: string) => void; reload: () => void };

export const useResentStore = create<ResentState>((set, get) => ({
  keys: readResent(),
  note: (key) => {
    if (get().keys.includes(key)) return;
    const keys = [...get().keys, key].slice(-RESENT_MAX);
    set({ keys });
    try {
      localStorage.setItem(RESENT_KEY, JSON.stringify(keys));
    } catch {
      /* quota / private mode: this run only */
    }
  },
  reload: () => set({ keys: readResent() }),
}));

/** The server has the new message: `o`'s original isn't offered again. */
export function noteResent(serverId: string, o: Pick<OutgoingMessage, "resendOf"> | undefined): void {
  if (o?.resendOf) useResentStore.getState().note(resentKey(serverId, o.resendOf));
}

/** Is `messageId` being sent again, or was it already? */
export function resendTaken(
  serverId: string,
  messageId: string,
  outbox: readonly OutgoingMessage[],
  resent: readonly string[]
): boolean {
  return outbox.some((o) => o.resendOf === messageId) || resent.includes(resentKey(serverId, messageId));
}

/** A Retry whose answer was lost but whose message came in anyway. */
export function useResentLanded(serverId: string, roomKey: string, outbox: OutgoingMessage[], thread: ThreadMessage[]): void {
  useEffect(() => {
    for (const o of outbox) {
      if (o.resendOf && o.roomKey === roomKey && hasLanded(o, thread)) noteResent(serverId, o);
    }
  }, [serverId, roomKey, outbox, thread]);
}
