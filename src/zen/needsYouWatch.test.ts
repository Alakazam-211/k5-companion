import { describe, expect, it } from "vitest";
import { chatSessionsOf, parseActivitySnapshot, rowEvidence, type RowEvidence } from "./agentActivity";
import { newerEvidence, newestPostAt, settledTurn } from "./needsYouWatch";
import { threadDrawerLine, threadStripView } from "./threadStrip";
import { coerceThreadTurn, isActivityResetFrame } from "./threadTurn";

const T = 1_700_000_000_000;
const body = (over: Record<string, unknown> = {}) => ({
  turnId: "t1",
  state: "needs-you",
  phase: "waiting",
  waitingOn: "permission",
  startedAt: T - 60_000,
  phaseSince: T,
  evidenceAt: T,
  serverNow: T + 400,
  rev: 3,
  end: null,
  ...over,
});
const turn = (over: Record<string, unknown> = {}) => coerceThreadTurn(body(over), T)!;
const said = (display: RowEvidence["display"], at: number, over: Partial<RowEvidence> = {}): RowEvidence => ({
  display,
  at,
  leadSince: display === "waiting" ? T : at,
  waits: display === "waiting" ? [T] : [],
  passed: [],
  sids: display === "waiting" ? ["m"] : [],
  waitOn: display === "waiting" ? "permission" : null,
  ...over,
});

describe("settledTurn: the newer evidence stands", () => {
  it("the session moved on: working again, or gone when it is idle", () => {
    expect(settledTurn(turn(), said("working", T + 1))).toMatchObject({ turnId: "t1", state: "working", phase: "working", waitingOn: null });
    expect(settledTurn(turn(), said("monitoring", T + 1))?.state).toBe("monitoring");
    expect(settledTurn(turn(), said("idle", T + 1))).toBeNull();
  });

  it("a snapshot from before the prompt, or with no time after it, changes nothing", () => {
    const t = turn();
    for (const at of [T - 5_000, T]) {
      expect(settledTurn(t, said("working", at))).toBe(t);
      expect(settledTurn(t, said("idle", at))).toBe(t);
    }
    expect(settledTurn(t, null)).toBe(t);
    expect(settledTurn(t, said("unverifiable", T + 1))).toBe(t);
  });

  it("a new prompt right after an answered one stands", () => {
    const seen = said("idle", T + 1_000);
    expect(settledTurn(turn(), seen)).toBeNull();
    const again = turn({ phaseSince: T + 2_000, evidenceAt: T + 2_000, rev: 5 });
    expect(settledTurn(again, seen)).toBe(again);
    // A subagent's prompt leaves `phaseSince` (the agent's own state) alone.
    const child = turn({ evidenceAt: T + 2_000, rev: 5 });
    expect(settledTurn(child, seen)).toBe(child);
  });

  it("a server that sends no evidenceAt: its body is as old as its serverNow", () => {
    const old = turn({ evidenceAt: undefined });
    expect(settledTurn(old, said("working", T + 300))).toBe(old);
    expect(settledTurn(old, said("working", T + 500))?.state).toBe("working");
  });

  it("silence is no word on it", () => {
    const t = turn();
    expect(settledTurn(t, said("unverifiable", T + 9_000))).toBe(t);
  });

  it("at the prompt for over an hour: needs you when the server's turn went stale, ended, or is gone", () => {
    const seen = said("waiting", T);
    const stale = turn({ state: "unverifiable", phase: "stale", waitingOn: null });
    expect(settledTurn(stale, seen)).toMatchObject({ state: "needs-you", phaseSince: T });
    const over = turn({ state: "stopped", end: { reason: "stale", at: T + 3_600_000 } });
    for (const t of [over, null]) {
      const shown = settledTurn(t, seen)!;
      expect(shown).toMatchObject({ state: "needs-you", startedAt: T, waitingOn: "permission" });
      expect(threadStripView(shown, T + 4_200_000)?.ariaLabel).toContain("Agent needs you, for 1h");
    }
    // An end that came after the session's last word on the prompt stands.
    const done = turn({ state: "idle", end: { reason: "done", at: T + 10 } });
    expect(settledTurn(done, seen)).toBe(done);
  });

  it("this very wait, still on in another session, keeps it", () => {
    const t = turn();
    expect(settledTurn(t, said("idle", T + 9_000, { waits: [T] }))).toBe(t);
  });

  it("a running turn whose session stopped at a prompt since needs you; an older wait doesn't", () => {
    const t = turn({ state: "working", phase: "tool", line: "Running `make`", waitingOn: null });
    expect(settledTurn(t, said("waiting", T + 1, { waitOn: "question" }))).toMatchObject({ state: "needs-you", phase: "waiting", waitingOn: "question" });
    expect(settledTurn(t, said("waiting", T))).toBe(t);
    const done = turn({ state: "idle", end: { reason: "done", at: T } });
    expect(settledTurn(done, said("waiting", T + 1))?.state).toBe("needs-you");
  });

  it("the agent went on from this wait: Working with its counters, however new the turn's frames", () => {
    const t = turn({ evidenceAt: T + 90_000, rev: 40, subagents: 16, background: 31 });
    const seen = said("working", T + 60_000, { passed: [T], waitOn: "subagent" });
    const shown = settledTurn(t, seen);
    expect(shown).toMatchObject({ state: "working", subagents: 16, background: 31 });
    const line = threadDrawerLine(shown!, T + 90_000)!;
    expect(line.tone).toBe("working");
    expect(line.step.text).toBe("Working");
    expect(line.counters.map((c) => [c.key, c.count])).toEqual([["subagents", 16], ["background", 31]]);
    expect(line.detail.step?.text).toBe("A subagent may still be at a permission prompt");
    // Its own prompt now: another wait.
    const asked = turn({ phaseSince: T + 91_000, evidenceAt: T + 91_000, rev: 41 });
    expect(settledTurn(asked, seen)).toBe(asked);
  });

  it("newerEvidence takes the later of the two", () => {
    const a = said("waiting", T);
    const b = said("idle", T + 1);
    expect(newerEvidence(a, b)).toBe(b);
    expect(newerEvidence(b, a)).toBe(b);
    expect(newerEvidence(null, a)).toBe(a);
  });
});

