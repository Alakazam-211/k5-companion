// @vitest-environment jsdom
// The strip's "Needs you" goes when the prompt does, however it was
// answered and whatever this phone missed meanwhile: the frame that ends
// the wait is never sent twice.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";

vi.mock("./zenScope", async () => (await import("../test/zenScopeMock")).zenScopeModule);
vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/client")>();
  return {
    ...actual,
    postThread: vi.fn(),
    getThread: vi.fn(async () => ({ ok: false, error: "x" })),
    getThreadLatest: vi.fn(async () => ({ ok: true, data: { items: [] } })),
    getThreadActivity: vi.fn(),
    getActivitySnapshot: vi.fn(),
  };
});
const phone = vi.hoisted(() => ({ hour24: false }));
vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  invoke: vi.fn(async (cmd: string) => {
    if (cmd !== "plugin:k2-push|phone_clock") throw new Error(`no ${cmd}`);
    return { hour24: phone.hour24 };
  }),
}));
vi.mock("./overlayEvents", () => ({
  connectOverlayEvents: vi.fn(() => ({ stop: vi.fn(), setViewing: vi.fn() })),
}));
vi.mock("../stores/notifyPrefs", () => ({
  useNotifyPrefsStore: Object.assign(
    (sel: (s: { threadPush: Record<string, boolean> }) => unknown) => sel({ threadPush: {} }),
    { getState: () => ({ probe: async () => {} }) }
  ),
}));

import { getActivitySnapshot, getThread, getThreadActivity, type ThreadItem } from "../api/client";
import { askPhoneClock } from "../lib/phoneClock";
import { __resetActivityLiveForTests } from "./activityLive";
import { EMPTY_ACTIVITY, activityForRow, chatSessionsOf, parseActivitySnapshot } from "./agentActivity";
import { connectOverlayEvents } from "./overlayEvents";
import { __resetPromptWaitForTests } from "./promptWait";
import { DOUBT_READ_MS, NEEDS_YOU_EVERY_MS, NEEDS_YOU_FIRST_MS } from "./needsYouWatch";
import { ThreadPane } from "./ThreadPane";
import { normaliseThreadItem } from "./threadModel";
import { useZenStore } from "./zenStore";
import { fakeScope } from "../test/fakeScope";
import { setZenScope } from "../test/zenScopeMock";

const T0 = 1_700_000_000_000;
type Over = Record<string, unknown>;

function body(rev: number, over: Over = {}) {
  const now = Date.now();
  return {
    turnId: "turn-1",
    state: "needs-you",
    phase: "waiting",
    waitingOn: "permission",
    phaseSince: now,
    evidenceAt: now,
    line: null,
    startedAt: T0 - 60_000,
    subagents: 0,
    subagentsDone: 0,
    background: 0,
    tally: { read: 0, search: 0, cmd: 1, edit: 0 },
    end: null,
    serverNow: now,
    rev,
    ...over,
  };
}
const working = (rev: number, over: Over = {}) => body(rev, { state: "working", phase: "working", waitingOn: null, ...over });
/** What the daemon answers now. */
const turnIs = (turn: unknown) => vi.mocked(getThreadActivity).mockImplementation(async () => ({ ok: true, data: { turn } }) as never);
const row = (sessionId: string, display: string, over: Over = {}) => {
  const now = Date.now();
  const lead = { state: display === "waiting" ? "waiting" : display === "idle" ? "idle" : "working", since: now };
  return { sessionId, agentName: sessionId, display, workspacePath: "/w", lead, evidenceAt: now, ...over };
};
const rowsAre = (...rows: unknown[]) =>
  vi.mocked(getActivitySnapshot).mockImplementation(async () => ({ ok: true, data: { rows, workspaces: [] } }) as never);

