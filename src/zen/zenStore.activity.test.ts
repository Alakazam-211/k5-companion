import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// MA21: Zen's server is a fake scope (`zen()`), not mocked globals.
vi.mock("./zenScope", async () => (await import("../test/zenScopeMock")).zenScopeModule);

vi.mock("../api/client", () => ({
  getActivitySnapshot: vi.fn(),
}));

import { getActivitySnapshot } from "../api/client";
import { EMPTY_ACTIVITY } from "./agentActivity";
import { useZenStore } from "./zenStore";
import { __resetActivityLiveForTests } from "./activityLive";
import { __resetListScrollForTests, noteListScroll, settleListScroll } from "../lib/listScroll";
import { fakeScope } from "../test/fakeScope";
import { setZenScope, zen } from "../test/zenScopeMock";

// A fresh fake server per test (was: getActiveServer / getToken mocks).
beforeEach(() => {
  __resetListScrollForTests();
  setZenScope(fakeScope({ id: "s1" }));
});


const BODY = {
  rows: [{ sessionId: "m", agentName: "p", display: "working", workspacePath: "/w" }],
  workspaces: [{ workspacePath: "/w", display: "working" }],
};

describe("refreshActivity", () => {
  beforeEach(() => {
    vi.mocked(getActivitySnapshot).mockReset();
    zen().setId("s1"); zen().setUsername("");
    useZenStore.setState({ agentSource: "live", activity: EMPTY_ACTIVITY });
  });

  it("does not replace an unchanged snapshot (no re-render)", async () => {
    vi.mocked(getActivitySnapshot).mockResolvedValue({ ok: true, data: BODY });
    await useZenStore.getState().refreshActivity();
    const first = useZenStore.getState().activity;
    expect(first.bySession.m.display).toBe("working");
    await useZenStore.getState().refreshActivity();
    expect(useZenStore.getState().activity).toBe(first);
  });

  it("keeps the last snapshot on a transient error, clears it on 404", async () => {
    vi.mocked(getActivitySnapshot).mockResolvedValueOnce({ ok: true, data: BODY });
    await useZenStore.getState().refreshActivity();
    const shown = useZenStore.getState().activity;
    vi.mocked(getActivitySnapshot).mockResolvedValueOnce({ ok: false, error: "HTTP 502", status: 502 });
    await useZenStore.getState().refreshActivity();
    vi.mocked(getActivitySnapshot).mockResolvedValueOnce({ ok: false, error: "Could not reach server: x" });
    await useZenStore.getState().refreshActivity();
    expect(useZenStore.getState().activity).toBe(shown);
    vi.mocked(getActivitySnapshot).mockResolvedValueOnce({ ok: false, error: "route not found", status: 404 });
    await useZenStore.getState().refreshActivity();
    expect(useZenStore.getState().activity).toBe(EMPTY_ACTIVITY);
  });

  it("clears another server's dots after a switch", async () => {
    vi.mocked(getActivitySnapshot).mockResolvedValueOnce({ ok: true, data: BODY });
    await useZenStore.getState().refreshActivity();
    zen().setId("s2"); zen().setUsername("");
    vi.mocked(getActivitySnapshot).mockResolvedValueOnce({ ok: false, error: "HTTP 502", status: 502 });
    await useZenStore.getState().refreshActivity();
    expect(useZenStore.getState().activity).toBe(EMPTY_ACTIVITY);
  });

  it("allows one request in flight", async () => {
    let resolve: (v: unknown) => void = () => {};
    vi.mocked(getActivitySnapshot).mockImplementationOnce(
      () => new Promise((r) => (resolve = r)) as never
    );
    const a = useZenStore.getState().refreshActivity();
    const b = useZenStore.getState().refreshActivity();
    expect(getActivitySnapshot).toHaveBeenCalledTimes(1);
    resolve({ ok: true, data: BODY });
    await Promise.all([a, b]);
    expect(useZenStore.getState().activity.bySession.m.display).toBe("working");
  });
});

