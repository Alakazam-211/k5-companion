import { beforeEach, describe, expect, it } from "vitest";
import { NO_CHAT_SESSIONS, parseActivitySnapshot } from "./agentActivity";
import { __resetLiveActivityForTests, liveRowBusy, noteLiveActivityFrame, useLiveActivity } from "./liveActivity";
import { SAME_STEP_MS, __resetPromptWaitForTests, notePost, waitState } from "./promptWait";

const T = 1_700_000_000_000;
const row = (o: { at: number; tools: number; waiting?: number; lead?: string; since?: number; rev?: number; display?: string }) => ({
  sessionId: "m",
  agentName: "m",
  workspacePath: "/w",
  display: o.display ?? "waiting",
  lead: { state: o.lead ?? "working", since: o.since ?? T - 9_000 },
  children: { waiting: o.waiting ?? 1 },
  counts: { subagents: 3, tools: o.tools, commands: 0 },
  evidenceAt: o.at,
  ...(o.rev ? { rev: o.rev } : {}),
});
const LATER = T + SAME_STEP_MS + 1;

beforeEach(() => {
  __resetPromptWaitForTests();
  __resetLiveActivityForTests();
});

const waitPassed = (id: string, r: unknown) => waitState(id, r) === "passed";

describe("a wait the agent went on from", () => {
  it("a new tool call of the agent's own, not in the step that asked", () => {
    expect(waitPassed("s", row({ at: T, tools: 4 }))).toBe(false);
    expect(waitPassed("s", row({ at: T + SAME_STEP_MS, tools: 5 }))).toBe(false);
    // Subagents' events alone move nothing.
    expect(waitPassed("s", row({ at: LATER, tools: 5 }))).toBe(false);
    expect(waitPassed("s", row({ at: LATER, tools: 6 }))).toBe(true);
    expect(waitPassed("s", row({ at: LATER, tools: 6 }))).toBe(true);
    // Another server's session of the same id is its own.
    expect(waitPassed("other", row({ at: LATER, tools: 6 }))).toBe(false);
  });

  it("a new wait is a new wait: after a clear, one more subagent, the agent's own", () => {
    const pass = () => {
      waitPassed("s", row({ at: T, tools: 4 }));
      expect(waitPassed("s", row({ at: LATER, tools: 5 }))).toBe(true);
    };
    pass();
    expect(waitPassed("s", row({ at: LATER, tools: 5, display: "working", waiting: 0 }))).toBe(false);
    expect(waitPassed("s", row({ at: LATER, tools: 5 }))).toBe(false);
    __resetPromptWaitForTests();
    pass();
    expect(waitPassed("s", row({ at: LATER, tools: 5, waiting: 2 }))).toBe(false);
    __resetPromptWaitForTests();
    pass();
    expect(waitPassed("s", row({ at: LATER, tools: 5, lead: "waiting", since: LATER }))).toBe(false);
  });

  it("an older copy of the row says nothing new", () => {
    waitPassed("s", row({ at: T, tools: 4, rev: 1 }));
    expect(waitPassed("s", row({ at: LATER, tools: 5, rev: 3 }))).toBe(true);
    expect(waitPassed("s", row({ at: T, tools: 4, rev: 2, display: "idle" }))).toBe(true);
  });

  it("a server that sends no counts never passes one", () => {
    const bare = { sessionId: "m", display: "waiting", workspacePath: "/w" };
    expect(waitPassed("s", bare)).toBe(false);
    expect(waitPassed("s", bare)).toBe(false);
  });
});

describe("a wait nothing has ended", () => {
  const quiet = (o: object = {}) => row({ at: T, tools: 4, lead: "waiting", since: T, waiting: 0, display: "unverifiable", ...o });

  it("stays on when the row only ages out; also for an app that never saw it fresh", () => {
    expect(waitState("s", quiet({ display: "waiting" }))).toBe("on");
    expect(waitState("s", quiet())).toBe("on");
    expect(waitState("fresh", quiet())).toBe("on");
    const snap = parseActivitySnapshot({ rows: [quiet()], workspaces: [{ workspacePath: "/w", display: "unverifiable", counts: { waiting: 0 } }] }, "fresh");
    expect(snap.bySession.m.display).toBe("waiting");
    expect(snap.byPath["/w"].display).toBe("waiting");
    // Quiet at work is only quiet.
    expect(waitState("s", quiet({ lead: "working" }))).toBeNull();
    expect(waitState("s", quiet({ display: "idle", lead: "idle" }))).toBeNull();
  });

  it("another server's row: kept over a summary that has dropped it", () => {
    const frame = (seq: number, display: string) => ({
      kind: "activity_changed", seq, instanceId: "i", row: quiet({ display }), workspace: { workspacePath: "/w", display, counts: {} },
    });
    noteLiveActivityFrame("s", frame(1, "waiting"), 1_000);
    noteLiveActivityFrame("s", frame(2, "unverifiable"), 2_000);
    expect(liveRowBusy(useLiveActivity.getState().byServer.s, { path: "/w", addr: "w" }, false, NO_CHAT_SESSIONS, "workspace", 5_000, null)?.display).toBe("waiting");
  });

  it("the agent's post after it ends it; one from before doesn't", () => {
    waitState("s", quiet({ display: "waiting" }));
    expect(notePost("s", ["m"], T - 1_000)).toBe(false);
    expect(notePost("s", ["m"], T + 1_000)).toBe(false);
    expect(notePost("s", ["m"], LATER)).toBe(true);
    expect(notePost("s", ["m"], LATER)).toBe(false);
    expect(waitState("s", quiet({ display: "waiting" }))).toBe("passed");
  });
});

it("a row from another server: its live frames stand over a summary that still says needs you", () => {
  const frame = (seq: number, r: unknown) => ({
    kind: "activity_changed",
    seq,
    instanceId: "i",
    row: r,
    workspace: { workspacePath: "/w", display: "waiting", counts: { waiting: 1 } },
  });
  const shows = () => liveRowBusy(useLiveActivity.getState().byServer.s, { path: "/w", addr: "w" }, false, NO_CHAT_SESSIONS, "workspace", 5_000, null);
  noteLiveActivityFrame("s", frame(1, row({ at: T, tools: 4 })), 1_000);
  expect(shows()).toBeUndefined();
  noteLiveActivityFrame("s", frame(2, row({ at: LATER, tools: 5 })), 2_000);
  expect(shows()?.display).toBe("working");
  // The snapshot's rollup reads the same.
  const snap = parseActivitySnapshot({ rows: [row({ at: LATER, tools: 5 })], workspaces: [{ workspacePath: "/w", display: "waiting", counts: { waiting: 1 } }] }, "s");
  expect(snap.byPath["/w"].display).toBe("working");
  expect(snap.bySession.m.display).toBe("working");
});
