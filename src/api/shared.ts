// What an owner shares with a Voice & Chat only login (K2 0.46.10,
// `voice-chat-role-v1`, daemon `shared_routes.rs`):
//
//   GET  /cli/shared
//        {ok, role:"voice_chat", agents:[{id, address, name, color, icon,
//        activity, conversationId, conversationAddress}], gardens:[{id, name}]}
//   GET  /cli/shared/thread?agent=<address|id>[&limit][&after_seq|&since_seq|&before_seq]
//        GET /cli/thread's answer (thread-delta-v1 shape) for THIS login's
//        own conversation with the agent, plus `activity`, `conversationId`
//        and `conversationAddress`. Attachments are stripped.
//   POST /cli/shared/thread/post {agent, text, clientMsgId?, via?:"compose", replyTo?, replyQuote?}
//        at most 2000 characters; one post per 10 s and 200 a UTC day per
//        login; 429 `agent_busy` while the agent is still on this person's
//        last message. Unknown body fields are refused (400 `usage`).
//
// Refusals are `{ok:false, error:{code, hint, retryAfterMs?}}`. Reads share
// a bucket of 20 that refills one a second (429 `rate_limited`).
//
// Nothing here repeats a query param (K2 refuses repeated params). A 429
// is remembered per server: until its `retryAfterMs` is over, the same kind
// of call is answered here without being sent.

import type { ApiResponse, ThreadItem, ThreadPage } from "./client";
import { NOT_CONNECTED, scopedFetch } from "./scopedFetch";
import { ensureBootStatus, type ServerScope } from "./scope";

/** The `/boot-status` key: the role, its shares and these routes. */
export const FEATURE_VOICE_CHAT_ROLE = "voice-chat-role-v1" as const;

export const SHARED_LIST_PATH = "/cli/shared";
export const SHARED_THREAD_PATH = "/cli/shared/thread";
export const SHARED_POST_PATH = "/cli/shared/thread/post";
export const SHARED_READ_PATH = "/cli/shared/thread/read";

/** The `/boot-status` key (after K2 0.46.17): replies in this login's own
 *  conversations push to its phones, and `POST /cli/shared/thread/read`
 *  moves its read cursor. Without it nothing below is used. */
export const FEATURE_VOICE_CHAT_PUSH = "voice-chat-push-v1" as const;

/** Does `scope`'s server push a Voice & Chat only login's replies and
 *  take its read marks? Never throws. */
export function sharedPushSupported(scope: Pick<ServerScope, "supports">): boolean {
  try {
    return scope.supports(FEATURE_VOICE_CHAT_PUSH);
  } catch {
    return false;
  }
}

/** The shared agent a push's address names on `scope`'s server, when that
 *  server has `voice-chat-push-v1` (its boot status is read first when it
 *  isn't known yet, as on a cold start); else null. */
export async function sharedPushAgent(scope: ServerScope, addr: string | null | undefined): Promise<string | null> {
  const agent = sharedAgentOfAddr(addr);
  if (!agent) return null;
  try {
    await ensureBootStatus(scope);
  } catch {
    /* unknown: not supported */
  }
  return sharedPushSupported(scope) ? agent : null;
}

/** The shared agent a push's conversation address names: `vc:<agent>:<login>`
 *  → `<agent>` (the address the list and the Thread use). Null for any
 *  other address. */
export function sharedAgentOfAddr(addr: string | null | undefined): string | null {
  const m = /^vc:(.+):([^:]+)$/.exec((addr || "").trim());
  return m && m[1].trim() ? m[1].trim() : null;
}

/** Longest post K2 takes here (characters, as K2 counts them). */
export const SHARED_TEXT_MAX = 2000;
/** One post per this long per login. */
export const SHARED_POST_EVERY_MS = 10_000;
/** Posts per login per UTC day. */
export const SHARED_POSTS_PER_DAY = 200;

export type SharedActivity = "idle" | "working" | "waiting";

export interface SharedAgent {
  /** The agent's project id. */
  id: string;
  /** Its address (handle) today. */
  address: string;
  name: string;
  /** `#rrggbb`, or null. */
  color: string | null;
  /** Its picture as an image data URL, or null. */
  icon: string | null;
  activity: SharedActivity;
  /** This login's own conversation with it (`vc:<project id>:<login>`). */
  conversationId: string | null;
  /** Its address (`vc:<agent handle>:<login>`). */
  conversationAddress: string | null;
  /** This login's unread in that conversation, and its cursor
   *  (`voice-chat-push-v1`; the read route's numbers). Null without them. */
  unread?: number | null;
  lastSeq?: number | null;
  lastReadSeq?: number | null;
}

