// "Done, not seen yet" (✓) and "Turn failed" (×) marks, the desktop's
// unseen-done rule (K2 activity store, RL11), worked out on this phone.
//
// The server never sends these as a state. Each `activity_changed` frame
// carries `turnEnded: {outcome, reason, at} | null`; when a turn ends and
// its session settles (idle or monitoring) while this phone isn't looking
// at that agent's chat, the session gets a mark: failure → failed (×),
// any other ending → done (✓). Cancelled and boundary endings, and the
// quiet reasons below, never mark (and drop one that was on its way).
// A mark goes when the phone opens the chat, or the session is busy again
// (working or waiting).
//
// Marks are per-device view state, in memory, keyed by server id plus
// session id. Snapshots carry no seen-state, so marks missed while a
// socket was closed are not rebuilt (the desktop doesn't either). An older
// server without `turnEnded` simply never marks.

import { create } from "zustand";
import type { ActivityDisplay, ChatSessions } from "./agentActivity";

export type TurnMark = "done" | "failed";

/** Turn ends that never mark: boundaries, the person's own cancel, and
 *  process exits (the desktop's QUIET_REASONS). */
export const QUIET_REASONS: ReadonlySet<string> = new Set([
  "session_boundary",
  "compacted",
  "interrupted",
  "prompt_dismissed",
  "agent_exited",
  "pty_exited",
]);

/** A turn's end marks only once the session has stayed settled this long
 *  (the desktop's done debounce). */
export const TURN_MARK_SETTLE_MS = 4_000;
/** No mark for a turn that ends this soon after the session first worked
 *  (launch flicker). */
export const TURN_MARK_SPAWN_GRACE_MS = 5_000;

export type MarkedSession = {
  mark: TurnMark;
  /** The session's workspace path (trailing slashes trimmed). */
  path: string | null;
  agentName: string | null;
  at: number;
};

/** The rows' read side: server id → session id → mark. */
export const useTurnMarks = create<{ byServer: Record<string, Record<string, MarkedSession>> }>(() => ({
  byServer: {},
}));

type SessionMeta = { path: string | null; agentName: string | null };

type Engine = {
  instanceId: string | null;
  seq: number;
  display: Map<string, ActivityDisplay>;
  meta: Map<string, SessionMeta>;
  firstBusyAt: Map<string, number>;
  /** Turn ends waiting for their session to settle: the outcome. */
  pending: Map<string, string>;
  timers: Map<string, ReturnType<typeof setTimeout>>;
};

const engines = new Map<string, Engine>();

function engineFor(serverId: string): Engine {
  let e = engines.get(serverId);
  if (!e) {
    e = {
      instanceId: null,
      seq: -1,
      display: new Map(),
      meta: new Map(),
      firstBusyAt: new Map(),
      pending: new Map(),
      timers: new Map(),
    };
    engines.set(serverId, e);
  }
  return e;
}

type Raw = Record<string, unknown>;

function obj(v: unknown): Raw | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Raw) : null;
}

function trimPath(p: string): string {
  return p.replace(/\/+$/, "");
}

function str(v: unknown): string | null {
  return typeof v === "string" && v ? v : null;
}

const DISPLAYS: readonly ActivityDisplay[] = ["working", "monitoring", "waiting", "unverifiable", "idle"];

function displayOf(v: unknown): ActivityDisplay | null {
  return DISPLAYS.find((d) => d === v) ?? null;
}

function busy(d: ActivityDisplay | undefined): boolean {
  return d === "working" || d === "waiting";
}

function settled(d: ActivityDisplay | undefined): boolean {
  return d === "idle" || d === "monitoring";
}

// ── Which row a session belongs to (the activity dots' rule) ─────────────

export type TurnRowRef = { path?: string; terminalId?: string | null; addr?: string | null };

/** Is this session one the row shows? A sidecar: its own PTY, else its
 *  addr suffix as the agent name in the same workspace. A main chat: a
 *  session in its workspace that is a main chat, or (main chats unknown)
 *  any that isn't a sidecar, desktop tab or heartbeat. */
export function sessionInRow(
  sid: string,
  s: SessionMeta,
  row: TurnRowRef,
  isExtra: boolean,
  sessions: ChatSessions
): boolean {
  const path = row.path ? trimPath(row.path) : null;
  if (isExtra) {
    if (row.terminalId && sid === row.terminalId) return true;
    const addr = (row.addr || "").trim();
    const suffix = addr.split("/").slice(1).join("/");
    if (!suffix || !path || s.path !== path) return false;
    const n = s.agentName;
    return n === suffix || n === addr || !!n?.endsWith(`/${suffix}`);
  }
  if (!path || s.path !== path) return false;
  const mainIds = sessions.mainByPath[path] ?? [];
  if (mainIds.includes(sid)) return true;
  if (sessions.notMain[sid] || s.agentName?.includes(":hb:")) return false;
  return mainIds.length === 0;
}

/** The row's mark, if any: failed outranks done. */
export function turnMarkForRow(
  marks: Record<string, MarkedSession> | undefined,
  row: TurnRowRef,
  isExtra: boolean,
  sessions: ChatSessions
): TurnMark | null {
  if (!marks) return null;
  let out: TurnMark | null = null;
  for (const [sid, m] of Object.entries(marks)) {
    if (!sessionInRow(sid, m, row, isExtra, sessions)) continue;
    if (m.mark === "failed") return "failed";
    out = "done";
  }
  return out;
}

// ── What the phone is looking at ─────────────────────────────────────────

