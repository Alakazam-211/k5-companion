// @vitest-environment jsdom
// A notification tap that opens an agent Thread, a DM or a channel: the
// chat is the top screen, and every Back (header, left-edge swipe, Android)
// goes to the list that holds it, in one step: never to the chat, sheet or
// terminal that was open before.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  MemoryRouter,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useNavigationType,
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
import { externalNavigate } from "../zen/pushReturn";
import { useHomesStore, writeListTab, type HomeRow } from "../zen/homes";
import { composerDraftOf } from "../zen/composerDrafts";
import { homeChatDraftKey } from "../zen/homeChat/homeChatModel";
import { edgeSwipe, settleSwipe, swipeTakesTouch } from "../test/edgeSwipe";
import { Zen } from "./Zen";

const STUB_ID = STUB_AGENTS[0].id;
const ANA = { kind: "home_chat", conversationId: "901", convKind: "dm", senderExt: "k2:connect:ana", senderName: "Ana", k2ServerId: "s1", k2KeyId: "k1", subdomain: "example" };
const BEN = { serverId: "s1", kind: "dm" as const, conversationId: "902", title: "Ben", ext: "k2:connect:ben" };
const THREAD_TAP = { kind: "thread", addr: "k2", seq: "7", subdomain: "example" };
const OTHER_TAP = { kind: "thread", addr: "beta/2", seq: "3", subdomain: "example" };
const TERMINAL_STATE = { agent: { agentId: "a1", name: "Builder" } };

let nav!: NavigateFunction;
let loc!: Location;
let navType = "";
function Probe() {
  nav = useNavigate();
  loc = useLocation();
  navType = useNavigationType();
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

/** A tap, from the page on screen, through the navigate App.tsx hands to
 *  push (`cold`: the tap launched the app). */
async function tap(payload: TapPayload, opts: { cold?: boolean } = {}) {
  const here = loc.pathname;
  await act(async () => {
    await routeTap(payload, externalNavigate((p, o) => nav(p, o)), { ...opts, here });
  });
}

const row = (handle: string, kind?: "person" | "channel"): HomeRow => ({
  ...(kind ? { kind } : {}),
  address: `${handle}::example.k2.dev`,
  workspaceId: null,
  label: handle,
});
/** Two Home groups, the first on screen; `second`'s rows in the other. */
function homeGroups(first: HomeRow[], second: HomeRow[]) {
  useHomesStore.setState({
    homes: [
      { id: "g1", name: "Group 1", rows: first },
      { id: "g2", name: "Group 2", rows: second },
    ],
    selectedId: "g1",
  });
}

const tabOnScreen = () => screen.getByTestId("list-tab-toggle").getAttribute("data-tab");
const groupOnScreen = () => screen.getByTestId("home-page").getAttribute("data-group-id");

/** The list is what shows: no chat over it, none behind a history Back. */
async function expectList(tab: "home" | "agents", group?: string) {
  // The swipe's release runs first; the URL drops the chat just after.
  await waitFor(() => {
    expect(useZenStore.getState().screen).toBe("list");
    expect(loc.pathname + loc.search).toBe("/zen");
  });
  expect(screen.queryByTestId("thread-home")).toBeNull();
  expect(openTitle()).toBeNull();
  expect(tabOnScreen()).toBe(tab);
  if (group) expect(groupOnScreen()).toBe(group);
  // Android Back on the list walks the WebView's history.
  await act(async () => {
    await nav(-1);
  });
  expect(screen.queryByTestId("thread-home")).toBeNull();
  expect(useZenStore.getState().screen).toBe("list");
}

async function openThread(addr: string) {
  await waitFor(() => expect(useZenStore.getState().agentId).toBe(addr));
  return screen.findByTestId("thread-home");
}

const BACKS: Array<[string, (root: HTMLElement) => Promise<void>]> = [
  ["the header's Back", async () => void fireEvent.click(screen.getByTestId("chat-back"))],
  [
    "the edge swipe",
    async (root) => {
      expect(swipeTakesTouch(root)).toBe(true);
      await settleSwipe();
      edgeSwipe(root);
    },
  ],
  [
    "Android Back",
    async () =>
      act(() => {
        handleAndroidBack();
      }),
  ],
];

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
  localStorage.clear();
  useHomesStore.getState().reload();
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
  sessionStorage.clear();
  localStorage.clear();
});