export interface SharedGarden {
  id: string;
  name: string;
}

export interface SharedList {
  role: string;
  agents: SharedAgent[];
  gardens: SharedGarden[];
  /** Unread across this login's own conversations (`voice-chat-push-v1`),
   *  or null without it. */
  unreadTotal?: number | null;
}

/** A count K2 sent: a whole number at or above zero, else null. */
function count(v: unknown): number | null {
  return typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null;
}

/** A shared Thread read: `GET /cli/thread`'s shape plus the extras. */
export type SharedThreadPage = ThreadPage & {
  changed?: ThreadItem[];
  removed?: unknown;
  activity: SharedActivity;
  conversationId: string | null;
  conversationAddress: string | null;
};

/** A refusal, read from `{error:{code, hint, retryAfterMs}}` (or K2's
 *  older `{error:"code"}`). */
export interface SharedError {
  status: number;
  code: string;
  hint: string;
  retryAfterMs: number | null;
}

/** Every answer here: the usual `ApiResponse`, plus the refusal's code
 *  and wait when there is one. */
export type SharedResponse<T> = ApiResponse<T> & { code?: string; retryAfterMs?: number | null };

/** Does `scope`'s server have the role and its routes? Never throws. */
export function sharedSupported(scope: Pick<ServerScope, "supports">): boolean {
  try {
    return scope.supports(FEATURE_VOICE_CHAT_ROLE);
  } catch {
    return false;
  }
}

// ─── Parsers (pure) ───

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

export function parseSharedActivity(v: unknown): SharedActivity {
  return v === "working" || v === "waiting" ? v : "idle";
}

const COLOR = /^#[0-9a-f]{6}$/i;
const IMAGE = /^data:image\//i;

export function parseSharedAgent(raw: unknown): SharedAgent | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const id = str(r.id);
  const address = str(r.address);
  if (!id || !address) return null;
  const color = str(r.color);
  const icon = str(r.icon);
  return {
    id,
    address,
    name: str(r.name) ?? address,
    color: color && COLOR.test(color) ? color.toLowerCase() : null,
    icon: icon && IMAGE.test(icon) ? icon : null,
    activity: parseSharedActivity(r.activity),
    conversationId: str(r.conversationId),
    conversationAddress: str(r.conversationAddress),
    unread: count(r.unread),
    lastSeq: count(r.lastSeq),
    lastReadSeq: count(r.lastReadSeq),
  };
}

/** `GET /cli/shared`'s body, or null when it is not that answer. */
export function parseSharedList(raw: unknown): SharedList | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.agents)) return null;
  const seen = new Set<string>();
  const agents: SharedAgent[] = [];
  for (const a of r.agents) {
    const p = parseSharedAgent(a);
    if (!p || seen.has(p.address.toLowerCase())) continue;
    seen.add(p.address.toLowerCase());
    agents.push(p);
  }
  const gardens: SharedGarden[] = [];
  for (const g of Array.isArray(r.gardens) ? r.gardens : []) {
    const id = str((g as { id?: unknown } | null)?.id);
    if (!id) continue;
    gardens.push({ id, name: str((g as { name?: unknown }).name) ?? id });
  }
  return { role: str(r.role) ?? "voice_chat", agents, gardens, unreadTotal: count(r.unreadTotal) };
}

export function parseSharedError(status: number, text: string): SharedError {
  let code = status === 429 ? "rate_limited" : `http_${status}`;
  let hint = "";
  let retryAfterMs: number | null = null;
  try {
    const j = JSON.parse(text) as { error?: unknown; message?: unknown };
    const e = j?.error;
    if (typeof e === "string" && e) {
      code = e;
      hint = typeof j.message === "string" ? j.message : "";
    } else if (e && typeof e === "object") {
      const o = e as { code?: unknown; hint?: unknown; retryAfterMs?: unknown };
      if (typeof o.code === "string" && o.code) code = o.code;
      if (typeof o.hint === "string") hint = o.hint;
      if (typeof o.retryAfterMs === "number" && Number.isFinite(o.retryAfterMs) && o.retryAfterMs >= 0) {
        retryAfterMs = Math.round(o.retryAfterMs);
      }
    }
  } catch {
    /* not JSON: the status says it */
  }
  return { status, code, hint, retryAfterMs };
}

/** Kinds of card this role can't answer (no route for it): drawn as the
 *  "open it in the K2 desktop app" card, with the words kept. */
