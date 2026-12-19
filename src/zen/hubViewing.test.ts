import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const hub = vi.hoisted(() => ({
  onFrame: null as ((f: unknown) => void) | null,
  onOpen: null as ((id: string, missed?: boolean) => void) | null,
  onUnanswered: null as ((id: string) => void) | null,
  unanswered: false,
  sent: [] as unknown[],
  stopped: 0,
}));
vi.mock("./ticketEvents", () => ({
  subscribeAppEvents: (_s: unknown, _m: unknown, _c: unknown, onFrame: (f: unknown) => void) => {
    hub.onFrame = onFrame;
    return { stop: () => void (hub.stopped += 1) };
  },
  onHubOpen: (fn: (id: string) => void) => {
    hub.onOpen = fn;
    return () => {};
  },
  onHubUnanswered: (fn: (id: string) => void) => {
    hub.onUnanswered = fn;
    return () => {};
  },
  hubUnanswered: () => hub.unanswered,
  hubSend: (_id: string, frame: unknown) => {
    hub.sent.push(frame);
    return true;
  },
}));
const overlay = vi.hoisted(() => ({ connect: vi.fn() }));
vi.mock("./overlayEvents", () => ({ connectOverlayEvents: (...a: unknown[]) => overlay.connect(...a) }));

import { __resetNetStatsForTests, netSummary } from "../lib/netStats";
import { __resetHubViewingForTests, connectHubViewing, VIEWING_RESEND_MS } from "./hubViewing";

const scope = { id: "s1", httpBase: () => "https://z.k2.dev" } as never;
const events = () => (netSummary("z.k2.dev")?.events ?? []).map((e) => e.text).reverse();
const frame = (f: Record<string, unknown>) => hub.onFrame!(f);
const ok = (over: Record<string, unknown> = {}) =>
  frame({ kind: "viewing_ok", conversation_id: "c1", rev: 10, convRev: 7, instanceId: "i1", turn: null, ...over });

function open() {
  const onItem = vi.fn();
  const onNeedCatchUp = vi.fn();
  const onTurn = vi.fn();
  const h = connectHubViewing({ scope, conversationId: "c1", onItem, onNeedCatchUp, onTurn });
  return { h, onItem, onNeedCatchUp, onTurn };
}

beforeEach(() => {
  __resetHubViewingForTests();
  __resetNetStatsForTests();
  hub.sent = [];
  hub.stopped = 0;
  hub.unanswered = false;
  overlay.connect.mockReset().mockReturnValue({ stop: vi.fn(), setViewing: vi.fn() });
});
afterEach(() => vi.useRealTimers());

