// @vitest-environment jsdom
// Wake on interest: an open conversation's subscribe (and each foreground
// while it is open) dials a waiting, parked or stopped-but-valid socket at
// once; the background watchers never do; a dead login stays stopped.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { reviveMock, refreshGateMock, gateListeners } = vi.hoisted(() => ({
  reviveMock: vi.fn(),
  refreshGateMock: vi.fn(),
  gateListeners: new Set<(id: string, g: { offered: boolean }) => void>(),
}));
vi.mock("../lib/revive", () => ({ revive: reviveMock }));
vi.mock("./homeChat", () => ({
  refreshHomeChatGate: refreshGateMock,
  noteHomeChatLink: vi.fn(),
  onHomeChatGate: (fn: (id: string, g: { offered: boolean }) => void) => {
    gateListeners.add(fn);
    return () => gateListeners.delete(fn);
  },
}));

import { fakeScope } from "../test/fakeScope";
import { __resetDialQueueForTests } from "./dialQueue";
import { __resetHomeChatEventsForTests, subscribeHomeChat } from "./homeChatEvents";
import { __resetNetStatsForTests, netSummary } from "../lib/netStats";
import { __resetLifecycleForTests, setLifecycleEnabled } from "../lib/appLifecycle";

class MockWS {
  static instances: MockWS[] = [];
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  constructor(public url: string) {
    MockWS.instances.push(this);
  }
  send() {}
  close() {
    this.closed = true;
    this.readyState = 3;
  }
  openNow() {
    this.readyState = 1;
    this.onopen?.();
  }
  drop(code = 1006) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

const last = () => MockWS.instances[MockWS.instances.length - 1];
const noop = () => {};

let visibility: DocumentVisibilityState = "visible";
function setVisibility(v: DocumentVisibilityState) {
  visibility = v;
  document.dispatchEvent(new Event("visibilitychange"));
}

beforeEach(() => {
  MockWS.instances = [];
  vi.stubGlobal("WebSocket", MockWS);
  vi.useFakeTimers();
  vi.spyOn(Math, "random").mockReturnValue(1);
  reviveMock.mockReset();
  refreshGateMock.mockReset();
  gateListeners.clear();
  __resetDialQueueForTests();
  __resetNetStatsForTests();
  visibility = "visible";
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
  __resetLifecycleForTests();
});

afterEach(() => {
  __resetHomeChatEventsForTests();
  __resetLifecycleForTests();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Four dials that never open, then the gate says chat is off: parked. */
async function parkIt() {
  refreshGateMock.mockResolvedValue({ offered: false, refusal: null });
  last().drop(1006);
  for (const pause of [2_000, 5_000, 15_000]) {
    await vi.advanceTimersByTimeAsync(pause);
    last().drop(1006);
  }
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  expect(MockWS.instances).toHaveLength(4);
}

describe("wake on interest", () => {
  it("a socket waiting out its backoff: the chat's subscribe dials now; the watcher's waits", async () => {
    const s = fakeScope({ id: "a" });
    const watcher = subscribeHomeChat(s, noop);
    last().openNow();
    last().drop(1006);
    await vi.advanceTimersByTimeAsync(1_000);
    const rows = subscribeHomeChat(s, noop);
    expect(MockWS.instances).toHaveLength(1);
    const chat = subscribeHomeChat(s, noop, { interactive: true });
    expect(MockWS.instances).toHaveLength(2);
    // The old timer is gone: no extra dial when it would have fired.
    last().openNow();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(MockWS.instances).toHaveLength(2);
    expect(netSummary("s1.k2.dev")?.events.map((e) => e.text)).toContain("chat socket woken (subscribe, backoff)");
    chat();
    rows();
    watcher();
  });

  it("a parked socket: the chat's subscribe dials now; the watcher's never does", async () => {
    const s = fakeScope({ id: "a" });
    const watcher = subscribeHomeChat(s, noop);
    await parkIt();
    const rows = subscribeHomeChat(s, noop);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(MockWS.instances).toHaveLength(4);
    const chat = subscribeHomeChat(s, noop, { interactive: true });
    expect(MockWS.instances).toHaveLength(5);
    chat();
    rows();
    watcher();
  });

  it("stopped after a second 4003 while the login stood: the chat's subscribe tries again (whoami still asked)", async () => {
    reviveMock.mockResolvedValue("still-valid");
    const s = fakeScope({ id: "a" });
    const watcher = subscribeHomeChat(s, noop);
    last().openNow();
    last().drop(4003);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(MockWS.instances).toHaveLength(2);
    last().openNow();
    last().drop(4003);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(MockWS.instances).toHaveLength(2);
    expect(reviveMock).toHaveBeenCalledTimes(2);
    const rows = subscribeHomeChat(s, noop);
    expect(MockWS.instances).toHaveLength(2);
    const chat = subscribeHomeChat(s, noop, { interactive: true });
    expect(MockWS.instances).toHaveLength(3);
    // Refused again: whoami again, and it stops again (no loop).
    last().openNow();
    last().drop(4003);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(reviveMock).toHaveBeenCalledTimes(3);
    expect(MockWS.instances).toHaveLength(3);
    chat();
    rows();
    watcher();
  });

  it("a 4003 with a dead login stays stopped, whoever subscribes", async () => {
    reviveMock.mockResolvedValue("signin-required");
    const s = fakeScope({ id: "a" });
    const watcher = subscribeHomeChat(s, noop);
    last().openNow();
    last().drop(4003);
    await vi.advanceTimersByTimeAsync(0);
    const chat = subscribeHomeChat(s, noop, { interactive: true });
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(MockWS.instances).toHaveLength(1);
    setVisibility("hidden");
    setVisibility("visible");
    expect(MockWS.instances).toHaveLength(1);
    chat();
    watcher();
  });

  it("an open socket or a dial already going is left alone", () => {
    const s = fakeScope({ id: "a" });
    const watcher = subscribeHomeChat(s, noop);
    const chat1 = subscribeHomeChat(s, noop, { interactive: true });
    expect(MockWS.instances).toHaveLength(1);
    last().openNow();
    const chat2 = subscribeHomeChat(s, noop, { interactive: true });
    expect(MockWS.instances).toHaveLength(1);
    chat2();
    chat1();
    watcher();
  });

  it("the foreground while the chat is open dials a waiting socket now (lifecycle off)", async () => {
    const s = fakeScope({ id: "a" });
    const watcher = subscribeHomeChat(s, noop);
    const chat = subscribeHomeChat(s, noop, { interactive: true });
    last().openNow();
    setVisibility("hidden");
    last().drop(1006); // iOS killed it while suspended
    await vi.advanceTimersByTimeAsync(500);
    setVisibility("visible");
    expect(MockWS.instances).toHaveLength(2);
    chat();
    // Without an open chat the foreground leaves the backoff as it is.
    last().openNow();
    setVisibility("hidden");
    last().drop(1006);
    setVisibility("visible");
    expect(MockWS.instances).toHaveLength(2);
    watcher();
  });

  it("the foreground with the lifecycle on: a parked socket wakes for an open chat", async () => {
    setLifecycleEnabled(true);
    const s = fakeScope({ id: "a" });
    const watcher = subscribeHomeChat(s, noop);
    await parkIt();
    const chat = subscribeHomeChat(s, noop, { interactive: true });
    expect(MockWS.instances).toHaveLength(5);
    // Parked again while the chat stays open; then background, foreground.
    await parkIt2();
    setVisibility("hidden");
    setVisibility("visible");
    expect(MockWS.instances).toHaveLength(9);
    expect(netSummary("s1.k2.dev")?.events.map((e) => e.text)).toContain("chat socket woken (foreground, parked)");
    chat();
    watcher();
  });
});

/** Park again from a fresh dial (the 5th socket): four more dead dials. */
async function parkIt2() {
  last().drop(1006);
  for (const pause of [2_000, 5_000, 15_000]) {
    await vi.advanceTimersByTimeAsync(pause);
    last().drop(1006);
  }
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  expect(MockWS.instances).toHaveLength(8);
}
