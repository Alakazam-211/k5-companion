// Agent status for the Chats list: a mark per row (counts are parsed but
// the lists don't draw them; see `sameActivity`).
//
// Source: `GET /cli/activity/snapshot` (K2 0.45.0+). One row per live v2
// session (`sessionId` = the PTY id) and one rollup per workspace (the
// highest display: waiting > working > monitoring > unverifiable > idle).
// `counts {subagents, tools, commands}` arrived in 0.45.2; missing = zeros.
//
// A main chat row reads only its main session(s): the `isMainChat` PTY ids
// from GET /cli/companion/sessions (`terminalId` = activity `sessionId`).
// Unknown ids fall back to the workspace's sessions minus the ones known
// not to be main (sidecars, desktop tabs, heartbeats). Counts are summed
// over busy sessions (desktop Zen Agents widget, `zen-counts.ts`).
// A sidecar row reads its own session: by `terminalId`, else by its addr
// suffix (the activity `agentName`) in the same workspace.

import { oneWait, rowWait, sameWait, type SaidWait } from "./personWait";
import { rollupWaitState, shownDisplay, waitState } from "./promptWait";

export type ActivityDisplay = "working" | "monitoring" | "waiting" | "unverifiable" | "idle";

export type ActivityCounts = { subagents: number; tools: number; commands: number };

export type RowActivity = { display: ActivityDisplay; counts: ActivityCounts };

/** `harness` is the snapshot's LLM id for that PTY (`claude`, `grok`, …);
 *  `at` its newest evidence (ms), to pick between sessions; `leadSince`
 *  since when its lead is in its state (the Thread turn's `phaseSince`
 *  while it needs you). While it waits: `wait` (promptWait; `passed` shows
 *  as working) and `waitOn`, what waits on a person. `said`: who waits in
 *  the server's own words (personWait; absent: an older server), with
 *  `rev`, the row's, and `leadWorks`, whether the agent itself works. */
export type SessionActivity = RowActivity & {
  path?: string;
  agentName?: string;
  harness?: string;
  at?: number;
  leadSince?: number;
  wait?: "on" | "passed";
  waitOn?: WaitOn;
  said?: SaidWait;
  rev?: number;
  leadWorks?: boolean;
};

/** The agent at a permission prompt or a question, or a subagent of it at a
 *  prompt (the agent itself may well be working). */
export type WaitOn = "permission" | "question" | "subagent";

export type ActivitySnapshot = {
  byPath: Record<string, RowActivity>;
  bySession: Record<string, SessionActivity>;
};

export const EMPTY_ACTIVITY: ActivitySnapshot = { byPath: {}, bySession: {} };

const DISPLAYS: readonly ActivityDisplay[] = [
  "working",
  "monitoring",
  "waiting",
  "unverifiable",
  "idle",
];

function display(v: unknown): ActivityDisplay | null {
  return DISPLAYS.find((d) => d === v) ?? null;
}

function n(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
}

function countsOf(v: unknown): ActivityCounts {
  const c = v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  return { subagents: n(c.subagents), tools: n(c.tools), commands: n(c.commands) };
}

export function isBusy(d: ActivityDisplay): boolean {
  return d === "working" || d === "monitoring" || d === "waiting";
}

function trimPath(p: string): string {
  return p.replace(/\/+$/, "");
}

/** A row's newest evidence: its lead turn's `since`, else `evidenceAt`. */
function newestAt(r: Record<string, unknown>): number | null {
  const lead = r.lead && typeof r.lead === "object" ? (r.lead as Record<string, unknown>) : null;
  const since = typeof lead?.since === "number" ? lead.since : 0;
  const ev = typeof r.evidenceAt === "number" ? r.evidenceAt : 0;
  const at = Math.max(since, ev);
  return at > 0 ? at : null;
}

/** When the lead went into the state it is in (server ms). */
function leadSince(r: Record<string, unknown>): number | null {
  const lead = r.lead && typeof r.lead === "object" ? (r.lead as Record<string, unknown>) : null;
  return typeof lead?.since === "number" && lead.since > 0 ? lead.since : null;
}

