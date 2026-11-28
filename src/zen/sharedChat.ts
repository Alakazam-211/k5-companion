// A Voice & Chat only login's agents (K2 0.46.10 `voice-chat-role-v1`):
// the phone side of `api/shared.ts`.
//
//   - the rows: `/cli/shared`'s agents (name, colour, picture, activity) as
//     list rows marked `shared`, in place of the four list reads K2
//     refuses this login;
//   - the open Thread: no live socket for this role, so the screen polls
//     `/cli/shared/thread` (a delta after the newest seq held) every
//     `SHARED_POLL_MS` while it is open and the app is in the foreground,
//     waiting out a 429's `retryAfterMs` and backing off on errors;
//   - the working line from the read's one coarse `activity` word;
//   - the composer's limits (2000 characters, one post per 10 s, 200 a day,
//     the agent still answering) in words a person can act on.

import { useSyncExternalStore } from "react";
import type { ServerScope } from "../api/scope";
import { productNameOf, productOr } from "../lib/serverBrand";
import { isVoiceChatScope, onServerRoleChange } from "../api/serverRole";
import {
  SHARED_TEXT_MAX,
  fetchSharedList,
  sharedSupported,
  type SharedActivity,
  type SharedAgent,
} from "../api/shared";
import { skinInitials } from "./agentRow";
import type { StubAgent } from "./stubData";
import type { ThreadTurn } from "./threadTurn";

// ─── The role, for React ───

/** Is `scope`'s login Voice & Chat only? Follows a change. */
export function useVoiceChatScope(scope: Pick<ServerScope, "id" | "username">): boolean {
  return useSyncExternalStore(
    (fn) => onServerRoleChange(() => fn()),
    () => isVoiceChatScope(scope),
    () => false
  );
}

// ─── Rows ───

/** One shared agent as a list row. Its id is its address; no path (no
 *  files), no sessions, nothing to pin or group. */
export function sharedAgentRow(a: SharedAgent): StubAgent {
  return {
    id: a.address,
    name: a.name,
    initial: skinInitials(a.name),
    addr: a.address,
    joinMiss: null,
    kind: "agent",
    projectId: a.id,
    color: a.color,
    iconUrl: a.icon,
    shared: true,
    sharedActivity: a.activity,
  };
}

/** The rows with `agent`'s activity word set (the same array when nothing
 *  changed, so the list does not re-render). */
export function withSharedActivity(rows: StubAgent[], agent: string, activity: SharedActivity): StubAgent[] {
  const at = rows.findIndex((r) => r.shared && r.addr === agent);
  if (at < 0 || rows[at].sharedActivity === activity) return rows;
  const out = [...rows];
  out[at] = { ...rows[at], sharedActivity: activity };
  return out;
}

/** A re-read list over what is on screen: the same rows (each one's new
 *  activity) when the same agents are shared, else the new list. */
export function mergeSharedRows(current: StubAgent[], next: StubAgent[]): StubAgent[] {
  const same =
    current.length === next.length &&
    current.every(
      (r, i) =>
        r.shared &&
        r.addr === next[i].addr &&
        r.name === next[i].name &&
        r.color === next[i].color &&
        r.iconUrl === next[i].iconUrl
    );
  if (!same) return next;
  let out = current;
  for (const r of next) out = withSharedActivity(out, r.addr || "", r.sharedActivity ?? "idle");
  return out;
}

/** What the lists say for a Voice & Chat only login when the server has no
 *  shared-agent routes yet (`voice-chat-role-v1` missing). */
export function sharedNeedsUpdateCopy(label: string, product?: string | null): string {
  return `Your login can’t list agents here until ${label || "this server"} gets a ${productOr(product)} update for shared agents.`;
}

export type SharedRowsResult =
  | {
      ok: true;
      agents: StubAgent[];
      activity: Record<string, SharedActivity>;
      /** Each agent's address → this login's own conversation id with it
       *  (the unread dots key on it). */
      conversations: Record<string, string>;
      /** Each agent's unread and cursor from the list (`voice-chat-push-v1`):
       *  the dots are right from a cold start. Only agents K2 sent them for. */
      counts: SharedCount[];
      unreadTotal: number | null;
    }
  | { ok: false; error: string; status?: number; code?: string };

export type SharedCount = {
  agent: string;
  conversationId: string;
  unread: number;
  lastSeq: number;
  lastReadSeq: number;
};

