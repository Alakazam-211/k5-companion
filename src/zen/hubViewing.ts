import type { ThreadItem } from "../api/client";
import type { ServerScope } from "../api/scope";
import { noteServerEvent } from "../lib/netStats";
import { connectOverlayEvents, type OverlayLiveHandle } from "./overlayEvents";
import { createFallbackPoll } from "./fallbackPoll";
import { hubSend, hubUnanswered, onHubOpen, onHubUnanswered, subscribeAppEvents } from "./ticketEvents";

// The open Thread on the server's one hub socket (K2 0.46.8
// `hub-viewing-v1`, agreed contract in the speed PRD): no overlay socket,
// so one socket per server with a chat open.
//
//   client → {"t":"viewing","conversationId","visible"}   (one view per socket)
//   daemon → {"kind":"viewing_ok","conversation_id","rev","convRev","instanceId","turn"}
//            then, for that chat only: thread_message / thread_moved /
//            thread_address (frames at or below viewing_ok.rev are skipped),
//            thread_activity (the overlay's activity frame) and
//            thread_activity_reset {activity: turn|null} after a lag;
//            a second viewing_ok with reason:"lagged" when its feed lagged;
//            viewing_error {code} when refused (the view is gone).
//
// The view lasts 90 s unless re-sent (every 60 s here) and ends with the
// socket. On every viewing_ok: skip the catch-up read when the daemon is
// the same (`instanceId`) and nothing moved in this chat since we were last
// current (`convRev` <= the rev we last had); seed the working strip from
// `turn` (no /cli/thread/activity read). A refusal falls back to the
// overlay socket for this chat.
//
// The hub's handshake goes unanswered (a half-dead tunnel): while this chat
// is on screen it reads over HTTP (`fallbackPoll.ts`, as the overlay socket
// does) until the hub opens, and the view that open gets catches up.
//
// Typing (K2 `thread-typing-v1`; the contract names the overlay socket):
// sent on the hub as the overlay's frame plus this socket's view,
// `{"t":"typing","thread","conversationId"}` (a daemon without it ignores
// any other client text here), and a `{collection:"typing"}` frame the hub
// carries for this chat goes to `onItem` like the overlay socket's.

export const FEATURE_HUB_VIEWING = "hub-viewing-v1";
export const VIEWING_RESEND_MS = 60_000;

type Mark = { instanceId: string | null; rev: number };
/** `${serverId}|${conversationId}` → how current this phone was. */
const marks = new Map<string, Mark>();

const HUB_KINDS = new Set([
  "viewing_ok",
  "viewing_error",
  "thread_message",
  "thread_moved",
  "thread_address",
  "thread_activity",
  "thread_activity_reset",
]);

function obj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

