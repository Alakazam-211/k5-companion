import { isTicketEventFrame } from "../api/feedbackPure";
import { emitHomesFrame } from "../api/homesSync";
import { emitStashFrame } from "../api/stashSync";
import type { ServerScope } from "../api/scope";
import { queueDial, type DialTicket } from "../api/dialQueue";
import { createHandshakeLimit, dropSocket, type HandshakeLimit } from "../api/handshakeLimit";
import { emitServerSignal, onServerSignal } from "../api/serverSignals";
import { inBackground, onAppLifecycle } from "../lib/appLifecycle";
import { checkAfterRevoked, isAccessChangedFrame, noteAccessChanged } from "../api/accessLive";
import { onServerForget } from "../stores/servers";
import { openSocket } from "../lib/netStats";
import { STABLE_OPEN_MS } from "../lib/reconnect";
import { socketRefused } from "../api/serverRole";

// App-level live events: WS
// `/cli/sessions/events?path=&token=` (empty path = every app-level
// event). ONE socket per server (MS25 as amended by MA9), keyed by server
// id and shared by every subscriber: the Tickets overlay and the Zen
// feedback store (`feedback_changed` / `ticket_changed`, 0.43.3+) and the
// Agents list (`projects_changed`, pins). Frames carry ids only, so each
// subscriber debounces its burst into ONE refetch (300 ms, the desktop
// board's window). Both surfaces also poll, so a socket that never opens
// costs nothing but the poll.
//
// Multi-server (MS6): a hub is opened on a scope and every reopen builds
// its URL from THAT scope (fresh token). It never checks or follows the
// active server; subscribers on another server get their own hub.
//
// Close codes (daemon `session_events_ws.rs`, MS27 as amended by MA14):
//   - 4001 = this login was KICKED (removed from the server): stop, never
//     reconnect, never sign in on its own; the pool and room hear it.
//   - 4003 = access REMOVED (K2 0.46.17: removal, disable, a sign-out role
//     change; before, a revoked token): one whoami check (revive on this
//     server, never deleting the token from here, MA22). A dead login, or
//     a 401/403 whoami could not explain, stops the hub and the server says
//     "Sign in again" (api/accessLive.ts); a login that still stands
//     reconnects once, and a second 4003 before the socket stayed open
//     stops the hub instead of looping.
//   - 4008 = we LAGGED: reconnect at once and re-pull (every subscriber
//     refetches; the room re-pulls its snapshots).
//   - anything else: reconnect with backoff, 500 ms doubling to 5 s, each
//     delay drawn from [ms/2, ms] (desktop `lib/backoff.ts`).
// A handshake nobody answers is given up and retried within 15 s
// (api/handshakeLimit.ts); the open chat riding this socket polls meanwhile
// (`onHubUnanswered`). Any open but the first try's re-pulls.
// A `hello` whose `instance_id` changed means the daemon restarted: full
// refetch. `access_changed` (K2 0.46.17) asks for one re-read of this
// login's access (api/accessLive.ts) and still reaches its subscribers.
// Every (re)dial goes through the dial queue (MS26). With the multi-server
// flag on, the app's background closes every hub socket and the
// foreground reopens them (MS28).

export const TICKET_EVENT_DEBOUNCE_MS = 300;
export const EVENTS_BACKOFF_BASE_MS = 500;
export const EVENTS_BACKOFF_CAP_MS = 5_000;
export const WS_CLOSE_KICKED = 4001;
export const WS_CLOSE_REVOKED = 4003;
export const WS_CLOSE_LAGGED = 4008;

/** Events backoff for attempt `n` (0-based): 500 ms doubling to 5 s, with
 *  bounded jitter — the delay is in `[ms/2, ms]`. */
export function eventsBackoffMs(attempt: number, rand: () => number = Math.random): number {
  const ms = Math.min(EVENTS_BACKOFF_CAP_MS, EVENTS_BACKOFF_BASE_MS * 2 ** Math.max(0, attempt));
  return Math.round(ms / 2 + rand() * (ms / 2));
}

export type TicketEventsHandle = { stop: () => void };

export function ticketEventsUrl(base: string, token: string): string | null {
  const b = (base || "").trim().replace(/\/+$/, "");
  if (!b || !token) return null;
  return `${b.replace(/^http/i, "ws")}/cli/sessions/events?path=&token=${encodeURIComponent(token)}`;
}

