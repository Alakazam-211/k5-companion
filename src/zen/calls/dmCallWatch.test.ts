import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const plugin = vi.hoisted(() => ({
  listeners: new Map<string, (data: unknown) => void>(),
  waiting: null as unknown,
  generic: [] as unknown[],
  takes: 0,
  resolved: [] as unknown[],
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args?: { op?: string }) => {
    if (cmd === "plugin:k2-push|call_op" && args?.op === "voipTake") {
      plugin.takes++;
      const answer = plugin.waiting;
      plugin.waiting = null;
      return { ok: true, answer, generic: plugin.generic };
    }
    if (cmd === "plugin:k2-push|call_op" && args?.op === "voipResolve") plugin.resolved.push(args);
    return { ok: true };
  }),
  addPluginListener: vi.fn(async (_p: string, event: string, cb: (data: unknown) => void) => {
    plugin.listeners.set(event, cb);
    return { unregister() {} };
  }),
}));
const ios = vi.hoisted(() => ({ on: false }));
vi.mock("../../lib/nativePicker", () => ({ isIosWebView: () => ios.on }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("../../api/scope", async (orig) => ({
  ...(await orig<typeof import("../../api/scope")>()),
  scopeFor: (id: string) => ({ id, label: id }),
}));
const gate = vi.hoisted(() => ({
  offered: new Set<string>(),
  listeners: new Set<(id: string, g: { offered: boolean }) => void>(),
}));
vi.mock("../../api/homeChat", async (orig) => ({
  ...(await orig<typeof import("../../api/homeChat")>()),
  refreshHomeChatGate: vi.fn(async (scope: { id: string }) => ({ offered: gate.offered.has(scope.id) })),
  onHomeChatGate: (fn: (id: string, g: { offered: boolean }) => void) => {
    gate.listeners.add(fn);
    return () => gate.listeners.delete(fn);
  },
}));
const sock = vi.hoisted(() => ({ open: new Map<string, (f: unknown) => void>(), closed: [] as string[] }));
vi.mock("../../api/homeChatEvents", async (orig) => ({
  ...(await orig<typeof import("../../api/homeChatEvents")>()),
  subscribeHomeChat: (scope: { id: string }, onFrame: (f: unknown) => void) => {
    sock.open.set(scope.id, onFrame);
    return () => {
      sock.open.delete(scope.id);
      sock.closed.push(scope.id);
    };
  },
}));

import { useServersStore, type ServerEntry } from "../../stores/servers";
import { parseRing } from "../../api/homeChatCallsPure";
import { __resetDmCallsForTests, useDmCalls } from "./dmCall";
import { startDmCallWatch } from "./dmCallWatch";

const server = (id: string) => ({ id, nickname: id, url: `https://${id}.k2.dev` }) as unknown as ServerEntry;
const flush = () => new Promise((r) => setTimeout(r, 0));

let stop: (() => void) | null = null;

beforeEach(() => {
  ios.on = false;
  plugin.listeners.clear();
  plugin.waiting = null;
  plugin.generic = [];
  plugin.resolved = [];
  plugin.takes = 0;
  gate.offered.clear();
  gate.listeners.clear();
  sock.open.clear();
  sock.closed.length = 0;
  __resetDmCallsForTests();
  useServersStore.setState({ servers: [server("a"), server("b"), server("c")], tokens: { a: "t", b: "t" } });
});

afterEach(() => {
  stop?.();
  stop = null;
});

describe("startDmCallWatch", () => {
  it("opens one Home chat socket per signed-in server that offers it, and hears its rings", async () => {
    gate.offered.add("a");
    stop = startDmCallWatch();
    await flush();
    expect([...sock.open.keys()]).toEqual(["a"]);
    sock.open.get("a")!({
      type: "call_ring",
      conv: "900",
      ring: parseRing({ call_id: "7", channel_id: "900", started_by: null, ringing: true, silent: true }),
    });
    expect(useDmCalls.getState().rings).toMatchObject([{ serverId: "a", callId: "7", silent: true }]);
  });

  it("joins a server once its gate opens, and lets go of one signed out", async () => {
    gate.offered.add("a");
    stop = startDmCallWatch();
    await flush();
    for (const fn of gate.listeners) fn("b", { offered: true });
    expect([...sock.open.keys()].sort()).toEqual(["a", "b"]);
    // c has no login here: never joined.
    for (const fn of gate.listeners) fn("c", { offered: true });
    expect(sock.open.has("c")).toBe(false);
    useServersStore.setState({ tokens: { b: "t" } });
    await flush();
    expect(sock.closed).toEqual(["a"]);
    stop();
    stop = null;
    expect(sock.open.size).toBe(0);
  });
});

describe("a VoIP ring answered in CallKit", () => {
  const answer = { server: "a", conv: "900", callId: "4455", title: "Alex", at: 1 };

  it("one answered before the webview ran (a cold launch) is adopted at start", async () => {
    ios.on = true;
    plugin.waiting = answer;
    stop = startDmCallWatch();
    await flush();
    expect(plugin.takes).toBe(1);
    expect(useDmCalls.getState().active).toMatchObject({ serverId: "a", conv: "900", role: "answerer", name: "Alex" });
  });

  it("one answered while the webview runs is adopted from the event, and taken natively", async () => {
    ios.on = true;
    stop = startDmCallWatch();
    await flush();
    expect(useDmCalls.getState().active).toBeNull();
    plugin.waiting = answer;
    plugin.listeners.get("voipAnswer")!(answer);
    await flush();
    expect(useDmCalls.getState().active).toMatchObject({ conv: "900", sewCallId: "4455" });
    // Taken, so a reload doesn't adopt it again.
    expect(plugin.waiting).toBeNull();
  });

  it("a generic ring the native lookup couldn't do is looked up here at start (the webview fallback)", async () => {
    ios.on = true;
    gate.offered.add("a");
    plugin.generic = [{ uuid: "6B320CA1-1000-0000-0000-000000000001", title: "Incoming call", server: "a" }];
    stop = startDmCallWatch();
    await flush();
    expect(plugin.resolved).toEqual([]);
    // The server's socket reports the ring: that's the call.
    sock.open.get("a")!({
      type: "call_ring",
      conv: "900",
      ring: parseRing({ call_id: "4455", channel_id: "900", started_by: null, ringing: true, silent: false }),
    });
    await flush();
    expect(plugin.resolved).toEqual([
      expect.objectContaining({ op: "voipResolve", uuid: "6B320CA1-1000-0000-0000-000000000001", callId: "4455", conv: "900", server: "a" }),
    ]);
  });

  it("nothing is asked for off iOS", async () => {
    stop = startDmCallWatch();
    await flush();
    expect(plugin.takes).toBe(0);
    expect(plugin.listeners.has("voipAnswer")).toBe(false);
  });
});
