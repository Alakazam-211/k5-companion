import { create } from "zustand";
import { scopeFor } from "../api/scope";
import { isVoiceChatScope } from "../api/serverRole";
import { postSharedRead, sharedPushSupported } from "../api/shared";
import {
  getThreadUnread,
  postProjectRead,
  postThreadMute,
  postThreadRead,
} from "../api/threadRead";
import { learnBadgeKey } from "../lib/badgeKeys";
import { clearServerTotals, setServerTotals } from "../lib/badgeTotals";
import { clearDelivered, planForEntry, planForSummary } from "../lib/deliveredClear";
import { ensureHomeAddrs, homeBadgeScopeFor, homeConvsForSweep } from "./homeBadge";
import { badgeTicketsMode, forgetTicketCount, refreshTicketCount, ticketCountFor } from "./badgeTickets";
import { onServerForget, useServersStore } from "../stores/servers";
import { loginOf, onLoginEnd, signedIn, stillLogin, type Login } from "../stores/serverLogin";
import {
  EMPTY_SERVER_UNREAD,
  addrKey,
  blankEntry,
  conversationOf,
  entryForRow,
  optimisticMute,
  optimisticRead,
  parseTotals,
  parseUnreadEntry,
  parseUnreadSummary,
  rowKeyOf,
  sameServerUnread,
  withEntry,
  type AddrMap,
  type RowRef,
  type ServerUnread,
  type UnreadEntry,
  type UnreadTotals,
} from "./unread";

// Unread counts per saved server (K2 0.46.1 `thread-read-v1`).
//
// One slice per server id: the conversations with something unread, a
// card waiting, or a mute, plus the badge totals. Seeded by
// `GET /cli/thread/unread`, patched by `thread_read` / `project_read`
// frames on that server's `/cli/sessions/events` socket (`unreadSync`), by
// our own read / mute replies, and optimistically by `markRead` /
// `setMuted`. Every totals change feeds the app-icon badge
// (`setServerTotals`, coalesced natively per server). What a read leaves
// read also leaves Notification Center (`clearDelivered`).
//
// The badge counts Home (`./homeBadge`): each write carries that server's
// Home scope, built from this store, the Homes and the addr map; a change
// to any of them writes again (`republishBadge`). Reading a chat here lowers
// the badge and clears its notifications at once, before K2 answers.
//
// Gating: a server whose `/boot-status` does not list `thread-read-v1`
// (or that has no login here) is never asked anything; its slice is
// dropped and its badge share cleared, so it shows no dots and is left
// out of the badge.

export const FEATURE = "thread-read-v1" as const;

type State = {
  servers: Record<string, ServerUnread>;
  /** serverId → (lowercased addr → conversationId). */
  addrs: Record<string, AddrMap>;
  /** Re-read one server's summary. `minGapMs` skips it when the last read
   *  started that recently. No-op without the feature or a login. */
  refresh: (serverId: string, opts?: { minGapMs?: number }) => Promise<void>;
  /** A `thread_read` / `project_read` frame (or a POST reply). */
  applyFrame: (serverId: string, frame: unknown) => void;
  /** Read `ref` up to `seq` (absent = newest). Optimistic; one request in
   *  flight per conversation; a later seq asked meanwhile follows it. */
  markRead: (serverId: string, ref: RowRef, seq?: number) => Promise<void>;
  /** A Voice & Chat only login (`voice-chat-push-v1`): read its own
   *  conversation with shared `agent` up to `seq` (`/cli/shared/thread/read`).
   *  Only forward; one request in flight per conversation. */
  markSharedRead: (serverId: string, agent: string, seq: number) => Promise<void>;
  /** A push for a Voice & Chat only conversation (`vc:<agent>:<login>`)
   *  came in: its row shows unread until it is read. */
  noteSharedPush: (serverId: string, agent: string, conversationId: string, seq: number | null) => void;
  /** `GET /cli/shared`'s per-agent unread and cursors (`voice-chat-push-v1`),
   *  the same numbers as the read route: each row's dot and the total, from
   *  a cold start. The cursor only moves forward. */
  noteSharedCounts: (
    serverId: string,
    counts: { agent: string; conversationId: string; unread: number; lastSeq: number; lastReadSeq: number }[],
    unreadTotal: number | null
  ) => void;
  /** Mute (for `seconds`, or until unmuted) or unmute. Optimistic. True
   *  when the server took it. */
  setMuted: (
    serverId: string,
    ref: RowRef,
    muted: boolean,
    seconds?: number | null
  ) => Promise<boolean>;
  /** A Thread's addr ↔ conversationId (from `thread/latest`, the open
   *  Thread). */
  noteAddr: (serverId: string, addr: string | null | undefined, conversationId: string | null | undefined) => void;
};