const CARD_FIELDS = ["choice", "secret", "approval", "handoff"] as const;
const CARD_KINDS = new Set(["choice", "secret", "approval", "handoff"]);
export const SHARED_CARD_KIND = "shared.card";

function sharedDoc(doc: Record<string, unknown>): Record<string, unknown> {
  const kind = typeof doc.kind === "string" ? doc.kind : "";
  const card = CARD_KINDS.has(kind) || CARD_FIELDS.some((f) => doc[f] != null && typeof doc[f] === "object");
  const out: Record<string, unknown> = { ...doc };
  delete out.attachments;
  delete out.attachmentCount;
  if (!card) return out;
  for (const f of CARD_FIELDS) delete out[f];
  out.kind = SHARED_CARD_KIND;
  return out;
}

/** One item as this role may see it: no files, and no card it could try
 *  to answer (cards show the desktop fallback). */
export function sharedItem(raw: unknown): ThreadItem | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (r.doc && typeof r.doc === "object" && !Array.isArray(r.doc)) {
    const out: Record<string, unknown> = { ...r, doc: sharedDoc(r.doc as Record<string, unknown>) };
    delete out.attachments;
    delete out.attachmentCount;
    return out as ThreadItem;
  }
  return sharedDoc(r) as ThreadItem;
}

function sharedItems(v: unknown): ThreadItem[] {
  return Array.isArray(v) ? v.map(sharedItem).filter((x): x is ThreadItem => !!x) : [];
}

/** `GET /cli/shared/thread`'s body, or null when it has no items list. */
export function parseSharedThread(raw: unknown): SharedThreadPage | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.items)) return null;
  const conv = str(r.conversation_id) ?? str(r.conversationId);
  return {
    conversation_id: conv ?? undefined,
    has_more: r.has_more === true,
    items: sharedItems(r.items),
    ...(Array.isArray(r.changed) ? { changed: sharedItems(r.changed) } : {}),
    ...(Array.isArray(r.removed) ? { removed: r.removed } : {}),
    activity: parseSharedActivity(r.activity),
    conversationId: str(r.conversationId) ?? conv,
    conversationAddress: str(r.conversationAddress),
  };
}

/** The phone writes a reply as text (`↩ #N name:` + quote + words,
 *  zen/threadReply). K2 takes the words and `replyTo: N` instead, and
 *  writes the header itself; a reply with no `#N` goes as the words. */