const socket = () => vi.mocked(connectOverlayEvents).mock.lastCall![0];
const push = (activity: unknown) => act(() => socket().onItem({ collection: "activity", seq: 0, id: "turn-1", activity } as never));
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const strip = () => {
  const el = screen.queryByTestId("thread-working-strip");
  return el && !el.getAttribute("data-leaving") ? el : null;
};
const tone = () => strip()?.getAttribute("data-tone") ?? null;
const link = () => screen.queryByTestId("thread-strip-open-terminal");
/** What the Home row, the Agents row and the header's badge read. */
const listMark = () => {
  const s = useZenStore.getState();
  const extra = (s.threadAddr ?? "").includes("/");
  return activityForRow(s.agents[0], s.activity, extra, s.chatSessions)?.display ?? null;
};
const open = () => render(<ThreadPane onOpenTerminal={() => {}} />);
function hide(hidden: boolean) {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (hidden ? "hidden" : "visible") });
  document.dispatchEvent(new Event("visibilitychange"));
}

beforeEach(() => {
  vi.useFakeTimers({ now: T0 });
  localStorage.clear();
  __resetActivityLiveForTests();
  __resetPromptWaitForTests();
  setZenScope(fakeScope({ id: "s1", username: "bob", features: ["thread-delivery-state-v1"] }));
  turnIs(null);
  rowsAre();
  useZenStore.setState({
    agentSource: "live",
    screen: "thread",
    threadSource: "live",
    threadError: null,
    threadAddr: "aspen",
    threadGroupId: null,
    threadConversationId: "conv-1",
    agentId: "aspen",
    agents: [{ id: "aspen", name: "aspen", initial: "A", path: "/w", addr: "aspen" }],
    activity: EMPTY_ACTIVITY,
    chatSessions: chatSessionsOf([
      { terminalId: "main", isMainChat: true, cwd: "/w" },
      { terminalId: "reviewer", isMainChat: false, cwd: "/w" },
    ]),
    thread: [],
    outbox: [],
    sending: false,
    sendError: null,
  });
});

afterEach(() => {
  cleanup();
  hide(false);
  vi.useRealTimers();
  vi.mocked(connectOverlayEvents).mockClear();
  vi.mocked(getThread).mockReset().mockResolvedValue({ ok: false, error: "x" } as never);
});

