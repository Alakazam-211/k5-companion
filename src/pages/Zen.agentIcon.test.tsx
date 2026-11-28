// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useMultiServerPrefs } from "../zen/multi/prefs";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

vi.mock("../api/client", () => ({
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
  spawnSidecarSession: vi.fn(),
  uploadFsBinary: vi.fn(),
  setTabTitle: vi.fn(async () => ({ ok: true, data: { success: true } })),
  setSessionLabel: vi.fn(async () => ({ ok: true, data: { success: true } })),
  setProjectPinned: vi.fn(async () => ({ ok: true, data: {} })),
  reorderProjects: vi.fn(async () => ({ ok: true, data: {} })),
  getAppSettings: vi.fn(async () => ({ ok: true, data: {} })),
  getFocusGroupsList: vi.fn(async () => ({ ok: true, data: [] })),
  updateProjectLook: vi.fn(),
}));

vi.mock("../api/projectGroups", () => ({
  fetchProjectGroups: vi.fn(async () => ({ ok: true, data: [] })),
  fetchProjectGroupMessages: vi.fn(async () => ({ ok: true, data: { messages: [], truncated: false } })),
  postProjectGroupMessage: vi.fn(),
}));

const who = vi.hoisted(() => ({
  identity: { username: "u", owner: false, role: "member" } as {
    username: string;
    owner: boolean;
    role?: string | null;
  } | null,
}));
vi.mock("../lib/useSessionIdentity", () => ({
  useSessionIdentity: () => who.identity,
}));

// The drawer's row read: none here (its own tests cover it).
vi.mock("../zen/AgentAccessPanel", async (orig) => ({
  ...(await orig<typeof import("../zen/AgentAccessPanel")>()),
  useProjectRow: () => ({ row: null, failed: false, reload: async () => {} }),
}));

const usage = vi.hoisted(() => ({ value: null as null | { tool: string; label: string; maxPercent: number; updatedAt?: number | null } }));
vi.mock("../zen/useAgentUsage", async (orig) => ({
  ...(await orig<typeof import("../zen/useAgentUsage")>()),
  useAgentUsage: () => usage.value,
}));
vi.mock("../zen/UsagePage", () => ({
  UsagePage: ({ serverId, onBack }: { serverId: string; onBack: () => void }) => (
    <div data-testid="usage-page" data-server={serverId}>
      <button type="button" onClick={onBack}>
        Back
      </button>
    </div>
  ),
}));

import { getCliProjectsList, updateProjectLook } from "../api/client";
import { useServersStore } from "../stores/servers";
import type { ServerProject } from "../zen/serverPins";
import type { StubAgent } from "../zen/stubData";
import { useZenStore } from "../zen/zenStore";
import { useRoomServer } from "../zen/zenScope";
import { Zen } from "./Zen";

const ICON = "data:image/png;base64,OLD";
const SQUARE = "data:image/png;base64,SQUARE256";

const main: StubAgent = {
  id: "/w/alpha",
  name: "Alpha",
  initial: "A",
  path: "/w/alpha",
  addr: "alpha",
  joinMiss: null,
  kind: "agent",
  color: "#3b82f6",
  iconUrl: null,
};
const side: StubAgent = {
  ...main,
  id: "/w/alpha::alpha/notes",
  name: "Alpha",
  addr: "alpha/notes",
  chatTitle: "notes",
};
const other: StubAgent = { ...main, id: "/w/beta", name: "Beta", path: "/w/beta", addr: "beta", color: "#ef4444" };
const projects: ServerProject[] = [
  { id: "p-alpha", name: "Alpha", path: "/w/alpha", handle: "alpha", pinned: false, tabOrder: 0, focusGroupId: null },
  { id: "p-beta", name: "Beta", path: "/w/beta", handle: "beta", pinned: false, tabOrder: 1, focusGroupId: null },
];

let drawImage: ReturnType<typeof vi.fn>;

class FakeImage {
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  naturalWidth = 1200;
  naturalHeight = 900;
  width = 1200;
  height = 900;
  set src(_v: string) {
    setTimeout(() => this.onload?.(), 0);
  }
}