function waitOn(r: Record<string, unknown>, said: SaidWait): WaitOn {
  if (said?.by === "subagent") return "subagent";
  if (said?.by && said.on) return said.on;
  const lead = r.lead as { state?: unknown } | null | undefined;
  const children = r.children as { waiting?: unknown } | null | undefined;
  if (lead?.state && lead.state !== "waiting" && n(children?.waiting) > 0) return "subagent";
  return r.reason === "waiting_question" ? "question" : "permission";
}

function leadWorks(r: Record<string, unknown>): boolean {
  return (r.lead as { state?: unknown } | null | undefined)?.state === "working";
}

/** A heartbeat's session (`<id>:hb:<name>`), not the agent's chat. */
function isHeartbeat(r: SessionActivity): boolean {
  return !!r.agentName && r.agentName.includes(":hb:");
}

/** A snapshot body as the marks show it. `serverId`: whose it is, so a wait
 *  the agent has gone on from doesn't show (promptWait). */
export function parseActivitySnapshot(body: unknown, serverId = ""): ActivitySnapshot {
  if (!body || typeof body !== "object") return EMPTY_ACTIVITY;
  const b = body as { rows?: unknown; workspaces?: unknown };
  const bySession: Record<string, SessionActivity> = {};
  const summed: Record<string, ActivityCounts> = {};
  for (const raw of Array.isArray(b.rows) ? b.rows : []) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    const said = display(r.display);
    if (!said) continue;
    const wait = waitState(serverId, r);
    const asks = rowWait(r);
    const d = shownDisplay(said, wait);
    const counts = countsOf(r.counts);
    if (typeof r.sessionId === "string" && r.sessionId) {
      bySession[r.sessionId] = {
        display: d,
        counts,
        ...(typeof r.workspacePath === "string" && r.workspacePath
          ? { path: trimPath(r.workspacePath) }
          : {}),
        ...(typeof r.agentName === "string" && r.agentName ? { agentName: r.agentName } : {}),
        ...(typeof r.harness === "string" && r.harness ? { harness: r.harness } : {}),
        ...(newestAt(r) ? { at: newestAt(r)! } : {}),
        ...(leadSince(r) ? { leadSince: leadSince(r)! } : {}),
        ...(wait ? { wait, waitOn: waitOn(r, asks) } : {}),
        ...(asks !== undefined ? { said: asks, rev: n(r.rev), leadWorks: leadWorks(r) } : {}),
      };
    }
    // An idle session's finished turn is not "now".
    if (isBusy(d) && typeof r.workspacePath === "string" && r.workspacePath) {
      const key = trimPath(r.workspacePath);
      const s = summed[key] ?? { subagents: 0, tools: 0, commands: 0 };
      summed[key] = {
        subagents: s.subagents + counts.subagents,
        tools: s.tools + counts.tools,
        commands: s.commands + counts.commands,
      };
    }
  }
  const byPath: Record<string, RowActivity> = {};
  for (const raw of Array.isArray(b.workspaces) ? b.workspaces : []) {
    if (!raw || typeof raw !== "object") continue;
    const w = raw as Record<string, unknown>;
    const said = display(w.display);
    const d = said && shownDisplay(said, rollupWaitState(serverId, w));
    if (!d || typeof w.workspacePath !== "string" || !w.workspacePath) continue;
    const key = trimPath(w.workspacePath);
    byPath[key] = {
      display: d,
      counts: summed[key] ?? { subagents: 0, tools: 0, commands: 0 },
    };
  }
  return { byPath, bySession };
}

/** Which live PTYs are main chats, from GET /cli/companion/sessions. */
export type ChatSessions = {
  /** Main-chat `terminalId`s per workspace path (`isMainChat: true`). */
  mainByPath: Record<string, string[]>;
  /** Every other `terminalId`: sidecars, desktop tabs, heartbeats. */
  notMain: Record<string, true>;
};

export const NO_CHAT_SESSIONS: ChatSessions = { mainByPath: {}, notMain: {} };

export function chatSessionsOf(
  sessions: { cwd?: unknown; isMainChat?: unknown; terminalId?: unknown }[]
): ChatSessions {
  const mainByPath: Record<string, string[]> = {};
  const notMain: Record<string, true> = {};
  for (const s of sessions) {
    const id = typeof s.terminalId === "string" ? s.terminalId.trim() : "";
    if (!id) continue;
    const path = typeof s.cwd === "string" ? trimPath(s.cwd.trim()) : "";
    if (s.isMainChat === true && path) (mainByPath[path] ??= []).push(id);
    else notMain[id] = true;
  }
  return { mainByPath, notMain };
}

