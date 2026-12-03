import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeScope } from "../test/fakeScope";
import type { SharedAgent } from "../api/shared";
import { activityForRow } from "./agentActivity";
import { isMine } from "./threadModel";
import {
  NOTHING_SHARED,
  SHARED_POLL_MAX_MS,
  SHARED_POLL_MS,
  keepsDraft,
  loadSharedRows,
  mergeSharedRows,
  withSharedActivity,
  nextSharedPollMs,
  sharedAgentRow,
  sharedCounter,
  sharedNeedsUpdateCopy,
  sharedPostNotice,
  sharedPreSendNotice,
  sharedTurn,
  startSharedPoller,
} from "./sharedChat";

const AGENT: SharedAgent = {
  id: "p-1",
  address: "demo",
  name: "Demo Agent",
  color: "#0d9488",
  icon: null,
  activity: "idle",
  conversationId: "vc:p-1:alice",
  conversationAddress: "vc:demo:alice",
};

describe("shared rows", () => {
  it("a shared agent is a row marked shared: no path, no pins", () => {
    expect(sharedAgentRow(AGENT)).toEqual({
      id: "demo",
      name: "Demo Agent",
      initial: expect.any(String),
      addr: "demo",
      joinMiss: null,
      kind: "agent",
      projectId: "p-1",
      color: "#0d9488",
      iconUrl: null,
      shared: true,
      sharedActivity: "idle",
    });
    expect(sharedAgentRow(AGENT).path).toBeUndefined();
  });

  it("activity updates keep the same rows when nothing changed", () => {
    const rows = [sharedAgentRow(AGENT), sharedAgentRow({ ...AGENT, id: "p-2", address: "other", name: "Other" })];
    expect(withSharedActivity(rows, "demo", "idle")).toBe(rows);
    const busy = withSharedActivity(rows, "demo", "working");
    expect(busy).not.toBe(rows);
    expect(busy[0].sharedActivity).toBe("working");
    expect(busy[1]).toBe(rows[1]);
    expect(withSharedActivity(rows, "nobody", "working")).toBe(rows);
    // A re-read list: the same agents keep their rows; a new share replaces them.
    const reread = [sharedAgentRow({ ...AGENT, activity: "waiting" }), rows[1]];
    const merged = mergeSharedRows(rows, reread);
    expect(merged[0].sharedActivity).toBe("waiting");
    expect(merged[1]).toBe(rows[1]);
    expect(mergeSharedRows(rows, rows.map((r) => ({ ...r }))) ).toBe(rows);
    const added = [...reread, sharedAgentRow({ ...AGENT, id: "p-3", address: "third", name: "Third" })];
    expect(mergeSharedRows(rows, added)).toBe(added);
  });

  it("a shared row's dot is its activity word", () => {
    const snap = { byPath: {}, bySession: {} };
    expect(activityForRow(sharedAgentRow(AGENT), snap, false)).toBeNull();
    expect(activityForRow(sharedAgentRow({ ...AGENT, activity: "working" }), snap, false)?.display).toBe("working");
    expect(activityForRow(sharedAgentRow({ ...AGENT, activity: "waiting" }), snap, false)?.display).toBe("waiting");
  });

  it("without the server's feature: the update line, nothing asked", async () => {
    const read = vi.fn();
    const r = await loadSharedRows(fakeScope({ label: "Box" }), read);
    expect(r).toEqual({ ok: false, error: sharedNeedsUpdateCopy("Box", "K2"), code: "needs_update" });
    expect(sharedNeedsUpdateCopy("Box")).toMatch(/can’t list agents here until Box gets a K5 update for shared agents/);
    expect(sharedNeedsUpdateCopy("Box", "K2")).toMatch(/until Box gets a K2 update for shared agents/);
    expect(read).not.toHaveBeenCalled();
    const k5 = await loadSharedRows(fakeScope({ label: "Box", productName: "K5" }), read);
    expect(k5).toMatchObject({ ok: false, error: sharedNeedsUpdateCopy("Box", "K5") });
    expect(sharedNeedsUpdateCopy("Box", "K5")).toMatch(/until Box gets a K5 update for shared agents/);
  });

  it("with it: /cli/shared's agents and their activity", async () => {
    const read = vi.fn(async () => ({
      ok: true,
      data: { role: "voice_chat", agents: [{ ...AGENT, activity: "working" as const }], gardens: [] },
    }));
    const r = await loadSharedRows(fakeScope({ features: ["voice-chat-role-v1"] }), read);
    expect(r.ok && r.agents.map((a) => a.addr)).toEqual(["demo"]);
    expect(r.ok && r.activity).toEqual({ demo: "working" });
    const bad = vi.fn(async () => ({ ok: false, status: 403, error: "nope", code: "voice_chat_only" }));
    expect(await loadSharedRows(fakeScope({ features: ["voice-chat-role-v1"] }), bad)).toEqual({
      ok: false,
      error: "nope",
      status: 403,
      code: "voice_chat_only",
    });
    expect(NOTHING_SHARED).toMatch(/No agents are shared/);
  });
});

