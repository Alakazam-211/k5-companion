// @vitest-environment jsdom
// The way back from a page an in-app notification tap opened.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useServersStore } from "../stores/servers";
import { openHomeChat, resetHomeChatStore, useHomeChatStore } from "./homeChat/homeChatStore";
import type { HomeChatTarget } from "./homeChat/homeChatModel";
import { useMultiServerPrefs } from "./multi/prefs";
import {
  clearPushReturns,
  homeChatPageKey,
  openHomeChatFromTap,
  prepareThreadTap,
  returnFromPage,
  threadPageKey,
} from "./pushReturn";
import { useZenStore } from "./zenStore";

const ANA: HomeChatTarget = { serverId: "s1", kind: "dm", conversationId: "901", title: "Ana", ext: "k2:connect:ana" };
const BEN: HomeChatTarget = { serverId: "s1", kind: "dm", conversationId: "902", title: "Ben", ext: "k2:connect:ben" };
const STANDUP: HomeChatTarget = { serverId: "s2", kind: "channel", conversationId: "903", title: "standup", inviteOnly: null };
const ZEN = { path: "/zen" };
const TERMINAL = { path: "/zen/terminal/t1", state: { agent: { agentId: "a1", name: "Builder" } } };
const ROW = { id: "/ws::k2/reviewer", name: "reviewer", initial: "R", addr: "k2/reviewer", path: "/ws" };

const openTitle = () => useHomeChatStore.getState().open?.title ?? null;

beforeEach(() => {
  clearPushReturns();
  resetHomeChatStore();
  useMultiServerPrefs.setState({ multiServer: false });
  useServersStore.setState({
    servers: [
      { id: "s1", nickname: "a", url: "https://fixture-a.k2.dev", username: "u", rememberPassword: false },
      { id: "s2", nickname: "b", url: "https://fixture-b.k2.dev", username: "u", rememberPassword: false },
    ],
    activeServerId: "s1",
    tokens: {},
  });
  useZenStore.setState({ screen: "list", agentId: "", agents: [], drawerOrigin: null, threadAddr: null });
});

afterEach(() => {
  clearPushReturns();
  resetHomeChatStore();
  useZenStore.setState({ screen: "list", agentId: "", agents: [], threadAddr: null });
});

describe("a DM or channel tap", () => {
  it("on Zen: opens over the page there, no navigation and nothing to restore", () => {
    const nav = vi.fn();
    openHomeChatFromTap(ANA, nav, { here: ZEN });
    expect(nav).not.toHaveBeenCalled();
    expect(openTitle()).toBe("Ana");
    expect(returnFromPage(homeChatPageKey(ANA))).toBe(false);
  });

  it("over another chat: Back opens that chat again", () => {
    openHomeChat(BEN);
    const nav = vi.fn();
    openHomeChatFromTap(ANA, nav, { here: ZEN });
    expect(openTitle()).toBe("Ana");
    expect(returnFromPage(homeChatPageKey(ANA))).toBe("opened");
    expect(openTitle()).toBe("Ben");
    // Ben's own Back is Home.
    expect(returnFromPage(homeChatPageKey(BEN))).toBe(false);
  });

  it("the chat already open leaves no way back", () => {
    openHomeChat(ANA);
    openHomeChatFromTap({ ...ANA, conversationId: "999" }, vi.fn(), { here: ZEN });
    expect(returnFromPage(homeChatPageKey(ANA))).toBe(false);
  });

  it("from a terminal: Home first, and Back navigates to the terminal with its state", () => {
    const nav = vi.fn();
    openHomeChatFromTap(STANDUP, nav, { here: TERMINAL });
    expect(nav).toHaveBeenCalledWith("/zen");
    expect(openTitle()).toBe("standup");
    nav.mockClear();
    expect(returnFromPage(homeChatPageKey(STANDUP))).toBe("navigated");
    expect(nav).toHaveBeenCalledWith("/zen/terminal/t1", { state: TERMINAL.state });
  });

  it("from a page outside the app's routes: Home, and Back is Home", () => {
    const nav = vi.fn();
    openHomeChatFromTap(ANA, nav, { here: { path: "/" } });
    expect(nav).toHaveBeenCalledWith("/zen");
    expect(returnFromPage(homeChatPageKey(ANA))).toBe(false);
  });

  it("a cold start forgets every way back", () => {
    openHomeChat(BEN);
    openHomeChatFromTap(ANA, vi.fn(), { here: ZEN });
    const nav = vi.fn();
    openHomeChatFromTap(STANDUP, nav, { cold: true });
    expect(nav).not.toHaveBeenCalled();
    expect(openTitle()).toBe("standup");
    expect(returnFromPage(homeChatPageKey(ANA))).toBe(false);
  });

  it("a chat whose server was removed is not opened again", () => {
    openHomeChat(STANDUP);
    openHomeChatFromTap(ANA, vi.fn(), { here: ZEN });
    useServersStore.setState((s) => ({ servers: s.servers.filter((x) => x.id !== "s2") }));
    expect(returnFromPage(homeChatPageKey(ANA))).toBe(false);
    expect(openTitle()).toBe("Ana");
  });
});