export type TurnMarkView = {
  serverId: string;
  rowId: string;
  row: TurnRowRef;
  isExtra: boolean;
  sessions: ChatSessions;
};

let view: TurnMarkView | null = null;

function viewing(serverId: string, sid: string, s: SessionMeta): boolean {
  return !!view && view.serverId === serverId && sessionInRow(sid, s, view.row, view.isExtra, view.sessions);
}

function dropMarks(serverId: string, match: (sid: string, m: MarkedSession) => boolean): void {
  const cur = useTurnMarks.getState().byServer;
  const marks = cur[serverId];
  if (!marks) return;
  let next: Record<string, MarkedSession> | null = null;
  for (const [sid, m] of Object.entries(marks)) {
    if (!match(sid, m)) continue;
    next ??= { ...marks };
    delete next[sid];
  }
  if (next) useTurnMarks.setState({ byServer: { ...cur, [serverId]: next } });
}

/** The chat on screen (null: none). Opening a chat clears its marks; a
 *  turn that ends while it is open never marks. */
export function setTurnMarkView(v: TurnMarkView | null): void {
  const same =
    (v === null && view === null) ||
    (!!v && !!view && v.serverId === view.serverId && v.rowId === view.rowId && v.sessions === view.sessions);
  view = v;
  if (same || !v) return;
  dropMarks(v.serverId, (sid, m) => sessionInRow(sid, m, v.row, v.isExtra, v.sessions));
}

// ── Frames ───────────────────────────────────────────────────────────────

function clearTimer(e: Engine, sid: string): void {
  const t = e.timers.get(sid);
  if (t === undefined) return;
  clearTimeout(t);
  e.timers.delete(sid);
}

function forget(e: Engine, sid: string): void {
  clearTimer(e, sid);
  e.pending.delete(sid);
  e.firstBusyAt.delete(sid);
  e.display.delete(sid);
}

function arm(serverId: string, e: Engine, sid: string, now: number): void {
  if (e.timers.has(sid)) return;
  const first = e.firstBusyAt.get(sid);
  if (first !== undefined && now - first < TURN_MARK_SPAWN_GRACE_MS) {
    e.pending.delete(sid);
    return;
  }
  e.timers.set(
    sid,
    setTimeout(() => {
      e.timers.delete(sid);
      const outcome = e.pending.get(sid);
      e.pending.delete(sid);
      const meta = e.meta.get(sid) ?? { path: null, agentName: null };
      if (outcome === undefined || !settled(e.display.get(sid)) || viewing(serverId, sid, meta)) return;
      const cur = useTurnMarks.getState().byServer;
      useTurnMarks.setState({
        byServer: {
          ...cur,
          [serverId]: {
            ...cur[serverId],
            [sid]: { mark: outcome === "failure" ? "failed" : "done", ...meta, at: Date.now() },
          },
        },
      });
    }, TURN_MARK_SETTLE_MS)
  );
}

/** One `activity_changed` frame from `serverId`'s events socket. Safe to
 *  call twice for the same frame (two subscribers): a frame at or below
 *  the last `seq` of the same daemon instance is skipped. */
export function noteTurnFrame(serverId: string, frame: unknown, now = Date.now()): void {
  const f = obj(frame);
  if (!f || f.kind !== "activity_changed" || !serverId) return;
  const e = engineFor(serverId);
  const inst = str(f.instanceId);
  const seq = typeof f.seq === "number" && Number.isInteger(f.seq) ? f.seq : null;
  if (inst && seq !== null) {
    if (inst === e.instanceId && seq <= e.seq) return;
    e.instanceId = inst;
    e.seq = seq;
  }
  const removed = str(f.removed);
  if (removed) forget(e, removed);
  const row = obj(f.row);
  const sid = row ? str(row.sessionId) : null;
  const d = row ? displayOf(row.display) : null;
  if (!row || !sid || !d) return;
  e.display.set(sid, d);
  const path = str(row.workspacePath);
  e.meta.set(sid, { path: path ? trimPath(path) : null, agentName: str(row.agentName) });
  if (busy(d)) {
    if (!e.firstBusyAt.has(sid)) e.firstBusyAt.set(sid, now);
    clearTimer(e, sid);
    // Live again: its old ending is no longer news.
    dropMarks(serverId, (s) => s === sid);
  }
  const ended = obj(f.turnEnded);
  if (ended) {
    const outcome = str(ended.outcome) ?? "none";
    const reason = str(ended.reason) ?? "";
    const quiet = QUIET_REASONS.has(reason) || outcome === "boundary" || outcome === "cancelled";
    if (quiet) {
      e.pending.delete(sid);
      clearTimer(e, sid);
    } else e.pending.set(sid, outcome);
  }
  if (e.pending.has(sid) && settled(d)) arm(serverId, e, sid, now);
}

/** A server signed out or forgotten: its marks and timers go. */
export function dropTurnMarks(serverId: string): void {
  const e = engines.get(serverId);
  if (e) for (const t of e.timers.values()) clearTimeout(t);
  engines.delete(serverId);
  const cur = useTurnMarks.getState().byServer;
  if (cur[serverId]) {
    const { [serverId]: _gone, ...rest } = cur;
    useTurnMarks.setState({ byServer: rest });
  }
}

export function __resetTurnMarksForTests(): void {
  for (const e of engines.values()) for (const t of e.timers.values()) clearTimeout(t);
  engines.clear();
  view = null;
  useTurnMarks.setState({ byServer: {} });
}