describe("the working line", () => {
  it("idle is no turn; working / waiting keep one turn", () => {
    expect(sharedTurn("idle", null, 1)).toBeNull();
    const t = sharedTurn("working", null, 100)!;
    expect(t).toMatchObject({ state: "working", phase: "working", startedAt: 100, end: null });
    expect(sharedTurn("working", t, 200)).toBe(t);
    const w = sharedTurn("waiting", t, 300)!;
    expect(w).toMatchObject({ turnId: t.turnId, phase: "waiting", phaseSince: 300, startedAt: 100 });
    expect(sharedTurn("idle", w, 400)).toBeNull();
  });
});

describe("polling", () => {
  it("waits out a 429, backs off after errors, else polls", () => {
    expect(nextSharedPollMs({ readAt: 0, failures: 0, now: 1000 })).toBe(SHARED_POLL_MS);
    expect(nextSharedPollMs({ readAt: 9000, failures: 0, now: 1000 })).toBe(8000);
    expect(nextSharedPollMs({ readAt: 1500, failures: 0, now: 1000 })).toBe(SHARED_POLL_MS);
    expect(nextSharedPollMs({ readAt: 0, failures: 1, now: 0 })).toBe(SHARED_POLL_MS * 2);
    expect(nextSharedPollMs({ readAt: 0, failures: 2, now: 0 })).toBe(SHARED_POLL_MS * 4);
    expect(nextSharedPollMs({ readAt: 0, failures: 9, now: 0 })).toBe(SHARED_POLL_MAX_MS);
  });

  function harness(opts: { ok?: () => boolean; readAt?: () => number } = {}) {
    let visible = true;
    let vis: (() => void) | null = null;
    const tick = vi.fn(async () => (opts.ok ? opts.ok() : true));
    const poller = startSharedPoller({
      tick,
      readAt: opts.readAt ?? (() => 0),
      isVisible: () => visible,
      onVisibility: (fn) => {
        vis = fn;
        return () => {
          vis = null;
        };
      },
    });
    return {
      tick,
      poller,
      hide() {
        visible = false;
        vis?.();
      },
      show() {
        visible = true;
        vis?.();
      },
      hasListener: () => vis !== null,
    };
  }

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("starts, reads every few seconds while in front", async () => {
    const h = harness();
    expect(h.tick).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(SHARED_POLL_MS);
    expect(h.tick).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(SHARED_POLL_MS);
    expect(h.tick).toHaveBeenCalledTimes(2);
    h.poller.stop();
    await vi.advanceTimersByTimeAsync(SHARED_POLL_MS * 4);
    expect(h.tick).toHaveBeenCalledTimes(2);
    expect(h.hasListener()).toBe(false);
  });

  it("stops in the background and reads at once on return", async () => {
    const h = harness();
    await vi.advanceTimersByTimeAsync(SHARED_POLL_MS);
    expect(h.tick).toHaveBeenCalledTimes(1);
    h.hide();
    await vi.advanceTimersByTimeAsync(SHARED_POLL_MS * 10);
    expect(h.tick).toHaveBeenCalledTimes(1);
    h.show();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.tick).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(SHARED_POLL_MS);
    expect(h.tick).toHaveBeenCalledTimes(3);
    h.poller.stop();
  });

  it("holds through a 429's retryAfterMs", async () => {
    let readAt = 0;
    const h = harness({ readAt: () => readAt });
    await vi.advanceTimersByTimeAsync(SHARED_POLL_MS);
    expect(h.tick).toHaveBeenCalledTimes(1);
    // The read met a 429 with a 20 s wait.
    readAt = Date.now() + 20_000;
    await vi.advanceTimersByTimeAsync(SHARED_POLL_MS);
    // The tick that was already scheduled finds the wait and reads nothing.
    expect(h.tick).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(h.tick).toHaveBeenCalledTimes(1);
    // The wait ends 20 s after the 429: one read then, the poll after.
    await vi.advanceTimersByTimeAsync(3_000);
    expect(h.tick).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(SHARED_POLL_MS);
    expect(h.tick).toHaveBeenCalledTimes(3);
    h.poller.stop();
  });

  it("backs off after failed reads, and comes back after a good one", async () => {
    let good = false;
    const h = harness({ ok: () => good });
    await vi.advanceTimersByTimeAsync(SHARED_POLL_MS); // fails: next in 5 s
    expect(h.tick).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(SHARED_POLL_MS);
    expect(h.tick).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(SHARED_POLL_MS); // 5 s: fails again, next in 10 s
    expect(h.tick).toHaveBeenCalledTimes(2);
    good = true;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.tick).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(SHARED_POLL_MS);
    expect(h.tick).toHaveBeenCalledTimes(4);
    h.poller.stop();
  });

  it("a read that throws counts as a failure, never stops the poll", async () => {
    let n = 0;
    const tick = vi.fn(async () => {
      n += 1;
      if (n === 1) throw new Error("boom");
      return true;
    });
    const p = startSharedPoller({ tick, readAt: () => 0, isVisible: () => true, onVisibility: () => () => {} });
    await vi.advanceTimersByTimeAsync(SHARED_POLL_MS);
    await vi.advanceTimersByTimeAsync(SHARED_POLL_MS * 2);
    expect(tick).toHaveBeenCalledTimes(2);
    p.stop();
  });
});