const RANK: Record<ActivityDisplay, number> = {
  waiting: 4,
  working: 3,
  monitoring: 2,
  unverifiable: 1,
  idle: 0,
};

/** Rollup of some sessions: the highest display, counts of the busy ones. */
function rollup(rows: RowActivity[]): RowActivity {
  let d: ActivityDisplay = "idle";
  const counts = { subagents: 0, tools: 0, commands: 0 };
  for (const r of rows) {
    if (RANK[r.display] > RANK[d]) d = r.display;
    if (!isBusy(r.display)) continue;
    counts.subagents += r.counts.subagents;
    counts.tools += r.counts.tools;
    counts.commands += r.counts.commands;
  }
  return { display: d, counts };
}

/** A snapshot's sessions grouped by workspace path (in snapshot order),
 *  and each path's main-chat result. Built once per snapshot: the lists
 *  ask for every row on every render. Snapshots are never changed in
 *  place (each frame or read makes a new one). */
type SessionIndex = {
  byPath: Map<string, [string, SessionActivity][]>;
  main: Map<string, { sessions: ChatSessions; out: RowActivity | undefined }>;
};
const sessionIndexes = new WeakMap<Record<string, SessionActivity>, SessionIndex>();
const NO_SESSIONS_HERE: [string, SessionActivity][] = [];

function sessionIndexOf(snap: ActivitySnapshot): SessionIndex {
  let ix = sessionIndexes.get(snap.bySession);
  if (!ix) {
    const byPath = new Map<string, [string, SessionActivity][]>();
    for (const e of Object.entries(snap.bySession)) {
      const p = e[1].path;
      if (typeof p !== "string") continue;
      const list = byPath.get(p);
      if (list) list.push(e);
      else byPath.set(p, [e]);
    }
    ix = { byPath, main: new Map() };
    sessionIndexes.set(snap.bySession, ix);
  }
  return ix;
}

/** Sessions at `path`, in snapshot order. */
function sessionsAt(snap: ActivitySnapshot, path: string): [string, SessionActivity][] {
  return sessionIndexOf(snap).byPath.get(path) ?? NO_SESSIONS_HERE;
}

/** A main chat's sessions among the ones in its workspace. */
function mainSessions(
  here: [string, SessionActivity][],
  path: string,
  sessions: ChatSessions
): [string, SessionActivity][] {
  const mainIds = sessions.mainByPath[path] ?? [];
  const mine = here.filter(([id]) => mainIds.includes(id));
  return mine.length ? mine : here.filter(([id]) => !sessions.notMain[id]);
}

function mainActivity(
  path: string,
  snap: ActivitySnapshot,
  sessions: ChatSessions
): RowActivity | undefined {
  const here = sessionsAt(snap, path);
  // No session rows for the workspace at all: only the rollup is left.
  if (!here.length) return snap.byPath[path];
  // The same answer (the same object) for the same snapshot and sessions.
  const ix = sessionIndexOf(snap);
  const hit = ix.main.get(path);
  if (hit && hit.sessions === sessions) return hit.out;
  const mine = mainSessions(here, path, sessions);
  const out = mine.length ? rollup(mine.map(([, r]) => r)) : undefined;
  ix.main.set(path, { sessions, out });
  return out;
}

function sidecarActivity(
  row: { path?: string; terminalId?: string | null; addr?: string | null },
  snap: ActivitySnapshot
): SessionActivity | undefined {
  const byId = row.terminalId ? snap.bySession[row.terminalId] : undefined;
  if (byId) return byId;
  // terminalId is often null at list time (remembered sidecars, a PTY
  // spawned later). The activity agentName is the addr suffix.
  const addr = (row.addr || "").trim();
  const suffix = addr.split("/").slice(1).join("/");
  if (!suffix || !row.path) return undefined;
  const path = trimPath(row.path);
  return sessionsAt(snap, path).find(
    ([, r]) => r.agentName === suffix || r.agentName === addr || !!r.agentName?.endsWith(`/${suffix}`)
  )?.[1];
}

