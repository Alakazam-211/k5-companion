// Live activity for rows from OTHER servers.
//
// A row from a server that isn't Zen's takes its activity from the pool's
// presence summary (read about every 30 s) or, for the Agents tab's
// server, a 5 s snapshot. So an agent that stopped needing you kept its
// triangle until the next check. Every signed-in server with
// `thread-read-v1` already has its events socket open, and its
// `activity_changed` frames already reach this phone (`unreadSync`, for
// the ✓ / × marks). This keeps a small per-server view of them:
//
//   - each session's latest display (with its workspace path and agent
//     name, to map it to a row the way the marks do), and
//   - each workspace's rollup, when a frame carries one,
//
// each stamped with when this phone saw it change. A row prefers the live
// value when it is newer than the summary (or snapshot) it would
// otherwise show (`liveRowBusy`).
//
// Cheap by design: the store is written only when a session's or a
// rollup's display changes (a counts tick writes nothing), and a server's
// view is dropped (rows fall back to the summary) when frames may have
// been missed: a socket reopen or lag, another daemon instance, a gap in
// `seq`. It never opens a socket. While a list scrolls, writes are held and
// the latest view lands once it is still (lib/listScroll).

import { create } from "zustand";
import { isBusy, type ActivityDisplay, type ChatSessions, type RowActivity } from "./agentActivity";
import { rollupWaitState, shownDisplay, waitState } from "./promptWait";
import { sessionInRow, type TurnRowRef } from "./turnMarks";
import { afterListScroll, dropHeldListWork } from "../lib/listScroll";

export type LiveSession = {
  display: ActivityDisplay;
  /** Workspace path, trailing slashes trimmed. */
  path: string | null;
  agentName: string | null;
  /** When this phone saw the display change (ms). */
  at: number;
  /** Its wait as promptWait has it, where that isn't what the server's
   *  summary would say (gone on from, or only gone quiet): it stands over
   *  one, however new. */
  own?: true;
};

export type LiveRollup = { display: ActivityDisplay; at: number; own?: true };

export type LiveServerView = {
  sessions: Record<string, LiveSession>;
  /** Workspace rollups by path (trailing slashes trimmed). */
  rollups: Record<string, LiveRollup>;
};

/** The rows' read side: server id → its live view. */
export const useLiveActivity = create<{ byServer: Record<string, LiveServerView> }>(() => ({
  byServer: {},
}));

/** Frame order per server (not in the store: it changes on every frame). */
const order = new Map<string, { instanceId: string | null; seq: number }>();

/** The view a list scroll is holding back (null: none held). Frames build
 *  on it, so nothing held is lost. */
let held: Record<string, LiveServerView> | null = null;
const HOLD_KEY = "live-activity";

function current(): Record<string, LiveServerView> {
  return held ?? useLiveActivity.getState().byServer;
}

function write(byServer: Record<string, LiveServerView>): void {
  held = byServer;
  afterListScroll(HOLD_KEY, () => {
    const next = held;
    held = null;
    if (next) useLiveActivity.setState({ byServer: next });
  });
}

type Raw = Record<string, unknown>;

function obj(v: unknown): Raw | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Raw) : null;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v ? v : null;
}

function trimPath(p: string): string {
  return p.replace(/\/+$/, "");
}

const DISPLAYS: readonly ActivityDisplay[] = ["working", "monitoring", "waiting", "unverifiable", "idle"];

function displayOf(v: unknown): ActivityDisplay | null {
  return DISPLAYS.find((d) => d === v) ?? null;
}

const EMPTY_VIEW: LiveServerView = { sessions: {}, rollups: {} };

/** One rollup from a frame's `workspace` / `workspaces` entry. */
function rollupOf(serverId: string, v: unknown): [string, ActivityDisplay, boolean] | null {
  const w = obj(v);
  const path = w ? str(w.workspacePath) : null;
  const d = w ? displayOf(w.display) : null;
  if (!path || !d) return null;
  const shown = shownDisplay(d, rollupWaitState(serverId, w));
  return [trimPath(path), shown, shown !== d];
}

/** A server's live view goes: rows show the summary again until frames
 *  arrive. A store write only if there was one. */
export function dropLiveActivity(serverId: string): void {
  order.delete(serverId);
  const cur = current();
  if (!cur[serverId]) return;
  const { [serverId]: _gone, ...rest } = cur;
  write(rest);
}

/** One `activity_changed` frame from `serverId`'s events socket. Safe to
 *  call twice for the same frame: one at or below the last `seq` of the
 *  same daemon instance is skipped. */