it("newestPostAt: the agent's own words only", () => {
  const m = (from: string, at: number, over: object = {}) => ({ id: `${at}`, seq: at, text: "x", from, at, mine: false, kind: "text", choice: null, ...over });
  expect(newestPostAt([m("aspen", 5), m("bob", 6, { mine: true }), m("ana", 7), m("aspen", 8, { kind: "permission" })], "Aspen")).toBe(5_000);
  expect(newestPostAt([m("ana", 7)], "aspen")).toBe(0);
  expect(newestPostAt([m("aspen", 7)], null)).toBe(0);
});

describe("rowEvidence", () => {
  const row = (sessionId: string, display: string, since: number, evidenceAt: number, over: Record<string, unknown> = {}) => ({
    sessionId,
    agentName: sessionId,
    display,
    workspacePath: "/w",
    lead: { state: display === "waiting" ? "waiting" : display === "working" ? "working" : "idle", since },
    evidenceAt,
    ...over,
  });
  const sessions = chatSessionsOf([
    { terminalId: "main", isMainChat: true, cwd: "/w" },
    { terminalId: "rev", isMainChat: false, cwd: "/w" },
  ]);

  it("the main chat reads its own session, a sidecar its own", () => {
    const snap = parseActivitySnapshot({ rows: [row("main", "idle", T + 5, T + 1), row("rev", "waiting", T + 2, T + 3)] });
    expect(rowEvidence({ path: "/w/", addr: "w" }, snap, false, sessions)).toEqual({ display: "idle", at: T + 5, leadSince: T + 5, waits: [T + 2], passed: [], sids: [], waitOn: null });
    expect(rowEvidence({ path: "/w", addr: "w/rev" }, snap, true, sessions)).toEqual({ display: "waiting", at: T + 3, leadSince: T + 2, waits: [T + 2], passed: [], sids: ["rev"], waitOn: "permission" });
    expect(rowEvidence({ path: "/other", addr: "o" }, snap, false, sessions)).toBeNull();
  });

  it("says when it is a subagent that waits", () => {
    const snap = parseActivitySnapshot({
      rows: [row("main", "waiting", T, T + 9, { lead: { state: "working", since: T }, children: { waiting: 2 }, reason: "waiting_permission" })],
    });
    expect(rowEvidence({ path: "/w" }, snap, false, sessions)?.waitOn).toBe("subagent");
  });
});

describe("a subagent's prompt", () => {
  it("isn't said to be the agent's own", () => {
    const named = turn({ children: [{ kind: "subagent", state: "running" }, { kind: "subagent", state: "waiting" }] });
    expect(named.waitingOn).toBe("subagent");
    expect(threadStripView(named, T)?.step?.text).toBe("A subagent is at a permission prompt");
    // Not among the eight the body names: the session's row says it.
    const t = settledTurn(turn(), said("waiting", T, { waitOn: "subagent" }));
    expect(t?.waitingOn).toBe("subagent");
    expect(t?.state).toBe("needs-you");
  });
});

it("isActivityResetFrame", () => {
  expect(isActivityResetFrame({ collection: "activity_reset", seq: 0, id: null, activity: null })).toBe(true);
  expect(isActivityResetFrame({ collection: "activity", activity: {} })).toBe(false);
  expect(isActivityResetFrame(null)).toBe(false);
});