/** The shared agents as rows, read on `scope` (never a list route K2
 *  refuses this login). Without the server's feature: the update line,
 *  nothing asked. */
export async function loadSharedRows(
  scope: ServerScope,
  read: typeof fetchSharedList = fetchSharedList
): Promise<SharedRowsResult> {
  if (!sharedSupported(scope)) {
    return { ok: false, error: sharedNeedsUpdateCopy(scope.label, productNameOf(scope)), code: "needs_update" };
  }
  const r = await read(scope);
  if (!r.ok || !r.data) {
    return { ok: false, error: r.error || "Could not list shared agents", status: r.status, code: r.code };
  }
  const activity: Record<string, SharedActivity> = {};
  const conversations: Record<string, string> = {};
  const counts: SharedCount[] = [];
  for (const a of r.data.agents) {
    activity[a.address] = a.activity;
    if (a.conversationId) conversations[a.address] = a.conversationId;
    if (a.conversationId && a.unread != null && a.lastSeq != null && a.lastReadSeq != null) {
      counts.push({
        agent: a.address,
        conversationId: a.conversationId,
        unread: a.unread,
        lastSeq: a.lastSeq,
        lastReadSeq: a.lastReadSeq,
      });
    }
  }
  return {
    ok: true,
    agents: r.data.agents.map(sharedAgentRow),
    activity,
    conversations,
    counts,
    unreadTotal: r.data.unreadTotal ?? null,
  };
}

/** The empty list's words: nothing is shared with this login yet. */
export const NOTHING_SHARED = "No agents are shared with your login yet. Ask the server's owner to share one.";

// ─── The working line ───

/** The open Thread's turn from the read's `activity` word. The same turn
 *  object while the word holds (the strip's clock keeps running). */
export function sharedTurn(activity: SharedActivity, prev: ThreadTurn | null, now: number): ThreadTurn | null {
  if (activity === "idle") return null;
  const phase = activity === "waiting" ? "waiting" : "working";
  if (prev && prev.turnId.startsWith("shared:") && !prev.end) {
    if (prev.phase === phase) return prev;
    return { ...prev, phase, phaseSince: now };
  }
  return {
    turnId: `shared:${now}`,
    state: "working",
    phase,
    startedAt: now,
    phaseSince: now,
    line: null,
    subagents: 0,
    subagentsDone: 0,
    background: 0,
    tally: { read: 0, search: 0, cmd: 0, edit: 0 },
    waitingOn: null,
    end: null,
    rev: 0,
    skewMs: 0,
  };
}

// ─── Polling ───

/** How often the open Thread reads its delta. */
export const SHARED_POLL_MS = 2_500;
/** The longest wait between reads after errors. */
export const SHARED_POLL_MAX_MS = 30_000;

/** The wait before the next read: a 429's wait first, then a doubling
 *  back-off after errors in a row, else the poll. */
export function nextSharedPollMs(input: { readAt: number; failures: number; now: number }): number {
  const { readAt, failures, now } = input;
  if (readAt > now) return Math.max(SHARED_POLL_MS, readAt - now);
  if (failures > 0) return Math.min(SHARED_POLL_MAX_MS, SHARED_POLL_MS * 2 ** Math.min(failures, 4));
  return SHARED_POLL_MS;
}

export interface SharedPollerOptions {
  /** One read; resolves true when it worked. Never rejects (a rejection
   *  counts as a failure). */
  tick: () => Promise<boolean>;
  /** When the server takes the next read (a 429's wait; 0 = now). */
  readAt: () => number;
  isVisible?: () => boolean;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (h: unknown) => void;
  /** Visibility changes (default: `document`'s). Returns the unsubscribe. */
  onVisibility?: (fn: () => void) => () => void;
}

export interface SharedPoller {
  stop(): void;
  /** Read now (a send landed, the app came back), then poll on. */
  kick(): void;
}

/** Poll while the screen is open and the app is in the foreground; in the
 *  background nothing is read, and coming back reads at once. */