type Sub = {
  match: (frame: unknown) => boolean;
  onChange: () => void;
  /** Frame subscribers get each matching frame at once (no debounce);
   *  `onChange` then runs only for a re-pull (reopen, restart). */
  onFrame?: (frame: unknown) => void;
  debounce: ReturnType<typeof setTimeout> | null;
  stopped: boolean;
};

type Hub = {
  /** Server id (MA2: per-server memories key by id, not base URL). */
  key: string;
  scope: ServerScope;
  subs: Set<Sub>;
  ws: WebSocket | null;
  attempt: number;
  /** When the current socket opened (0 = not open). */
  openedAt: number;
  limit: HandshakeLimit;
  instanceId: string | null;
  retryTimer: ReturnType<typeof setTimeout> | null;
  dial: DialTicket | null;
  /** Closed for the app's background; the foreground reopens it. */
  paused: boolean;
  dead: boolean;
  /** Closed 4003 and not open long since: a second 4003 stops the hub. */
  revoked: boolean;
};

const hubs = new Map<string, Hub>();

/** Told on every hub open, first and re-open (hubViewing re-sends its
 *  view). `missed`: an earlier try came before, so frames may be missing. */
type OpenListener = (serverId: string, missed: boolean) => void;
const openListeners = new Set<OpenListener>();

export function onHubOpen(fn: OpenListener): () => void {
  openListeners.add(fn);
  return () => {
    openListeners.delete(fn);
  };
}

/** Told each time a hub's handshake was given up unanswered. */
const unansweredListeners = new Set<(serverId: string) => void>();

export function onHubUnanswered(fn: (serverId: string) => void): () => void {
  unansweredListeners.add(fn);
  return () => {
    unansweredListeners.delete(fn);
  };
}

/** This server's hub gave up a handshake and has not opened since. */
export function hubUnanswered(serverId: string): boolean {
  return (hubs.get(serverId)?.limit.unanswered() ?? 0) > 0;
}

function tellAll<A extends unknown[]>(listeners: Set<(...a: A) => void>, ...args: A) {
  for (const fn of [...listeners]) {
    try {
      fn(...args);
    } catch {
      /* never breaks the hub */
    }
  }
}

/** Send a client frame on a server's hub; false unless it is open. */
export function hubSend(serverId: string, frame: unknown): boolean {
  const ws = hubs.get(serverId)?.ws;
  if (!ws || ws.readyState !== 1) return false;
  try {
    ws.send(JSON.stringify(frame));
    return true;
  } catch {
    return false;
  }
}

/** A server's app socket is open now (a feed without it polls). */
export function appEventsOpen(serverId: string): boolean {
  return hubs.get(serverId)?.ws?.readyState === 1;
}

// A removed or re-keyed server (MS3): close its hub. Its subscribers fall
// back to their polls; a re-subscribe dials the new address.
onServerForget((id) => {
  const hub = hubs.get(id);
  if (hub) killHub(hub);
});

function bump(sub: Sub) {
  if (sub.stopped) return;
  if (sub.debounce) clearTimeout(sub.debounce);
  sub.debounce = setTimeout(() => {
    sub.debounce = null;
    if (!sub.stopped) sub.onChange();
  }, TICKET_EVENT_DEBOUNCE_MS);
}

function bumpAll(hub: Hub) {
  for (const sub of hub.subs) bump(sub);
}

/** Close the hub's socket quietly (its close must not reconnect). */
function stopSocket(hub: Hub) {
  hub.dial?.cancel();
  hub.dial = null;
  if (hub.retryTimer) clearTimeout(hub.retryTimer);
  hub.retryTimer = null;
  hub.limit.reset();
  const ws = hub.ws;
  hub.ws = null;
  dropSocket(ws);
}

function killHub(hub: Hub) {
  hub.dead = true;
  if (hubs.get(hub.key) === hub) hubs.delete(hub.key);
  stopSocket(hub);
}

function schedule(hub: Hub, delay = eventsBackoffMs(hub.attempt)) {
  if (hub.dead || hub.paused || hub.retryTimer) return;
  hub.attempt += 1;
  retryIn(hub, delay);
}

function retryIn(hub: Hub, delay: number) {
  if (hub.dead || hub.paused || hub.retryTimer) return;
  hub.retryTimer = setTimeout(() => {
    hub.retryTimer = null;
    openHub(hub);
  }, delay);
}

/** 4003: whoami on this server first (never deleting the token from a
 *  background socket, MA22). A login that is gone stops the hub (the
 *  server says "Sign in again"); one that still stands reconnects, unless
 *  this socket was refused 4003 again without staying open. */
