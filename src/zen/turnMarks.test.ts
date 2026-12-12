import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NO_CHAT_SESSIONS, type ChatSessions } from "./agentActivity";
import {
  __resetTurnMarksForTests,
  noteTurnFrame,
  sessionInRow,
  setTurnMarkView,
  turnMarkForRow,
  TURN_MARK_SETTLE_MS,
  TURN_MARK_SPAWN_GRACE_MS,
  useTurnMarks,
} from "./turnMarks";

const S = "srv-1";
let seq = 0;

function frame(
  sid: string,
  display: string,
  turnEnded: { outcome: string; reason: string } | null = null,
  extra: Record<string, unknown> = {}
) {
  seq += 1;
  return {
    kind: "activity_changed",
    instanceId: "inst-1",
    seq,
    row: { sessionId: sid, display, workspacePath: "/w/alpha/", agentName: "alpha" },
    removed: null,
    turnEnded: turnEnded ? { ...turnEnded, at: Date.now() } : null,
    workspace: null,
    ...extra,
  };
}

/** A turn that ran long enough to mark, then ended with `outcome`. */
function runTurn(sid: string, outcome: string, reason = "turn_done", server = S) {
  noteTurnFrame(server, frame(sid, "working"));
  vi.advanceTimersByTime(TURN_MARK_SPAWN_GRACE_MS + 1_000);
  noteTurnFrame(server, frame(sid, "idle", { outcome, reason }));
}

function marks(server = S) {
  return useTurnMarks.getState().byServer[server] ?? {};
}

const main = { id: "/w/alpha", path: "/w/alpha", addr: "alpha" };

beforeEach(() => {
  vi.useFakeTimers();
  __resetTurnMarksForTests();
  seq = 0;
});

afterEach(() => {
  __resetTurnMarksForTests();
  vi.useRealTimers();
});

