// Is the agent at a prompt? One answer per session, for every mark.
//
// A server from 0.47.7 says it outright (`waitsOnPerson`, personWait): then
// that is the answer, and nothing below is applied. The rest is for servers
// that don't.
//
// ON as soon as the session's row says so. The row also ages: after 30
// minutes without an event the server calls it `unverifiable`, which is
// silence, not an answer, so a row whose agent (or subagent) is still down
// as waiting stays on.
//
// OFF when the row itself clears (the server ended the wait), or when the
// agent has gone on since. The row ends a wait on one event only: for the
// agent's own prompt the end of that very tool call, for a subagent's the
// end of that subagent's next one. When that event is slow (an approved
// command that runs for minutes) or never comes, the row says `waiting`
// while the agent works on. But an agent stopped at a prompt makes no new
// tool calls and posts nothing. So a tool call of its own after the wait
// began (a post is one), or a post seen in its chat, ends it here, until a
// new wait begins.
//
// Everything that shows a row's state reads it through here: the store's
// activity (Home, Agents, the chat's header and its strip) and
// `liveActivity` (rows from other servers).
//
// What a phone can't see: a stale wait of an agent that then does nothing
// more; a subagent still at its prompt while the agent goes on (the strip's
// detail keeps a word about it); and a second prompt of the agent's own
// inside a wait that never ended.

import type { ActivityDisplay } from "./agentActivity";
import { rowWait } from "./personWait";

/** Tool calls made together are reported late and out of order: one this
 *  soon (server ms) after the wait began is no new step. */
export const SAME_STEP_MS = 3_000;

type Wait = {
  rev: number;
  path: string | null;
  /** When this wait was first known (server ms). */
  from: number;
  /** The agent's own prompt: when its lead stopped. Null: a subagent's. */
  lead: number | null;
  /** Subagents waiting. */
  children: number;
  /** The agent's tool calls this turn, as the wait began. */
  tools: number;
  passed: boolean;
};

/** Server id → session id → its wait. */
const servers = new Map<string, Map<string, Wait>>();

type Raw = Record<string, unknown>;
const obj = (v: unknown): Raw => (v && typeof v === "object" ? (v as Raw) : {});
const trim = (p: string): string => p.replace(/\/+$/, "");
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** `on`: at a prompt. `passed`: the server still says so, but the agent has
 *  gone on since. Null: no wait. */
export type WaitState = "on" | "passed" | null;

function waits(r: Raw): boolean {
  if (r.display === "waiting") return true;
  return r.display === "unverifiable" && (obj(r.lead).state === "waiting" || num(obj(r.children).waiting) > 0);
}

/** One row as the server sent it (a snapshot's or a frame's). Every row goes
 *  through here, in any order and any number of times. */
export function waitState(serverId: string, row: unknown): WaitState {
  const r = obj(row);
  const sid = typeof r.sessionId === "string" ? r.sessionId : "";
  if (!sid) return null;
  const said = rowWait(r);
  if (said !== undefined) return saidState(serverId, sid, r, !!said);
  if (!serverId) return waits(r) ? "on" : null;
  const had = servers.get(serverId)?.get(sid);
  const rev = num(r.rev);
  if (had && rev < had.rev) return had.passed ? "passed" : "on";
  if (!waits(r)) {
    servers.get(serverId)?.delete(sid);
    return null;
  }
  const lead = obj(r.lead);
  const own = lead.state === "waiting" || lead.state === undefined ? num(lead.since) : null;
  const children = num(obj(r.children).waiting);
  const tools = num(obj(r.counts).tools);
  const at = num(r.evidenceAt);
  const path = typeof r.workspacePath === "string" ? trim(r.workspacePath) : null;
  const anew = !had || (own !== null ? own !== had.lead : had.lead !== null || children > had.children);
  const w: Wait = anew ? { rev, path, from: own || at, lead: own, children, tools, passed: false } : { ...had, rev, children };
  if (!anew && !w.passed && tools !== w.tools) {
    if (at - w.from <= SAME_STEP_MS) w.tools = tools;
    else w.passed = true;
  }
  keep(serverId, sid, w);
  return w.passed ? "passed" : "on";
}

function keep(serverId: string, sid: string, w: Wait): void {
  let known = servers.get(serverId);
  if (!known) servers.set(serverId, (known = new Map()));
  known.set(sid, w);
}

/** The server says who waits. A row that says "waiting" and names nobody is
 *  not waiting; it is remembered, so its workspace's rollup says the same. */
function saidState(serverId: string, sid: string, r: Raw, on: boolean): WaitState {
  if (on || r.display !== "waiting") {
    servers.get(serverId)?.delete(sid);
    return on ? "on" : null;
  }
  const path = typeof r.workspacePath === "string" ? trim(r.workspacePath) : null;
  if (serverId) keep(serverId, sid, { rev: num(r.rev), path, from: 0, lead: null, children: 0, tools: 0, passed: true });
  return "passed";
}

/** The agent posted in its chat at `at` (server ms): a wait of these
 *  sessions that began before has passed. True when one just did. */
export function notePost(serverId: string, sids: readonly string[], at: number): boolean {
  let moved = false;
  for (const sid of sids) {
    const w = servers.get(serverId)?.get(sid);
    if (!w || w.passed || !w.from || at - w.from <= SAME_STEP_MS) continue;
    w.passed = true;
    moved = true;
  }
  return moved;
}

/** The same for a workspace's rollup, after its rows: it keeps a wait that
 *  only went quiet, and drops one every session of it has gone on from. */
export function rollupWaitState(serverId: string, workspace: unknown): WaitState {
  const w = obj(workspace);
  if (typeof w.workspacePath !== "string") return null;
  const path = trim(w.workspacePath);
  const here = [...(servers.get(serverId)?.values() ?? [])].filter((x) => x.path === path);
  const passed = here.filter((x) => x.passed).length;
  if (w.display === "waiting") return passed > 0 && passed >= num(obj(w.counts).waiting) ? "passed" : "on";
  return w.display === "unverifiable" && here.length > passed ? "on" : null;
}

/** A row's display as every mark shows it. */
export function shownDisplay(display: ActivityDisplay, wait: WaitState): ActivityDisplay {
  if (wait === "on") return "waiting";
  return wait === "passed" && display === "waiting" ? "working" : display;
}

export function __resetPromptWaitForTests(): void {
  servers.clear();
}
