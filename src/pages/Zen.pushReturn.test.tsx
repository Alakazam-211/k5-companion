// @vitest-environment jsdom
// An in-app notification tap that opens a DM, a channel or an agent Thread:
// the page it opens is the top screen (its left-edge swipe and Android Back
// work), and Back returns to the page the person was on when they tapped.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  MemoryRouter,
  Route,
  Routes,
  useLocation,
  useNavigate,
  type Location,
  type NavigateFunction,
} from "react-router-dom";

vi.mock("../api/client", () => ({
  FEATURE_THREAD_PUSH: "thread-push-v1",
  getBootStatus: vi.fn(async () => null),
  getProjects: vi.fn(),
  getAgentList: vi.fn(),
  getCliProjectsList: vi.fn(),
  getWorkspaceResources: vi.fn(),
  getFsReadFile: vi.fn(),
  getThread: vi.fn(),
  postThread: vi.fn(),
  answerThread: vi.fn(async () => ({ ok: true, data: {} })),
  inspectProjectsSummary: vi.fn(),
  getAllSessions: vi.fn(async () => ({ ok: true, data: [] })),
  getActivePresets: vi.fn(async () => ({ ok: true, data: [] })),
  spawnSidecarSession: vi.fn(),
  uploadFsBinary: vi.fn(),
  setTabTitle: vi.fn(async () => ({ ok: true, data: { success: true } })),
  setSessionLabel: vi.fn(async () => ({ ok: true, data: { success: true } })),
}));

vi.mock("../api/scopedFetch", () => ({
  scopedFetch: vi.fn(async () => ({ ok: true, status: 200, text: JSON.stringify({ items: [] }) })),
}));

vi.mock("../api/projectGroups", () => ({
  fetchProjectGroups: vi.fn(async () => ({ ok: true, data: [] })),
  fetchProjectGroupMessages: vi.fn(async () => ({
    ok: true,
    data: { messages: [], truncated: false },
  })),
  postProjectGroupMessage: vi.fn(),
}));

const chatApi = vi.hoisted(() => ({
  fetchHomeChatMessages: vi.fn(() => new Promise(() => {})),
  fetchHomeChatPeople: vi.fn(() => new Promise(() => {})),
  fetchHomeChatMembers: vi.fn(() => new Promise(() => {})),
  openHomeChatDm: vi.fn(async () => ({ ok: true, conv: "44", created: false })),
  ackHomeChat: vi.fn(async () => ({ ok: true })),
  viewHomeChat: vi.fn(async () => ({ ok: true, joined: false })),
  homeChatGateNow: vi.fn(() => ({ feature: true, on: true })),
  onHomeChatGate: vi.fn(() => () => {}),
}));
vi.mock("../api/homeChat", async (orig) => ({
  ...(await orig<typeof import("../api/homeChat")>()),
  ...chatApi,
}));
vi.mock("../api/homeChatEvents", () => ({ subscribeHomeChat: vi.fn(() => () => {}) }));

import { useServersStore } from "../stores/servers";
import { useMultiServerPrefs } from "../zen/multi/prefs";
import { STUB_AGENTS } from "../zen/stubData";
import { useZenStore } from "../zen/zenStore";
import { openHomeChat, resetHomeChatStore, useHomeChatStore } from "../zen/homeChat/homeChatStore";
import { handleAndroidBack } from "../lib/androidBack";
import { routeTap, type TapPayload } from "../lib/push";
import { clearPushReturns } from "../zen/pushReturn";
import { edgeSwipe, settleSwipe, swipeTakesTouch } from "../test/edgeSwipe";
import { Zen } from "./Zen";

const STUB_ID = STUB_AGENTS[0].id;
const ANA = { kind: "home_chat", conversationId: "901", convKind: "dm", senderExt: "k2:connect:ana", senderName: "Ana", k2ServerId: "s1", k2KeyId: "k1", subdomain: "example" };
const BEN = { serverId: "s1", kind: "dm" as const, conversationId: "902", title: "Ben", ext: "k2:connect:ben" };
const THREAD_TAP = { kind: "thread", addr: "k2", subdomain: "example" };
const TERMINAL_STATE = { agent: { agentId: "a1", name: "Builder" } };

