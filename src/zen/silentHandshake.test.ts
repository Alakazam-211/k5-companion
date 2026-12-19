// A WebSocket handshake nobody answers (api/handshakeLimit.ts), on each of
// the app's sockets: given up after 6, 12, 24, then 30 s, pauses of
// 1, 2, 4, 8, 15 s; no sign-in check, no failure in the dial queue; the next
// open catches up; nothing runs in the background. The real silent server
// is in silentHandshake.real.test.ts.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { fetchMock, refreshGateMock } = vi.hoisted(() => ({ fetchMock: vi.fn(), refreshGateMock: vi.fn() }));
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: fetchMock }));
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(async () => {
    throw new Error("no tauri");
  }),
}));
vi.mock("../api/homeChat", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/homeChat")>()),
  refreshHomeChatGate: refreshGateMock,
}));

import { HANDSHAKE_TIMEOUT_MS, __resetDialQueueForTests, dialBackoffRemainingMs } from "../api/dialQueue";
import { GridSocket } from "../api/gridSocket";
import { HANDSHAKE_FIRST_LIMIT_MS, handshakeLimitMs } from "../api/handshakeLimit";
import { __resetHomeChatEventsForTests, subscribeHomeChat } from "../api/homeChatEvents";
import { __resetScopesForTests, scopeFor } from "../api/scope";
import { emitServerSignal, onServerSignal } from "../api/serverSignals";
import { __resetLifecycleForTests, setLifecycleEnabled } from "../lib/appLifecycle";
import { __resetReviveForTests } from "../lib/revive";
import { useFeedbackStore } from "../stores/feedback";
import { startEvents, useProjectGroupsStore } from "../stores/projectGroups";
import { useServersStore } from "../stores/servers";
import { connectOverlayEvents } from "./overlayEvents";
import { connectProjectEvents, hubState } from "./ticketEvents";

/** A hung connection: `close()` fires nothing until the test says so. */
class HungWS extends EventTarget {
  static all: HungWS[] = [];
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  readyState = 0;
  closed = false;
  binaryType = "";
  readonly at = Date.now();
  onopen: ((e: unknown) => void) | null = null;
  onmessage: ((e: unknown) => void) | null = null;
  onclose: ((e: unknown) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  constructor(public url: string) {
    super();
    HungWS.all.push(this);
  }
  send() {}
  close() {
    this.closed = true;
    this.readyState = 2;
  }
  answer() {
    this.readyState = 1;
    this.dispatchEvent(new Event("open"));
    this.onopen?.({});
  }
  drop(code = 1006) {
    this.readyState = 3;
    this.dispatchEvent(new Event("close"));
    this.onclose?.({ code });
  }
}

const last = () => HungWS.all[HungWS.all.length - 1];
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const whoami = () => fetchMock.mock.calls.filter(([u]) => String(u).includes("/cli/auth/whoami")).length;

let visibility: "visible" | "hidden" = "visible";
function setVisibility(v: "visible" | "hidden") {
  visibility = v;
  document.dispatchEvent(new Event("visibilitychange"));
}

const caughtUp = vi.fn();
/** How long after the open a catch-up is due (each owner's debounce). */
const DEBOUNCE_MS = 400;
/** After one unanswered try. */
const SECOND_LIMIT_MS = handshakeLimitMs(1);

type Line = { name: string; recovers: boolean; polls?: boolean; open: () => () => void };
const LINES: Line[] = [
  {
    name: "the open chat's own socket",
    recovers: true,
    polls: true,
    open: () =>
      connectOverlayEvents({ scope: scopeFor("b"), conversationId: "c1", onItem: () => {}, onNeedCatchUp: caughtUp }).stop,
  },
  { name: "the app-events hub", recovers: true, open: () => connectProjectEvents(scopeFor("b"), caughtUp).stop },
  {
    name: "Home chat",
    recovers: true,
    open: () => subscribeHomeChat(scopeFor("b"), () => {}, { onLink: (i) => i.up && i.reopened && caughtUp() }),
  },
  {
    name: "tickets (/events)",
    recovers: false,
    open: () => {
      useFeedbackStore.getState().ensureLive();
      caughtUp.mockClear(); // its own first read
      // The store keeps this socket for good: the hub's path stops it.
      return () => useFeedbackStore.getState().ensureLive({ via: "hub" });
    },
  },
  { name: "project chat (/events)", recovers: false, open: () => startEvents() },
];

const signals: string[] = [];
let offSignals = () => {};
let stop = () => {};

/** One document for the file: the app hooks `visibilitychange` once. */
const doc = new EventTarget();
Object.defineProperty(doc, "visibilityState", { get: () => visibility });

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(Math, "random").mockReturnValue(1); // jitter → the full pause
  HungWS.all = [];
  vi.stubGlobal("WebSocket", HungWS);
  visibility = "visible";
  vi.stubGlobal("document", doc);
  fetchMock.mockReset().mockResolvedValue({ status: 200, ok: true, text: async () => "{}" });
  refreshGateMock.mockReset().mockResolvedValue({ offered: false, refusal: null });
  caughtUp.mockReset();
  __resetScopesForTests();
  __resetReviveForTests();
  __resetDialQueueForTests();
  __resetLifecycleForTests();
  useServersStore.setState({
    hydrated: true,
    servers: [{ id: "b", nickname: "Beta", url: "https://beta.k2.dev", username: "u", rememberPassword: false }],
    activeServerId: "b",
    tokens: { b: "tok" },
    recovery: {},
  });
  useFeedbackStore.setState({ refresh: async () => void caughtUp() });
  useProjectGroupsStore.setState({ refreshGroups: async () => void caughtUp() });
  signals.length = 0;
  offSignals = onServerSignal((_id, s) => signals.push(s));
});

