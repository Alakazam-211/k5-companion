import { beforeEach, describe, expect, it } from "vitest";
import { NO_CHAT_SESSIONS, type RowActivity } from "./agentActivity";
import {
  __resetLiveActivityForTests,
  dropLiveActivity,
  liveRowActivity,
  liveRowBusy,
  noteLiveActivityFrame,
  useLiveActivity,
} from "./liveActivity";
import { __resetListScrollForTests, noteListScroll, settleListScroll } from "../lib/listScroll";

const S = "srv-b";
let seq = 0;

function frame(
  sid: string,
  display: string,
  opts: { path?: string; agentName?: string; rollup?: string | null; instanceId?: string; seq?: number } = {}
) {
  seq = opts.seq ?? seq + 1;
  const path = opts.path ?? "/w/docs/";
  return {
    kind: "activity_changed",
    instanceId: opts.instanceId ?? "inst-1",
    seq,
    row: { sessionId: sid, display, workspacePath: path, agentName: opts.agentName ?? "docs", counts: { tools: seq } },
    removed: null,
    turnEnded: null,
    workspace: opts.rollup === null ? null : { workspacePath: path, display: opts.rollup ?? display },
  };
}

const view = (server = S) => useLiveActivity.getState().byServer[server];
const main = { path: "/w/docs", addr: "docs" };
const sidecar = { path: "/w/docs", addr: "docs/reviewer", terminalId: null };

/** Count store writes. */
function writes(): { n: number; stop: () => void } {
  const out = { n: 0, stop: () => {} };
  out.stop = useLiveActivity.subscribe(() => void (out.n += 1));
  return out;
}

beforeEach(() => {
  __resetListScrollForTests();
  __resetLiveActivityForTests();
  seq = 0;
});