let nav!: NavigateFunction;
let loc!: Location;
function Probe() {
  nav = useNavigate();
  loc = useLocation();
  return null;
}

function renderAt(entry: string | { pathname: string; search?: string; state?: unknown }) {
  render(
    <MemoryRouter initialEntries={[entry]}>
      <Probe />
      <Routes>
        <Route path="/zen" element={<Zen />} />
        <Route path="/zen/terminal/:terminalId" element={<div data-testid="terminal-page" />} />
      </Routes>
    </MemoryRouter>
  );
}

/** A tap while the app is in front, from the page on screen. */
async function tap(payload: TapPayload) {
  const here = { path: `${loc.pathname}${loc.search}`, state: loc.state ?? undefined };
  const go = (path: string, opts?: { state?: unknown }) => {
    void nav(path, opts);
  };
  await act(async () => {
    await routeTap(payload, go, { here });
  });
}

const openTitle = () => useHomeChatStore.getState().open?.title ?? null;
const dmRoot = () => screen.getByTestId("home-chat-home");

async function tapAna() {
  await tap(ANA);
  await waitFor(() => expect(openTitle()).toBe("Ana"));
  await screen.findByTestId("home-chat-home");
}

async function homeReady() {
  await waitFor(() => expect(useZenStore.getState().agentSource).toBe("stub"));
  await screen.findByTestId("chats-home");
}

beforeEach(() => {
  resetHomeChatStore();
  useMultiServerPrefs.setState({ multiServer: false });
  useServersStore.setState({
    servers: [{ id: "s1", nickname: "test", url: "https://example.k2.dev", username: "u", rememberPassword: false }],
    activeServerId: "s1",
    hydrated: true,
    tokens: {},
    recovery: { s1: "connected" },
  });
  useZenStore.setState({
    agentSource: "stub",
    agents: STUB_AGENTS,
    screen: "list",
    agentId: "",
    agentError: null,
    filesOpen: false,
    openFileIds: [],
    drawerOrigin: null,
  });
});

afterEach(() => {
  cleanup();
  act(() => {
    useZenStore.getState().closeChat();
    resetHomeChatStore();
  });
  clearPushReturns();
  sessionStorage.clear();
});