afterEach(() => {
  stop();
  stop = () => {};
  // Tickets moved to a hub subscription above: this ends that hub too.
  useServersStore.getState().removeServer("b");
  __resetHomeChatEventsForTests();
  offSignals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe.each(LINES)("an unanswered handshake: $name", ({ open, recovers, polls }) => {
  it("given up after 6, 12, 24, then 30 s each, with pauses of 1, 2, 4, 8, 15, 15 s, and it never stops", async () => {
    const t0 = Date.now();
    stop = open();
    expect(HungWS.all).toHaveLength(1);
    await pass(HANDSHAKE_FIRST_LIMIT_MS - 1);
    expect(HungWS.all[0].closed).toBe(false);
    await pass(1);
    expect(HungWS.all[0].closed).toBe(true);
    expect(HungWS.all[0].onclose).toBeNull();
    await pass(10 * 60_000);
    expect(HungWS.all.slice(0, 7).map((w) => (w.at - t0) / 1000)).toEqual([0, 7, 21, 49, 87, 132, 177]);
    // 45 s apart from there on, to the end.
    expect(HungWS.all.length).toBeGreaterThanOrEqual(16);
    // One at a time: all but the newest are closed.
    expect(HungWS.all.slice(0, -1).every((w) => w.closed)).toBe(true);
    // Nothing about the login, no failure for this server's other sockets.
    expect(whoami()).toBe(0);
    expect(signals).toEqual([]);
    expect(refreshGateMock).not.toHaveBeenCalled();
    expect(dialBackoffRemainingMs("b")).toBe(0);
  });

  it("an open on the first try reads nothing again; after a given-up try it catches up, once", async () => {
    stop = open();
    last().answer();
    await pass(DEBOUNCE_MS);
    expect(caughtUp).not.toHaveBeenCalled();
    stop();
    HungWS.all = [];

    stop = open();
    await pass(HANDSHAKE_FIRST_LIMIT_MS + 1_000);
    expect(HungWS.all).toHaveLength(2);
    expect(caughtUp).not.toHaveBeenCalled();
    last().answer();
    await pass(DEBOUNCE_MS);
    expect(caughtUp).toHaveBeenCalledTimes(1);
    await pass(60_000);
    expect(HungWS.all).toHaveLength(2); // open: no more tries
    expect(caughtUp).toHaveBeenCalledTimes(1);
  });

  it("a refused first try is caught up too", async () => {
    stop = open();
    last().drop(1006);
    await pass(3_000);
    expect(HungWS.all).toHaveLength(2);
    last().answer();
    await pass(DEBOUNCE_MS);
    expect(caughtUp).toHaveBeenCalledTimes(1);
  });

  it("after an open the next first try gets 6 s again; a second one that answers within 12 s is kept", async () => {
    stop = open();
    await pass(HANDSHAKE_FIRST_LIMIT_MS + 1_000);
    await pass(SECOND_LIMIT_MS - 1);
    expect(last().closed).toBe(false);
    last().answer();
    last().drop(1006);
    await pass(3_000);
    const next = last();
    expect(HungWS.all).toHaveLength(3);
    await pass(next.at + HANDSHAKE_FIRST_LIMIT_MS - 1 - Date.now());
    expect(next.closed).toBe(false);
    await pass(1);
    expect(next.closed).toBe(true);
  });

  it("the old socket's late events change nothing", async () => {
    stop = open();
    await pass(HANDSHAKE_FIRST_LIMIT_MS);
    const old = HungWS.all[0];
    old.drop(1006);
    old.drop(4003);
    old.answer();
    await pass(1_000);
    expect(HungWS.all).toHaveLength(2);
    old.drop(1005);
    await pass(SECOND_LIMIT_MS - 1);
    expect(HungWS.all).toHaveLength(2);
    expect(last().closed).toBe(false);
    if (!polls) expect(caughtUp).not.toHaveBeenCalled(); // the chat polls by now
    expect(whoami()).toBe(0);
    expect(dialBackoffRemainingMs("b")).toBe(0);
  });

  it("in the background nothing dials or reads; the return tries at once with 6 s and catches up", async () => {
    setLifecycleEnabled(true);
    stop = open();
    await pass(HANDSHAKE_FIRST_LIMIT_MS + 1_000 + 500); // the second try hangs
    expect(HungWS.all).toHaveLength(2);
    setVisibility("hidden");
    expect(last().closed).toBe(true);
    last().drop(1006); // its late close
    const before = fetchMock.mock.calls.length;
    await pass(10 * 60_000);
    expect(HungWS.all).toHaveLength(2);
    expect(caughtUp).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls.length).toBe(before);
    expect(dialBackoffRemainingMs("b")).toBe(0);

    setVisibility("visible");
    expect(HungWS.all).toHaveLength(3);
    await pass(HANDSHAKE_FIRST_LIMIT_MS - 1);
    expect(last().closed).toBe(false);
    await pass(1);
    expect(last().closed).toBe(true);
    await pass(1_000);
    expect(HungWS.all).toHaveLength(4);
    caughtUp.mockClear();
    last().answer();
    await pass(DEBOUNCE_MS);
    expect(caughtUp).toHaveBeenCalledTimes(1);
  });

  it("the server answers again during a pause: dialed at once", async () => {
    if (!recovers) return;
    stop = open();
    await pass(HANDSHAKE_FIRST_LIMIT_MS + 1_000 + SECOND_LIMIT_MS + 100);
    expect(HungWS.all).toHaveLength(2);
    emitServerSignal("b", "recovered");
    expect(HungWS.all).toHaveLength(3);
    await pass(HANDSHAKE_FIRST_LIMIT_MS);
    expect(last().closed).toBe(true);
  });

  it("stopped mid-handshake: no more tries", async () => {
    stop = open();
    const first = last();
    stop();
    expect(first.closed).toBe(true);
    await pass(5 * 60_000);
    expect(HungWS.all.filter((w) => w.url === first.url)).toHaveLength(1);
  });
});

describe("the open chat's own socket", () => {
  const open = () =>
    connectOverlayEvents({ scope: scopeFor("b"), conversationId: "c1", onItem: () => {}, onNeedCatchUp: caughtUp });

  it("polls from the first given-up try on (2, 4, 8 s) until the socket opens", async () => {
    const h = open();
    stop = h.stop;
    await pass(HANDSHAKE_FIRST_LIMIT_MS + 1_999);
    expect(caughtUp).not.toHaveBeenCalled();
    await pass(1);
    expect(caughtUp).toHaveBeenCalledTimes(1);
    await pass(4_000);
    expect(caughtUp).toHaveBeenCalledTimes(2);
    await pass(8_000);
    expect(caughtUp).toHaveBeenCalledTimes(3);
    await pass(8_000);
    expect(caughtUp).toHaveBeenCalledTimes(4);
    last().answer(); // t = 28 s: the third try (built at 21 s)
    expect(caughtUp).toHaveBeenCalledTimes(5);
    await pass(60_000);
    expect(caughtUp).toHaveBeenCalledTimes(5);
  });

  it("two refused handshakes still wait a minute; unanswered ones between don't count", async () => {
    stop = open().stop;
    last().drop(1006); // refused 1
    await pass(2_000);
    await pass(HANDSHAKE_FIRST_LIMIT_MS + 1_000); // unanswered
    expect(HungWS.all).toHaveLength(3);
    last().drop(1006); // refused 2
    await pass(59_999);
    expect(HungWS.all).toHaveLength(3);
    await pass(1);
    expect(HungWS.all).toHaveLength(4);
  });
});

describe("the app-events hub", () => {
  it("a hanging hub is not open: the Agents list keeps polling", async () => {
    stop = connectProjectEvents(scopeFor("b"), caughtUp).stop;
    expect(hubState("b")).toBe("dialling");
    await pass(HANDSHAKE_FIRST_LIMIT_MS);
    expect(hubState("b")).toBe("dialling");
    await pass(1_000);
    last().answer();
    expect(hubState("b")).toBe("open");
    expect(signals).toEqual(["reopened"]);
  });
});

describe("the terminal grid (its own limit, kessel/softResync.ts)", () => {
  it("a hung handshake is dropped and redialed within 10 s, again and again", async () => {
    const grid = new GridSocket(scopeFor("b"), () => {});
    vi.stubGlobal("window", new EventTarget());
    grid.connect("sess");
    expect(HungWS.all).toHaveLength(1);
    await pass(10_000);
    expect(HungWS.all[0].closed).toBe(true);
    expect(HungWS.all.length).toBeGreaterThanOrEqual(2);
    const n = HungWS.all.length;
    await pass(60_000);
    expect(HungWS.all.length).toBeGreaterThanOrEqual(n + 4);
    expect(whoami()).toBe(0);
    grid.close();
  });
});

describe("several sockets of one server", () => {
  it("a dial waiting for a slot is not a handshake: its 6 s start when it is built", async () => {
    const a = connectOverlayEvents({ scope: scopeFor("b"), conversationId: "c1", onItem: () => {}, onNeedCatchUp: () => {} });
    const b = connectOverlayEvents({ scope: scopeFor("b"), conversationId: "c2", onItem: () => {}, onNeedCatchUp: () => {} });
    const c = connectProjectEvents(scopeFor("b"), () => {});
    stop = () => (a.stop(), b.stop(), c.stop());
    expect(HungWS.all).toHaveLength(2);
    await pass(HANDSHAKE_TIMEOUT_MS);
    expect(HungWS.all).toHaveLength(3);
    const waited = last();
    await pass(HANDSHAKE_FIRST_LIMIT_MS - 1);
    expect(waited.closed).toBe(false);
    await pass(1);
    expect(waited.closed).toBe(true);
  });

  it("closing chats mid-handshake is no failure: three in 3 s slow nothing", async () => {
    for (const id of ["c1", "c2", "c3"]) {
      const h = connectOverlayEvents({ scope: scopeFor("b"), conversationId: id, onItem: () => {}, onNeedCatchUp: () => {} });
      const ws = last();
      h.stop();
      ws.drop(1006);
    }
    expect(HungWS.all).toHaveLength(3);
    expect(dialBackoffRemainingMs("b")).toBe(0);
  });
});