/** Does `serverId` take the read routes (feature listed + signed in)? */
export function unreadSupported(serverId: string | null | undefined): boolean {
  if (!serverId) return false;
  try {
    const scope = scopeFor(serverId);
    // A Voice & Chat only login has no read routes (no unread, no mute).
    return scope.supports(FEATURE) && !!scope.token() && !isVoiceChatScope(scope);
  } catch {
    return false;
  }
}

/** Does `serverId` keep a Voice & Chat only login's own unread (its shared
 *  conversations' read marks, `voice-chat-push-v1`)? */
export function sharedReadsOn(serverId: string | null | undefined): boolean {
  if (!serverId) return false;
  try {
    const scope = scopeFor(serverId);
    return isVoiceChatScope(scope) && sharedPushSupported(scope) && !!scope.token();
  } catch {
    return false;
  }
}

/** `${serverId}|${agent}` → the read cursor K2 last answered (kept even
 *  when nothing is unread, so a read never goes backward). */
const sharedCursors = new Map<string, number>();
const sharedReads = new Map<string, { pending: number | undefined }>();
const sharedKey = (serverId: string, agent: string) => `${serverId}|${addrKey(agent)}`;

function saved(serverId: string): boolean {
  return useServersStore.getState().servers.some((s) => s.id === serverId);
}

/** Still saved, and signed in as the same login as `before` (an answer for
 *  a login that ended or changed is dropped). */
function sameLoginNow(serverId: string, before: Login): boolean {
  return saved(serverId) && stillLogin(serverId, before);
}

/** Per server: when its last full summary started (the badge scope's
 *  `asOf`), and the conversations a frame, reply or read here told about
 *  since (conversation id → epoch ms, its `fresh`). */
const badgeState = new Map<string, { asOf: number; fresh: Record<string, number> }>();

function badgeStateOf(serverId: string): { asOf: number; fresh: Record<string, number> } {
  let b = badgeState.get(serverId);
  if (!b) badgeState.set(serverId, (b = { asOf: 0, fresh: {} }));
  return b;
}

function touch(serverId: string, kind: string, id: string): void {
  if (kind !== "thread" || !id) return;
  // Told after the summary began, even within the same millisecond.
  const b = badgeStateOf(serverId);
  b.fresh[id] = Math.max(Date.now(), b.asOf + 1);
}

/** Per server: its unread Home chat conversations (people and channels),
 *  from Home chat's summary; absent = not known (native keeps its own). */
const homeChatUnread = new Map<string, number>();

/** Home chat's summary says `n` conversations are unread on `serverId`
 *  (null: not known). A change writes the badge again: a chat read here
 *  lowers it without waiting for K2's next push. */
export function noteHomeChatUnread(serverId: string, n: number | null): void {
  if (!signedIn(serverId)) {
    homeChatUnread.delete(serverId);
    return;
  }
  if (n === null || !Number.isFinite(n) || n < 0) {
    homeChatUnread.delete(serverId);
    return;
  }
  const v = Math.floor(n);
  if (homeChatUnread.get(serverId) === v) return;
  homeChatUnread.set(serverId, v);
  const slice = useUnreadStore.getState().servers[serverId];
  if (slice?.loaded) pushTotals(serverId, slice);
}