export function startSharedPoller(o: SharedPollerOptions): SharedPoller {
  const now = o.now ?? (() => Date.now());
  const visible =
    o.isVisible ?? (() => typeof document === "undefined" || document.visibilityState !== "hidden");
  const setTimer = o.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = o.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  const onVisibility =
    o.onVisibility ??
    ((fn: () => void) => {
      if (typeof document === "undefined") return () => {};
      document.addEventListener("visibilitychange", fn);
      return () => document.removeEventListener("visibilitychange", fn);
    });
  let stopped = false;
  let timer: unknown = null;
  let running = false;
  let again = false;
  let failures = 0;

  const clear = () => {
    if (timer !== null) clearTimer(timer);
    timer = null;
  };
  const schedule = () => {
    clear();
    if (stopped || !visible()) return;
    timer = setTimer(run, nextSharedPollMs({ readAt: o.readAt(), failures, now: now() }));
  };
  function run(): void {
    timer = null;
    if (stopped || !visible()) return;
    if (running) {
      again = true;
      return;
    }
    // Inside a 429's wait: no read, just the wait.
    if (o.readAt() > now()) {
      schedule();
      return;
    }
    running = true;
    void o
      .tick()
      .catch(() => false)
      .then((ok) => {
        running = false;
        failures = ok ? 0 : failures + 1;
        if (stopped) return;
        if (again) {
          again = false;
          run();
          return;
        }
        schedule();
      });
  }
  const offVis = onVisibility(() => {
    if (stopped) return;
    if (visible()) run();
    else clear();
  });
  schedule();
  return {
    stop() {
      stopped = true;
      clear();
      offVis();
    },
    kick() {
      if (!stopped) run();
    },
  };
}

// ─── The composer's limits ───

/** Characters as K2 counts them (code points). */
export function sharedTextLength(text: string): number {
  return Array.from(text.trim()).length;
}

/** Show the counter from this many characters on. */
export const SHARED_COUNTER_FROM = 1_500;

/** The counter under the field (`1640 / 2000`), or null while short. */
export function sharedCounter(text: string): { text: string; over: boolean } | null {
  const n = sharedTextLength(text);
  if (n < SHARED_COUNTER_FROM) return null;
  return { text: `${n} / ${SHARED_TEXT_MAX}`, over: n > SHARED_TEXT_MAX };
}

function seconds(ms: number): number {
  return Math.max(1, Math.ceil(ms / 1000));
}

/** Why a post can't go (or didn't), in words, for a refusal `code` and its
 *  wait. The text stays in the composer for every one of these. */
export function sharedPostNotice(code: string | undefined, retryAfterMs: number | null | undefined, agent: string): string {
  const who = agent.trim() || "The agent";
  switch (code) {
    case "agent_busy":
      return `${who} is still answering your last message. Send this when it replies.`;
    case "rate_limited": {
      const s = seconds(retryAfterMs ?? 10_000);
      return `You can send again in ${s} second${s === 1 ? "" : "s"}.`;
    }
    case "daily_limit":
      return "You've sent the most messages this login can send today (200). You can send again tomorrow.";
    case "too_large":
      return `Messages here can be at most ${SHARED_TEXT_MAX} characters. Shorten this one to send it.`;
    case "not_shared":
      return sharedGoneCopy(who);
    case "agent_not_demo":
      return `${who} can't take messages right now. Ask the server's owner.`;
    case "reply_not_found":
      return "That message isn't in your conversation any more. Send it without the reply.";
    default:
      return "";
  }
}

/** The conversation's state once K2 says the agent is not (or no longer)
 *  shared with this login (`not_shared`). */
export function sharedGoneCopy(agent: string): string {
  return `${agent.trim() || "This agent"} is no longer shared with you.`;
}

/** Refusals that keep the words in the composer (nothing was posted). */
export function keepsDraft(code: string | undefined): boolean {
  return (
    code === "not_shared" ||
    code === "agent_busy" ||
    code === "rate_limited" ||
    code === "daily_limit" ||
    code === "too_large" ||
    code === "reply_not_found" ||
    code === "agent_not_demo"
  );
}

/** Before sending: the reason it can't go now, or null. */
export function sharedPreSendNotice(
  text: string,
  postAt: number,
  postCode: string,
  now: number,
  agent: string
): { code: string; notice: string } | null {
  if (sharedTextLength(text) > SHARED_TEXT_MAX) return { code: "too_large", notice: sharedPostNotice("too_large", null, agent) };
  if (postAt > now) {
    const code = postCode === "daily_limit" ? "daily_limit" : "rate_limited";
    return { code, notice: sharedPostNotice(code, postAt - now, agent) };
  }
  return null;
}
