// "Needs you", one answer for the open chat's agent.
//
// Four places show it: the Home row, the Agents row, the badge on the
// chat's Terminal button (all three from the store's activity: the
// snapshot and its `activity_changed` frames) and the working strip (the
// Thread turn: its own frames, `GET /cli/thread/activity`). The server
// makes both from one row per session, so they differ only when this phone
// holds an old copy of one: frames are never sent again.
//
// The session's row decides, kept fresh while the chat is open; the turn
// only turns needs-you on early (`settledTurn`). Both carry the time of
// their evidence on the server's clock, so an old snapshot never takes down
// a new prompt. Where the row itself is wrong (a wait that never ended)
// promptWait corrects it, for all four at once.
//
// While any of them says a prompt is open (or a message waits at one), both
// are re-read every few seconds, in case neither's frames come.

import { useEffect, useRef, useState } from "react";
import { rowEvidence, type RowEvidence } from "./agentActivity";
import { isOverlayExtraAddr } from "./overlayExtras";
import type { ThreadMessage } from "./threadModel";
import type { ThreadTurn } from "./threadTurn";
import { useZenStore } from "./zenStore";

/** The first check, after a prompt shows: an Esc in the terminal takes the
 *  server half a second to settle. */
export const NEEDS_YOU_FIRST_MS = 1_000;
/** Between checks (the lists' own poll). */
export const NEEDS_YOU_EVERY_MS = 5_000;
/** A message still said to wait at a prompt the session no longer has: the
 *  longest between two reads of the Thread while nothing else changes (a
 *  start-up menu holds messages too, and no session says "waiting" then). */
export const HELD_REREAD_MS = 15_000;

export function turnNeedsYou(turn: ThreadTurn | null): boolean {
  return !!turn && !turn.end && turn.state === "needs-you";
}

/** The strip for a session at a prompt that no turn covers: asked for in
 *  the terminal, or so long ago that the server gave the turn up. */
function waitTurn(seen: RowEvidence, skewMs: number): ThreadTurn {
  const since = seen.waits.length && seen.leadSince ? seen.leadSince : seen.at;
  return {
    turnId: `wait:${since}`,
    state: "needs-you",
    phase: "waiting",
    startedAt: since,
    phaseSince: since,
    line: null,
    subagents: 0,
    subagentsDone: 0,
    background: 0,
    tally: { read: 0, search: 0, cmd: 0, edit: 0 },
    waitingOn: seen.waitOn ?? "permission",
    end: null,
    rev: 0,
    evidenceAt: seen.at,
    skewMs,
  };
}

/** `turn` as the strip shows it, given what the agent's session last said.
 *  Needs you while either says so; not any more once the session, on newer
 *  evidence, has gone on from that wait: its state then, or null when it is
 *  idle (the turn is over). Silence ends nothing. */
export function settledTurn(turn: ThreadTurn | null, seen: RowEvidence | null): ThreadTurn | null {
  if (!seen) return turn;
  const newer = !!turn && seen.at > Math.max(turn.phaseSince, turn.evidenceAt ?? Infinity);
  if (seen.display === "waiting") {
    if (!turn) return waitTurn(seen, 0);
    if (turn.end) return turn.end.reason === "stale" || seen.at > turn.end.at ? waitTurn(seen, turn.skewMs) : turn;
    if (turn.state === "needs-you") {
      // The same wait; the turn's body says "permission" for a subagent's.
      const same = seen.waits.includes(turn.phaseSince);
      return same && seen.waitOn === "subagent" && turn.waitingOn === "permission"
        ? { ...turn, waitingOn: "subagent" }
        : turn;
    }
    // `unverifiable` here: 30 quiet minutes at the prompt.
    if (!newer && turn.state !== "unverifiable") return turn;
    return { ...turn, state: "needs-you", phase: "waiting", phaseSince: seen.leadSince || seen.at, line: null, waitingOn: seen.waitOn ?? "permission" };
  }
  if (!turn || turn.end || turn.state !== "needs-you") return turn;
  // The server still says waiting, and so will each new frame (its counters
  // move on), but the agent has gone on from this very wait. `waitingOn`
  // stays, for the detail.
  if (seen.passed.includes(turn.phaseSince)) {
    return { ...turn, state: "working", phase: "working", line: null, waitingOn: seen.waitOn ?? turn.waitingOn };
  }
  // Silence and older news are no word on it.
  if (seen.display === "unverifiable" || !newer) return turn;
  // This very wait is still on, in a session the chat's row isn't mapped to.
  if (seen.waits.includes(turn.phaseSince)) return turn;
  if (seen.display === "idle") return null;
  return { ...turn, state: seen.display, phase: "working", phaseSince: seen.at, line: null, waitingOn: null };
}