function pushTotals(serverId: string, t: UnreadTotals): void {
  // Signed out (or not yet signed in): this server writes nothing, so its
  // key can't come back onto the badge.
  if (!signedIn(serverId)) return;
  const st = useUnreadStore.getState();
  let scope: ReturnType<typeof homeBadgeScopeFor> = null;
  // A Voice & Chat only login keeps its own total (its shared agents).
  if (unreadSupported(serverId)) {
    scope = homeBadgeScopeFor(serverId, st.servers[serverId], st.addrs[serverId], badgeStateOf(serverId));
  }
  if (scope?.unmapped.length) {
    void ensureHomeAddrs(serverId, scope.unmapped, (id, addr, conv) => useUnreadStore.getState().noteAddr(id, addr, conv));
  }
  const wire = scope
    ? {
        addrs: scope.addrs,
        convs: scope.convs,
        unread: scope.unread,
        asOf: scope.asOf,
        ...(scope.fresh ? { fresh: scope.fresh } : {}),
      }
    : null;
  const home = homeChatUnread.get(serverId);
  // Tickets only while Settings says so (off by default).
  const mode = badgeTicketsMode();
  setServerTotals(serverId, {
    unread: t.total,
    waiting: t.waitingTotal,
    ...(home !== undefined ? { home } : {}),
    scope: wire,
    tickets: ticketCountFor(serverId, mode),
    ticketsOn: mode !== "off",
  });
}

/** Read `serverId`'s ticket count (while tickets count) and write its
 *  badge again when it changed. */
export async function refreshBadgeTickets(serverId: string): Promise<void> {
  const login = loginOf(serverId);
  if (!login.token) return;
  if (!(await refreshTicketCount(serverId))) return;
  if (!stillLogin(serverId, login)) return;
  const slice = useUnreadStore.getState().servers[serverId];
  if (slice?.loaded) pushTotals(serverId, slice);
}

/** Write every loaded server's badge again (the Homes or an addr changed). */
export function republishBadge(): void {
  const { servers } = useUnreadStore.getState();
  for (const [id, slice] of Object.entries(servers)) {
    if (slice.loaded) pushTotals(id, slice);
  }
}

type Mem = {
  inflight: Promise<void> | null;
  again: boolean;
  startedAt: number;
  /** Bumped by every frame / reply: a summary read that started before
   *  one may be older than it, so it is read again. */
  gen: number;
};
const mem = new Map<string, Mem>();
function memOf(serverId: string): Mem {
  let m = mem.get(serverId);
  if (!m) {
    m = { inflight: null, again: false, startedAt: 0, gen: 0 };
    mem.set(serverId, m);
  }
  return m;
}

/** `${serverId}|${key}` → the newest seq asked while a read POST runs
 *  (`null` = "newest now"; `undefined` = nothing more). */
const readsInFlight = new Map<string, { pending: number | null | undefined }>();