describe("the composer's limits", () => {
  it("names the agent still answering", () => {
    expect(sharedPostNotice("agent_busy", 5000, "Demo Agent")).toBe(
      "Demo Agent is still answering your last message. Send this when it replies."
    );
  });

  it("says when the next post can go", () => {
    expect(sharedPostNotice("rate_limited", 7200, "x")).toBe("You can send again in 8 seconds.");
    expect(sharedPostNotice("rate_limited", 900, "x")).toBe("You can send again in 1 second.");
    expect(sharedPostNotice("daily_limit", 3_600_000, "x")).toMatch(/most messages this login can send today \(200\)/);
    expect(sharedPostNotice("too_large", null, "x")).toMatch(/at most 2000 characters/);
    expect(sharedPostNotice("something_else", null, "x")).toBe("");
    expect(sharedPostNotice("not_shared", null, "Demo")).toBe("Demo is no longer shared with you.");
    expect(isMine("alice", "Alice")).toBe(true);
    expect(isMine("bob", "alice")).toBe(false);
  });

  it("keeps the words for every limit", () => {
    for (const c of ["agent_busy", "rate_limited", "daily_limit", "too_large"]) expect(keepsDraft(c)).toBe(true);
    expect(keepsDraft(undefined)).toBe(false);
    expect(keepsDraft("usage")).toBe(false);
  });

  it("checks before sending: the length, then the waits", () => {
    expect(sharedPreSendNotice("hi", 0, "rate_limited", 1000, "a")).toBeNull();
    expect(sharedPreSendNotice("x".repeat(2001), 0, "rate_limited", 1000, "a")?.code).toBe("too_large");
    expect(sharedPreSendNotice("x".repeat(2000), 0, "rate_limited", 1000, "a")).toBeNull();
    expect(sharedPreSendNotice("hi", 7000, "rate_limited", 1000, "a")).toEqual({
      code: "rate_limited",
      notice: "You can send again in 6 seconds.",
    });
    expect(sharedPreSendNotice("hi", 9e9, "daily_limit", 1000, "a")?.code).toBe("daily_limit");
  });

  it("a counter once the words get long, over past the cap", () => {
    expect(sharedCounter("short")).toBeNull();
    expect(sharedCounter("x".repeat(1500))).toEqual({ text: "1500 / 2000", over: false });
    expect(sharedCounter("x".repeat(2001))).toEqual({ text: "2001 / 2000", over: true });
    // Characters as K2 counts them (an emoji is one).
    expect(sharedCounter("😀".repeat(1500))?.text).toBe("1500 / 2000");
  });
});