/** When the agent last posted words of its own here (server ms, 0: never).
 *  Its posts carry its address; a person's, K2's notices and cards don't
 *  count. */
export function newestPostAt(thread: readonly ThreadMessage[], addr: string | null | undefined): number {
  const me = (addr || "").trim().toLowerCase();
  if (!me) return 0;
  for (let i = thread.length - 1; i >= 0; i--) {
    const m = thread[i];
    if (m.mine || m.kind !== "text" || m.systemNotice || m.deleted || m.provisional || m.at == null) continue;
    if (m.from.trim().toLowerCase() === me) return m.at * 1000;
  }
  return 0;
}

/** The newer of two answers about one chat's session. */
export function newerEvidence(a: RowEvidence | null, b: RowEvidence | null): RowEvidence | null {
  return a && b ? (b.at > a.at ? b : a) : a ?? b;
}

type Row = { path?: string; terminalId?: string | null; addr?: string | null };

/** Checks the open chat while `on`, and at once when the app comes back to
 *  the front. Returns what the agent's session last said (for
 *  `settledTurn`); null for a chat (`chat`) not checked yet. */
export function useNeedsYouWatch(opts: {
  chat: string;
  on: boolean;
  row: Row | undefined;
  /** The turn as last received. */
  turn: () => ThreadTurn | null;
  /** Re-read it (`GET /cli/thread/activity`). */
  readTurn: () => Promise<void>;
  /** Turn frames received so far. */
  frames: () => number;
  /** A message here is said to wait at a prompt. */
  held: boolean;
}): RowEvidence | null {
  const [seen, setSeen] = useState<{ chat: string; row: RowEvidence } | null>(null);
  // A read moved the strip on and no frame had: this chat's frames aren't
  // coming, so the checks go on until one does or the turn is over.
  const [lost, setLost] = useState<{ chat: string; frames: number } | null>(null);
  const now = useRef(opts);
  now.current = opts;
  const { chat } = opts;
  const turn = opts.turn();
  const unfed = !!lost && lost.chat === chat && lost.frames === opts.frames() && !!turn && !turn.end;
  const unfedRef = useRef(unfed);
  unfedRef.current = unfed;
  const on = !!chat && (opts.on || unfed);

  useEffect(() => {
    if (!on) return;
    let stopped = false;
    let busy = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const heldRead = { at: -1, when: 0 };
    const here = () => !stopped && now.current.chat === chat;

    const check = async () => {
      const snap = await useZenStore.getState().refreshActivity();
      if (!here()) return;
      const row = now.current.row;
      const said =
        snap && row ? rowEvidence(row, snap, isOverlayExtraAddr(row.addr), useZenStore.getState().chatSessions) : null;
      const waiting = said?.display === "waiting";
      if (said) setSeen({ chat, row: said });
      // The server's two answers agree: nothing more to ask it.
      const agreed = waiting || !!said?.passed.length;
      if (!agreed || unfedRef.current) {
        const asked = turnNeedsYou(now.current.turn());
        const frames = now.current.frames();
        await now.current.readTurn();
        if (!here()) return;
        if (asked && !turnNeedsYou(now.current.turn()) && now.current.frames() === frames) setLost({ chat, frames });
      }
      if (!now.current.held || waiting) return;
      const at = said?.at ?? 0;
      const t = Date.now();
      if (at === heldRead.at && t - heldRead.when < HELD_REREAD_MS) return;
      heldRead.at = at;
      heldRead.when = t;
      await useZenStore.getState().refreshOpenThread();
    };
    const plan = (ms: number) => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void run(), ms);
    };
    const run = async () => {
      if (busy || stopped) return;
      busy = true;
      try {
        if (document.visibilityState !== "hidden") await check();
      } catch {
        /* the next check */
      } finally {
        busy = false;
        if (!stopped) plan(NEEDS_YOU_EVERY_MS);
      }
    };
    const onVis = () => {
      if (document.visibilityState === "visible") void run();
    };
    plan(NEEDS_YOU_FIRST_MS);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [on, chat]);

  return seen && seen.chat === chat ? seen.row : null;
}