describe("live activity view (other servers' rows)", () => {
  it("keeps each session's display and its workspace rollup, paths trimmed", () => {
    noteLiveActivityFrame(S, frame("m1", "waiting"), 1_000);
    expect(view()?.sessions.m1).toEqual({ display: "waiting", path: "/w/docs", agentName: "docs", at: 1_000 });
    expect(view()?.rollups["/w/docs"]).toEqual({ display: "waiting", at: 1_000 });
    expect(liveRowActivity(view(), main, false, NO_CHAT_SESSIONS, "workspace")).toEqual({ display: "waiting", at: 1_000 });
  });

  it("a frame that leaves waiting clears the row at once; one that enters waiting shows it", () => {
    noteLiveActivityFrame(S, frame("m1", "waiting"), 1_000);
    expect(liveRowBusy(view(), main, false, NO_CHAT_SESSIONS, "workspace", 500, null)?.display).toBe("waiting");
    noteLiveActivityFrame(S, frame("m1", "working"), 2_000);
    expect(liveRowBusy(view(), main, false, NO_CHAT_SESSIONS, "workspace", 500, null)?.display).toBe("working");
    noteLiveActivityFrame(S, frame("m1", "idle"), 3_000);
    expect(liveRowBusy(view(), main, false, NO_CHAT_SESSIONS, "workspace", 500, null)).toBeNull();
  });

  it("the summary wins when it was asked for after the live value changed", () => {
    noteLiveActivityFrame(S, frame("m1", "waiting"), 1_000);
    expect(liveRowBusy(view(), main, false, NO_CHAT_SESSIONS, "workspace", 1_500, null)).toBeUndefined();
    // Never read: live wins.
    expect(liveRowBusy(view(), main, false, NO_CHAT_SESSIONS, "workspace", null, null)?.display).toBe("waiting");
    // Nothing known of the row: undefined (show the base).
    expect(liveRowBusy(view(), { path: "/w/ops", addr: "ops" }, false, NO_CHAT_SESSIONS, "workspace", null, null)).toBeUndefined();
  });

  it("the same display as the base keeps the base (its counts, its object)", () => {
    noteLiveActivityFrame(S, frame("m1", "working"), 1_000);
    const base: RowActivity = { display: "working", counts: { subagents: 0, tools: 4, commands: 1 } };
    expect(liveRowBusy(view(), main, false, NO_CHAT_SESSIONS, "sessions", 500, base)).toBe(base);
    // A live-only value is one stable object per display (row memos hold).
    const a = liveRowBusy(view(), main, false, NO_CHAT_SESSIONS, "workspace", 500, null);
    const b = liveRowBusy(view(), main, false, NO_CHAT_SESSIONS, "workspace", 500, null);
    expect(a).toBe(b);
  });

  it("a sidecar reads its own session by agent name, not the workspace rollup", () => {
    noteLiveActivityFrame(S, frame("m1", "working", { rollup: "waiting" }), 1_000);
    noteLiveActivityFrame(S, frame("x1", "waiting", { agentName: "reviewer", rollup: "waiting" }), 1_000);
    expect(liveRowActivity(view(), sidecar, true, NO_CHAT_SESSIONS, "workspace")?.display).toBe("waiting");
    noteLiveActivityFrame(S, frame("x1", "idle", { agentName: "reviewer", rollup: "working" }), 2_000);
    expect(liveRowActivity(view(), sidecar, true, NO_CHAT_SESSIONS, "workspace")?.display).toBe("idle");
    // The main row, by rollup.
    expect(liveRowActivity(view(), main, false, NO_CHAT_SESSIONS, "workspace")?.display).toBe("working");
    // By sessions (a snapshot row), main chats only.
    const sessions = { mainByPath: { "/w/docs": ["m1"] }, notMain: { x1: true as const } };
    expect(liveRowActivity(view(), main, false, sessions, "sessions")?.display).toBe("working");
  });

  it("seq dedupe: a repeat or an older frame changes nothing", () => {
    noteLiveActivityFrame(S, frame("m1", "waiting", { seq: 5 }), 1_000);
    const w = writes();
    noteLiveActivityFrame(S, frame("m1", "working", { seq: 5 }), 2_000);
    noteLiveActivityFrame(S, frame("m1", "working", { seq: 4 }), 2_000);
    w.stop();
    expect(w.n).toBe(0);
    expect(view()?.sessions.m1.display).toBe("waiting");
  });

  it("no store write for a frame that changes nothing shown (a counts tick)", () => {
    noteLiveActivityFrame(S, frame("m1", "working"), 1_000);
    const before = view();
    const w = writes();
    noteLiveActivityFrame(S, frame("m1", "working"), 2_000);
    noteLiveActivityFrame(S, frame("m1", "working"), 3_000);
    w.stop();
    expect(w.n).toBe(0);
    expect(view()).toBe(before);
    expect(view()?.sessions.m1.at).toBe(1_000);
  });

  it("while a list scrolls, frames build on the held view; one write when it settles", () => {
    noteLiveActivityFrame(S, frame("m1", "working"), 1_000);
    const before = view();
    noteListScroll();
    const w = writes();
    noteLiveActivityFrame(S, frame("m1", "waiting"), 2_000);
    noteLiveActivityFrame(S, frame("m2", "working", { path: "/w/ops", agentName: "ops" }), 2_100);
    dropLiveActivity("srv-c"); // nothing there: no write, nothing lost
    expect(w.n).toBe(0);
    expect(view()).toBe(before);
    settleListScroll();
    w.stop();
    expect(w.n).toBe(1);
    expect(view()?.sessions.m1).toEqual({ display: "waiting", path: "/w/docs", agentName: "docs", at: 2_000 });
    expect(view()?.sessions.m2.display).toBe("working");
  });

  it("a drop while a list scrolls is held too, and frames after it start fresh", () => {
    noteLiveActivityFrame(S, frame("m1", "waiting"), 1_000);
    noteListScroll();
    dropLiveActivity(S);
    expect(view()?.sessions.m1.display).toBe("waiting");
    settleListScroll();
    expect(view()).toBeUndefined();
  });

  it("another daemon instance or a seq gap starts the view over from that frame", () => {
    noteLiveActivityFrame(S, frame("m1", "waiting", { seq: 1 }), 1_000);
    noteLiveActivityFrame(S, frame("m2", "working", { seq: 2, path: "/w/ops", agentName: "ops" }), 1_000);
    noteLiveActivityFrame(S, frame("m2", "idle", { seq: 9, path: "/w/ops", agentName: "ops" }), 2_000);
    expect(Object.keys(view()!.sessions)).toEqual(["m2"]);
    expect(view()!.rollups["/w/docs"]).toBeUndefined();
    noteLiveActivityFrame(S, frame("m3", "working", { seq: 1, instanceId: "inst-2" }), 3_000);
    expect(Object.keys(view()!.sessions)).toEqual(["m3"]);
  });

  it("a removal drops its session; `workspaces` replaces every rollup", () => {
    noteLiveActivityFrame(S, frame("m1", "waiting"), 1_000);
    noteLiveActivityFrame(S, frame("m2", "working", { path: "/w/ops", agentName: "ops" }), 1_000);
    seq += 1;
    noteLiveActivityFrame(
      S,
      {
        kind: "activity_changed",
        instanceId: "inst-1",
        seq,
        row: null,
        removed: "m1",
        workspace: null,
        workspaces: [{ workspacePath: "/w/ops", display: "working" }],
      },
      2_000
    );
    expect(view()!.sessions.m1).toBeUndefined();
    expect(view()!.rollups).toEqual({ "/w/ops": { display: "working", at: 1_000 } });
    expect(liveRowActivity(view(), main, false, NO_CHAT_SESSIONS, "workspace")).toBeNull();
  });

  it("dropLiveActivity forgets the server (a reconnect); frames build it again", () => {
    noteLiveActivityFrame(S, frame("m1", "waiting", { seq: 7 }), 1_000);
    noteLiveActivityFrame("srv-c", frame("c1", "working", { seq: 1 }), 1_000);
    dropLiveActivity(S);
    expect(view()).toBeUndefined();
    expect(view("srv-c")).toBeDefined();
    // Dropping what isn't there writes nothing.
    const w = writes();
    dropLiveActivity(S);
    w.stop();
    expect(w.n).toBe(0);
    // After a reconnect the order starts over too (seq 3 is not "old").
    noteLiveActivityFrame(S, frame("m1", "working", { seq: 3 }), 2_000);
    expect(view()?.sessions.m1.display).toBe("working");
  });

  it("ignores frames of another kind and rows with an unknown display", () => {
    noteLiveActivityFrame(S, { kind: "thread_read", seq: 1 });
    noteLiveActivityFrame(S, frame("m1", "dancing", { rollup: null }));
    expect(view()).toBeUndefined();
  });
});
