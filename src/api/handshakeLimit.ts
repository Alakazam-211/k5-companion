// The limit on a WebSocket handshake nobody answers.
//
// A server or tunnel can accept the TCP connection and never answer the
// upgrade. The socket then sits in CONNECTING and fires no event, so its
// owner never retried. One limit per owner (the open chat's socket, the
// app-events hub, Home chat, tickets, project chat; the terminal has its
// own, kessel/softResync.ts):
//
//   - a try is given up 6 s after its socket was built; with each one in a
//     row that went unanswered the next gets longer, 12, 24, then 30 s, so a
//     slow relay still gets through. Time waiting in the dial queue doesn't
//     count;
//   - then a pause of 1, 2, 4, 8 and at most 15 s, jittered, for as long as
//     the owner wants the socket;
//   - an open, the app's return to the foreground and an auto reconnect
//     start both over.
//
// Giving up never waits for the browser's `close`, which a hung connection
// may send late or never: the handlers come off, the socket is closed, and
// the owner goes on at once. It says nothing about the login and is no
// failed handshake for the dial queue.

import { abandonDial } from "./dialQueue";
import { jittered } from "../lib/reconnect";
import { noteServerEvent } from "../lib/netStats";

export const HANDSHAKE_FIRST_LIMIT_MS = 6_000;
export const HANDSHAKE_MAX_LIMIT_MS = 30_000;
export const UNANSWERED_PAUSE_BASE_MS = 1_000;
export const UNANSWERED_PAUSE_CAP_MS = 15_000;

const REAL = {
  first: HANDSHAKE_FIRST_LIMIT_MS,
  max: HANDSHAKE_MAX_LIMIT_MS,
  base: UNANSWERED_PAUSE_BASE_MS,
  cap: UNANSWERED_PAUSE_CAP_MS,
};
let ms = REAL;

/** Tests: shorter limits (null = the real ones). */
export function __setHandshakeLimitsForTests(next: typeof REAL | null): void {
  ms = next ?? REAL;
}

/** How long a try may take after `n` unanswered ones in a row. */
export function handshakeLimitMs(n: number): number {
  return Math.min(ms.max, ms.first * 2 ** n);
}

/** The pause after the `n`th unanswered try in a row (1-based), before jitter. */
export function unansweredPauseMs(n: number): number {
  return Math.min(ms.cap, ms.base * 2 ** Math.max(0, n - 1));
}

/** Close `sock` and hear nothing more from it, however late its events come. */
export function dropSocket(sock: WebSocket | null): void {
  if (!sock) return;
  sock.onopen = null;
  sock.onmessage = null;
  sock.onclose = null;
  sock.onerror = null;
  abandonDial(sock);
  try {
    sock.close();
  } catch {
    /* already dead */
  }
}

export interface HandshakeLimit {
  /** A socket was just built: its time starts now. Unanswered in time, it
   *  is dropped and `giveUp` hears how long to wait before the next try. */
  start(sock: WebSocket, giveUp: (pauseMs: number) => void): void;
  /** It opened. True when this was not the owner's first try, so frames may
   *  have been missed: catch up. */
  opened(): boolean;
  /** It closed or failed on its own: the owner's own rules apply. */
  closed(): void;
  /** Building it threw: a failed try without a socket. */
  failed(): void;
  /** Tries in a row nobody answered, since the last open or `reset`. */
  unanswered(): number;
  /** Stop the clock and start the limits over (background, foreground,
   *  recovered, stop). The next open still catches up. */
  reset(): void;
}

/** `name` and `scope` only label the Diagnostics line. */
export function createHandshakeLimit(name: string, scope?: { httpBase(): string }): HandshakeLimit {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let hung = 0;
  /** Something came before the try now running: its open must catch up. */
  let behind = false;
  const clear = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  return {
    start(sock, giveUp) {
      clear();
      const limit = handshakeLimitMs(hung);
      timer = setTimeout(() => {
        timer = null;
        hung += 1;
        behind = true;
        dropSocket(sock);
        if (scope) noteServerEvent(scope, `${name} handshake unanswered, given up after ${limit / 1000} s`);
        giveUp(jittered(unansweredPauseMs(hung)));
      }, limit);
    },
    opened() {
      clear();
      hung = 0;
      const was = behind;
      behind = true;
      return was;
    },
    closed() {
      clear();
      behind = true;
    },
    failed() {
      behind = true;
    },
    unanswered: () => hung,
    reset() {
      clear();
      hung = 0;
      behind = true;
    },
  };
}