describe("the strip's Needs you", () => {
  it("answered in the terminal, back in the chat while the server still says waiting: goes to Working with no frame", async () => {
    const first = open();
    push(body(1));
    expect(link()).not.toBeNull();
    first.unmount(); // the terminal page
    open();
    push(body(1));
    expect(tone()).toBe("needs-you");
    await wait(500);
    turnIs(working(2));
    rowsAre(row("main", "working"));
    await wait(NEEDS_YOU_FIRST_MS);
    expect(tone()).toBe("working");
    expect(link()).toBeNull();
    expect(listMark()).toBe("working");
    // Frames still don't come: the end is found too.
    await wait(500);
    turnIs(null);
    rowsAre(row("main", "idle"));
    await wait(NEEDS_YOU_EVERY_MS);
    expect(strip()).toBeNull();
    const reads = vi.mocked(getThreadActivity).mock.calls.length;
    await wait(4 * NEEDS_YOU_EVERY_MS);
    expect(vi.mocked(getThreadActivity).mock.calls.length).toBe(reads);
  });

  it("dismissed with no further work: gone", async () => {
    open();
    push(body(1));
    await wait(800);
    turnIs(null);
    rowsAre(row("main", "idle"));
    await wait(NEEDS_YOU_FIRST_MS);
    expect(strip()).toBeNull();
    expect(link()).toBeNull();
  });

  it("the lists' activity clears first, the turn still says needs-you: the newer stands", async () => {
    open();
    push(body(1));
    turnIs(body(1));
    await wait(700);
    // A hub frame, or any snapshot read.
    act(() => useZenStore.setState({ activity: parseActivitySnapshot({ rows: [row("main", "working")] }) }));
    expect(tone()).toBe("working");
    rowsAre(row("main", "working"));
    await wait(2 * NEEDS_YOU_EVERY_MS);
    expect(tone()).toBe("working");
  });

  it("an old snapshot never takes down a new prompt, and a prompt right after stands", async () => {
    const before = row("main", "working");
    rowsAre(before);
    await wait(1_000);
    open();
    push(body(1));
    turnIs(body(1));
    await wait(2 * NEEDS_YOU_EVERY_MS);
    expect(tone()).toBe("needs-you");
    // Answered...
    const idle = row("main", "working");
    rowsAre(idle);
    act(() => useZenStore.setState({ activity: parseActivitySnapshot({ rows: [idle] }) }));
    await wait(100);
    push(working(2));
    expect(tone()).toBe("working");
    // ...and asked again at once; the snapshot hasn't caught up.
    await wait(100);
    push(body(3));
    expect(tone()).toBe("needs-you");
    turnIs(body(3));
    await wait(NEEDS_YOU_FIRST_MS);
    expect(tone()).toBe("needs-you");
    expect(link()).not.toBeNull();
  });

  it("still at the prompt: stays, and every mark says so", async () => {
    open();
    push(body(1));
    rowsAre(row("main", "waiting"));
    turnIs(body(1));
    await wait(3 * NEEDS_YOU_EVERY_MS);
    expect(tone()).toBe("needs-you");
    expect(listMark()).toBe("waiting");
  });

  it("the session's prompt shows on a running turn that missed its frame", () => {
    open();
    push(working(1));
    vi.advanceTimersByTime(200);
    act(() => useZenStore.setState({ activity: parseActivitySnapshot({ rows: [row("main", "waiting")] }) }));
    expect(tone()).toBe("needs-you");
  });

  it("back from the background, the turn's read failing: the session's word is enough", async () => {
    open();
    push(body(1));
    act(() => hide(true));
    await wait(60_000);
    expect(tone()).toBe("needs-you");
    vi.mocked(getThreadActivity).mockResolvedValue({ ok: false, error: "HTTP 429", status: 429 } as never);
    rowsAre(row("main", "idle"));
    act(() => hide(false));
    await wait(0);
    expect(strip()).toBeNull();
  });

  it("a sidecar reads its own session, not the main chat's", async () => {
    useZenStore.setState({
      agentId: "side",
      threadAddr: "aspen/reviewer",
      agents: [{ id: "side", name: "reviewer", initial: "R", path: "/w", addr: "aspen/reviewer", terminalId: "reviewer" }],
    });
    open();
    const asked = row("reviewer", "waiting");
    push(body(1));
    turnIs(body(1));
    await wait(500);
    rowsAre(row("main", "idle"), asked);
    await wait(NEEDS_YOU_EVERY_MS);
    expect(tone()).toBe("needs-you");
    rowsAre(row("main", "waiting"), row("reviewer", "idle"));
    await wait(NEEDS_YOU_EVERY_MS);
    expect(strip()).toBeNull();
  });

  it("a server without the snapshot's sessions: the turn's own read clears it", async () => {
    vi.mocked(getActivitySnapshot).mockResolvedValue({ ok: false, error: "route not found", status: 404 } as never);
    open();
    push(body(1, { evidenceAt: undefined }));
    turnIs(working(2));
    await wait(NEEDS_YOU_FIRST_MS);
    expect(tone()).toBe("working");
  });

  it("the overlay socket fell behind: its activity_reset is the turn now", () => {
    open();
    push(body(1));
    act(() => socket().onItem({ collection: "activity_reset", seq: 0, id: "turn-1", activity: working(4) } as never));
    expect(tone()).toBe("working");
    push(body(5));
    act(() => socket().onItem({ collection: "activity_reset", seq: 0, id: null, activity: null } as never));
    expect(strip()).toBeNull();
  });
});