describe("activity from hub frames (speed PRD A2)", () => {
  const SNAP = { ...BODY, seq: 10, instanceId: "i1" };
  const frame = (seq: number, display: string, extra: Record<string, unknown> = {}) => ({
    kind: "activity_changed",
    seq,
    instanceId: "i1",
    row: { sessionId: "m", agentName: "p", display, workspacePath: "/w" },
    removed: null,
    turnEnded: null,
    workspace: { workspacePath: "/w", display },
    ...extra,
  });
  const flushFrame = () => new Promise((r) => setTimeout(r, 20));

  beforeEach(async () => {
    __resetActivityLiveForTests();
    vi.mocked(getActivitySnapshot).mockReset();
    zen().setId("s1");
    zen().setUsername("");
    useZenStore.setState({ agentSource: "live", activity: EMPTY_ACTIVITY });
    vi.mocked(getActivitySnapshot).mockResolvedValueOnce({ ok: true, data: SNAP as never });
    await useZenStore.getState().refreshActivity();
  });

  it("a frame that follows on updates the dots with no request", async () => {
    useZenStore.getState().applyActivityFrame(frame(11, "idle"));
    await flushFrame();
    expect(useZenStore.getState().activity.bySession.m.display).toBe("idle");
    expect(getActivitySnapshot).toHaveBeenCalledTimes(1);
  });

  it("a counts-only frame writes nothing (the lists don't draw counts)", async () => {
    const shown = useZenStore.getState().activity;
    let writes = 0;
    const off = useZenStore.subscribe(() => void (writes += 1));
    const ticked = frame(11, "working");
    ticked.row = { ...ticked.row, counts: { subagents: 1, tools: 9, commands: 4 } } as typeof ticked.row;
    useZenStore.getState().applyActivityFrame(ticked);
    await flushFrame();
    off();
    expect(writes).toBe(0);
    expect(useZenStore.getState().activity).toBe(shown);
    // A display change still lands.
    useZenStore.getState().applyActivityFrame(frame(12, "waiting"));
    await flushFrame();
    expect(useZenStore.getState().activity.bySession.m.display).toBe("waiting");
  });

  it("an old frame is ignored; a gap or a restarted daemon re-reads the snapshot", async () => {
    useZenStore.getState().applyActivityFrame(frame(9, "idle"));
    await flushFrame();
    expect(useZenStore.getState().activity.bySession.m.display).toBe("working");
    vi.mocked(getActivitySnapshot).mockResolvedValue({ ok: true, data: { ...SNAP, seq: 20 } as never });
    useZenStore.getState().applyActivityFrame(frame(13, "idle"));
    await flushFrame();
    expect(getActivitySnapshot).toHaveBeenCalledTimes(2);
    useZenStore.getState().applyActivityFrame(frame(21, "idle", { instanceId: "i2" }));
    await flushFrame();
    // Re-reads are at least 2 s apart.
    expect(getActivitySnapshot).toHaveBeenCalledTimes(2);
    await new Promise((r) => setTimeout(r, 2050));
    expect(getActivitySnapshot).toHaveBeenCalledTimes(3);
  });

  it("frames during a snapshot read apply on top of it; older ones are dropped", async () => {
    let resolve: (v: unknown) => void = () => {};
    vi.mocked(getActivitySnapshot).mockImplementationOnce(() => new Promise((r) => (resolve = r)) as never);
    const p = useZenStore.getState().refreshActivity();
    useZenStore.getState().applyActivityFrame(frame(30, "idle")); // covered by the snapshot
    useZenStore.getState().applyActivityFrame(frame(31, "waiting"));
    resolve({ ok: true, data: { ...SNAP, seq: 30 } as never });
    await p;
    expect(useZenStore.getState().activity.bySession.m.display).toBe("waiting");
  });

  // The list is hidden under an open chat: frames keep the mirror, the
  // return shows it at once (the answered agent's triangle goes with no
  // wait for the snapshot read).
  it("quiet frames change nothing on screen and read nothing; the return commits them at once", async () => {
    useZenStore.getState().applyActivityFrame(frame(11, "waiting"));
    await flushFrame();
    const shown = useZenStore.getState().activity;
    expect(shown.bySession.m.display).toBe("waiting");
    let writes = 0;
    const off = useZenStore.subscribe(() => void (writes += 1));
    useZenStore.getState().applyActivityFrame(frame(12, "working"), { quiet: true });
    await flushFrame();
    off();
    expect(writes).toBe(0);
    expect(useZenStore.getState().activity).toBe(shown);
    expect(getActivitySnapshot).toHaveBeenCalledTimes(1);
    useZenStore.getState().commitActivityMirror();
    expect(useZenStore.getState().activity.bySession.m.display).toBe("working");
    expect(useZenStore.getState().activity.byPath["/w"].display).toBe("working");
  });

  it("a quiet frame that doesn't follow on drops the mirror (no read); the return shows nothing stale", async () => {
    useZenStore.getState().applyActivityFrame(frame(14, "idle"), { quiet: true });
    await flushFrame();
    expect(getActivitySnapshot).toHaveBeenCalledTimes(1);
    const shown = useZenStore.getState().activity;
    useZenStore.getState().commitActivityMirror();
    expect(useZenStore.getState().activity).toBe(shown);
    // Later frames don't rebuild it: only a snapshot seeds a mirror.
    useZenStore.getState().applyActivityFrame(frame(15, "idle"), { quiet: true });
    useZenStore.getState().commitActivityMirror();
    expect(useZenStore.getState().activity).toBe(shown);
    await new Promise((r) => setTimeout(r, 2050));
    expect(getActivitySnapshot).toHaveBeenCalledTimes(1);
  });

  // The open chat's header badge and strip are on screen though the list
  // isn't: its own agent's changes show at once, with the lists' rows.
  describe("under an open chat", () => {
    const openChat = (path: string) =>
      useZenStore.setState({
        screen: "thread",
        agentId: "a",
        agents: [{ id: "a", name: "a", initial: "A", path, addr: "a" }],
      });
    afterEach(() => useZenStore.setState({ screen: "list", agentId: "", agents: [] }));

    it("a quiet frame for the open agent shows; another agent's doesn't", () => {
      openChat("/w/");
      useZenStore.getState().applyActivityFrame(frame(11, "waiting"), { quiet: true });
      expect(useZenStore.getState().activity.bySession.m.display).toBe("waiting");
      useZenStore.getState().applyActivityFrame(frame(12, "idle"), { quiet: true });
      expect(useZenStore.getState().activity.bySession.m.display).toBe("idle");
      openChat("/elsewhere");
      useZenStore.getState().applyActivityFrame(frame(13, "waiting"), { quiet: true });
      expect(useZenStore.getState().activity.bySession.m.display).toBe("idle");
      expect(getActivitySnapshot).toHaveBeenCalledTimes(1);
    });

    it("a broken chain is read again", async () => {
      openChat("/w");
      vi.mocked(getActivitySnapshot).mockResolvedValue({
        ok: true,
        data: { ...SNAP, seq: 20, rows: [{ ...SNAP.rows[0], display: "waiting" }] } as never,
      });
      useZenStore.getState().applyActivityFrame(frame(14, "waiting"), { quiet: true });
      await new Promise((r) => setTimeout(r, 2050));
      expect(useZenStore.getState().activity.bySession.m.display).toBe("waiting");
    });
  });

  // A list re-render inside a scroll frame is a visible pause: the lists'
  // activity waits for the list to be still.
  describe("while a list scrolls", () => {
    it("frames are held and the latest lands when the list settles", async () => {
      const shown = useZenStore.getState().activity;
      noteListScroll();
      useZenStore.getState().applyActivityFrame(frame(11, "waiting"));
      useZenStore.getState().applyActivityFrame(frame(12, "idle"));
      await flushFrame();
      expect(useZenStore.getState().activity).toBe(shown);
      let writes = 0;
      const off = useZenStore.subscribe(() => void (writes += 1));
      settleListScroll();
      off();
      expect(writes).toBe(1);
      expect(useZenStore.getState().activity.bySession.m.display).toBe("idle");
    });

    it("settles by itself once the list is still", async () => {
      noteListScroll();
      useZenStore.getState().applyActivityFrame(frame(11, "waiting"));
      await flushFrame();
      expect(useZenStore.getState().activity.bySession.m.display).toBe("working");
      await new Promise((r) => setTimeout(r, 350));
      expect(useZenStore.getState().activity.bySession.m.display).toBe("waiting");
    });

    it("a snapshot read is held too", async () => {
      noteListScroll();
      vi.mocked(getActivitySnapshot).mockResolvedValueOnce({
        ok: true,
        data: { ...SNAP, seq: 40, rows: [{ ...SNAP.rows[0], display: "waiting" }] } as never,
      });
      await useZenStore.getState().refreshActivity();
      expect(useZenStore.getState().activity.bySession.m.display).toBe("working");
      settleListScroll();
      expect(useZenStore.getState().activity.bySession.m.display).toBe("waiting");
    });

    it("the return from a chat commits the mirror at once and drops what was held", async () => {
      noteListScroll();
      useZenStore.getState().applyActivityFrame(frame(11, "waiting"));
      await flushFrame();
      useZenStore.getState().applyActivityFrame(frame(12, "idle"), { quiet: true });
      useZenStore.getState().commitActivityMirror();
      expect(useZenStore.getState().activity.bySession.m.display).toBe("idle");
      settleListScroll();
      // The older held value never lands on top.
      expect(useZenStore.getState().activity.bySession.m.display).toBe("idle");
    });

    it("a held commit from another server is dropped", async () => {
      noteListScroll();
      useZenStore.getState().applyActivityFrame(frame(11, "waiting"));
      await flushFrame();
      zen().setId("s2");
      settleListScroll();
      expect(useZenStore.getState().activity.bySession.m.display).toBe("working");
    });
  });
});
