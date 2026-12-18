// @vitest-environment jsdom
// Opening a chat from a notification: which list is put under it, and what
// is put away. (pages/Zen.pushReturn.test.tsx drives the screens.)
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";
import { useServersStore } from "../stores/servers";
import { useOnExternalOpen, type ExternalOpen } from "./externalOpen";
import { openHomeChat, resetHomeChatStore, useHomeChatStore } from "./homeChat/homeChatStore";
import { seedHomeChatServer } from "./homeChat/homeChatRowsStore";
import type { HomeChatTarget } from "./homeChat/homeChatModel";
import { readListTab, useHomesStore, writeListTab, type HomeRow } from "./homes";
import { clearForExternalOpen, externalNavigate, openHomeChatFromTap, prepareThreadTap } from "./pushReturn";
import { useZenStore } from "./zenStore";

const ANA: HomeChatTarget = { serverId: "s1", kind: "dm", conversationId: "901", title: "Ana", ext: "k2:connect:ana" };
const BEN: HomeChatTarget = { serverId: "s1", kind: "dm", conversationId: "902", title: "Ben", ext: "k2:connect:ben" };
const STANDUP: HomeChatTarget = { serverId: "s2", kind: "channel", conversationId: "903", title: "standup", inviteOnly: null };
const ROW = { id: "/ws::k2/reviewer", name: "reviewer", initial: "R", addr: "k2/reviewer", path: "/ws" };

const row = (address: string, kind?: "person" | "channel"): HomeRow => ({
  ...(kind ? { kind } : {}),
  address,
  workspaceId: null,
  label: address,
});
function groups(...rows: HomeRow[][]) {
  useHomesStore.setState({ homes: rows.map((r, i) => ({ id: `g${i + 1}`, name: `Group ${i + 1}`, rows: r })), selectedId: "g1" });
}
const openTitle = () => useHomeChatStore.getState().open?.title ?? null;
const group = () => useHomesStore.getState().selectedId;

let heard: ExternalOpen[] = [];

beforeEach(() => {
  localStorage.clear();
  useHomesStore.getState().reload();
  resetHomeChatStore();
  useServersStore.setState({
    servers: [
      { id: "s1", nickname: "a", url: "https://fixture-a.k2.dev", username: "u", rememberPassword: false },
      { id: "s2", nickname: "b", url: "https://fixture-b.k2.dev", username: "u", rememberPassword: false },
    ],
    activeServerId: "s1",
    tokens: {},
  });
  useZenStore.setState({ screen: "list", agentId: "", agents: [], drawerOrigin: null, threadAddr: null });
  heard = [];
  renderHook(() => useOnExternalOpen((e) => heard.push(e)));
});

afterEach(() => cleanup());

describe("externalNavigate", () => {
  it("replaces the history entry on screen", () => {
    const nav = vi.fn();
    externalNavigate(nav)("/zen?addr=k2");
    expect(nav).toHaveBeenCalledWith("/zen?addr=k2", { replace: true });
  });
});

describe("an agent Thread tap", () => {
  it("nothing moves until the Thread is about to open", () => {
    openHomeChat(BEN);
    groups([row("k2::fixture-a.k2.dev")]);
    const settle = prepareThreadTap("s1", "k2");
    expect(openTitle()).toBe("Ben");
    expect(readListTab()).toBe("agents");
    settle();
    expect(openTitle()).toBeNull();
    expect(readListTab()).toBe("home");
    expect(heard).toEqual([{ sameChat: false, tab: "home" }]);
  });

  it("the same handle on another server's Home row doesn't count", () => {
    writeListTab("home");
    groups([row("k2::fixture-b.k2.dev")]);
    prepareThreadTap("s1", "k2")();
    expect(readListTab()).toBe("agents");
    expect(group()).toBe("g1");
  });

  it("the Thread already open: its list and group stay", () => {
    useZenStore.setState({ screen: "thread", agentId: ROW.id, agents: [ROW], threadAddr: ROW.addr });
    groups([], [row("k2::fixture-a.k2.dev")]);
    prepareThreadTap("s1", "K2/Reviewer")();
    expect(heard).toEqual([{ sameChat: true, tab: null }]);
    expect(readListTab()).toBe("agents");
    expect(group()).toBe("g1");
  });

  it("the same address on another server is another chat", () => {
    useZenStore.setState({ screen: "thread", agentId: ROW.id, agents: [ROW], threadAddr: ROW.addr });
    prepareThreadTap("s2", "k2/reviewer")();
    expect(heard).toEqual([{ sameChat: false, tab: "agents" }]);
  });
});

describe("a DM or channel tap", () => {
  it("opens over Home, on the group that holds it", () => {
    groups([], [row("903::fixture-b.k2.dev", "channel")]);
    const nav = vi.fn();
    openHomeChatFromTap(STANDUP, nav, { here: "/zen/terminal/t1" });
    expect(nav).toHaveBeenCalledWith("/zen");
    expect(openTitle()).toBe("standup");
    expect(readListTab()).toBe("home");
    expect(group()).toBe("g2");
  });

  it("a call's tap knows only the conversation: its person is found by it", () => {
    seedHomeChatServer("s1", { dms: { "k2:connect:ana": "901" } });
    groups([], [row("k2:connect:ana::fixture-a.k2.dev", "person")]);
    openHomeChatFromTap({ ...ANA, title: "", ext: null }, vi.fn(), { here: "/zen" });
    expect(group()).toBe("g2");
  });

  it("the chat already open stays as it is: no navigation, its name kept", () => {
    openHomeChat(ANA);
    const nav = vi.fn();
    openHomeChatFromTap({ ...ANA, title: "", ext: null }, nav, { here: "/zen" });
    expect(nav).not.toHaveBeenCalled();
    expect(openTitle()).toBe("Ana");
    expect(heard).toEqual([{ sameChat: true, tab: null }]);
    // The same person under a new conversation id: that conversation.
    openHomeChatFromTap({ ...ANA, conversationId: "999" }, nav, { here: "/zen" });
    expect(useHomeChatStore.getState().open?.conversationId).toBe("999");
    expect(nav).not.toHaveBeenCalled();
  });
});

describe("a ticket or project link", () => {
  it("puts a chat away and leaves the tab alone", () => {
    writeListTab("home");
    openHomeChat(BEN);
    clearForExternalOpen();
    expect(openTitle()).toBeNull();
    expect(readListTab()).toBe("home");
    expect(heard).toEqual([{ sameChat: false, tab: null }]);
  });
});