describe("the server keeps saying waiting while the agent works on", () => {
  it.each([
    ["a subagent's prompt", { state: "working", since: T0 - 60_000 }, 1],
    ["its own", { state: "waiting", since: T0 }, 0],
  ])("%s: Working with its counters, and every mark with it, once it makes a new tool call", async (_n, lead, waiting) => {
    let seq = 0;
    const sent = (tools: number, children = waiting) =>
      row("main", "waiting", { lead, children: { waiting: children }, counts: { subagents: 15, tools, commands: 0 }, rev: ++seq });
    const turnBody = (rev: number, subagents: number, background: number) =>
      body(rev, { phaseSince: lead.since, subagents, background });
    const snap = (n: number, r: unknown) =>
      vi.mocked(getActivitySnapshot).mockResolvedValue({ ok: true, data: { seq: n, instanceId: "i", rows: [r], workspaces: [] } } as never);
    snap(1, sent(4));
    await act(() => useZenStore.getState().refreshActivity() as Promise<void>);
    // The hub's frames, as the hidden list hands them on.
    const frame = (n: number, r: unknown) => {
      snap(n, r);
      act(() => useZenStore.getState().applyActivityFrame({ kind: "activity_changed", seq: n, instanceId: "i", row: r }, { quiet: true }));
    };
    const turnNow = (b: unknown) => {
      turnIs(b);
      push(b);
    };
    open();
    turnNow(turnBody(1, 15, 28));
    expect(tone()).toBe("needs-you");
    expect(listMark()).toBe("waiting");
    // Its step's other calls are reported late: still at the prompt.
    await wait(900);
    frame(2, sent(5));
    expect(tone()).toBe("needs-you");
    // It posts in the chat (a tool call): not stuck.
    await wait(60_000);
    frame(3, sent(6));
    turnNow(turnBody(2, 16, 31));
    expect(tone()).toBe("working");
    expect(link()).toBeNull();
    expect(listMark()).toBe("working");
    expect(screen.getByTestId("thread-strip-count-subagents").textContent).toContain("16");
    expect(screen.getByTestId("thread-strip-count-background").textContent).toContain("31");
    await wait(60_000);
    turnNow(turnBody(3, 16, 32));
    expect(tone()).toBe("working");
    if (!waiting) return;
    // Another subagent asks: needs you again, everywhere.
    frame(4, sent(6, 2));
    expect(tone()).toBe("needs-you");
    expect(listMark()).toBe("waiting");
  });
});

describe("a quiet agent at its prompt for over an hour", () => {
  it("every mark keeps it, through the server's aging and in a chat opened anew", async () => {
    const lead = { state: "waiting", since: T0 };
    const said = (display: string) => row("main", display, { lead, evidenceAt: T0, counts: { tools: 4 } });
    const first = open();
    push(body(1));
    rowsAre(said("waiting"));
    turnIs(body(1));
    await wait(NEEDS_YOU_EVERY_MS);
    // 30 minutes: the row and the turn are "unverifiable".
    await wait(31 * 60_000);
    rowsAre(said("unverifiable"));
    const aged = body(2, { state: "unverifiable", phase: "stale", waitingOn: null, phaseSince: T0 + 30 * 60_000, evidenceAt: T0 });
    turnIs(aged);
    push(aged);
    await wait(NEEDS_YOU_EVERY_MS);
    expect(tone()).toBe("needs-you");
    expect(listMark()).toBe("waiting");
    // 60 minutes: the turn is given up.
    await wait(30 * 60_000);
    turnIs(null);
    push(body(3, { state: "stopped", phaseSince: T0, evidenceAt: T0, end: { reason: "stale", detail: null, at: Date.now() } }));
    await wait(2 * NEEDS_YOU_EVERY_MS);
    expect(tone()).toBe("needs-you");
    expect(listMark()).toBe("waiting");
    first.unmount();
    open();
    act(() => socket().onTurn?.({ turn: null }));
    await wait(2 * NEEDS_YOU_EVERY_MS);
    expect(tone()).toBe("needs-you");
    expect(link()).not.toBeNull();
    // Answered at last, and done.
    rowsAre(row("main", "idle"));
    await wait(NEEDS_YOU_EVERY_MS);
    expect(strip()).toBeNull();
    expect(listMark()).toBeNull();
  });

  it("its own post after the prompt ends it everywhere; an earlier one doesn't", async () => {
    const post = (seq: number, at: number) =>
      normaliseThreadItem({ id: `p${seq}`, seq, doc: { id: `p${seq}`, seq, from: "aspen", body: "on it", created_at: at / 1000 } } as unknown as ThreadItem, "bob")!;
    useZenStore.setState({ thread: [post(1, T0 - 60_000)] });
    rowsAre(row("main", "waiting", { lead: { state: "waiting", since: T0 } }));
    open();
    push(body(1));
    turnIs(body(1));
    await wait(60_000);
    expect(tone()).toBe("needs-you");
    act(() => useZenStore.setState((s) => ({ thread: [...s.thread, post(2, T0 + 30_000)] })));
    await wait(0);
    expect(tone()).toBe("working");
    expect(listMark()).toBe("working");
  });
});