beforeEach(() => {
  // Flag-off parity: `zen.multiServer` now defaults on; pin it off.
  useMultiServerPrefs.setState({ multiServer: false });
  who.identity = { username: "u", owner: false, role: "member" };
  usage.value = null;
  vi.mocked(updateProjectLook).mockReset();
  vi.mocked(getCliProjectsList).mockReset();
  useServersStore.setState({
    servers: [{ id: "s1", nickname: "test", url: "https://example.k2.dev", username: "u", rememberPassword: false }],
    activeServerId: "s1",
    hydrated: true,
    // Signed out (the old `getToken` mock returned ""): the list stays stub.
    tokens: {},
    recovery: { s1: "connected" },
  });
  drawImage = vi.fn();
  vi.stubGlobal("Image", FakeImage);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage,
    clearRect: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue(SQUARE);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function openChat(agentId: string, agents: StubAgent[] = [main, side, other]) {
  render(
    <MemoryRouter>
      <Zen />
    </MemoryRouter>
  );
  await waitFor(() => expect(useZenStore.getState().agentSource).toBe("stub"));
  act(() => {
    useZenStore.setState({ agents, serverProjects: projects, screen: "thread", agentId });
  });
}

function rowById(id: string) {
  return useZenStore.getState().agents.find((a) => a.id === id)!;
}

async function pickPhoto() {
  const input = screen.getByTestId("agent-icon-file") as HTMLInputElement;
  const file = new File([new Uint8Array([1, 2, 3])], "me.jpg", { type: "image/jpeg" });
  fireEvent.change(input, { target: { files: [file] } });
  await waitFor(() =>
    expect(screen.getByTestId("agent-icon-preview").getAttribute("data-icon")).toBe(SQUARE)
  );
}

/** Header picture → the agent drawer → its Agent tab's picture → Change icon. */
function openIconSheet() {
  fireEvent.click(screen.getByTestId("chat-header-avatar"));
  fireEvent.click(screen.getByTestId("agent-drawer-picture"));
}

describe("Zen header avatar → agent drawer → Change icon", () => {
  it("tapping the header avatar opens the agent drawer; its picture opens the icon sheet", async () => {
    await openChat(main.id);
    const avatar = screen.getByTestId("chat-header-avatar");
    expect(avatar.getAttribute("aria-label")).toBe("Open Alpha's workspace and agent");
    fireEvent.click(avatar);
    expect(screen.getByRole("dialog", { name: "Alpha: workspace and agent" })).not.toBeNull();
    expect(screen.getByRole("tab", { name: "Agent" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tab", { name: "Workspace" })).not.toBeNull();
    expect(screen.queryByTestId("agent-icon-sheet")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Change icon for Alpha" }));
    expect(screen.getByRole("dialog", { name: "Change icon" })).not.toBeNull();
    expect(screen.getByTestId("agent-icon-subtitle").textContent).toBe("Icon for Alpha");
    // The drawer's Agent tab shows the settings: no second door to them.
    expect(screen.queryByTestId("agent-icon-settings")).toBeNull();
  });

  it("tapping the name bubble opens the same drawer", async () => {
    await openChat(main.id);
    const pill = screen.getByTestId("chat-header-name-pill");
    expect(pill.getAttribute("role")).toBe("button");
    expect(pill.style.pointerEvents).toBe("auto");
    fireEvent.click(pill);
    expect(screen.getByTestId("agent-drawer")).not.toBeNull();
    fireEvent.click(screen.getByTestId("agent-drawer-close"));
    expect(screen.queryByTestId("agent-drawer")).toBeNull();
    fireEvent.keyDown(pill, { key: "Enter" });
    expect(screen.getByTestId("agent-drawer")).not.toBeNull();
  });

  it("a sidecar chat edits its parent workspace's icon", async () => {
    await openChat(side.id);
    openIconSheet();
    expect(screen.getByTestId("agent-icon-subtitle").textContent).toBe("Icon for Alpha");
  });

  it("a picked photo is centre-cropped to a 256px square and previewed", async () => {
    await openChat(main.id);
    openIconSheet();
    await pickPhoto();
    expect(drawImage).toHaveBeenCalledWith(expect.any(FakeImage), 150, 0, 900, 900, 0, 0, 256, 256);
    // Not saved yet.
    expect(updateProjectLook).not.toHaveBeenCalled();
    expect(rowById(main.id).iconUrl).toBeNull();
  });

  it("Save writes projects/update, patches every row optimistically, then settles", async () => {
    let resolve!: (v: { ok: boolean; data?: unknown }) => void;
    vi.mocked(updateProjectLook).mockReturnValue(new Promise((r) => (resolve = r)));
    vi.mocked(getCliProjectsList).mockResolvedValue({
      ok: true,
      data: [
        { id: "p-alpha", name: "Alpha", handle: "alpha", path: "/w/alpha", color: "#22c55e", iconUrl: SQUARE },
        { id: "p-beta", name: "Beta", handle: "beta", path: "/w/beta", color: "#ef4444" },
      ],
    });
    await openChat(main.id);
    openIconSheet();
    await pickPhoto();
    fireEvent.click(screen.getByTestId("agent-icon-color-22c55e"));
    fireEvent.click(screen.getByTestId("agent-icon-save"));

    expect(updateProjectLook).toHaveBeenCalledWith(expect.anything(), "p-alpha", { iconUrl: SQUARE, color: "#22c55e" });
    // Optimistic: the workspace row, its sidecar and the header avatar.
    expect(rowById(main.id)).toMatchObject({ iconUrl: SQUARE, color: "#22c55e" });
    expect(rowById(side.id)).toMatchObject({ iconUrl: SQUARE, color: "#22c55e" });
    expect(rowById(other.id)).toMatchObject({ iconUrl: null, color: "#ef4444" });
    const headerImg = screen.getByTestId("chat-header-avatar").querySelector("img");
    expect(headerImg?.getAttribute("src")).toBe(SQUARE);

    await act(async () => resolve({ ok: true, data: {} }));
    await waitFor(() => expect(screen.queryByTestId("agent-icon-sheet")).toBeNull());
    expect(getCliProjectsList).toHaveBeenCalled();
    expect(rowById(side.id).iconUrl).toBe(SQUARE);
  });

  it("a refused save rolls back and shows the error inline", async () => {
    vi.mocked(updateProjectLook).mockResolvedValue({ ok: false, status: 403, error: "role_required" });
    await openChat(main.id);
    openIconSheet();
    await pickPhoto();
    fireEvent.click(screen.getByTestId("agent-icon-save"));
    await waitFor(() => expect(screen.getByTestId("agent-icon-error").textContent).toMatch(/can’t change icons/));
    expect(rowById(main.id).iconUrl).toBeNull();
    expect(rowById(side.id).iconUrl).toBeNull();
    expect(screen.getByTestId("agent-icon-sheet")).not.toBeNull();
    expect(getCliProjectsList).not.toHaveBeenCalled();
  });

  it("Remove icon clears it with an empty iconUrl", async () => {
    vi.mocked(updateProjectLook).mockResolvedValue({ ok: true, data: {} });
    vi.mocked(getCliProjectsList).mockResolvedValue({ ok: false, error: "offline" });
    const withIcon = [{ ...main, iconUrl: ICON }, { ...side, iconUrl: ICON }, other];
    await openChat(main.id, withIcon);
    openIconSheet();
    fireEvent.click(screen.getByTestId("agent-icon-remove"));
    expect(screen.getByTestId("agent-icon-preview").getAttribute("data-icon")).toBe("");
    fireEvent.click(screen.getByTestId("agent-icon-save"));
    expect(updateProjectLook).toHaveBeenCalledWith(expect.anything(), "p-alpha", { iconUrl: "" });
    await waitFor(() => expect(screen.queryByTestId("agent-icon-sheet")).toBeNull());
    expect(rowById(main.id).iconUrl).toBeNull();
    expect(rowById(side.id).iconUrl).toBeNull();
  });

  it("a role below Member gets a plain avatar and name, no drawer and no sheet", async () => {
    who.identity = { username: "g", owner: false, role: "guest" };
    await openChat(main.id);
    expect(screen.queryByRole("button", { name: /workspace and agent/ })).toBeNull();
    expect(screen.getByTestId("chat-header-name-pill").getAttribute("role")).toBeNull();
    fireEvent.click(screen.getByTestId("chat-header-avatar"));
    fireEvent.click(screen.getByTestId("chat-header-name-pill"));
    expect(screen.queryByTestId("agent-drawer")).toBeNull();
    expect(screen.queryByTestId("agent-icon-sheet")).toBeNull();
  });
});

describe("Zen header LLM icon", () => {
  it("shows the chat's LLM left of the avatar, none when unknown", async () => {
    await openChat(main.id);
    expect(screen.queryByTestId("chat-header-llm")).toBeNull();
    act(() => {
      useZenStore.setState({
        activity: {
          byPath: {},
          bySession: {
            t1: { display: "idle", counts: { subagents: 0, tools: 0, commands: 0 }, path: "/w/alpha", harness: "codex" },
          },
        },
      });
    });
    expect(screen.getByTestId("chat-header-llm").getAttribute("data-llm")).toBe("codex");
  });

  it("tapping the usage bubble opens this chat's server's Usage page, no server switch", async () => {
    usage.value = { tool: "claude", label: "Claude Max", maxPercent: 42 };
    await openChat(main.id);
    act(() => {
      useZenStore.setState({
        activity: {
          byPath: {},
          bySession: {
            t1: { display: "idle", counts: { subagents: 0, tools: 0, commands: 0 }, path: "/w/alpha", harness: "claude" },
          },
        },
      });
    });
    const bubble = screen.getByTestId("chat-header-usage");
    expect(bubble.textContent).toContain("42%");
    expect(screen.queryByTestId("usage-page")).toBeNull();
    fireEvent.click(bubble);
    expect(screen.getByTestId("usage-page").getAttribute("data-server")).toBe("s1");
    expect(useServersStore.getState().activeServerId).toBe("s1");
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.queryByTestId("usage-page")).toBeNull();
  });

  it.each([
    // Riley 11-17: no age by the % (bad UX); VoiceOver still hears it.
    [21, "42%", ", as of 21 minutes ago"],
    [19, "42%", null],
  ])("a reading %i minutes old in the usage bubble", async (min, text, spoken) => {
    usage.value = { tool: "claude", label: "Claude Max", maxPercent: 42, updatedAt: Math.floor(Date.now() / 1000) - min * 60 - 5 };
    await openChat(main.id);
    act(() => {
      useZenStore.setState({
        activity: {
          byPath: {},
          bySession: {
            t1: { display: "idle", counts: { subagents: 0, tools: 0, commands: 0 }, path: "/w/alpha", harness: "claude" },
          },
        },
      });
    });
    const bubble = screen.getByTestId("chat-header-usage");
    expect(bubble.textContent).toBe(`Claude${text}`); // the LLM mark's title, then the words
    const label = bubble.getAttribute("aria-label") ?? "";
    if (spoken) expect(label).toContain(spoken);
    else expect(label).not.toContain("as of");
  });

  it("a chat open on another server (a room) opens that server's Usage, the active server unchanged", async () => {
    usage.value = { tool: "claude", label: "Claude Max", maxPercent: 91 };
    useServersStore.setState({
      servers: [
        { id: "s1", nickname: "test", url: "https://example.k2.dev", username: "u", rememberPassword: false },
        { id: "s2", nickname: "work", url: "https://work.k2.dev", username: "u", rememberPassword: false },
      ],
      recovery: { s1: "connected", s2: "connected" },
    });
    try {
      await openChat(main.id);
      act(() => {
        useRoomServer.setState({ serverId: "s2" });
        useZenStore.setState({
          activity: {
            byPath: {},
            bySession: {
              t1: { display: "idle", counts: { subagents: 0, tools: 0, commands: 0 }, path: "/w/alpha", harness: "claude" },
            },
          },
        });
      });
      fireEvent.click(screen.getByTestId("chat-header-usage"));
      expect(screen.getByTestId("usage-page").getAttribute("data-server")).toBe("s2");
      expect(useServersStore.getState().activeServerId).toBe("s1");
    } finally {
      useRoomServer.setState({ serverId: null });
    }
  });
});
