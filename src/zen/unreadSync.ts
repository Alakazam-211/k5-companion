import { useEffect } from "react";
import { scopeFor } from "../api/scope";
import { onServerSignal } from "../api/serverSignals";
import { onBadgeTotals, pruneBadgeTotals } from "../lib/badgeTotals";
import { onServerForget, useServersStore } from "../stores/servers";
import { onPoolChecked } from "./multi/poolLoop";
import { subscribeAppEvents, type TicketEventsHandle } from "./ticketEvents";
import { isReadFrame } from "./unread";
import { isActivityChangedFrame } from "./activityLive";
import { dropTurnMarks, noteTurnFrame } from "./turnMarks";
import { dropLiveActivity, noteLiveActivityFrame } from "./liveActivity";
import { noteHomeChatUnread, refreshBadgeTickets, republishBadge, useUnreadStore } from "./unreadStore";
import { useBadgeTicketsStore } from "./badgeTickets";
import { useFeedbackStore } from "../stores/feedback";
import { signedIn } from "../stores/serverLogin";
import { useHomesStore } from "./homes";
import { useHomeChatRowsStore } from "./homeChat/homeChatRowsStore";
import { useZenStore } from "./zenStore";
import { useZenScope } from "./zenScope";
import { afterForeground, cancelForeground } from "../lib/foreground";

// When the unread summary is (re)read, and where its live frames come from
// (K2 0.46.1 `thread-read-v1`). Mounted once by the Zen page.
//
//   - mount, and Zen's list going live (its hydrate learns the server's
//     features): every signed-in server;
//   - app foreground (`visibilitychange` → visible): every server, at most
//     every 5 s;
//   - a socket re-open / lag / auto reconnect (`serverSignals`), and the
//     events hub's own re-pull after a reopen or daemon restart;
//   - each pool check that finds a server live and signed in, at most
//     every 30 s (the pool loop's cadence: the "otherwise" poll);
//   - a `badgeTotals` event from the push plugin (a silent badge push, or
//     an alert push while open): that server, at most every 1.5 s.
// The app-icon badge: each read writes it (Home's chats, `./homeBadge`);
// a change to the Homes, the addr map or Home chat's summary writes it
// again; after the mount and each return to the app, once the reads have
// settled, only the signed-in servers' entries are kept (`pruneBadgeTotals`).
// Frames: `thread_read` / `project_read` on each supporting server's
// shared `/cli/sessions/events` socket, applied at once (no debounce).
// Everything is a no-op for a server without the feature.

export const UNREAD_POOL_GAP_MS = 30_000;
export const UNREAD_FOREGROUND_GAP_MS = 5_000;
export const UNREAD_BADGE_GAP_MS = 1_500;

const frameSubs = new Map<string, TicketEventsHandle>();
/** Turn ends (✓ / × marks) and other servers' live activity
 *  (`liveActivity`) ride the same socket as the read frames: one more
 *  subscriber on a hub that is already open, never a new socket. */
const turnSubs = new Map<string, TicketEventsHandle>();

function onActivityFrame(id: string, frame: unknown): void {
  noteTurnFrame(id, frame);
  noteLiveActivityFrame(id, frame);
}

function stopTurnSub(id: string): void {
  turnSubs.get(id)?.stop();
  turnSubs.delete(id);
  // No frames any more: its rows read the summary again.
  dropLiveActivity(id);
}

// A reopened or lagged socket may have missed frames: that server's live
// activity goes at once (before the new socket's frames), and rows read
// the summary until frames arrive again. Another daemon instance or a seq
// gap is caught by the frames themselves.
onServerSignal((id, signal) => {
  if (signal === "reopened" || signal === "lagged" || signal === "recovered") dropLiveActivity(id);
});

function signedInIds(): string[] {
  const s = useServersStore.getState();
  return s.servers.filter((x) => !!s.tokens[x.id]).map((x) => x.id);
}

/** Read every signed-in server, then keep only their badge entries. */
function refreshAll(minGapMs?: number): Promise<void> {
  const runs = signedInIds().map((id) => useUnreadStore.getState().refresh(id, { minGapMs }));
  return Promise.allSettled(runs).then(() => pruneBadgeTotals());
}

/** Home chat's summary → its unread conversations, per server (only a
 *  live summary: a greyed one keeps its last badges). */
function noteHomeChatCounts(byServer: Record<string, { summary: { chat: string; convs: { unread: boolean }[] } | null }>): void {
  for (const [id, st] of Object.entries(byServer)) {
    const sum = st.summary;
    noteHomeChatUnread(id, sum && sum.chat === "live" ? sum.convs.filter((c) => c.unread).length : null);
  }
}

