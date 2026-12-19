// @vitest-environment jsdom
// The Thread's Open terminal links while the agent needs you (the working
// strip, and under a message its question holds): the same way in as the
// header's Terminal button, to the open chat's own session, and Back.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";

vi.mock("../components/TerminalView", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../components/TerminalView")>();
  return {
    ...actual,
    TerminalView: (p: { terminalId: string }) => <div data-testid="terminal-view" data-terminal={p.terminalId} />,
  };
});
vi.mock("../api/sendMessage", () => ({ sendMessageToSession: vi.fn(async () => ({ ok: true })) }));
vi.mock("../zen/overlayEvents", () => ({
  connectOverlayEvents: vi.fn(() => ({ stop: vi.fn(), setViewing: vi.fn() })),
}));
vi.mock("../api/client", () => ({
  getToken: vi.fn(() => "t"),
  getBaseUrl: vi.fn(() => ""),
  getProjects: vi.fn(),
  getAgentList: vi.fn(),
  getCliProjectsList: vi.fn(),
  getWorkspaceResources: vi.fn(async () => ({ ok: true, data: { resources: [] } })),
  getFsReadFile: vi.fn(),
  getThread: vi.fn(),
  postThread: vi.fn(),
  answerThread: vi.fn(async () => ({ ok: true, data: {} })),
  getActivitySnapshot: vi.fn(async () => ({ ok: true, data: { rows: [], workspaces: [] } })),
  getThreadActivity: vi.fn(async () => ({ ok: true, data: { turn: null } })),
  inspectProjectsSummary: vi.fn(),
  getAllSessions: vi.fn(),
  spawnSidecarSession: vi.fn(),
  spawnTabSession: vi.fn(),
  spawnResumeTab: vi.fn(),
  getActivePresets: vi.fn(async () => ({ ok: true, data: [] })),
  uploadFsBinary: vi.fn(),
  ensurePinnedChat: vi.fn(),
  setTabTitle: vi.fn(async () => ({ ok: true, data: { success: true } })),
  setSessionLabel: vi.fn(async () => ({ ok: true, data: { success: true } })),
  getWorkspaceLiveSessions: vi.fn(),
  getChatList: vi.fn(async () => ({ ok: true, data: [] })),
  getChatCustomNames: vi.fn(async () => ({ ok: true, data: {} })),
  getThreadLatest: vi.fn(async () => ({ ok: true, data: { items: [] } })),
  getAppSettings: vi.fn(async () => ({ ok: true, data: { focusGroupsEnabled: false } })),
  getFocusGroupsList: vi.fn(async () => ({ ok: true, data: [] })),
}));
vi.mock("../api/projectGroups", () => ({
  fetchProjectGroups: vi.fn(async () => ({ ok: true, data: [] })),
  fetchProjectGroupMessages: vi.fn(async () => ({ ok: true, data: { messages: [], truncated: false } })),
  postProjectGroupMessage: vi.fn(),
}));

import { getActivitySnapshot, getAgentList, getAllSessions, getCliProjectsList, getThread, getWorkspaceLiveSessions } from "../api/client";
import { __resetScopesForTests, noteBootStatus } from "../api/scope";
import { useServersStore } from "../stores/servers";
import { useWorkspacesStore } from "../stores/workspaces";
import { useMultiServerPrefs } from "../zen/multi/prefs";
import { connectOverlayEvents } from "../zen/overlayEvents";
import { useZenStore } from "../zen/zenStore";
import { Zen } from "./Zen";
import { ZenTerminal } from "./ZenTerminal";

const base = { workspaceName: "Alpha", workspaceId: "alpha", workspaceColor: "#000" };
const SESSIONS = [
  { ...base, cwd: "/ws", agentName: "alpha", terminalId: "t-main", label: "main", isMainChat: true, command: "claude" },
  { ...base, cwd: "/ws", agentName: "reviewer", terminalId: "t-rev", label: "Code review", command: "claude" },
];
const LIVE = [
  { sessionId: "t-main", agentName: "alpha", kind: "canonical", handle: "alpha", conversationId: "c-main", command: "claude" },
  { sessionId: "t-rev", agentName: "reviewer", kind: "other", handle: "", conversationId: "c-rev", command: "claude" },
];

async function openMain() {
  render(
    <MemoryRouter initialEntries={["/zen?thread=%2Fws"]}>
      <Routes>
        <Route path="/zen" element={<Zen />} />
        <Route path="/zen/terminal/:terminalId" element={<ZenTerminal />} />
      </Routes>
    </MemoryRouter>
  );
  await waitFor(() => expect(useZenStore.getState().threadAddr).toBe("alpha"));
  await waitFor(() => expect(useZenStore.getState().threadSource).toBe("live"));
}

async function pickSidecar() {
  vi.mocked(connectOverlayEvents).mockClear();
  fireEvent.click(screen.getByRole("button", { name: "Sessions" }));
  const drawer = await screen.findByTestId("sessions-drawer");
  fireEvent.click((await within(drawer).findByText("Code review")).closest("button")!);
  await waitFor(() => expect(useZenStore.getState().threadAddr).toBe("alpha/reviewer"));
  await waitFor(() => expect(useZenStore.getState().threadSource).toBe("live"));
}

/** The open chat's agent stops at a prompt: an activity frame on its socket
 *  (the newest one dialed). */
