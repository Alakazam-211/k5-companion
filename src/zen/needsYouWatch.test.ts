import { describe, expect, it } from "vitest";
import { chatSessionsOf, parseActivitySnapshot, rowEvidence, type RowEvidence } from "./agentActivity";
import { doubtedWait, newerEvidence, newestPostAt, settledTurn } from "./needsYouWatch";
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

describe("a server that says who waits", () => {
  const wait = (over: object = {}) => ({ by: "lead" as const, on: "permission" as const, since: T, confirmed: true, ...over });
  const asks = (over: Record<string, unknown> = {}) => turn({ sessionId: "m", waitingBy: "lead", waitingSince: T, waitingConfirmed: true, ...over });
  const nobody = (over: Record<string, unknown> = {}) =>
    turn({ sessionId: "m", state: "working", phase: "tool", line: "Running `make`", waitingOn: null, waitingBy: null, waitingSince: null, waitingConfirmed: null, ...over });
  const row = (display: RowEvidence["display"], at: number, said: RowEvidence["said"], over: Partial<RowEvidence> = {}) =>
    ({ ...evidence(display, at), said, ...over });
  const evidence = said;

  it("a null row next to a late turn that still says waiting: the row decides, at once", () => {
    expect(settledTurn(asks(), row("working", T + 1, null))).toMatchObject({ turnId: "t1", state: "working", phase: "working", waitingOn: null });
    expect(settledTurn(asks(), row("monitoring", T + 1, null))?.state).toBe("monitoring");
    expect(settledTurn(asks(), row("idle", T + 1, null))).toBeNull();
    const silent = settledTurn(asks(), row("unverifiable", T + 1, null))!;
    expect(threadDrawerLine(silent, T + 40 * 60_000)?.step.text).toBe("No update in 40m");
  });

  it("the turn turns it on early: evidence as new as the null row's, or newer", () => {
    const t = asks();
    expect(settledTurn(t, row("working", T - 5_000, null))).toBe(t);
    expect(settledTurn(t, row("working", T, null))).toBe(t);
    expect(settledTurn(t, null)).toBe(t);
  });

  it("the reverse: a turn that says nobody waits leaves a waiting row's mark on, and has the row read again", () => {
    const t = nobody({ evidenceAt: T + 1 });
    const seen = row("waiting", T, wait());
    expect(settledTurn(t, seen)).toMatchObject({ turnId: "t1", state: "needs-you", phase: "waiting", phaseSince: T, line: null });
    expect(doubtedWait(t, seen)).not.toBe("");
    expect(doubtedWait(nobody({ evidenceAt: T }), seen)).toBe("");
    expect(doubtedWait(asks({ evidenceAt: T + 1 }), seen)).toBe("");
    expect(doubtedWait(t, row("working", T, null))).toBe("");
    expect(doubtedWait(t, said("waiting", T))).toBe("");
    // The row's own end: the turn as it is.
    expect(settledTurn(t, row("working", T + 1, null))).toBe(t);
  });

  it("a message on its way to an agent at its prompt doesn't hide the prompt", () => {
    const t = nobody({ turnId: "t2", phase: "delivering", line: null, startedAt: T + 60_000, phaseSince: T + 60_000 });
    expect(t).not.toHaveProperty("said");
    expect(settledTurn(t, row("waiting", T, wait()))).toMatchObject({ turnId: "t2", state: "needs-you", phaseSince: T });
  });

  it("a subagent's wait survives whatever the agent itself does next", () => {
    const child = wait({ by: "subagent" });
    const seen = row("waiting", T + 90_000, child, { waitOn: "subagent", leadWorks: true, passed: [T] });
    for (const t of [asks({ waitingBy: "subagent", rev: 40 }), nobody({ rev: 41, evidenceAt: T + 90_000 })]) {
      expect(settledTurn(t, seen)).toMatchObject({ state: "needs-you", waitingOn: "subagent", leadWorks: true });
    }
    // Only the turn says who: no guess against it.
    expect(settledTurn(asks(), said("working", T - 1, { passed: [T] }))?.state).toBe("needs-you");
  });

  it("no turn, a given-up one or one from before the wait: a strip of the wait's own", () => {
    const seen = row("waiting", T + 5, wait());
    const before = nobody({ state: "idle", end: { reason: "reply", at: T - 10 } });
    for (const t of [null, nobody({ state: "stopped", end: { reason: "stale", at: T + 9_000 } }), before]) {
      expect(settledTurn(t, seen)).toMatchObject({ turnId: `wait:${T}`, startedAt: T, state: "needs-you", end: null });
    }
    // Ended during the wait, the row's word still to come: the same line, the same clock.
    const stopped = nobody({ state: "stopped", end: { reason: "interrupted", at: T + 6_000 } });
    expect(settledTurn(stopped, seen)).toMatchObject({ turnId: "t1", startedAt: T - 60_000, state: "needs-you" });
    expect(settledTurn(stopped, row("idle", T + 6_000, null))).toBe(stopped);
  });

  it("the turn hears of a newer wait first; a doubt the row has is shown", () => {
    const second = asks({ waitingBy: "subagent", waitingSince: T + 50_000, phaseSince: T + 50_000, evidenceAt: T + 50_000 });
    expect(settledTurn(second, row("waiting", T, wait()))).toMatchObject({ phaseSince: T + 50_000, waitingOn: "subagent" });
    // That one over, an earlier one still on: the row's, on newer evidence.
    expect(settledTurn(second, row("waiting", T + 60_000, wait()))).toMatchObject({ phaseSince: T, waitingOn: "permission" });
    expect(settledTurn(asks(), row("waiting", T, wait({ confirmed: false })))?.said?.confirmed).toBe(false);
  });

  it("another session's later wait doesn't replace the one the lists show", () => {
    const other = asks({ sessionId: "b", waitingSince: T + 50_000, phaseSince: T + 50_000, evidenceAt: T + 50_000 });
    expect(settledTurn(other, row("waiting", T + 50_000, wait(), { saidSid: "a" }))).toMatchObject({ phaseSince: T });
    expect(settledTurn(other, row("waiting", T, wait(), { saidSid: "b" }))).toMatchObject({ phaseSince: T + 50_000 });
  });

  it("nobody waits, whatever else the body says", () => {
    expect(nobody({ state: "needs-you", phase: "waiting", waitingOn: "permission" })).toMatchObject({ state: "working", phase: "working", waitingOn: null, said: null });
  });

  it("two rows with the same evidence: the later revision", () => {
    const off = row("working", T, null, { rev: 5 });
    const again = row("waiting", T, wait(), { rev: 6 });
    expect(newerEvidence(off, again)).toBe(again);
    expect(newerEvidence(again, off)).toBe(again);
  });
});