export const useUnreadStore = create<State>((set, get) => {
  /** Forget a server that lost the feature or its login: no dots, and its
   *  share leaves the badge. */
  const drop = (serverId: string) => {
    if (!get().servers[serverId]) return;
    set((s) => {
      const servers = { ...s.servers };
      delete servers[serverId];
      return { servers };
    });
    clearServerTotals(serverId);
  };

  const apply = (serverId: string, entry: UnreadEntry, totals: UnreadTotals | null) => {
    memOf(serverId).gen += 1;
    touch(serverId, entry.kind, entry.id);
    set((s) => ({
      servers: {
        ...s.servers,
        [serverId]: withEntry(s.servers[serverId] ?? EMPTY_SERVER_UNREAD, entry, totals),
      },
    }));
    // No totals (an older frame): the Home count may still have moved.
    const after = get().servers[serverId];
    if (totals) pushTotals(serverId, totals);
    else if (after?.loaded) pushTotals(serverId, after);
    void clearDelivered(serverId, planForEntry(entry, totals));
  };

  const patch = (serverId: string, next: ServerUnread) => {
    set((s) => ({ servers: { ...s.servers, [serverId]: next } }));
    pushTotals(serverId, next);
  };

  return {
    servers: {},
    addrs: {},

    refresh: async (serverId, opts = {}) => {
      if (!serverId) return;
      if (!unreadSupported(serverId)) {
        // A Voice & Chat only login's own unread lives on (no summary
        // route: its read answers and pushes keep it).
        if (!sharedReadsOn(serverId)) drop(serverId);
        return;
      }
      const m = memOf(serverId);
      if (opts.minGapMs && Date.now() - m.startedAt < opts.minGapMs) return;
      if (m.inflight) {
        m.again = true;
        return m.inflight;
      }
      m.startedAt = Date.now();
      const startedAt = m.startedAt;
      const gen = m.gen;
      const login = loginOf(serverId);
      const run = (async () => {
        const r = await getThreadUnread(scopeFor(serverId));
        if (!r.ok || !sameLoginNow(serverId, login) || !unreadSupported(serverId)) return;
        // K2 0.46.1: the summary names this login's badgeKey. Learn it
        // before the totals below, so they land under the right key.
        learnBadgeKey(serverId, (r.data as { badgeKey?: unknown } | null)?.badgeKey);
        const next = parseUnreadSummary(r.data);
        if (!next) return;
        // A frame or reply landed meanwhile: this answer may be older.
        const fresh = memOf(serverId).gen === gen;
        if (!fresh) m.again = true;
        // The badge's state time: this summary, and what was told since.
        const b = badgeStateOf(serverId);
        if (startedAt > b.asOf) {
          b.asOf = startedAt;
          for (const [c, at] of Object.entries(b.fresh)) if (at <= startedAt) delete b.fresh[c];
        }
        // Unchanged (the usual poll): no store write, no list re-render.
        if (!sameServerUnread(get().servers[serverId], next)) {
          set((s) => ({ servers: { ...s.servers, [serverId]: next } }));
        }
        pushTotals(serverId, next);
        // Tickets on the badge (only when switched on): read alongside.
        void refreshBadgeTickets(serverId);
        // Notifications older than the read: only what's still unread stays
        // (in Home mode, only Home chats' and cards').
        if (fresh) {
          const home = homeConvsForSweep(serverId, get().addrs[serverId]);
          void clearDelivered(serverId, planForSummary(next, home), startedAt);
        }
      })()
        .catch(() => {
          /* what is shown stays; the next trigger reads again */
        })
        .finally(() => {
          m.inflight = null;
          if (m.again) {
            m.again = false;
            void get().refresh(serverId);
          }
        });
      m.inflight = run;
      return run;
    },

    applyFrame: (serverId, frame) => {
      if (!serverId || !unreadSupported(serverId)) return;
      const entry = parseUnreadEntry(frame);
      if (!entry) return;
      apply(serverId, entry, parseTotals(frame));
    },

    markRead: async (serverId, ref, seq) => {
      if (!unreadSupported(serverId)) return;
      const key = rowKeyOf(ref, get().addrs[serverId]);
      if (!key) return;
      const before = get().servers[serverId]?.byKey[key];
      // Nothing unread there (or already read that far): nothing to send.
      if (!before || before.unread <= 0) return;
      if (seq !== undefined && seq <= before.lastReadSeq) return;
      const slotKey = `${serverId}|${key}`;
      const running = readsInFlight.get(slotKey);
      if (running) {
        const p = running.pending;
        running.pending = seq === undefined || p === null ? null : Math.max(p ?? 0, seq);
        return;
      }
      const slot: { pending: number | null | undefined } = { pending: undefined };
      readsInFlight.set(slotKey, slot);
      const login = loginOf(serverId);
      // Read here: the badge drops and the chat's notifications go at once
      // (up to what was read; a card's alert stays until it is answered).
      touch(serverId, before.kind, before.id);
      patch(serverId, optimisticRead(get().servers[serverId] ?? EMPTY_SERVER_UNREAD, key, seq));
      const readTo = seq ?? before.lastSeq;
      void clearDelivered(serverId, {
        mode: "read",
        chats: [{ kind: before.kind, id: before.id, ...(readTo > 0 ? { seq: readTo } : {}) }],
      });
      let acked = -1;
      try {
        const scope = scopeFor(serverId);
        const r =
          ref.kind === "project"
            ? await postProjectRead(scope, ref.groupId, seq)
            : await postThreadRead(
                scope,
                { conversationId: conversationOf(ref, get().addrs[serverId]), addr: ref.addr },
                seq
              );
        if (!r.ok) throw new Error(r.error || "read failed");
        const entry = parseUnreadEntry(r.data, ref.kind);
        if (entry && sameLoginNow(serverId, login)) {
          acked = entry.lastReadSeq;
          apply(serverId, entry, parseTotals(r.data));
        }
      } catch {
        // Put the truth back.
        if (sameLoginNow(serverId, login)) void get().refresh(serverId);
      } finally {
        readsInFlight.delete(slotKey);
      }
      const next = slot.pending;
      if (next === undefined || !sameLoginNow(serverId, login)) return;
      if (next === null) await get().markRead(serverId, ref);
      else if (next > acked) await get().markRead(serverId, ref, next);
    },

    markSharedRead: async (serverId, agent, seq) => {
      const a = (agent || "").trim();
      if (!a || !Number.isFinite(seq) || seq < 0 || !sharedReadsOn(serverId)) return;
      const k = sharedKey(serverId, a);
      // Only forward: never at or below the cursor K2 last answered.
      const cursor = sharedCursors.get(k);
      if (cursor !== undefined && seq <= cursor) return;
      const running = sharedReads.get(k);
      if (running) {
        running.pending = Math.max(running.pending ?? 0, seq);
        return;
      }
      const slot: { pending: number | undefined } = { pending: undefined };
      sharedReads.set(k, slot);
      const login = loginOf(serverId);
      try {
        const r = await postSharedRead(scopeFor(serverId), a, seq);
        if (r.ok && r.data && sameLoginNow(serverId, login)) {
          const d = r.data;
          sharedCursors.set(k, Math.max(sharedCursors.get(k) ?? 0, d.lastReadSeq));
          get().noteAddr(serverId, a, d.conversationId);
          apply(
            serverId,
            {
              ...blankEntry("thread", d.conversationId),
              lastReadSeq: d.lastReadSeq,
              lastSeq: d.lastSeq,
              unread: d.unread,
            },
            { total: d.unreadTotal, waitingTotal: 0 }
          );
        }
      } catch {
        /* the next sighting asks again */
      } finally {
        sharedReads.delete(k);
      }
      const next = slot.pending;
      if (next !== undefined && sameLoginNow(serverId, login)) await get().markSharedRead(serverId, a, next);
    },

    noteSharedCounts: (serverId, counts, unreadTotal) => {
      if (!sharedReadsOn(serverId) || !saved(serverId)) return;
      let first = true;
      for (const c of counts) {
        const a = (c.agent || "").trim();
        const conv = (c.conversationId || "").trim();
        if (!a || !conv) continue;
        const k = sharedKey(serverId, a);
        sharedCursors.set(k, Math.max(sharedCursors.get(k) ?? 0, c.lastReadSeq));
        get().noteAddr(serverId, a, conv);
        apply(
          serverId,
          { ...blankEntry("thread", conv), lastReadSeq: c.lastReadSeq, lastSeq: c.lastSeq, unread: c.unread },
          // The total rides on one entry only (it's the same number for all).
          first && unreadTotal !== null ? { total: unreadTotal, waitingTotal: 0 } : null
        );
        first = false;
      }
    },

    noteSharedPush: (serverId, agent, conversationId, seq) => {
      const a = (agent || "").trim();
      const c = (conversationId || "").trim();
      if (!a || !c || !sharedReadsOn(serverId)) return;
      get().noteAddr(serverId, a, c);
      const cursor = sharedCursors.get(sharedKey(serverId, a));
      if (seq !== null && cursor !== undefined && seq <= cursor) return;
      const s = get().servers[serverId] ?? EMPTY_SERVER_UNREAD;
      const before = s.byKey[`thread:${c}`] ?? blankEntry("thread", c);
      if (seq !== null && before.lastSeq >= seq && before.unread > 0) return;
      const entry: UnreadEntry = {
        ...before,
        unread: before.unread + 1,
        lastSeq: Math.max(before.lastSeq, seq ?? 0),
      };
      // The badge itself follows the push (native); only the row changes.
      set((st) => ({ servers: { ...st.servers, [serverId]: withEntry(s, entry, null) } }));
    },

    setMuted: async (serverId, ref, muted, seconds) => {
      if (!unreadSupported(serverId)) return false;
      const addrs = get().addrs[serverId];
      const key = rowKeyOf(ref, addrs);
      const until =
        muted && typeof seconds === "number" && seconds > 0
          ? Math.floor(Date.now() / 1000) + Math.floor(seconds)
          : undefined;
      if (key) {
        const cur = get().servers[serverId] ?? EMPTY_SERVER_UNREAD;
        const base =
          cur.byKey[key] ??
          blankEntry(ref.kind, ref.kind === "project" ? ref.groupId : (conversationOf(ref, addrs) as string));
        patch(serverId, optimisticMute(cur, base, muted, until ?? null));
      }
      const login = loginOf(serverId);
      try {
        const scope = scopeFor(serverId);
        const target =
          ref.kind === "project"
            ? ({ kind: "project", group: ref.groupId } as const)
            : ({
                kind: "thread",
                conversationId: conversationOf(ref, addrs),
                addr: ref.addr,
              } as const);
        const r = await postThreadMute(scope, target, muted, until);
        if (!r.ok) throw new Error(r.error || "mute failed");
        const entry = parseUnreadEntry(r.data, ref.kind);
        if (entry && sameLoginNow(serverId, login)) {
          if (ref.kind === "thread" && ref.addr) get().noteAddr(serverId, ref.addr, entry.id);
          apply(serverId, entry, parseTotals(r.data));
        }
        return true;
      } catch {
        if (sameLoginNow(serverId, login)) void get().refresh(serverId);
        return false;
      }
    },

    noteAddr: (serverId, addr, conversationId) => {
      const a = (addr || "").trim();
      const c = (conversationId || "").trim();
      if (!serverId || !a || !c) return;
      const k = addrKey(a);
      if (get().addrs[serverId]?.[k] === c) return;
      set((s) => ({ addrs: { ...s.addrs, [serverId]: { ...(s.addrs[serverId] ?? {}), [k]: c } } }));
    },
  };
});