async function needsYou() {
  await waitFor(() => expect(connectOverlayEvents).toHaveBeenCalled());
  const socket = vi.mocked(connectOverlayEvents).mock.lastCall![0];
  const now = Date.now();
  act(() =>
    socket.onItem({
      collection: "activity",
      seq: 0,
      id: "turn-1",
      activity: {
        turnId: "turn-1",
        state: "needs-you",
        phase: "waiting",
        waitingOn: "question",
        startedAt: now - 20_000,
        phaseSince: now - 5_000,
        serverNow: now,
        rev: 1,
        end: null,
      },
    } as never)
  );
}

async function expectTerminal(id: string) {
  await waitFor(() => expect(screen.getByTestId("terminal-view").getAttribute("data-terminal")).toBe(id));
}

beforeEach(() => {
  __resetScopesForTests();
  useMultiServerPrefs.setState({ multiServer: false });
  useServersStore.setState({
    servers: [{ id: "s1", nickname: "test", url: "https://example.k2.dev", username: "u", rememberPassword: false }],
    activeServerId: "s1",
    hydrated: true,
    tokens: { s1: "t" },
    recovery: { s1: "connected" },
  });
  noteBootStatus("s1", { features: ["thread-delivery-state-v1"] });
  useWorkspacesStore.setState({ allSessions: [], projects: [] });
  useZenStore.setState({ agents: [], agentId: "", screen: "list", drawerOrigin: null });
  vi.mocked(getAgentList).mockResolvedValue({ ok: true, data: { ok: true, agents: [{ name: "alpha", path: "/ws" }] } } as never);
  vi.mocked(getCliProjectsList).mockResolvedValue({
    ok: true,
    data: [{ id: "pa", name: "Alpha", handle: "alpha", path: "/ws", pinned: 0, tabOrder: 0, focusGroupId: null }],
  } as never);
  vi.mocked(getAllSessions).mockResolvedValue({ ok: true, data: SESSIONS } as never);
  vi.mocked(getWorkspaceLiveSessions).mockResolvedValue({ ok: true, data: LIVE } as never);
  vi.mocked(getThread).mockImplementation(
    async (_scope, addr: string) =>
      ({
        ok: true,
        data: {
          conversation_id: `c-${addr}`,
          items: [
            {
              id: `m-${addr}`,
              seq: 1,
              doc: {
                id: `m-${addr}`,
                seq: 1,
                from: "u",
                body: "the second one",
                created_at: 1_700_000_000,
                delivery: { state: "held_at_prompt", since: 1_700_000_000_000 },
              },
            },
          ],
        },
      }) as never
  );
});

afterEach(() => {
  cleanup();
  act(() => useZenStore.getState().closeChat());
  vi.mocked(connectOverlayEvents).mockClear();
  vi.mocked(getActivitySnapshot).mockResolvedValue({ ok: true, data: { rows: [], workspaces: [] } } as never);
  sessionStorage.clear();
  localStorage.clear();
});

const LINKS = [
  ["the strip's link", "thread-strip-open-terminal"],
  ["the held message's link", "thread-delivery-open-terminal"],
] as const;

describe("Open terminal while the agent needs you", () => {
  it.each(LINKS)("%s opens the main chat's session; Back returns to the chat", async (_name, testId) => {
    await openMain();
    await needsYou();
    const link = await screen.findByTestId(testId);
    expect(link.getAttribute("aria-label")).toBe("Open terminal, alpha needs you");
    fireEvent.click(link);
    await expectTerminal("t-main");
    fireEvent.click(screen.getByTestId("zen-terminal-done"));
    await waitFor(() => expect(screen.queryByTestId("zen-terminal")).toBeNull());
    await waitFor(() => expect(useZenStore.getState().threadAddr).toBe("alpha"));
    expect(useZenStore.getState().screen).toBe("thread");
  });

  it.each(LINKS)("%s in a sidecar opens the sidecar's own session; Back returns to it", async (_name, testId) => {
    await openMain();
    await pickSidecar();
    await needsYou();
    fireEvent.click(await screen.findByTestId(testId));
    await expectTerminal("t-rev");
    fireEvent.click(screen.getByTestId("zen-terminal-done"));
    await waitFor(() => expect(useZenStore.getState().threadAddr).toBe("alpha/reviewer"));
    expect(useZenStore.getState().drawerOrigin).toBe("/ws");
  });

  it("no link where the header has no Terminal button (a shared agent)", async () => {
    await openMain();
    await needsYou();
    await screen.findByTestId("thread-strip-open-terminal");
    act(() => useZenStore.setState((s) => ({ agents: s.agents.map((a) => ({ ...a, shared: true })) })));
    expect(screen.queryByRole("button", { name: /^Terminal/ })).toBeNull();
    for (const [, testId] of LINKS) expect(screen.queryByTestId(testId)).toBeNull();
  });
});

describe("the header's badge", () => {
  it("says what the session says now, in a chat the list never showed and back from its terminal", async () => {
    const says = (display: string) =>
      vi.mocked(getActivitySnapshot).mockResolvedValue({
        ok: true,
        data: {
          rows: [{ sessionId: "t-main", agentName: "alpha", display, workspacePath: "/ws", evidenceAt: Date.now(), lead: { state: display, since: Date.now() } }],
          workspaces: [],
        },
      } as never);
    says("waiting");
    await openMain();
    await screen.findByTestId("chat-terminal-needs-you");
    fireEvent.click(screen.getByRole("button", { name: "Terminal, needs you" }));
    await expectTerminal("t-main");
    says("idle");
    fireEvent.click(screen.getByTestId("zen-terminal-done"));
    await waitFor(() => expect(useZenStore.getState().threadAddr).toBe("alpha"));
    await waitFor(() => expect(screen.queryByTestId("chat-terminal-needs-you")).toBeNull());
  });
});