describe("an agent Thread tap", () => {
  it("over a chat: the chat steps aside when the Thread opens, and Back opens it again", () => {
    openHomeChat(BEN);
    const nav = vi.fn();
    const settle = prepareThreadTap("s1", "k2/reviewer", nav, ZEN);
    // Nothing moves until the Thread is about to open.
    expect(openTitle()).toBe("Ben");
    settle();
    expect(openTitle()).toBeNull();
    expect(returnFromPage(threadPageKey("s1", "k2/reviewer"))).toBe("opened");
    expect(openTitle()).toBe("Ben");
    expect(nav).not.toHaveBeenCalled();
  });

  it("over another Thread: Back reopens it the way terminal Done does", () => {
    useZenStore.setState({ screen: "thread", agentId: ROW.id, agents: [ROW], threadAddr: ROW.addr });
    const nav = vi.fn();
    prepareThreadTap("s1", "k2", nav, ZEN)();
    expect(returnFromPage(threadPageKey("s1", "k2"))).toBe("navigated");
    expect(nav).toHaveBeenCalledWith("/zen?addr=k2%2Freviewer", {
      state: {
        zenReturn: expect.objectContaining({ terminalId: "", agentId: ROW.id, addr: "k2/reviewer", drawerOrigin: null }),
      },
    });
  });

  it("the same Thread leaves no way back", () => {
    useZenStore.setState({ screen: "thread", agentId: ROW.id, agents: [ROW], threadAddr: ROW.addr });
    prepareThreadTap("s1", "K2/Reviewer", vi.fn(), ZEN)();
    expect(returnFromPage(threadPageKey("s1", "k2/reviewer"))).toBe(false);
  });

  it("a Thread on a server that is no longer active needs multi-server to come back", () => {
    useZenStore.setState({ screen: "thread", agentId: ROW.id, agents: [ROW], threadAddr: ROW.addr });
    prepareThreadTap("s2", "k2", vi.fn(), ZEN)();
    // The tap switched the active server.
    useServersStore.setState({ activeServerId: "s2" });
    const nav = vi.fn();
    expect(returnFromPage(threadPageKey("s2", "k2"), nav)).toBe(false);
    expect(nav).not.toHaveBeenCalled();

    useMultiServerPrefs.setState({ multiServer: true });
    useServersStore.setState({ activeServerId: "s1" });
    prepareThreadTap("s2", "k2", vi.fn(), ZEN)();
    useServersStore.setState({ activeServerId: "s2" });
    expect(returnFromPage(threadPageKey("s2", "k2"), nav)).toBe("navigated");
    expect(nav).toHaveBeenCalledWith("/zen?addr=k2%2Freviewer&server=fixture-a.k2.dev", {
      state: { zenReturn: expect.objectContaining({ addr: "k2/reviewer", serverId: "s1" }) },
    });
  });

  it("from a terminal: Back navigates to the terminal", () => {
    const nav = vi.fn();
    prepareThreadTap("s1", "k2", nav, TERMINAL)();
    expect(returnFromPage(threadPageKey("s1", "k2"))).toBe("navigated");
    expect(nav).toHaveBeenCalledWith("/zen/terminal/t1", { state: TERMINAL.state });
  });
});

describe("the entries", () => {
  it("a Back on a page with no entry leaves them; Back on an older page drops the newer ones", () => {
    openHomeChat(BEN);
    prepareThreadTap("s1", "k2", vi.fn(), ZEN)();
    openHomeChatFromTap(ANA, vi.fn(), { here: ZEN });
    openHomeChatFromTap(STANDUP, vi.fn(), { here: ZEN });
    // A chat no tap opened: nothing, and the entries stay.
    expect(returnFromPage(homeChatPageKey({ serverId: "s1", kind: "channel", conversationId: "1", ext: null }))).toBe(false);
    // The Thread's Back: Ben again; the chats tapped after it are gone.
    expect(returnFromPage(threadPageKey("s1", "k2"))).toBe("opened");
    expect(openTitle()).toBe("Ben");
    expect(returnFromPage(homeChatPageKey(STANDUP))).toBe(false);
  });
});