export function connectHubViewing(opts: {
  scope: ServerScope;
  conversationId: string;
  onItem: (raw: ThreadItem) => void;
  onNeedCatchUp: () => void;
  onOpen?: () => void;
  /** The current turn (viewing_ok, thread_activity_reset): `{turn}` as
   *  `/cli/thread/activity` answers. */
  onTurn?: (data: { turn: unknown }) => void;
}): OverlayLiveHandle {
  const serverId = opts.scope.id;
  let conv = opts.conversationId;
  let visible = false;
  let stopped = false;
  let fallback: OverlayLiveHandle | null = null;
  let resend: ReturnType<typeof setInterval> | null = null;
  /** The hub opened late: what came before this view has not been read. */
  let owed = false;
  const poll = createFallbackPoll(() => opts.onNeedCatchUp());
  const syncPoll = () => {
    if (!stopped && visible && !fallback && hubUnanswered(serverId)) poll.start();
    else poll.stop();
  };
  const key = () => `${serverId}|${conv}`;

  const short = () => conv.slice(0, 8);
  const send = (on: boolean) => {
    const sent = hubSend(serverId, { t: "viewing", conversationId: conv, visible: on });
    noteServerEvent(opts.scope, `viewing ${on ? "on" : "off"} ${short()}${sent ? "" : " (hub not open)"}`);
    return sent;
  };
  const startResend = () => {
    if (resend) return;
    resend = setInterval(() => {
      if (!stopped && visible && !fallback) send(true);
    }, VIEWING_RESEND_MS);
  };
  const stopResend = () => {
    if (resend) clearInterval(resend);
    resend = null;
  };

  const noteRev = (rev: number | null) => {
    if (rev == null) return;
    const m = marks.get(key());
    if (m && rev > m.rev) marks.set(key(), { ...m, rev });
  };

  const onFrame = (raw: unknown) => {
    const f = obj(raw);
    if (!f || stopped || fallback) return;
    // A typing frame names its Thread by addr (`id`); the caller matches it.
    if (f.collection === "typing") {
      if (f.conversation_id == null || f.conversation_id === conv) opts.onItem(f as unknown as ThreadItem);
      return;
    }
    const kind = f.kind;
    if (kind === "thread_moved") {
      if (f.from !== conv) return;
      // The view follows the move (the daemon moves it too).
      if (typeof f.to === "string" && f.to) conv = f.to;
      opts.onNeedCatchUp();
      return;
    }
    if (f.conversation_id !== conv) return;
    switch (kind) {
      case "viewing_ok": {
        const inst = typeof f.instanceId === "string" ? f.instanceId : null;
        const rev = num(f.rev) ?? 0;
        const convRev = num(f.convRev);
        const prev = marks.get(key());
        const current = !!prev && prev.instanceId === inst && convRev != null && convRev <= prev.rev;
        marks.set(key(), { instanceId: inst, rev });
        // A first view (no mark) rides the open's own read, unless the hub
        // opened only on a later try; afterwards, read only when this chat
        // moved past what we had.
        const late = !prev && owed;
        owed = false;
        if (late || (prev && !current)) opts.onNeedCatchUp();
        const first = late ? "first, late, read" : "first";
        const why = !prev ? first : current ? "current, no read" : inst !== prev.instanceId ? "new daemon, read" : "behind, read";
        noteServerEvent(
          opts.scope,
          `viewing_ok ${short()} rev ${rev} convRev ${convRev ?? "?"}${typeof f.reason === "string" ? ` ${f.reason}` : ""} (${why})`
        );
        if ("turn" in f) opts.onTurn?.({ turn: f.turn });
        return;
      }
      case "viewing_error": {
        // Refused (the view is gone): this chat on its own socket.
        noteServerEvent(opts.scope, `viewing_error ${short()} ${String(f.code ?? "?")} (own socket)`);
        stopResend();
        fallback = connectOverlayEvents(opts);
        syncPoll();
        if (visible) fallback.setViewing(true);
        if (owed) opts.onNeedCatchUp();
        return;
      }
      case "thread_message": {
        // Cut short at 32 KiB: provisional; read the chat whole.
        if (f.truncated === true || !f.doc) {
          opts.onNeedCatchUp();
        } else {
          opts.onItem(f as unknown as ThreadItem);
        }
        noteRev(num(f.rev));
        return;
      }
      case "thread_address":
        noteRev(num(f.rev));
        opts.onNeedCatchUp();
        return;
      case "thread_activity":
        opts.onItem(f as unknown as ThreadItem);
        return;
      case "thread_activity_reset":
        // The turn rides in `activity` (hub_viewing.rs `activity_reset_json`).
        opts.onTurn?.({ turn: f.activity ?? f.turn ?? null });
        return;
    }
  };

  const sub = subscribeAppEvents(
    opts.scope,
    (frame) => HUB_KINDS.has(String(obj(frame)?.kind ?? "")) || obj(frame)?.collection === "typing",
    () => {},
    onFrame
  );
  // Every hub (re)open: the view is gone with the old socket; ask again.
  const offOpen = onHubOpen((id, missed) => {
    if (id !== serverId || stopped || fallback) return;
    if (missed) owed = true;
    syncPoll();
    if (visible) send(true);
  });
  const offUnanswered = onHubUnanswered((id) => {
    if (id === serverId) syncPoll();
  });

  return {
    sendTyping(thread: string) {
      if (stopped || !thread) return false;
      if (fallback) return fallback.sendTyping?.(thread) ?? false;
      return hubSend(serverId, { t: "typing", thread, conversationId: conv });
    },
    stop() {
      if (stopped) return;
      if (visible && !fallback) send(false);
      stopped = true;
      stopResend();
      syncPoll();
      sub.stop();
      offOpen();
      offUnanswered();
      fallback?.stop();
    },
    setViewing(on: boolean) {
      if (stopped) return;
      if (fallback) {
        fallback.setViewing(on);
        visible = on;
        return;
      }
      if (on === visible) return;
      visible = on;
      if (on) {
        send(true);
        startResend();
      } else {
        send(false);
        stopResend();
      }
      syncPoll();
    },
  };
}

export function __resetHubViewingForTests(): void {
  marks.clear();
}