describe("the open Thread on the hub (K2 0.46.8 hub-viewing-v1)", () => {
  it("asks for the view, repeats it inside the 90 s TTL, and lets go on stop", () => {
    vi.useFakeTimers();
    const { h } = open();
    h.setViewing(true);
    expect(hub.sent).toEqual([{ t: "viewing", conversationId: "c1", visible: true }]);
    vi.advanceTimersByTime(VIEWING_RESEND_MS);
    expect(hub.sent).toHaveLength(2);
    // A hub reopen loses the view: asked again.
    hub.onOpen!("s1");
    expect(hub.sent).toHaveLength(3);
    h.stop();
    expect(hub.sent[hub.sent.length - 1]).toEqual({ t: "viewing", conversationId: "c1", visible: false });
    expect(hub.stopped).toBe(1);
  });

  it("viewing_ok seeds the turn; reads only when the chat moved past what we had", () => {
    const { h, onNeedCatchUp, onTurn } = open();
    h.setViewing(true);
    ok({ turn: { turnId: "t1" } });
    expect(onTurn).toHaveBeenCalledWith({ turn: { turnId: "t1" } });
    // The first view rides the open's own read.
    expect(onNeedCatchUp).not.toHaveBeenCalled();
    // Same daemon, nothing new in this chat since rev 10: no read.
    ok({ rev: 14, convRev: 10, reason: "lagged" });
    expect(onNeedCatchUp).not.toHaveBeenCalled();
    // This chat moved past rev 14: read.
    ok({ rev: 20, convRev: 18 });
    expect(onNeedCatchUp).toHaveBeenCalledTimes(1);
    // A restarted daemon: always read.
    ok({ rev: 2, convRev: 1, instanceId: "i2" });
    expect(onNeedCatchUp).toHaveBeenCalledTimes(2);
  });

  it("the hub's handshake goes unanswered: polls while on screen, until the hub opens", () => {
    vi.useFakeTimers();
    const { h, onNeedCatchUp } = open();
    h.setViewing(true);
    hub.unanswered = true;
    hub.onUnanswered!("other");
    vi.advanceTimersByTime(10_000);
    expect(onNeedCatchUp).not.toHaveBeenCalled();
    hub.onUnanswered!("s1");
    vi.advanceTimersByTime(2_000);
    expect(onNeedCatchUp).toHaveBeenCalledTimes(1);
    hub.onUnanswered!("s1"); // the next one keeps the poll's pace
    vi.advanceTimersByTime(4_000);
    expect(onNeedCatchUp).toHaveBeenCalledTimes(2);
    h.setViewing(false);
    vi.advanceTimersByTime(60_000);
    expect(onNeedCatchUp).toHaveBeenCalledTimes(2);
    h.setViewing(true); // still hanging: again
    vi.advanceTimersByTime(2_000);
    expect(onNeedCatchUp).toHaveBeenCalledTimes(3);
    hub.unanswered = false;
    hub.onOpen!("s1", true);
    vi.advanceTimersByTime(60_000);
    expect(onNeedCatchUp).toHaveBeenCalledTimes(3);
    h.stop();
  });

  it("a chat opened while the hub hangs polls from the start, and stops with the chat", () => {
    vi.useFakeTimers();
    hub.unanswered = true;
    const { h, onNeedCatchUp } = open();
    h.setViewing(true);
    vi.advanceTimersByTime(2_000);
    expect(onNeedCatchUp).toHaveBeenCalledTimes(1);
    h.stop();
    vi.advanceTimersByTime(60_000);
    expect(onNeedCatchUp).toHaveBeenCalledTimes(1);
  });

  it("the first view on a hub that opened late reads once: messages came meanwhile", () => {
    const { h, onNeedCatchUp } = open();
    h.setViewing(true);
    hub.onOpen!("s1", true);
    expect(onNeedCatchUp).not.toHaveBeenCalled(); // once the view stands
    ok();
    expect(onNeedCatchUp).toHaveBeenCalledTimes(1);
    ok();
    expect(onNeedCatchUp).toHaveBeenCalledTimes(1);
  });

  it("…also when that view is refused", () => {
    const { h, onNeedCatchUp } = open();
    h.setViewing(true);
    hub.onOpen!("s1", true);
    frame({ kind: "viewing_error", conversation_id: "c1", code: "forbidden" });
    expect(onNeedCatchUp).toHaveBeenCalledTimes(1);
  });

  it("this chat's messages go in; a cut-short one reads instead; other chats are ignored", () => {
    const { onItem, onNeedCatchUp } = open();
    const msg = { kind: "thread_message", conversation_id: "c1", collection: "thread", seq: 4, id: "m4", rev: 11, doc: { body: "hi" } };
    frame(msg);
    expect(onItem).toHaveBeenCalledWith(msg);
    frame({ ...msg, id: "m5", truncated: true, doc: undefined });
    expect(onNeedCatchUp).toHaveBeenCalledTimes(1);
    frame({ ...msg, conversation_id: "other" });
    expect(onItem).toHaveBeenCalledTimes(1);
  });

  it("activity frames go to the strip; a reset carries the turn as it is now", () => {
    const { onItem, onTurn } = open();
    const act = { kind: "thread_activity", conversation_id: "c1", collection: "activity", id: "a", activity: {} };
    frame(act);
    expect(onItem).toHaveBeenCalledWith(act);
    // As hub_viewing.rs `activity_reset_json` sends it.
    frame({ kind: "thread_activity_reset", conversation_id: "c1", collection: "activity_reset", seq: 0, id: "t2", activity: { turnId: "t2" } });
    expect(onTurn).toHaveBeenLastCalledWith({ turn: { turnId: "t2" } });
    frame({ kind: "thread_activity_reset", conversation_id: "c1", collection: "activity_reset", seq: 0, id: null, activity: null });
    expect(onTurn).toHaveBeenLastCalledWith({ turn: null });
  });

  it("a move is followed: the new conversation's frames come in", () => {
    const { onItem, onNeedCatchUp } = open();
    frame({ kind: "thread_moved", from: "c1", to: "c2", seq: 1, rev: 12 });
    expect(onNeedCatchUp).toHaveBeenCalledTimes(1);
    frame({ kind: "thread_message", conversation_id: "c2", collection: "thread", id: "x", seq: 2, rev: 13, doc: {} });
    expect(onItem).toHaveBeenCalledTimes(1);
  });

  it("a refused view falls back to the overlay socket for this chat", () => {
    const { h } = open();
    h.setViewing(true);
    frame({ kind: "viewing_error", conversation_id: "c1", code: "forbidden" });
    expect(overlay.connect).toHaveBeenCalledTimes(1);
    const fb = overlay.connect.mock.results[0].value;
    expect(fb.setViewing).toHaveBeenCalledWith(true);
    h.stop();
    expect(fb.stop).toHaveBeenCalled();
  });

  it("times each ask and answer in Diagnostics for lining up with the daemon log", () => {
    const { h } = open();
    h.setViewing(true);
    ok();
    ok({ rev: 20, convRev: 18, reason: "lagged" });
    frame({ kind: "viewing_error", conversation_id: "c1", code: "forbidden" });
    expect(events()).toEqual([
      "viewing on c1",
      "viewing_ok c1 rev 10 convRev 7 (first)",
      "viewing_ok c1 rev 20 convRev 18 lagged (behind, read)",
      "viewing_error c1 forbidden (own socket)",
    ]);
  });

  it("typing (thread-typing-v1): sent on the hub with this view; typing frames for this chat go in", () => {
    const { h, onItem } = open();
    expect(h.sendTyping?.("aspen")).toBe(true);
    expect(hub.sent).toEqual([{ t: "typing", thread: "aspen", conversationId: "c1" }]);
    const mine = { collection: "typing", seq: 0, id: "aspen", member: "mira", name: "Mira", kind: "person", at: 1 };
    frame(mine);
    expect(onItem).toHaveBeenCalledWith(mine);
    frame({ ...mine, conversation_id: "c1" });
    expect(onItem).toHaveBeenCalledTimes(2);
    frame({ ...mine, conversation_id: "other" });
    expect(onItem).toHaveBeenCalledTimes(2);
    h.stop();
    expect(h.sendTyping?.("aspen")).toBe(false);
  });

  it("typing after a refused view rides the overlay socket", () => {
    const sendTyping = vi.fn(() => true);
    overlay.connect.mockReturnValue({ stop: vi.fn(), setViewing: vi.fn(), sendTyping });
    const { h } = open();
    h.setViewing(true);
    frame({ kind: "viewing_error", conversation_id: "c1", code: "forbidden" });
    hub.sent = [];
    expect(h.sendTyping?.("aspen")).toBe(true);
    expect(sendTyping).toHaveBeenCalledWith("aspen");
    expect(hub.sent).toEqual([]);
  });
});