describe("a DM tap in the app", () => {
  it("over a Thread opened by a link: the DM swipes back to that Thread", async () => {
    renderAt(`/zen?thread=${STUB_ID}`);
    await screen.findByTestId("thread-home");
    await tapAna();
    expect(swipeTakesTouch(dmRoot())).toBe(true);
    await settleSwipe();
    edgeSwipe(dmRoot());
    await waitFor(() => expect(openTitle()).toBeNull());
    expect(screen.getByTestId("thread-home")).not.toBeNull();
    expect(useZenStore.getState().screen).toBe("thread");
    expect(useZenStore.getState().agentId).toBe(STUB_ID);
  });

  it("over a Thread opened from the list: Android Back closes the DM, the Thread stays", async () => {
    renderAt("/zen");
    await homeReady();
    act(() => useZenStore.getState().setAgent(STUB_ID));
    await screen.findByTestId("thread-home");
    await tapAna();
    expect(swipeTakesTouch(dmRoot())).toBe(true);
    await settleSwipe();
    act(() => {
      handleAndroidBack();
    });
    expect(openTitle()).toBeNull();
    expect(screen.getByTestId("thread-home")).not.toBeNull();
    expect(useZenStore.getState().agentId).toBe(STUB_ID);
  });

  it("over another DM: Back reopens that DM, then Home", async () => {
    renderAt("/zen");
    await homeReady();
    act(() => openHomeChat(BEN));
    await screen.findByTestId("home-chat-home");
    await tapAna();
    expect(swipeTakesTouch(dmRoot())).toBe(true);
    await settleSwipe();
    edgeSwipe(dmRoot());
    await waitFor(() => expect(openTitle()).toBe("Ben"));
    expect(swipeTakesTouch(dmRoot())).toBe(true);
    await settleSwipe();
    edgeSwipe(dmRoot());
    await waitFor(() => expect(openTitle()).toBeNull());
    expect(screen.getByTestId("chats-home")).not.toBeNull();
  });

  it("on Home: Back is Home", async () => {
    renderAt("/zen");
    await homeReady();
    await tapAna();
    expect(swipeTakesTouch(dmRoot())).toBe(true);
    await settleSwipe();
    edgeSwipe(dmRoot());
    await waitFor(() => expect(openTitle()).toBeNull());
    expect(loc.pathname).toBe("/zen");
    expect(screen.getByTestId("chats-home")).not.toBeNull();
    expect(useZenStore.getState().screen).toBe("list");
  });

  it("in Settings: Back is Settings", async () => {
    renderAt("/zen");
    await homeReady();
    fireEvent.click(screen.getByTestId("chats-header-more"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Settings" }));
    expect(screen.getByTestId("overlay-settings")).not.toBeNull();
    await tapAna();
    expect(swipeTakesTouch(dmRoot())).toBe(true);
    await settleSwipe();
    edgeSwipe(dmRoot());
    await waitFor(() => expect(openTitle()).toBeNull());
    expect(screen.getByTestId("overlay-settings")).not.toBeNull();
  });

  it("on a terminal: the DM opens over Home, and Back is that terminal again", async () => {
    renderAt({ pathname: "/zen/terminal/t1", state: TERMINAL_STATE });
    await screen.findByTestId("terminal-page");
    await tapAna();
    expect(loc.pathname).toBe("/zen");
    expect(swipeTakesTouch(dmRoot())).toBe(true);
    await settleSwipe();
    edgeSwipe(dmRoot());
    await waitFor(() => expect(loc.pathname).toBe("/zen/terminal/t1"));
    expect(loc.state).toEqual(TERMINAL_STATE);
    expect(openTitle()).toBeNull();
  });
});

describe("an agent Thread tap in the app", () => {
  it("over a DM: the Thread is the top screen, and Back reopens the DM", async () => {
    renderAt("/zen");
    await homeReady();
    act(() => openHomeChat(BEN));
    await screen.findByTestId("home-chat-home");
    await tap(THREAD_TAP);
    await waitFor(() => expect(useZenStore.getState().screen).toBe("thread"));
    expect(openTitle()).toBeNull();
    const thread = await screen.findByTestId("thread-home");
    expect(swipeTakesTouch(thread)).toBe(true);
    await settleSwipe();
    edgeSwipe(thread);
    await waitFor(() => expect(openTitle()).toBe("Ben"));
    expect(useZenStore.getState().screen).toBe("list");
  });

  it("over another Thread: Back is that Thread", async () => {
    renderAt(`/zen?thread=${STUB_ID}`);
    await screen.findByTestId("thread-home");
    await tap(THREAD_TAP);
    await waitFor(() => expect(useZenStore.getState().agentId).toBe("k2"));
    const thread = screen.getByTestId("thread-home");
    expect(swipeTakesTouch(thread)).toBe(true);
    await settleSwipe();
    edgeSwipe(thread);
    await waitFor(() => expect(useZenStore.getState().agentId).toBe(STUB_ID));
    expect(useZenStore.getState().screen).toBe("thread");
  });

  it("over a DM: Android Back on the Thread opens the DM again", async () => {
    renderAt("/zen");
    await homeReady();
    act(() => openHomeChat(BEN));
    await screen.findByTestId("home-chat-home");
    await tap(THREAD_TAP);
    await screen.findByTestId("thread-home");
    expect(openTitle()).toBeNull();
    act(() => {
      handleAndroidBack();
    });
    expect(openTitle()).toBe("Ben");
    expect(useZenStore.getState().screen).toBe("list");
    expect(swipeTakesTouch(await screen.findByTestId("home-chat-home"))).toBe(true);
  });
});