/** Keep one frame subscription per server that has a loaded slice. */
function syncFrames(): void {
  const servers = useUnreadStore.getState().servers;
  for (const id of Object.keys(servers)) {
    if (frameSubs.has(id)) continue;
    let handle: TicketEventsHandle;
    try {
      handle = subscribeAppEvents(
        scopeFor(id),
        isReadFrame,
        // A re-pull (socket reopened, daemon restarted): frames were lost.
        () => void useUnreadStore.getState().refresh(id),
        (frame) => useUnreadStore.getState().applyFrame(id, frame)
      );
    } catch {
      continue;
    }
    frameSubs.set(id, handle);
    try {
      turnSubs.set(
        id,
        subscribeAppEvents(scopeFor(id), isActivityChangedFrame, () => {}, (frame) => onActivityFrame(id, frame))
      );
    } catch {
      /* the read frames still flow */
    }
  }
  for (const [id, h] of frameSubs) {
    if (servers[id]) continue;
    h.stop();
    frameSubs.delete(id);
    stopTurnSub(id);
  }
}

function stopFrames(): void {
  for (const h of frameSubs.values()) h.stop();
  frameSubs.clear();
  for (const id of [...turnSubs.keys()]) stopTurnSub(id);
}

onServerForget((id) => {
  frameSubs.get(id)?.stop();
  frameSubs.delete(id);
  stopTurnSub(id);
  dropTurnMarks(id);
});

export function useUnreadSync(): void {
  const ids = useServersStore((s) =>
    s.servers
      .filter((x) => !!s.tokens[x.id])
      .map((x) => x.id)
      .join(",")
  );
  const zenId = useZenScope().id;
  const agentSource = useZenStore((s) => s.agentSource);

  // Signed-in servers (and a sign-in / sign-out): read each, then keep
  // only their badge entries.
  useEffect(() => {
    const runs = (ids ? ids.split(",") : []).map((id) => useUnreadStore.getState().refresh(id));
    void Promise.allSettled(runs).then(() => pruneBadgeTotals());
  }, [ids]);

  // Zen's list went live: its hydrate has read that server's features.
  useEffect(() => {
    if (agentSource === "live" && zenId) void useUnreadStore.getState().refresh(zenId, { minGapMs: 2_000 });
  }, [agentSource, zenId]);

  useEffect(() => {
    syncFrames();
    const offStore = useUnreadStore.subscribe((s, prev) => {
      if (s.servers !== prev.servers) syncFrames();
      // A Home agent's conversation learned: it can count now.
      if (s.addrs !== prev.addrs) republishBadge();
    });
    // Home groups changed (here or synced): the badge follows Home.
    const offHomes = useHomesStore.subscribe((s, prev) => {
      if (s.homes !== prev.homes) republishBadge();
    });
    // Tickets on the badge switched (Settings): the badge follows at once,
    // then each server's count for the new choice is read.
    const offTickets = useBadgeTicketsStore.subscribe((s, prev) => {
      if (s.include === prev.include && s.onlyMine === prev.onlyMine) return;
      republishBadge();
      for (const id of signedInIds()) void refreshBadgeTickets(id);
    });
    // The Tickets list changed (answered, new, reassigned): its server's count.
    const offFeedback = useFeedbackStore.subscribe((s, prev) => {
      if (s.rows === prev.rows) return;
      const id = s.loadedForServer;
      if (id && signedIn(id)) void refreshBadgeTickets(id);
    });
    noteHomeChatCounts(useHomeChatRowsStore.getState().byServer);
    const offChat = useHomeChatRowsStore.subscribe((s, prev) => {
      if (s.byServer !== prev.byServer) noteHomeChatCounts(s.byServer);
    });
    // Staggered (speed PRD A1): a server whose socket reopened meanwhile
    // already refreshed, and the gap skips it.
    const onVis = () => {
      if (document.visibilityState === "visible") afterForeground("unread", () => void refreshAll(UNREAD_FOREGROUND_GAP_MS));
    };
    document.addEventListener("visibilitychange", onVis);
    const offSignal = onServerSignal((id, signal) => {
      if (signal === "recovered" || signal === "reopened" || signal === "lagged") {
        void useUnreadStore.getState().refresh(id);
      }
    });
    const offPool = onPoolChecked((id, entry) => {
      if (entry && entry.reach === "live" && entry.auth === "ok") {
        void useUnreadStore.getState().refresh(id, { minGapMs: UNREAD_POOL_GAP_MS });
      }
    });
    let offBadge: (() => void) | null = null;
    let alive = true;
    void onBadgeTotals((e) => {
      if (e.serverId) void useUnreadStore.getState().refresh(e.serverId, { minGapMs: UNREAD_BADGE_GAP_MS });
    }).then((off) => {
      if (alive) offBadge = off;
      else off();
    });
    return () => {
      alive = false;
      offStore();
      offHomes();
      offChat();
      offTickets();
      offFeedback();
      document.removeEventListener("visibilitychange", onVis);
      cancelForeground("unread");
      offSignal();
      offPool();
      offBadge?.();
      stopFrames();
    };
  }, []);
}

/** Tests: frame subscriptions held now. */
export function __unreadFrameSubsForTests(): string[] {
  return [...frameSubs.keys()];
}