/** The LLM a chat row runs (its session's snapshot `harness`), busy or
 *  idle. Main: the main-chat PTY, else the workspace's one non-sidecar
 *  session (heartbeats skipped); two LLMs there = the most recent. Null
 *  when no session tells. */
export function harnessForRow(
  row: { path?: string; terminalId?: string | null; addr?: string | null },
  snap: ActivitySnapshot,
  isExtra: boolean,
  sessions: ChatSessions = NO_CHAT_SESSIONS
): string | null {
  if (isExtra) return sidecarActivity(row, snap)?.harness ?? null;
  if (!row.path) return null;
  const path = trimPath(row.path);
  const here = sessionsAt(snap, path).filter(([, r]) => !!r.harness);
  const mainIds = sessions.mainByPath[path] ?? [];
  let mine = here.filter(([id]) => mainIds.includes(id));
  if (!mine.length) mine = here.filter(([id, r]) => !sessions.notMain[id] && !isHeartbeat(r));
  if (!mine.length) return null;
  const kinds = new Set(mine.map(([, r]) => r.harness));
  if (kinds.size === 1) return [...kinds][0]!;
  // Two LLMs on the workspace (a Claude chat beside a Grok sidecar): the
  // one used most recently.
  return [...mine].sort(([, a], [, b]) => (b.at ?? 0) - (a.at ?? 0))[0]![1].harness ?? null;
}

/** The activity a Chats row shows, or null (idle or unknown). */
export function activityForRow(
  row: {
    path?: string;
    terminalId?: string | null;
    addr?: string | null;
    sharedActivity?: "idle" | "working" | "waiting";
  },
  snap: ActivitySnapshot,
  isExtra: boolean,
  sessions: ChatSessions = NO_CHAT_SESSIONS
): RowActivity | null {
  // An agent shared with a Voice & Chat only login: `/cli/shared`'s one
  // word for this login's conversation (no counts).
  if (row.sharedActivity) {
    return row.sharedActivity === "idle"
      ? null
      : { display: row.sharedActivity, counts: { subagents: 0, tools: 0, commands: 0 } };
  }
  const hit = isExtra
    ? sidecarActivity(row, snap)
    : row.path
      ? mainActivity(trimPath(row.path), snap, sessions)
      : undefined;
  return hit && isBusy(hit.display) ? hit : null;
}

/** What a snapshot says of one chat's agent, idle included. */
export type RowEvidence = {
  display: ActivityDisplay;
  /** The newest evidence behind it (server ms). */
  at: number;
  /** When its lead last changed state (server ms; 0 unknown). */
  leadSince: number;
  /** `leadSince` of every session waiting in the snapshot, this agent's or
   *  not: a wait that is in here is still on. */
  waits: number[];
  /** ... and of this agent's waits that the server still names but the
   *  agent has gone on from. */
  passed: number[];
  /** This agent's sessions that are waiting. */
  sids: string[];
  /** While it waits: on what. The agent's own prompt before a subagent's. */
  waitOn: WaitOn | null;
  /** Who waits, as the server says it (personWait). Absent: not known. */
  said?: SaidWait;
  /** Which session's wait `said` is. */
  saidSid?: string;
  /** With `said`: the row's revision (two answers with the same evidence:
   *  the higher is newer), and whether the agent itself is at work. */
  rev?: number;
  leadWorks?: boolean;
};

/** The state of a chat's session(s), mapped as its row is in the lists, and
 *  how new it is. Null when the snapshot has no session of it, or none
 *  that says when. */
