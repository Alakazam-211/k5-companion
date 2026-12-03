// @vitest-environment jsdom
// A Home chat notification's tap (K2 0.46.16 push kind `home_chat`): that
// DM or channel on the push's own server, over the page on screen (a cold
// start: over Home); the generic lane goes Home; the active server never
// changes.
import { beforeEach, describe, expect, it, vi } from "vitest";

const servers = vi.hoisted(() => ({
  list: [] as Array<{ id: string; url: string; username?: string }>,
  active: "s1" as string | null,
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null), addPluginListener: vi.fn(), isTauri: () => false }));
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: vi.fn() }));
vi.mock("@tauri-apps/plugin-store", () => ({ load: vi.fn() }));
vi.mock("../api/cliAuth", () => ({ cliAuthHeaders: vi.fn(() => ({})) }));
vi.mock("../stores/servers", () => ({
  useServersStore: { getState: () => ({ servers: servers.list, tokens: {}, activeServerId: servers.active, setActive: vi.fn() }) },
  getActiveServer: vi.fn(() => null),
  onServerForget: vi.fn(() => () => {}),
  onServerLeave: vi.fn(),
}));
vi.mock("../api/client", () => ({ FEATURE_THREAD_PUSH: "thread-push-v1", getBootStatus: vi.fn(async () => null) }));
vi.mock("./revive", () => ({ connectServer: vi.fn() }));
vi.mock("../zen/calls/dmCall", () => ({ routeCallTap: vi.fn() }));
vi.mock("../zen/approvals", () => ({ openApproval: vi.fn() }));

import { routeHomeChatTap, routeTap } from "./push";
import type { HomeChatTarget } from "../zen/homeChat/homeChatModel";

type Open = (t: HomeChatTarget, nav: unknown, opts: unknown) => void;

beforeEach(() => {
  servers.list = [
    { id: "s1", url: "https://fixture-a.k2.dev" },
    { id: "s2", url: "https://fixture-b.k2.dev" },
  ];
  servers.active = "s1";
});

describe("a Home chat tap", () => {
  it("a sealed DM opens that DM on the server whose key opened it", async () => {
    const nav = vi.fn();
    const open = vi.fn<Open>();
    await routeHomeChatTap(
      { kind: "home_chat", conversationId: "901", convKind: "dm", senderExt: "k2:owner", senderName: "Alice", k2ServerId: "s2", k2KeyId: "k1", subdomain: "fixture-b" },
      nav,
      open
    );
    // In the app the chat opens over the page on screen: no navigation here.
    expect(nav).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledWith({ serverId: "s2", kind: "dm", conversationId: "901", title: "Alice", ext: "k2:owner" }, nav, {});
  });

  it("without a saved key, its label names the server", async () => {
    const open = vi.fn<Open>();
    await routeHomeChatTap({ kind: "home_chat", conversationId: "902", convKind: "channel", channelName: "standup", subdomain: "fixture-b" }, vi.fn(), open);
    expect(open.mock.calls[0][0]).toEqual({ serverId: "s2", kind: "channel", conversationId: "902", title: "standup", inviteOnly: null });
  });

  it("the generic lane opens Home only", async () => {
    const nav = vi.fn();
    const open = vi.fn();
    await routeHomeChatTap({ kind: "home_chat", subdomain: "fixture-a" }, nav, open);
    expect(nav).toHaveBeenCalledWith("/zen");
    expect(open).not.toHaveBeenCalled();
  });

  it("a server this phone doesn't hold goes Home", async () => {
    const nav = vi.fn();
    const open = vi.fn();
    await routeHomeChatTap({ kind: "home_chat", conversationId: "901", convKind: "dm", subdomain: "stranger", k2ServerId: "gone", k2KeyId: "k1" }, nav, open);
    expect(open).not.toHaveBeenCalled();
    expect(nav).toHaveBeenCalledWith("/zen");
  });

  it("a sealed push whose server is gone never falls back to its label", async () => {
    const open = vi.fn();
    // fixture-b is saved (s2): the label would match, the sealed id doesn't.
    await routeHomeChatTap({ kind: "home_chat", conversationId: "901", convKind: "dm", subdomain: "fixture-b", k2ServerId: "gone", k2KeyId: "k1" }, vi.fn(), open);
    expect(open).not.toHaveBeenCalled();
  });

  it("a clear push's own k2ServerId doesn't steer the tap: its label decides", async () => {
    const open = vi.fn<Open>();
    await routeHomeChatTap({ kind: "home_chat", conversationId: "901", convKind: "dm", senderName: "Alice", subdomain: "fixture-b", k2ServerId: "s1" }, vi.fn(), open);
    expect(open.mock.calls[0][0]).toMatchObject({ serverId: "s2" });
  });

  it("a cold start goes Home first, then opens the chat over it", async () => {
    const nav = vi.fn();
    const open = vi.fn<Open>();
    await routeHomeChatTap(
      { kind: "home_chat", conversationId: "901", convKind: "dm", senderExt: "k2:owner", senderName: "Alice", k2ServerId: "s2", k2KeyId: "k1" },
      nav,
      open,
      { cold: true }
    );
    expect(nav).toHaveBeenCalledTimes(1);
    expect(nav).toHaveBeenCalledWith("/zen");
    expect(nav.mock.invocationCallOrder[0]).toBeLessThan(open.mock.invocationCallOrder[0]);
    expect(open.mock.calls[0][2]).toEqual({ cold: true });
  });

  it("routeTap sends home_chat here (Home first)", async () => {
    const nav = vi.fn();
    await routeTap({ kind: "home_chat" }, nav);
    expect(nav).toHaveBeenCalledWith("/zen");
  });

  it("routeTap: a sealed push whose server is gone only opens the app", async () => {
    for (const kind of ["thread", "project", "ticket", "home_chat"]) {
      const nav = vi.fn();
      await routeTap(
        { kind, addr: "k2/reviewer", groupId: "g1", feedbackId: "f1", conversationId: "901", subdomain: "fixture-b", k2ServerId: "gone", k2KeyId: "k1" },
        nav,
        { cold: true }
      );
      expect(nav, kind).not.toHaveBeenCalled();
    }
  });
});