async function afterRevoked(hub: Hub) {
  const repeat = hub.revoked;
  hub.revoked = true;
  const verdict = await checkAfterRevoked(hub.scope, { repeat });
  if (hub.dead || hub.paused) return;
  if (verdict !== "reconnect") {
    killHub(hub);
    return;
  }
  schedule(hub);
}

function openHub(hub: Hub) {
  if (hub.dead || hub.paused || hub.dial || hub.ws) return;
  // K2 refuses the events hub to a Voice & Chat only login (api/serverRole):
  // no dial; the subscribers' own polls (answered on the phone) stand.
  if (socketRefused(hub.scope)) return;
  // MS28: in the background (flag on) the foreground reopens it.
  if (inBackground()) {
    hub.paused = true;
    return;
  }
  let started = false;
  const ticket = queueDial(hub.scope, () => {
    started = true;
    hub.dial = null;
    if (hub.dead || hub.paused) return null;
    return dialHub(hub);
  });
  if (!started) hub.dial = ticket;
}

function dialHub(hub: Hub): WebSocket | "failed" | null {
  // Base + token read fresh from the hub's OWN scope each open (a revive
  // mints a new token). A removed server stops the hub.
  let url: string | null;
  try {
    url = ticketEventsUrl(hub.scope.httpBase(), hub.scope.token());
  } catch {
    killHub(hub);
    return null;
  }
  if (!url) return null;
  let sock: WebSocket;
  try {
    sock = openSocket("hub", url);
  } catch {
    hub.limit.failed();
    schedule(hub);
    return "failed";
  }
  hub.ws = sock;
  hub.limit.start(sock, (pauseMs) => {
    if (hub.dead || hub.ws !== sock) return;
    hub.ws = null;
    retryIn(hub, pauseMs);
    tellAll(unansweredListeners, hub.key);
  });
  sock.onopen = () => {
    if (hub.dead || hub.ws !== sock) return;
    // Speed PRD A6: the backoff starts over only once this socket has
    // stayed open a while (onclose), not on every open.
    hub.openedAt = Date.now();
    // Any open but the first try's may have missed frames: re-pull once.
    const missed = hub.limit.opened();
    if (missed) {
      bumpAll(hub);
      emitServerSignal(hub.key, "reopened");
    }
    tellAll(openListeners, hub.key, missed);
  };
  sock.onmessage = (e) => {
    if (hub.dead || hub.ws !== sock) return;
    let frame: unknown;
    try {
      frame = JSON.parse(String(e.data));
    } catch {
      return;
    }
    // K2 0.46.17: one re-read of this login's access per burst.
    if (isAccessChangedFrame(frame)) noteAccessChanged(hub.key);
    if (frame && typeof frame === "object" && (frame as { kind?: unknown }).kind === "hello") {
      const id = (frame as { instance_id?: unknown }).instance_id;
      const next = typeof id === "string" ? id : null;
      if (hub.instanceId && next && next !== hub.instanceId) bumpAll(hub);
      if (next) hub.instanceId = next;
      return;
    }
    // K2 0.46.1 Homes sync: `homes_changed` / `homes_device_removed` (and
    // 0.46.7 `stash_changed`) go to the sync engines at once (no debounce,
    // no subscriber needed).
    if (emitHomesFrame(hub.key, frame) || emitStashFrame(hub.key, frame)) return;
    for (const sub of hub.subs) {
      if (!sub.match(frame)) continue;
      if (sub.onFrame) {
        try {
          sub.onFrame(frame);
        } catch {
          /* one subscriber never breaks the hub */
        }
      } else bump(sub);
    }
  };
  sock.onclose = (e) => {
    if (hub.dead || hub.ws !== sock) return;
    hub.ws = null;
    hub.limit.closed();
    if (hub.openedAt && Date.now() - hub.openedAt >= STABLE_OPEN_MS) {
      hub.attempt = 0;
      hub.revoked = false;
    }
    hub.openedAt = 0;
    const code = (e as CloseEvent | undefined)?.code;
    if (code === WS_CLOSE_KICKED) {
      // Kicked from this server: never reconnect, never sign in alone.
      emitServerSignal(hub.key, "kicked");
      killHub(hub);
      return;
    }
    if (code === WS_CLOSE_REVOKED) {
      void afterRevoked(hub);
      return;
    }
    if (code === WS_CLOSE_LAGGED) {
      emitServerSignal(hub.key, "lagged");
      hub.attempt = 0;
      schedule(hub, 0);
      return;
    }
    schedule(hub);
  };
  sock.onerror = () => {
    try {
      sock.close();
    } catch {
      /* */
    }
  };
  return sock;
}