export function sharedPostText(text: string): { text: string; replyTo?: number } {
  const t = text.trim();
  if (!t.startsWith("↩ ")) return { text: t };
  const lines = t.replace(/\r\n?/g, "\n").split("\n");
  const head = /^↩ (?:part of )?(?:#(\d+) )?.+:$/.exec(lines[0]);
  if (!head) return { text: t };
  let i = 1;
  while (i < lines.length && (lines[i] === ">" || lines[i].startsWith("> "))) i += 1;
  if (i === 1) return { text: t };
  const words = lines.slice(i).join("\n").trim();
  const seq = head[1] ? Number(head[1]) : 0;
  return seq > 0 ? { text: words, replyTo: seq } : { text: words };
}

// ─── Waits after a 429 (per server) ───

type Waits = { read: number; post: number; postCode: string };
const waits = new Map<string, Waits>();

function waitsOf(serverId: string): Waits {
  let w = waits.get(serverId);
  if (!w) {
    w = { read: 0, post: 0, postCode: "rate_limited" };
    waits.set(serverId, w);
  }
  return w;
}

/** When (ms since epoch) this server takes the next shared read; 0 = now. */
export function sharedReadAt(serverId: string): number {
  return waits.get(serverId)?.read ?? 0;
}

/** When this login may post again (the 10 s or the day's limit); 0 = now. */
export function sharedPostAt(serverId: string): number {
  return waits.get(serverId)?.post ?? 0;
}

/** Remember a post that went out now (K2 takes the next one in 10 s). */
export function noteSharedPost(serverId: string, now = Date.now()): void {
  const w = waitsOf(serverId);
  if (now + SHARED_POST_EVERY_MS > w.post) {
    w.post = now + SHARED_POST_EVERY_MS;
    w.postCode = "rate_limited";
  }
}

/** Why posts wait now (`rate_limited` or `daily_limit`). */
export function sharedPostWaitCode(serverId: string): string {
  return waits.get(serverId)?.postCode ?? "rate_limited";
}

type WaitKind = "read" | "post";

function noteWait(serverId: string, kind: WaitKind, ms: number | null, now: number, code = "rate_limited"): void {
  const w = waitsOf(serverId);
  const until = now + Math.max(1000, ms ?? 1000);
  if (until <= w[kind]) return;
  w[kind] = until;
  if (kind === "post") w.postCode = code;
}

// ─── Activity seen on reads (the open Thread's working line) ───

type ActivityListener = (serverId: string, agent: string, activity: SharedActivity) => void;
const activityListeners = new Set<ActivityListener>();

export function onSharedActivity(fn: ActivityListener): () => void {
  activityListeners.add(fn);
  return () => {
    activityListeners.delete(fn);
  };
}

function emitActivity(serverId: string, agent: string, activity: SharedActivity): void {
  for (const fn of [...activityListeners]) {
    try {
      fn(serverId, agent, activity);
    } catch {
      /* a listener never stops a read */
    }
  }
}

// ─── The three routes ───

type Raw = { status: number; ok: boolean; text: string };

async function call(
  scope: ServerScope,
  path: string,
  opts: { method?: string; query?: Record<string, string>; body?: unknown }
): Promise<{ raw: Raw } | { failed: SharedResponse<never> }> {
  try {
    const raw = await scopedFetch(scope, path, {
      method: opts.method ?? "GET",
      ...(opts.query ? { query: opts.query } : {}),
      ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
      // A refusal here is the role's, never a dead session.
      revive: false,
      priority: path === SHARED_LIST_PATH ? "background" : "user",
    });
    return { raw };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { failed: { ok: false, error: msg === NOT_CONNECTED ? NOT_CONNECTED : `Could not reach server: ${msg}` } };
  }
}

// ─── Agents no longer shared (`not_shared`) ───

const goneAgents = new Set<string>();
const goneKey = (serverId: string, agent: string) => `${serverId}|${agent.trim().toLowerCase()}`;

/** Did K2 last say `agent` is not shared with this login? (A read that
 *  works again clears it: shared once more.) */
export function sharedAgentGone(serverId: string, agent: string): boolean {
  return goneAgents.has(goneKey(serverId, agent));
}

function noteGone(serverId: string, agent: string, gone: boolean): void {
  if (gone) goneAgents.add(goneKey(serverId, agent));
  else goneAgents.delete(goneKey(serverId, agent));
}

function refused(scope: ServerScope, raw: Raw, kind: WaitKind | null, agent?: string): SharedResponse<never> {
  const e = parseSharedError(raw.status, raw.text);
  if (agent && e.code === "not_shared") noteGone(scope.id, agent, true);
  if (raw.status === 429 && kind) {
    // agent_busy is about this person's last message, not the budget.
    if (e.code !== "agent_busy") noteWait(scope.id, kind, e.retryAfterMs, Date.now(), e.code);
  }
  return { ok: false, status: raw.status, error: e.hint || e.code, code: e.code, retryAfterMs: e.retryAfterMs };
}

function waiting(at: number, code = "rate_limited"): SharedResponse<never> | null {
  const left = at - Date.now();
  if (left <= 0) return null;
  return { ok: false, status: 429, error: code, code, retryAfterMs: left };
}

function parsed<T>(raw: Raw, parse: (v: unknown) => T | null): SharedResponse<T> {
  try {
    const data = parse(raw.text ? JSON.parse(raw.text) : null);
    return data ? { ok: true, data } : { ok: false, error: "unexpected answer" };
  } catch {
    return { ok: false, error: "bad JSON" };
  }
}

/** `GET /cli/shared`. */
export async function fetchSharedList(scope: ServerScope): Promise<SharedResponse<SharedList>> {
  const held = waiting(sharedReadAt(scope.id));
  if (held) return held;
  const got = await call(scope, SHARED_LIST_PATH, {});
  if ("failed" in got) return got.failed;
  if (!got.raw.ok) return refused(scope, got.raw, "read");
  return parsed(got.raw, parseSharedList);
}

export type SharedThreadQuery = {
  limit?: number;
  after_seq?: number;
  before_seq?: number;
  since_seq?: number;
};

/** `GET /cli/shared/thread?agent=…`: one cursor at most, each param once. */
export async function fetchSharedThread(
  scope: ServerScope,
  agent: string,
  q: SharedThreadQuery = {}
): Promise<SharedResponse<SharedThreadPage>> {
  const held = waiting(sharedReadAt(scope.id));
  if (held) return held;
  const query: Record<string, string> = { agent };
  if (q.limit != null) query.limit = String(q.limit);
  if (q.after_seq != null) query.after_seq = String(q.after_seq);
  else if (q.before_seq != null) query.before_seq = String(q.before_seq);
  else if (q.since_seq != null) query.since_seq = String(q.since_seq);
  const got = await call(scope, SHARED_THREAD_PATH, { query });
  if ("failed" in got) {
    lastReads.set(scope.id, false);
    return got.failed;
  }
  if (!got.raw.ok) {
    lastReads.set(scope.id, false);
    return refused(scope, got.raw, "read", agent);
  }
  const out = parsed(got.raw, parseSharedThread);
  lastReads.set(scope.id, out.ok);
  if (out.ok && out.data) {
    noteGone(scope.id, agent, false);
    emitActivity(scope.id, agent, out.data.activity);
  }
  return out;
}

const lastReads = new Map<string, boolean>();

/** Did this server's last shared Thread read work? (true before any.) */
export function sharedLastReadOk(serverId: string): boolean {
  return lastReads.get(serverId) ?? true;
}

export type SharedPost = {
  agent: string;
  /** The person's words, or the phone's reply text (`sharedPostText`). */
  text: string;
  clientMsgId?: string;
  /** The replied-to seq when `text` is the words alone (thread-reply-to-v1
   *  sends); without it, a reply is read off the text. */
  replyTo?: number;
  /** Rev 2: the selected words of a reply to part of the message (only
   *  with `replyTo`). */
  replyQuote?: string;
};

/** `POST /cli/shared/thread/post`. Over the cap or inside a known wait,
 *  nothing is sent: the answer says why (`too_large`, `rate_limited`,
 *  `daily_limit`). */
export async function postSharedThread(scope: ServerScope, p: SharedPost): Promise<SharedResponse<ThreadItem>> {
  const { text, replyTo } = p.replyTo && p.replyTo > 0 ? { text: p.text.trim(), replyTo: p.replyTo } : sharedPostText(p.text);
  if (!text) return { ok: false, status: 400, error: "text is required", code: "usage" };
  if (Array.from(text).length > SHARED_TEXT_MAX) {
    return { ok: false, status: 400, error: `a post is at most ${SHARED_TEXT_MAX} characters`, code: "too_large" };
  }
  const held = waiting(sharedPostAt(scope.id), sharedPostWaitCode(scope.id));
  if (held) return held;
  const body: Record<string, unknown> = { agent: p.agent, text, via: "compose" };
  if (p.clientMsgId) body.clientMsgId = p.clientMsgId;
  if (replyTo) body.replyTo = replyTo;
  if (replyTo && p.replyTo && p.replyQuote?.trim()) body.replyQuote = p.replyQuote;
  const got = await call(scope, SHARED_POST_PATH, { method: "POST", body });
  if ("failed" in got) return got.failed;
  if (!got.raw.ok) return refused(scope, got.raw, "post", p.agent);
  noteSharedPost(scope.id);
  return parsed(got.raw, (v) => (v && typeof v === "object" ? sharedItem(v) : null));
}

/** `POST /cli/shared/thread/read`'s answer. */
export interface SharedReadState {
  conversationId: string;
  lastReadSeq: number;
  lastSeq: number;
  unread: number;
  moved: boolean;
  /** The login's badge number: unread across its own conversations. */
  unreadTotal: number;
}

const whole = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);