export function rowEvidence(
  row: { path?: string; terminalId?: string | null; addr?: string | null },
  snap: ActivitySnapshot,
  isExtra: boolean,
  sessions: ChatSessions = NO_CHAT_SESSIONS
): RowEvidence | null {
  let mine: [string, SessionActivity][] = [];
  if (isExtra) {
    const one = sidecarActivity(row, snap);
    mine = Object.entries(snap.bySession).filter(([, r]) => r === one);
  } else if (row.path) {
    const path = trimPath(row.path);
    mine = mainSessions(sessionsAt(snap, path), path, sessions);
  }
  const rows = mine.map(([, r]) => r);
  const at = Math.max(0, ...rows.map((r) => r.at ?? 0));
  if (!at) return null;
  const since = (list: SessionActivity[], wait: "on" | "passed") =>
    list.flatMap((r) => (r.wait === wait && r.leadSince ? [r.leadSince] : []));
  const on = rows.flatMap((r) => (r.wait && r.waitOn ? [r.waitOn] : []));
  const said = oneWait(rows.map((r) => r.said));
  const saidSid = said && mine.find(([, r]) => r.said === said)?.[0];
  return {
    display: rollup(rows).display,
    at,
    leadSince: Math.max(0, ...rows.map((r) => r.leadSince ?? 0)),
    waits: since(Object.values(snap.bySession), "on"),
    passed: since(rows, "passed"),
    sids: mine.flatMap(([id, r]) => (r.wait === "on" ? [id] : [])),
    waitOn: on.find((w) => w !== "subagent") ?? on[0] ?? null,
    ...(said !== undefined
      ? { said, ...(saidSid ? { saidSid } : {}), rev: Math.max(0, ...rows.map((r) => r.rev ?? 0)), leadWorks: rows.some((r) => r.leadWorks) }
      : {}),
  };
}

/** Is `sid` known to be another session than the chat's: a heartbeat's, a
 *  sidecar's, a tab's? False when this phone can't tell. */
export function otherSession(
  row: { path?: string; terminalId?: string | null; addr?: string | null },
  snap: ActivitySnapshot,
  isExtra: boolean,
  sessions: ChatSessions,
  sid: string
): boolean {
  const there = snap.bySession[sid];
  if (isExtra) {
    const own = sidecarActivity(row, snap);
    return !!own && !!there && own !== there;
  }
  if (!row.path || sessions.mainByPath[trimPath(row.path)]?.includes(sid)) return false;
  return !!sessions.notMain[sid] || (!!there && isHeartbeat(there));
}

function sameRows(
  a: Record<string, SessionActivity>,
  b: Record<string, SessionActivity>
): boolean {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((k) => {
    const x = a[k];
    const y = b[k];
    return (
      !!y &&
      x.display === y.display &&
      x.path === y.path &&
      x.agentName === y.agentName &&
      x.harness === y.harness &&
      sameWait(x.said, y.said)
    );
  });
}

/** Same as far as the lists can tell: each row's display (the mark's
 *  shape and color), the fields that map a session to a row (path, agent
 *  name) and its LLM (the icon); and who waits since when, which the open
 *  chat's strip says. Counts are left out on purpose: a busy
 *  agent bumps them every few seconds, the lists don't draw them, and a
 *  count-only change used to re-render both whole lists mid-scroll. A
 *  snapshot kept because it is the "same" may carry older counts. */
export function sameActivity(a: ActivitySnapshot, b: ActivitySnapshot): boolean {
  return sameRows(a.byPath, b.byPath) && sameRows(a.bySession, b.bySession);
}

/** "2 subagents · 14 tools · 5 commands"; zero parts left out; null if none. */
export function countsText(c: ActivityCounts | null | undefined): string | null {
  if (!c) return null;
  const part = (v: number, one: string) => (v > 0 ? `${v} ${one}${v === 1 ? "" : "s"}` : null);
  const parts = [
    part(c.subagents, "subagent"),
    part(c.tools, "tool"),
    part(c.commands, "command"),
  ].filter((p): p is string => p !== null);
  return parts.length ? parts.join(" · ") : null;
}

/** The state word alone: "Working", "Monitoring", "Needs you". The lists
 *  say this (their activity is kept only on a visible change, so counts
 *  there could be stale). */
export function activityWord(a: RowActivity): string {
  return a.display === "waiting" ? "Needs you" : a.display === "monitoring" ? "Monitoring" : "Working";
}

/** The row's status line: "Working · 14 tools · 5 commands", "Needs you". */
export function activityRowText(a: RowActivity): string {
  const word = activityWord(a);
  const counts = countsText(a.counts);
  return counts ? `${word} · ${counts}` : word;
}

/** Status colour for a busy agent: amber needs you, accent monitoring, green working. */
export function activityColor(a: RowActivity): string {
  return a.display === "waiting"
    ? "var(--warning)"
    : a.display === "monitoring"
      ? "var(--accent)"
      : "var(--success)";
}