/** Subscribe to app-level frames that `match` on `scope`'s server. Shares
 *  that server's socket. */
export function subscribeAppEvents(
  scope: ServerScope,
  match: (frame: unknown) => boolean,
  onChange: () => void,
  onFrame?: (frame: unknown) => void
): TicketEventsHandle {
  const sub: Sub = { match, onChange, onFrame, debounce: null, stopped: false };
  let connected = false;
  try {
    connected = !!scope.id && !!scope.httpBase() && !!scope.token();
  } catch {
    connected = false;
  }
  if (!connected) return { stop() {} }; // not connected: the poll carries it
  const key = scope.id;
  let hub = hubs.get(key);
  if (!hub) {
    hub = {
      key,
      scope,
      subs: new Set(),
      ws: null,
      attempt: 0,
      openedAt: 0,
      limit: createHandshakeLimit("hub", scope),
      instanceId: null,
      retryTimer: null,
      dial: null,
      paused: false,
      dead: false,
      revoked: false,
    };
    hubs.set(key, hub);
    hub.subs.add(sub);
    openHub(hub);
  } else {
    hub.subs.add(sub);
  }
  const owner = hub;
  return {
    stop() {
      if (sub.stopped) return;
      sub.stopped = true;
      if (sub.debounce) clearTimeout(sub.debounce);
      sub.debounce = null;
      owner.subs.delete(sub);
      if (owner.subs.size === 0) killHub(owner);
    },
  };
}

// Auto reconnect: the server answers again. A hub waiting on its backoff
// redials now (through the dial queue); the reopen re-pulls.
onServerSignal((id, signal) => {
  if (signal !== "recovered") return;
  const hub = hubs.get(id);
  if (!hub || hub.dead || hub.paused || hub.ws || hub.dial) return;
  if (hub.retryTimer) clearTimeout(hub.retryTimer);
  hub.retryTimer = null;
  hub.attempt = 0;
  hub.limit.reset();
  openHub(hub);
});

// MS28 (flag on): the background closes every hub socket; the foreground
// reopens them through the dial queue, and the reopen re-pulls.
onAppLifecycle((phase) => {
  for (const hub of hubs.values()) {
    if (phase === "background") {
      hub.paused = true;
      stopSocket(hub);
    } else if (hub.paused) {
      hub.paused = false;
      hub.attempt = 0;
      hub.limit.reset();
      // The reopen re-pulls, like any reconnect.
      openHub(hub);
    }
  }
});

/** Is a hub open, or still dialing, for this server id? A handshake that
 *  hangs is not open (the Agents list polls its dots until it is). */
export function hubState(serverId: string): "none" | "paused" | "open" | "dialling" | "idle" {
  const hub = hubs.get(serverId);
  if (!hub) return "none";
  if (hub.paused) return "paused";
  if (hub.ws && hub.ws.readyState !== 0) return "open";
  if (hub.ws || hub.dial || hub.retryTimer) return "dialling";
  return "idle";
}

export function connectTicketEvents(scope: ServerScope, onChange: () => void): TicketEventsHandle {
  return subscribeAppEvents(scope, isTicketEventFrame, onChange);
}

/** `{"kind":"projects_changed"}` (0.39.45+): pins / tab order / projects. */
export function isProjectsChangedFrame(frame: unknown): boolean {
  return !!frame && typeof frame === "object" && (frame as { kind?: unknown }).kind === "projects_changed";
}

export function connectProjectEvents(scope: ServerScope, onChange: () => void): TicketEventsHandle {
  return subscribeAppEvents(scope, isProjectsChangedFrame, onChange);
}

/** `{"kind":"notify_prefs_changed"}` (K2 0.45.5, `thread-push-v1`): someone
 *  changed push prefs. No payload; refetch your own `GET /cli/notify/prefs`. */
export function isNotifyPrefsChangedFrame(frame: unknown): boolean {
  return (
    !!frame &&
    typeof frame === "object" &&
    (frame as { kind?: unknown }).kind === "notify_prefs_changed"
  );
}

export function connectNotifyPrefsEvents(
  scope: ServerScope,
  onChange: () => void
): TicketEventsHandle {
  return subscribeAppEvents(scope, isNotifyPrefsChangedFrame, onChange);
}