describe("an agent Thread tap", () => {
  it.each(BACKS)("over another chat, an agent not on Home: %s goes to Agents", async (_name, back) => {
    writeListTab("home");
    homeGroups([row("alpha")], []);
    renderAt(`/zen?thread=${STUB_ID}`);
    await screen.findByTestId("thread-home");
    await tap(THREAD_TAP);
    await back(await openThread("k2"));
    await expectList("agents");
  });

  it.each(BACKS)("over another chat, an agent in another Home group: %s goes to that group", async (_name, back) => {
    homeGroups([row("alpha")], [row("k2")]);
    renderAt(`/zen?thread=${STUB_ID}`);
    await screen.findByTestId("thread-home");
    await tap(THREAD_TAP);
    await back(await openThread("k2"));
    await expectList("home", "g2");
  });

  it("an agent on several groups keeps the one on screen; a sidecar is on Home by its workspace", async () => {
    homeGroups([row("alpha")], [row("beta")]);
    useHomesStore.getState().selectHome("g2");
    useHomesStore.setState((s) => ({ homes: [{ ...s.homes[0], rows: [row("beta")] }, s.homes[1]] }));
    renderAt("/zen");
    await homeReady();
    await tap(OTHER_TAP);
    await openThread("beta/2");
    fireEvent.click(screen.getByTestId("chat-back"));
    await expectList("home", "g2");
  });

  it("two in a row don't stack: one Back, and nothing behind it", async () => {
    homeGroups([row("k2")], []);
    renderAt("/zen");
    await homeReady();
    await tap(THREAD_TAP);
    await openThread("k2");
    await tap(OTHER_TAP);
    const thread = await openThread("beta/2");
    await settleSwipe();
    edgeSwipe(thread);
    await expectList("agents");
  });

  it("for the chat already open: no history entry, and Back's list stays", async () => {
    writeListTab("agents");
    renderAt("/zen");
    await homeReady();
    await tap(THREAD_TAP);
    await openThread("k2");
    // Its agent is on Home too: the list it was opened from still wins.
    act(() => homeGroups([row("k2")], []));
    await tap({ ...THREAD_TAP, seq: "9" });
    expect(navType).toBe("REPLACE");
    expect(loc.search).toBe("?addr=k2&seq=9");
    await openThread("k2");
    fireEvent.click(screen.getByTestId("chat-back"));
    await expectList("agents");
  });

  it("a cold start: Back is the list that holds it", async () => {
    homeGroups([row("alpha")], [row("k2")]);
    renderAt("/zen");
    await tap(THREAD_TAP, { cold: true });
    await openThread("k2");
    fireEvent.click(screen.getByTestId("chat-back"));
    await expectList("home", "g2");
  });

  it("over a DM: the Thread is the top screen, and Back is the list, not the DM", async () => {
    renderAt("/zen");
    await homeReady();
    act(() => openHomeChat(BEN));
    await screen.findByTestId("home-chat-home");
    await tap(THREAD_TAP);
    const thread = await openThread("k2");
    expect(openTitle()).toBeNull();
    expect(swipeTakesTouch(thread)).toBe(true);
    await settleSwipe();
    edgeSwipe(thread);
    await expectList("agents");
  });

  it("over Settings: Back is the list, not Settings", async () => {
    renderAt("/zen");
    await homeReady();
    fireEvent.click(screen.getByTestId("chats-header-more"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Settings" }));
    expect(screen.getByTestId("overlay-settings")).not.toBeNull();
    await tap(THREAD_TAP);
    await openThread("k2");
    fireEvent.click(screen.getByTestId("chat-back"));
    await expectList("agents");
    expect(screen.queryByTestId("overlay-settings")).toBeNull();
  });

  it("on a terminal: Back is the list, not the terminal", async () => {
    renderAt({ pathname: "/zen/terminal/t1", state: TERMINAL_STATE });
    await screen.findByTestId("terminal-page");
    await tap(THREAD_TAP);
    await openThread("k2");
    fireEvent.click(screen.getByTestId("chat-back"));
    await expectList("agents");
  });
});

describe("a DM tap", () => {
  it.each(BACKS.slice(1))("over a Thread: %s goes to Home, not the Thread", async (_name, back) => {
    homeGroups([row("alpha")], [row("k2:connect:ana", "person")]);
    renderAt(`/zen?thread=${STUB_ID}`);
    await screen.findByTestId("thread-home");
    await tapAna();
    await back(dmRoot());
    await waitFor(() => expect(openTitle()).toBeNull());
    await expectList("home", "g2");
  });

  it("over a Thread opened from the list, the same", async () => {
    renderAt("/zen");
    await homeReady();
    act(() => useZenStore.getState().setAgent(STUB_ID));
    await screen.findByTestId("thread-home");
    await tapAna();
    act(() => {
      handleAndroidBack();
    });
    await expectList("home");
  });

  it("over another DM: Back is Home, and the other DM's unsent text is kept", async () => {
    renderAt("/zen");
    await homeReady();
    act(() => openHomeChat(BEN));
    const field = (await screen.findByTestId("home-chat-home")).querySelector("textarea");
    fireEvent.change(field as HTMLTextAreaElement, { target: { value: "half a thought" } });
    await tapAna();
    expect(composerDraftOf(homeChatDraftKey("s1", "902"))).toBe("half a thought");
    await settleSwipe();
    edgeSwipe(dmRoot());
    await waitFor(() => expect(openTitle()).toBeNull());
    await expectList("home");
  });

  it("on a terminal: Back is Home, not the terminal", async () => {
    renderAt({ pathname: "/zen/terminal/t1", state: TERMINAL_STATE });
    await screen.findByTestId("terminal-page");
    await tapAna();
    expect(loc.pathname).toBe("/zen");
    act(() => {
      handleAndroidBack();
    });
    await expectList("home");
  });

  it("a cold start: Back is Home", async () => {
    renderAt("/zen");
    await tap(ANA, { cold: true });
    await waitFor(() => expect(openTitle()).toBe("Ana"));
    await screen.findByTestId("home-chat-home");
    act(() => {
      handleAndroidBack();
    });
    await expectList("home");
  });

  it("a missed call's tap over a Thread opens the DM, and Back is Home", async () => {
    renderAt(`/zen?thread=${STUB_ID}`);
    await screen.findByTestId("thread-home");
    await tap({ kind: "call", callId: "4455", conversationId: "901", callState: "missed", k2ServerId: "s1", k2KeyId: "k1" });
    await waitFor(() => expect(useHomeChatStore.getState().open?.conversationId).toBe("901"));
    await screen.findByTestId("home-chat-home");
    act(() => {
      handleAndroidBack();
    });
    await expectList("home");
  });
});

describe("a ticket tap", () => {
  it("over a DM over a Thread: both step aside for the ticket", async () => {
    renderAt(`/zen?thread=${STUB_ID}`);
    await screen.findByTestId("thread-home");
    act(() => openHomeChat(BEN));
    await screen.findByTestId("home-chat-home");
    await tap({ kind: "ticket", feedbackId: "f1", subdomain: "example" });
    await waitFor(() => expect(openTitle()).toBeNull());
    expect(useZenStore.getState().screen).toBe("list");
    expect(navType).toBe("REPLACE");
    expect(screen.getByTestId("overlay-tickets")).not.toBeNull();
  });
});

describe("inside the app", () => {
  it("a DM opened over a Thread keeps its own Back: the Thread", async () => {
    renderAt(`/zen?thread=${STUB_ID}`);
    await screen.findByTestId("thread-home");
    act(() => openHomeChat(BEN));
    await screen.findByTestId("home-chat-home");
    act(() => {
      handleAndroidBack();
    });
    expect(openTitle()).toBeNull();
    expect(screen.getByTestId("thread-home")).not.toBeNull();
    expect(useZenStore.getState().agentId).toBe(STUB_ID);
  });
});