describe("the line under a message held at the prompt", () => {
  it("is read again once the session no longer waits; the link goes with it", async () => {
    const wire = (extra: Over = {}): ThreadItem =>
      ({ id: "m1", seq: 1, doc: { id: "m1", seq: 1, from: "bob", body: "one", created_at: T0 / 1000, ...extra } }) as unknown as ThreadItem;
    const held = wire({ delivery: { state: "held_at_prompt", since: T0 } });
    useZenStore.setState({ thread: [normaliseThreadItem(held, "bob")!] });
    rowsAre(row("main", "waiting"));
    open();
    const line = () => screen.queryByTestId("thread-delivery-open-terminal");
    expect(line()).not.toBeNull();
    await wait(NEEDS_YOU_EVERY_MS);
    expect(getThread).not.toHaveBeenCalled();
    vi.mocked(getThread).mockResolvedValue({ ok: true, data: { conversation_id: "conv-1", items: [wire()] } } as never);
    rowsAre(row("main", "working"));
    await wait(NEEDS_YOU_EVERY_MS + 1_000);
    expect(getThread).toHaveBeenCalled();
    expect(line()).toBeNull();
  });
});

describe("a server that says who waits (0.47.7)", () => {
  type Who = { by: "lead" | "subagent"; since: number; confirmed?: boolean };
  let rev = 0;
  let seq = 0;
  beforeEach(async () => {
    rev = seq = 0;
    phone.hour24 = false;
    await askPhoneClock();
  });
  const asks = (w: Who | null) => (w ? { on: "permission", confirmed: true, ...w } : null);
  const sidRow = (sid: string, display: string, w: Who | null, over: Over = {}) =>
    row(sid, display, { waitsOnPerson: asks(w), lead: { state: w?.by === "lead" ? "waiting" : display === "idle" ? "idle" : "working", since: w?.by === "lead" ? w.since : T0 - 60_000 }, rev: ++rev, ...over });
  const turnOf = (n: number, w: Who | null, over: Over = {}) =>
    body(n, {
      sessionId: "main",
      ...(w ? { phaseSince: w.since } : { state: "working", phase: "working", waitingOn: null }),
      waitingBy: w?.by ?? null,
      waitingSince: w?.since ?? null,
      waitingConfirmed: w ? w.confirmed ?? true : null,
      ...over,
    });
  /** The daemon's snapshot, read. */
  const snapshot = async (...rows: unknown[]) => {
    vi.mocked(getActivitySnapshot).mockResolvedValue({ ok: true, data: { seq: ++seq, instanceId: "i", rows, workspaces: [] } } as never);
    await act(() => useZenStore.getState().refreshActivity() as Promise<void>);
  };
  /** One hub frame, as the hidden list hands it on; the next snapshot says the same. */
  const frame = (r: unknown) => {
    vi.mocked(getActivitySnapshot).mockResolvedValue({ ok: true, data: { seq: ++seq, instanceId: "i", rows: [r], workspaces: [] } } as never);
    act(() => useZenStore.getState().applyActivityFrame({ kind: "activity_changed", seq, instanceId: "i", row: r }, { quiet: true }));
  };
  const words = () => screen.getByTestId("thread-strip-step-text").textContent?.replace(/\u00a0/g, " ");
  const clockOf = (at: number, h24 = false) =>
    new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", ...(h24 ? { hourCycle: "h23" as const } : {}) }).format(new Date(at));

  it("says since when, in the phone's clock, and follows its switch", async () => {
    await snapshot(sidRow("main", "waiting", { by: "lead", since: T0 }));
    open();
    push(turnOf(1, { by: "lead", since: T0 }));
    expect(words()).toBe(`Waiting since ${clockOf(T0)}`);
    expect(link()).not.toBeNull();
    phone.hour24 = true;
    await act(() => askPhoneClock());
    expect(words()).toBe(`Waiting since ${clockOf(T0, true)}`);
  });

  it("a subagent's wait stands through the agent's own tool calls and posts, on every mark", async () => {
    const w: Who = { by: "subagent", since: T0 };
    await snapshot(sidRow("main", "waiting", w, { counts: { tools: 4 } }));
    open();
    push(turnOf(1, w));
    expect(words()).toMatch(/^Subagent waiting since /);
    for (let i = 0; i < 4; i++) {
      await wait(60_000);
      frame(sidRow("main", "waiting", w, { counts: { tools: 5 + i } }));
      push(turnOf(2 + i, w));
    }
    act(() => useZenStore.setState({
      thread: [normaliseThreadItem({ id: "p1", seq: 1, doc: { id: "p1", seq: 1, from: "aspen", body: "on it", created_at: Date.now() / 1000 } } as unknown as ThreadItem, "bob")!],
    }));
    await wait(NEEDS_YOU_EVERY_MS);
    expect(tone()).toBe("needs-you");
    expect(listMark()).toBe("waiting");
    expect(screen.getByTestId("thread-strip-toggle").getAttribute("aria-label")).toContain("The agent itself is working");
    // Answered: both say so with one event.
    frame(sidRow("main", "working", null));
    expect(tone()).toBe("working");
    expect(listMark()).toBe("working");
    push(turnOf(9, null));
    expect(tone()).toBe("working");
  });

  it("goes unconfirmed, and back, with no new evidence: the line only gets quieter", async () => {
    const w: Who = { by: "lead", since: T0 };
    const at = { evidenceAt: T0 };
    await snapshot(sidRow("main", "waiting", w, at));
    open();
    push(turnOf(1, w, at));
    await wait(31 * 60_000);
    frame(sidRow("main", "waiting", { ...w, confirmed: false }, at));
    expect(words()).toMatch(/^May still be waiting, since /);
    expect(tone()).toBe("needs-you");
    expect(link()).not.toBeNull();
    expect(listMark()).toBe("waiting");
    frame(sidRow("main", "waiting", w, at));
    expect(words()).toMatch(/^Waiting since /);
  });

  it("the turn says nobody waits before the row does: no flicker, one quick read of the row, then every mark", async () => {
    const w: Who = { by: "lead", since: T0 };
    await snapshot(sidRow("main", "waiting", w));
    open();
    push(turnOf(1, w));
    await wait(2_000);
    vi.mocked(getActivitySnapshot).mockClear();
    // The row's own frame is lost.
    vi.mocked(getActivitySnapshot).mockResolvedValue({ ok: true, data: { seq: ++seq, instanceId: "i", rows: [sidRow("main", "working", null)], workspaces: [] } } as never);
    const answered = turnOf(2, null);
    push(answered);
    turnIs(answered);
    expect(tone()).toBe("needs-you");
    expect(listMark()).toBe("waiting");
    await wait(DOUBT_READ_MS);
    expect(getActivitySnapshot).toHaveBeenCalledTimes(1);
    expect(tone()).toBe("working");
    expect(listMark()).toBe("working");
  });

  it("a message sent to an agent at its prompt leaves the prompt up", async () => {
    const w: Who = { by: "lead", since: T0 };
    await snapshot(sidRow("main", "waiting", w));
    open();
    push(turnOf(1, w));
    await wait(2_000);
    push(turnOf(1, null, { turnId: "turn-2", phase: "delivering", startedAt: Date.now(), evidenceAt: T0 }));
    expect(tone()).toBe("needs-you");
    expect(listMark()).toBe("waiting");
  });

  it("another session's frame turns the mark neither on nor off", async () => {
    const w: Who = { by: "lead", since: T0 };
    await snapshot(sidRow("main", "working", null), sidRow("reviewer", "waiting", w));
    open();
    push(turnOf(1, null));
    push(turnOf(1, w, { turnId: "side", sessionId: "reviewer" }));
    expect(tone()).toBe("working");
    expect(listMark()).toBe("working");
    await snapshot(sidRow("main", "waiting", w), sidRow("reviewer", "working", null));
    push(turnOf(2, w));
    push(turnOf(2, null, { turnId: "side", sessionId: "reviewer" }));
    expect(tone()).toBe("needs-you");
    expect(words()).toMatch(/^Waiting since /);
  });
});