export function parseSharedRead(raw: unknown): SharedReadState | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const conversationId = str(r.conversationId);
  if (!conversationId) return null;
  return {
    conversationId,
    lastReadSeq: whole(r.lastReadSeq),
    lastSeq: whole(r.lastSeq),
    unread: whole(r.unread),
    moved: r.moved === true,
    unreadTotal: whole(r.unreadTotal),
  };
}

/** `POST /cli/shared/thread/read {agent, upToSeq}`: exactly those two
 *  fields (K2 refuses any other with 400). Shares the read budget. */
export async function postSharedRead(
  scope: ServerScope,
  agent: string,
  upToSeq: number
): Promise<SharedResponse<SharedReadState>> {
  const held = waiting(sharedReadAt(scope.id));
  if (held) return held;
  const seq = Math.max(0, Math.floor(upToSeq));
  const got = await call(scope, SHARED_READ_PATH, { method: "POST", body: { agent, upToSeq: seq } });
  if ("failed" in got) return got.failed;
  if (!got.raw.ok) return refused(scope, got.raw, "read", agent);
  return parsed(got.raw, parseSharedRead);
}

/** Tests only. */
export function __resetSharedForTests(): void {
  waits.clear();
  lastReads.clear();
  goneAgents.clear();
  activityListeners.clear();
}