describe("turn marks (the desktop's unseen-done rule)", () => {
  it("a successful turn that settles unseen marks ✓ after the settle wait", () => {
    runTurn("p1", "success");
    expect(marks().p1).toBeUndefined();
    vi.advanceTimersByTime(TURN_MARK_SETTLE_MS);
    expect(marks().p1).toMatchObject({ mark: "done", path: "/w/alpha", agentName: "alpha" });
    expect(turnMarkForRow(marks(), main, false, NO_CHAT_SESSIONS)).toBe("done");
  });

  it("a failed turn marks ×", () => {
    runTurn("p1", "failure", "turn_failed");
    vi.advanceTimersByTime(TURN_MARK_SETTLE_MS);
    expect(marks().p1?.mark).toBe("failed");
  });

  it("cancelled, boundary and quiet reasons never mark", () => {
    runTurn("p1", "cancelled");
    runTurn("p2", "boundary");
    runTurn("p3", "success", "interrupted");
    runTurn("p4", "success", "compacted");
    runTurn("p5", "failure", "pty_exited");
    vi.advanceTimersByTime(TURN_MARK_SETTLE_MS);
    expect(marks()).toEqual({});
  });

  it("a quiet end drops a mark that was on its way", () => {
    runTurn("p1", "success");
    vi.advanceTimersByTime(1_000);
    noteTurnFrame(S, frame("p1", "idle", { outcome: "cancelled", reason: "interrupted" }));
    vi.advanceTimersByTime(TURN_MARK_SETTLE_MS);
    expect(marks().p1).toBeUndefined();
  });

  it("a turn that ends right after the session first worked (launch) never marks", () => {
    noteTurnFrame(S, frame("p1", "working"));
    vi.advanceTimersByTime(1_000);
    noteTurnFrame(S, frame("p1", "idle", { outcome: "success", reason: "turn_done" }));
    vi.advanceTimersByTime(TURN_MARK_SETTLE_MS);
    expect(marks().p1).toBeUndefined();
  });

  it("working again before the wait ends: no mark; working again later clears it", () => {
    runTurn("p1", "success");
    noteTurnFrame(S, frame("p1", "working"));
    vi.advanceTimersByTime(TURN_MARK_SETTLE_MS);
    expect(marks().p1).toBeUndefined();

    noteTurnFrame(S, frame("p1", "idle", { outcome: "success", reason: "turn_done" }));
    vi.advanceTimersByTime(TURN_MARK_SETTLE_MS);
    expect(marks().p1?.mark).toBe("done");
    noteTurnFrame(S, frame("p1", "working"));
    expect(marks().p1).toBeUndefined();
  });

  it("needs you (waiting) clears it too; monitoring counts as settled", () => {
    noteTurnFrame(S, frame("p1", "working"));
    vi.advanceTimersByTime(TURN_MARK_SPAWN_GRACE_MS + 1_000);
    noteTurnFrame(S, frame("p1", "monitoring", { outcome: "success", reason: "turn_done" }));
    vi.advanceTimersByTime(TURN_MARK_SETTLE_MS);
    expect(marks().p1?.mark).toBe("done");
    noteTurnFrame(S, frame("p1", "waiting"));
    expect(marks().p1).toBeUndefined();
  });

  it("the open chat never marks, and opening a chat clears its marks", () => {
    setTurnMarkView({ serverId: S, rowId: main.id, row: main, isExtra: false, sessions: NO_CHAT_SESSIONS });
    runTurn("p1", "success");
    vi.advanceTimersByTime(TURN_MARK_SETTLE_MS);
    expect(marks().p1).toBeUndefined();

    setTurnMarkView(null);
    runTurn("p1", "failure");
    vi.advanceTimersByTime(TURN_MARK_SETTLE_MS);
    expect(marks().p1?.mark).toBe("failed");
    setTurnMarkView({ serverId: S, rowId: main.id, row: main, isExtra: false, sessions: NO_CHAT_SESSIONS });
    expect(marks().p1).toBeUndefined();
  });

  it("another server's open chat doesn't count as seen", () => {
    setTurnMarkView({ serverId: "other", rowId: main.id, row: main, isExtra: false, sessions: NO_CHAT_SESSIONS });
    runTurn("p1", "success");
    vi.advanceTimersByTime(TURN_MARK_SETTLE_MS);
    expect(marks().p1?.mark).toBe("done");
  });

  it("marks are keyed by server plus session", () => {
    runTurn("p1", "success", "turn_done", "srv-a");
    runTurn("p1", "failure", "turn_failed", "srv-b");
    vi.advanceTimersByTime(TURN_MARK_SETTLE_MS);
    expect(marks("srv-a").p1?.mark).toBe("done");
    expect(marks("srv-b").p1?.mark).toBe("failed");
  });

  it("the same frame twice (two subscribers) is applied once", () => {
    noteTurnFrame(S, frame("p1", "working"));
    vi.advanceTimersByTime(TURN_MARK_SPAWN_GRACE_MS + 1_000);
    const end = frame("p1", "idle", { outcome: "success", reason: "turn_done" });
    noteTurnFrame(S, end);
    noteTurnFrame(S, frame("p1", "working"));
    // A late copy of the end, after the session is working again: skipped.
    noteTurnFrame(S, end);
    vi.advanceTimersByTime(TURN_MARK_SETTLE_MS);
    expect(marks().p1).toBeUndefined();
  });

  it("an older server's frames (no turnEnded) never mark", () => {
    noteTurnFrame(S, frame("p1", "working"));
    vi.advanceTimersByTime(TURN_MARK_SPAWN_GRACE_MS + 1_000);
    const f = frame("p1", "idle") as Record<string, unknown>;
    delete f.turnEnded;
    noteTurnFrame(S, f);
    vi.advanceTimersByTime(TURN_MARK_SETTLE_MS);
    expect(marks()).toEqual({});
  });

  it("a row shows failed over done across its sessions", () => {
    runTurn("p1", "success");
    runTurn("p2", "failure");
    vi.advanceTimersByTime(TURN_MARK_SETTLE_MS);
    expect(turnMarkForRow(marks(), main, false, NO_CHAT_SESSIONS)).toBe("failed");
  });
});

describe("sessionInRow (the activity dots' mapping)", () => {
  const meta = (agentName: string | null, path = "/w/alpha") => ({ path, agentName });
  const sessions: ChatSessions = { mainByPath: { "/w/alpha": ["main-1"] }, notMain: { "side-1": true } };

  it("a main chat: its main session, not a sidecar, tab or heartbeat", () => {
    expect(sessionInRow("main-1", meta("alpha"), main, false, sessions)).toBe(true);
    expect(sessionInRow("side-1", meta("notes"), main, false, sessions)).toBe(false);
    expect(sessionInRow("other", meta("alpha"), main, false, sessions)).toBe(false);
    expect(sessionInRow("main-1", meta("alpha", "/w/beta"), main, false, sessions)).toBe(false);
    // Main chats unknown: any non-sidecar, non-heartbeat session there.
    expect(sessionInRow("x", meta("alpha"), main, false, NO_CHAT_SESSIONS)).toBe(true);
    expect(sessionInRow("x", meta("alpha:hb:daily"), main, false, NO_CHAT_SESSIONS)).toBe(false);
  });

  it("a sidecar: its own PTY, else its addr suffix as the agent name", () => {
    const side = { path: "/w/alpha", addr: "alpha/notes", terminalId: "side-1" };
    expect(sessionInRow("side-1", meta("whatever"), side, true, sessions)).toBe(true);
    expect(sessionInRow("side-9", meta("notes"), { ...side, terminalId: null }, true, sessions)).toBe(true);
    expect(sessionInRow("main-1", meta("alpha"), side, true, sessions)).toBe(false);
  });
});