/** Everything this store holds for `id`'s login: its slice, the badge's
 *  state and Home chat's count, its ticket count, reads in flight. */
function dropLogin(id: string): void {
  mem.delete(id);
  badgeState.delete(id);
  homeChatUnread.delete(id);
  forgetTicketCount(id);
  for (const k of [...readsInFlight.keys()]) if (k.startsWith(`${id}|`)) readsInFlight.delete(k);
  for (const k of [...sharedCursors.keys()]) if (k.startsWith(`${id}|`)) sharedCursors.delete(k);
  const s = useUnreadStore.getState();
  if (!s.servers[id] && !s.addrs[id]) return;
  const servers = { ...s.servers };
  const addrs = { ...s.addrs };
  delete servers[id];
  delete addrs[id];
  useUnreadStore.setState({ servers, addrs });
}

// A removed / re-keyed server: its slice and memory go (the badge hooks in
// `badgeTotals` clear its share).
onServerForget(dropLogin);
// Signed out, or someone else signed in on the same server: the same, at
// once, and its share leaves the badge (a sign-in as someone else isn't a
// leave, so `badgeTotals` doesn't clear it).
onLoginEnd((id) => {
  dropLogin(id);
  clearServerTotals(id);
});

/** Module helper for non-React callers (`lastAtFetch`). */
export function noteThreadAddr(
  serverId: string,
  addr: string | null | undefined,
  conversationId: string | null | undefined
): void {
  useUnreadStore.getState().noteAddr(serverId, addr, conversationId);
}

/** One row's entry (hook). Null when nothing to show. */
export function useRowEntry(serverId: string | null | undefined, ref: RowRef | null): UnreadEntry | null {
  return useUnreadStore((s) =>
    serverId ? entryForRow(s.servers[serverId], s.addrs[serverId], ref) : null
  );
}

/** Tests only. */
export function __resetUnreadStoreForTests(): void {
  mem.clear();
  badgeState.clear();
  homeChatUnread.clear();
  readsInFlight.clear();
  sharedCursors.clear();
  sharedReads.clear();
  useUnreadStore.setState({ servers: {}, addrs: {} });
}