export function noteLiveActivityFrame(serverId: string, frame: unknown, now = Date.now()): void {
  const f = obj(frame);
  if (!f || f.kind !== "activity_changed" || !serverId) return;
  const inst = str(f.instanceId);
  const seq = typeof f.seq === "number" && Number.isInteger(f.seq) ? f.seq : null;
  let fresh = false;
  if (inst && seq !== null) {
    const o = order.get(serverId);
    if (o && inst === o.instanceId && seq <= o.seq) return;
    // Another daemon instance, or frames missed in between: what we hold
    // may be stale. Start over from this frame.
    if (o && (inst !== o.instanceId || seq !== o.seq + 1)) fresh = true;
    order.set(serverId, { instanceId: inst, seq });
  }

  const cur = current();
  const prev = fresh ? EMPTY_VIEW : cur[serverId] ?? EMPTY_VIEW;
  let sessions = prev.sessions;
  let rollups = prev.rollups;
  const editSessions = () => (sessions === prev.sessions ? (sessions = { ...prev.sessions }) : sessions);
  const editRollups = () => (rollups === prev.rollups ? (rollups = { ...prev.rollups }) : rollups);

  const removed = str(f.removed);
  if (removed && sessions[removed]) delete editSessions()[removed];

  const row = obj(f.row);
  const sid = row ? str(row.sessionId) : null;
  const said = row ? displayOf(row.display) : null;
  if (row && sid && said) {
    const d = shownDisplay(said, waitState(serverId, row));
    const own = d !== said;
    const rawPath = str(row.workspacePath);
    const path = rawPath ? trimPath(rawPath) : null;
    const agentName = str(row.agentName);
    const had = sessions[sid];
    if (!had || had.display !== d || had.path !== path || had.agentName !== agentName || !!had.own !== own) {
      editSessions()[sid] = { display: d, path, agentName, at: now, ...(own ? { own } : {}) };
    }
  }

  const setRollup = (path: string, display: ActivityDisplay, own: boolean) => {
    if (rollups[path]?.display === display && !!rollups[path].own === own) return;
    editRollups()[path] = { display, at: now, ...(own ? { own } : {}) };
  };
  // K2 0.46.8: a removal carries every rollup as of now.
  if (Array.isArray(f.workspaces)) {
    const seen = new Set<string>();
    for (const w of f.workspaces) {
      const r = rollupOf(serverId, w);
      if (!r) continue;
      seen.add(r[0]);
      setRollup(...r);
    }
    for (const path of Object.keys(rollups)) if (!seen.has(path)) delete editRollups()[path];
  }
  const one = rollupOf(serverId, f.workspace);
  if (one) setRollup(...one);

  if (!fresh && sessions === prev.sessions && rollups === prev.rollups) return;
  if (fresh && !cur[serverId] && !Object.keys(sessions).length && !Object.keys(rollups).length) return;
  write({ ...cur, [serverId]: { sessions, rollups } });
}

const RANK: Record<ActivityDisplay, number> = { waiting: 4, working: 3, monitoring: 2, unverifiable: 1, idle: 0 };

/** The live display a row would show, and when it last changed; null when
 *  the view knows nothing of the row.
 *   - `by: "workspace"` (rows that show the summary, a workspace rollup):
 *     a main chat row reads its workspace's rollup when frames carried it,
 *     else its sessions.
 *   - `by: "sessions"` (rows that show a snapshot): the row's sessions,
 *     as the snapshot does.
 *  A sidecar reads its own session either way. Sessions map to rows the
 *  way the ✓ / × marks do (`sessionInRow`). */
export function liveRowActivity(
  view: LiveServerView | undefined,
  row: TurnRowRef,
  isExtra: boolean,
  sessions: ChatSessions,
  by: "workspace" | "sessions"
): LiveRollup | null {
  if (!view) return null;
  if (!isExtra && by === "workspace" && row.path) {
    const r = view.rollups[trimPath(row.path)];
    if (r) return r;
  }
  let display: ActivityDisplay | null = null;
  let at = 0;
  let own = false;
  for (const [sid, s] of Object.entries(view.sessions)) {
    if (!sessionInRow(sid, s, row, isExtra, sessions)) continue;
    if (isExtra) return s;
    if (display === null || RANK[s.display] > RANK[display]) display = s.display;
    at = Math.max(at, s.at);
    own ||= !!s.own;
  }
  return display === null ? null : { display, at, ...(own ? { own } : {}) };
}

const ZERO = { subagents: 0, tools: 0, commands: 0 };
/** One object per display, so a row's memo sees the same value. */
const LIVE_BUSY: Partial<Record<ActivityDisplay, RowActivity>> = {
  working: { display: "working", counts: ZERO },
  waiting: { display: "waiting", counts: ZERO },
  monitoring: { display: "monitoring", counts: ZERO },
};

/** A row from another server: its live activity when the view holds a
 *  value newer than `baseAt` (when the summary or snapshot it would show
 *  was read; null: never), else `undefined` (show the base). A live value
 *  with the same display as `base` returns `base` (keeps its counts). */
export function liveRowBusy(
  view: LiveServerView | undefined,
  row: TurnRowRef,
  isExtra: boolean,
  sessions: ChatSessions,
  by: "workspace" | "sessions",
  baseAt: number | null | undefined,
  base: RowActivity | null
): RowActivity | null | undefined {
  const live = liveRowActivity(view, row, isExtra, sessions, by);
  if (!live || (!live.own && baseAt != null && live.at < baseAt)) return undefined;
  if (!isBusy(live.display)) return null;
  if (base && base.display === live.display) return base;
  return LIVE_BUSY[live.display] ?? null;
}

export function __resetLiveActivityForTests(): void {
  order.clear();
  held = null;
  dropHeldListWork(HOLD_KEY);
  useLiveActivity.setState({ byServer: {} });
}
