// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
  getActivePresets: vi.fn(async () => ({ ok: true, data: [] })),
  spawnSidecarSession: vi.fn(),
  uploadFsBinary: vi.fn(),
  setTabTitle: vi.fn(async () => ({ ok: true, data: { success: true } })),
  setSessionLabel: vi.fn(async () => ({ ok: true, data: { success: true } })),
}));

vi.mock("../api/projectGroups", () => ({
  fetchProjectGroups: vi.fn(async () => ({ ok: true, data: [] })),
  fetchProjectGroupMessages: vi.fn(async () => ({
    ok: true,
    data: { messages: [], truncated: false },
  })),
  postProjectGroupMessage: vi.fn(),
}));

import { getAgentList, getAllSessions, getCliProjectsList, setSessionLabel, setTabTitle } from "../api/client";
import { backHandlerCount, pushBackHandler } from "../lib/androidBack";
import { useServersStore } from "../stores/servers";
import { STUB_AGENTS, STUB_FILES } from "../zen/stubData";
import { handleAndroidBack } from "../lib/androidBack";
import { useThreadSearch } from "../zen/threadSearchStore";
import { useZenStore } from "../zen/zenStore";
import { rememberReturnFix } from "../lib/returnFix";
import { Zen } from "./Zen";

/** MA21: the session token lives in the servers store (Zen reads it from
 *  its scope), not a mocked `getToken`. "" = signed out (stub list). */
function setSessionToken(token: string) {
  useServersStore.setState((s) => ({
    tokens: token ? { ...s.tokens, s1: token } : {},
  }));
}


afterEach(() => {
  cleanup();
  useZenStore.setState({ hiddenSidecarAddrs: [] });
});

beforeEach(() => {
  useServersStore.setState({
    servers: [
      {
        id: "s1",
        nickname: "test",
        url: "https://example.k2.dev",
        username: "u",
        rememberPassword: false,
      },
    ],
    activeServerId: "s1",
    hydrated: true,
    tokens: { s1: "t" },
    recovery: { s1: "connected" },
  });
  // The old `getToken` mock defaulted to "" (signed out).
  setSessionToken("");
});

describe("Zen keeps the chats list mounted", () => {
  it("chats-home stays in the document after opening a thread", async () => {
    useZenStore.setState({
      agentSource: "stub",
      agents: STUB_AGENTS,
      screen: "list",
      agentError: null,
    });
    render(
      <MemoryRouter>
        <Zen />
      </MemoryRouter>
    );
    await waitFor(() =>
      expect(useZenStore.getState().agentSource).toBe("stub")
    );
    expect(screen.getByTestId("chats-home")).not.toBeNull();
    act(() => {
      useZenStore.getState().setAgent(STUB_AGENTS[0].id);
    });
    expect(useZenStore.getState().screen).toBe("thread");
    expect(screen.getByTestId("chats-home")).not.toBeNull();
    await waitFor(() =>
      expect(screen.getByTestId("chats-layer").getAttribute("aria-hidden")).toBe(
        "true"
      )
    );
  });

  it("a live chat header is the agent name, not a LIVE agents tagline", async () => {
    setSessionToken("t");
    vi.mocked(getAgentList).mockResolvedValue({
      ok: true,
      data: {
        ok: true,
        agents: [
          { name: "aspen", path: "/ws", enabled: true, live: true, mode: "agent" },
        ],
      },
    });
    vi.mocked(getCliProjectsList).mockResolvedValue({
      ok: true,
      data: [{ name: "aspen", handle: "aspen", path: "/ws" }],
    });
    useZenStore.setState({
      agentSource: "live",
      fileSource: "live",
      agents: [
        {
          id: "/ws",
          name: "aspen",
          initial: "A",
          path: "/ws",
          addr: "aspen",
          joinMiss: null,
        },
      ],
      agentId: "/ws",
      screen: "thread",
      agentError: null,
      fileError: null,
    });
    render(
      <MemoryRouter>
        <Zen />
      </MemoryRouter>
    );
    await waitFor(() =>
      expect(useZenStore.getState().agentSource).toBe("live")
    );
    expect(screen.getAllByText("aspen").length).toBeGreaterThan(0);
    expect(screen.queryByText(/LIVE agents/)).toBeNull();
    expect(screen.queryByTestId("chat-header-sub")).toBeNull();
  });

  it("a stub chat header still says STUB", async () => {
    setSessionToken("");
    useZenStore.setState({
      agentSource: "stub",
      fileSource: "stub",
      agents: STUB_AGENTS,
      screen: "list",
      agentError: null,
    });
    render(
      <MemoryRouter>
        <Zen />
      </MemoryRouter>
    );
    await waitFor(() =>
      expect(useZenStore.getState().agentSource).toBe("stub")
    );
    act(() => {
      useZenStore.getState().setAgent(STUB_AGENTS[0].id);
    });
    expect(screen.getByTestId("chat-header-sub").textContent).toMatch(
      /STUB — not live agents or files/
    );
  });

  it("thread header has Files and Terminal icons, no side View Files bar", async () => {
    setSessionToken("");
    useZenStore.setState({
      agentSource: "stub",
      agents: STUB_AGENTS,
      screen: "list",
      filesOpen: false,
      agentError: null,
    });
    render(
      <MemoryRouter>
        <Zen />
      </MemoryRouter>
    );
    await waitFor(() =>
      expect(useZenStore.getState().agentSource).toBe("stub")
    );
    act(() => {
      useZenStore.getState().setAgent(STUB_AGENTS[0].id);
    });
    expect(screen.getByRole("button", { name: "Files" })).not.toBeNull();
    expect(screen.getByRole("button", { name: "Terminal" })).not.toBeNull();
    expect(screen.queryByText("⌁")).toBeNull();
    expect(screen.queryByLabelText(/View Files/i)).toBeNull();
    expect(screen.queryByTestId("file-pane")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Files" }));
    expect(screen.getByTestId("file-pane")).not.toBeNull();
  });

  it("hides the whole header while searching, Back and its count too, and brings it back (Riley 2026-11-10, owner 2026-12-12)", async () => {
    setSessionToken("");
    useZenStore.setState({ agentSource: "stub", agents: STUB_AGENTS, screen: "list", filesOpen: false, agentError: null });
    render(
      <MemoryRouter>
        <Zen />
      </MemoryRouter>
    );
    await waitFor(() => expect(useZenStore.getState().agentSource).toBe("stub"));
    act(() => {
      useZenStore.getState().setAgent(STUB_AGENTS[0].id);
    });
    const centre = () => screen.getByTestId("chat-header-name-pill").parentElement as HTMLElement;
    const right = () => screen.getByTestId("chat-header-right");
    const left = () => screen.getByTestId("chat-back").parentElement as HTMLElement;
    expect(left().contains(screen.getByTestId("chat-search"))).toBe(true);
    for (const part of [left(), right()]) expect(part.style.visibility).toBe("");
    fireEvent.click(screen.getByTestId("chat-search"));
    // The whole row: Back, its count and the search button step aside too.
    const field = screen.getByTestId("thread-search").parentElement as HTMLElement;
    expect([field.style.left, field.style.right]).toEqual(["12px", "12px"]);
    for (const id of ["older", "newer", "close"]) {
      const b = screen.getByTestId(`thread-search-${id}`);
      expect([b.style.width, b.style.height], id).toEqual(["44px", "44px"]);
    }
    for (const part of [left(), centre(), right()]) {
      expect(part.style.visibility).toBe("hidden");
      expect(part.getAttribute("aria-hidden")).toBe("true");
      expect(part.hasAttribute("data-glass-hidden")).toBe(true);
    }
    expect(screen.getByTestId("chat-back")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Close search" }));
    expect(useThreadSearch.getState().open).toBe(false);
    expect(screen.queryByTestId("thread-search")).toBeNull();
    for (const part of [left(), centre(), right()]) {
      expect(part.style.visibility).toBe("");
      expect(part.style.pointerEvents).toBe("");
      expect(part.hasAttribute("aria-hidden")).toBe(false);
      expect(part.hasAttribute("data-glass-hidden")).toBe(false);
    }
    // Android Back closes the search first, and only then leaves the chat.
    fireEvent.click(screen.getByTestId("chat-search"));
    expect(screen.queryByTestId("thread-search")).not.toBeNull();
    act(() => void handleAndroidBack());
    expect(screen.queryByTestId("thread-search")).toBeNull();
    expect(useZenStore.getState().screen).toBe("thread");
    act(() => void handleAndroidBack());
    expect(useZenStore.getState().screen).toBe("list");
  });

  it("?thread= opens that overlay chat after hydrate", async () => {
    setSessionToken("");
    useZenStore.setState({
      agentSource: "stub",
      agents: STUB_AGENTS,
      screen: "list",
      agentError: null,
    });
    render(
      <MemoryRouter initialEntries={[`/zen?thread=${STUB_AGENTS[0].id}`]}>
        <Zen />
      </MemoryRouter>
    );
    expect(screen.getByTestId("chats-layer").getAttribute("aria-hidden")).toBe(
      "true"
    );
    expect(screen.getByTestId("thread-column")).not.toBeNull();
    await waitFor(() =>
      expect(useZenStore.getState().screen).toBe("thread")
    );
    expect(useZenStore.getState().agentId).toBe(STUB_AGENTS[0].id);
    expect(screen.getByRole("button", { name: "Terminal" })).not.toBeNull();
  });

  it("Back from a ?thread= entry shows the chats list, not an empty thread", async () => {
    setSessionToken("");
    useZenStore.setState({
      agentSource: "stub",
      agents: STUB_AGENTS,
      screen: "list",
      agentError: null,
    });
    render(
      <MemoryRouter initialEntries={[`/zen?thread=${STUB_AGENTS[0].id}`]}>
        <Zen />
      </MemoryRouter>
    );
    await waitFor(() =>
      expect(useZenStore.getState().screen).toBe("thread")
    );
    expect(screen.getByTestId("thread-column")).not.toBeNull();
    const back = screen.getByTestId("chat-back");
    const files = screen.getByRole("button", { name: "Files" });
    const terminal = screen.getByRole("button", { name: "Terminal" });
    expect(back.style.width).toBe("36px");
    expect(back.style.height).toBe("36px");
    expect(back.className).toMatch(/zen-glass/);
    expect(files.style.width).toBe(back.style.width);
    expect(files.style.height).toBe(back.style.height);
    expect(files.className).toMatch(/zen-glass/);
    expect(terminal.style.width).toBe(back.style.width);
    expect(terminal.className).toMatch(/zen-glass/);
    const headerContent = screen.getByTestId("chat-header-content");
    expect(headerContent.style.paddingTop).toBe("6px");
    expect(headerContent.style.paddingBottom).toBe("12px");
    fireEvent.click(back);
    expect(useZenStore.getState().screen).toBe("list");
    expect(useZenStore.getState().agentId).toBe("");
    expect(screen.queryByTestId("thread-column")).toBeNull();
    expect(screen.getByTestId("chats-layer").getAttribute("aria-hidden")).not.toBe(
      "true"
    );
    expect(screen.getByTestId("chats-home")).not.toBeNull();
  });

  it("a ?thread= chat closed some other way than Back (B3): the list, not an empty chat", async () => {
    setSessionToken("");
    useZenStore.setState({ agentSource: "stub", agents: STUB_AGENTS, screen: "list", agentError: null });
    render(
      <MemoryRouter initialEntries={[`/zen?thread=${STUB_AGENTS[0].id}`]}>
        <Zen />
      </MemoryRouter>
    );
    await waitFor(() => expect(useZenStore.getState().screen).toBe("thread"));
    // Its row hidden, its server removed…: closeChat without Back.
    act(() => useZenStore.getState().closeChat());
    await waitFor(() => expect(screen.queryByTestId("thread-column")).toBeNull());
    expect(screen.getByTestId("chats-layer").getAttribute("aria-hidden")).not.toBe("true");
  });

  it("…with the return fix off: the empty chat stays, as before", async () => {
    rememberReturnFix(false);
    try {
      setSessionToken("");
      useZenStore.setState({ agentSource: "stub", agents: STUB_AGENTS, screen: "list", agentError: null });
      render(
        <MemoryRouter initialEntries={[`/zen?thread=${STUB_AGENTS[0].id}`]}>
          <Zen />
        </MemoryRouter>
      );
      await waitFor(() => expect(useZenStore.getState().screen).toBe("thread"));
      act(() => useZenStore.getState().closeChat());
      await new Promise((r) => setTimeout(r, 20));
      expect(screen.queryByTestId("thread-column")).not.toBeNull();
    } finally {
      rememberReturnFix(true);
    }
  });

  it("Back from a list-opened thread still shows the chats list", async () => {
    setSessionToken("");
    useZenStore.setState({
      agentSource: "stub",
      agents: STUB_AGENTS,
      screen: "list",
      agentError: null,
    });
    render(
      <MemoryRouter>
        <Zen />
      </MemoryRouter>
    );
    await waitFor(() =>
      expect(useZenStore.getState().agentSource).toBe("stub")
    );
    act(() => {
      useZenStore.getState().setAgent(STUB_AGENTS[0].id);
    });
    expect(screen.getByTestId("thread-column")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Back to chats" }));
    expect(useZenStore.getState().screen).toBe("list");
    expect(screen.queryByTestId("thread-column")).toBeNull();
    expect(screen.getByTestId("chats-layer").getAttribute("aria-hidden")).not.toBe(
      "true"
    );
  });

  it("?thread= first paint is loading, not leftover bubbles", async () => {
    setSessionToken("t");
    vi.mocked(getAgentList).mockReturnValue(new Promise(() => {}));
    vi.mocked(getCliProjectsList).mockResolvedValue({ ok: true, data: [] });
    useZenStore.setState({
      agentSource: "live",
      fileSource: "live",
      agents: [
        {
          id: "/ws",
          name: "aspen",
          initial: "A",
          path: "/ws",
          addr: "aspen",
          joinMiss: null,
        },
      ],
      agentId: "/ws",
      screen: "thread",
      threadSource: "live",
      threadError: null,
      thread: [
        {
          id: "stale",
          seq: 1,
          text: "STALE BUBBLE",
          from: "aspen",
          at: 1,
          mine: false,
          kind: "text",
          choice: null,
        },
      ],
      agentError: null,
      fileError: null,
    });
    render(
      <MemoryRouter initialEntries={["/zen?thread=/ws"]}>
        <Zen />
      </MemoryRouter>
    );
    expect(screen.getByTestId("thread-column")).not.toBeNull();
    expect(screen.getByTestId("thread-loading").textContent).toMatch(/LOADING thread/);
    expect(screen.queryByText("STALE BUBBLE")).toBeNull();
  });

  it("floats an iMessage header with the agent's avatar over a blurred, scrollable list", async () => {
    setSessionToken("");
    const withIcon = { ...STUB_AGENTS[0], color: "#123456", iconUrl: "https://example.k2.dev/icon.png" };
    useZenStore.setState({
      agentSource: "stub",
      agents: [withIcon, ...STUB_AGENTS.slice(1)],
      screen: "list",
      agentError: null,
    });
    render(
      <MemoryRouter initialEntries={[`/zen?thread=${withIcon.id}`]}>
        <Zen />
      </MemoryRouter>
    );
    await waitFor(() => expect(useZenStore.getState().screen).toBe("thread"));
    // Stub hydration replaces the rows; put the iconed row back.
    act(() => {
      useZenStore.setState({ agents: [withIcon, ...STUB_AGENTS.slice(1)], agentId: withIcon.id });
    });
    const header = screen.getByTestId("chat-header");
    // Floats from y=0 over the list; the column no longer pads the safe area.
    expect(header.className).toMatch(/absolute/);
    expect(header.style.pointerEvents).toBe("none");
    expect(screen.getByTestId("thread-column").style.paddingTop).toBe("");

    // Desktop workspace icon above the name.
    const avatar = screen.getByTestId("chat-header-avatar");
    const img = avatar.querySelector("img");
    expect(img?.getAttribute("src")).toBe(withIcon.iconUrl);
    expect(
      avatar.compareDocumentPosition(screen.getByTestId("chat-header-title")) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();

    // Progressive blur: four masked blur layers plus a dark tint, all inert.
    const blur = screen.getByTestId("chat-header-blur");
    expect(blur.className).toMatch(/zen-header-blur/);
    // The early (Agents list) blur stays on the Agents header only.
    expect(blur.className).not.toMatch(/zen-header-blur--early/);
    expect(header.contains(blur)).toBe(true);
    expect(blur.querySelectorAll("[class^='zen-header-blur-']").length).toBe(4);
    expect(blur.querySelector(".zen-header-tint")).not.toBeNull();
    // Controls still take touches through the inert header box.
    expect(screen.getByTestId("chat-back").style.pointerEvents).toBe("auto");
    expect(
      (screen.getByRole("button", { name: "Files" }).parentElement as HTMLElement).style
        .pointerEvents
    ).toBe("auto");

    // First message starts below the header at rest.
    const pad = screen.getByTestId("thread-scroller").style.paddingTop;
    expect(pad).toMatch(/env\(safe-area-inset-top\)/);
    expect(pad).toMatch(/92px/);
  });

  it("falls back to the agent's coloured initial when there is no icon", async () => {
    setSessionToken("");
    const plain = { ...STUB_AGENTS[0], initial: "Q", color: "#654321", iconUrl: null };
    useZenStore.setState({
      agentSource: "stub",
      agents: [plain],
      screen: "list",
      agentError: null,
    });
    render(
      <MemoryRouter initialEntries={[`/zen?thread=${plain.id}`]}>
        <Zen />
      </MemoryRouter>
    );
    await waitFor(() => expect(useZenStore.getState().screen).toBe("thread"));
    act(() => {
      useZenStore.setState({ agents: [plain], agentId: plain.id });
    });
    const avatar = screen.getByTestId("chat-header-avatar");
    expect(avatar.querySelector("img")).toBeNull();
    expect(avatar.textContent).toBe("Q");
    const disc = avatar.firstElementChild as HTMLElement;
    expect(disc.style.width).toBe("42px");
    expect(disc.style.background).toMatch(/rgb\(101, 67, 33\)|#654321/);
  });

  it("sizes the thread column to the visible height above the iOS keyboard", async () => {
    setSessionToken("");
    useZenStore.setState({
      agentSource: "stub",
      agents: STUB_AGENTS,
      screen: "list",
      agentError: null,
    });
    render(
      <MemoryRouter initialEntries={[`/zen?thread=${STUB_AGENTS[0].id}`]}>
        <Zen />
      </MemoryRouter>
    );
    const home = screen.getByTestId("thread-home");
    expect(home.style.position).toBe("fixed");
    const column = screen.getByTestId("thread-column");
    expect(column.style.height).toBe(`${window.innerHeight}px`);
    expect(column.className).not.toMatch(/h-full/);
    // Header and composer live inside the sized column.
    expect(column.contains(screen.getByTestId("chat-header"))).toBe(true);
    expect(column.contains(screen.getByTestId("composer-form"))).toBe(true);

    const open = window.innerHeight - 336;
    act(() => {
      window.dispatchEvent(
        new CustomEvent("k2-viewport-resize", { detail: { height: open } })
      );
    });
    expect(screen.getByTestId("thread-column").style.height).toBe(`${open}px`);

    act(() => {
      window.dispatchEvent(
        new CustomEvent("k2-viewport-resize", {
          detail: { height: window.innerHeight },
        })
      );
    });
    expect(screen.getByTestId("thread-column").style.height).toBe(
      `${window.innerHeight}px`
    );
  });

  it("tapping the visible chat while a file is open closes the file pane", async () => {
    setSessionToken("");
    useZenStore.setState({
      agentSource: "stub",
      fileSource: "stub",
      agents: STUB_AGENTS,
      files: STUB_FILES,
      screen: "list",
      agentError: null,
      fileError: null,
    });
    render(
      <MemoryRouter>
        <Zen />
      </MemoryRouter>
    );
    await waitFor(() =>
      expect(useZenStore.getState().agentSource).toBe("stub")
    );
    act(() => {
      useZenStore.getState().setAgent(STUB_AGENTS[0].id);
      useZenStore.setState({
        files: STUB_FILES,
        fileSource: "stub",
        filesOpen: true,
        openFileIds: [STUB_FILES[0].id],
        focusId: STUB_FILES[0].id,
      });
    });
    expect(screen.getByTestId("file-stage")).not.toBeNull();
    fireEvent.click(screen.getByTestId("thread-column"));
    expect(useZenStore.getState().openFileIds).toEqual([]);
    expect(useZenStore.getState().filesOpen).toBe(false);
    expect(screen.queryByTestId("file-stage")).toBeNull();
  });

  it("an extra chat header is the workspace name with the sidecar title under it", async () => {
    setSessionToken("");
    const sess = {
      cwd: "/ws",
      workspaceName: "Skin Test A",
      workspaceId: "skin-test-a",
      workspaceColor: "#000",
      agentName: "qa088",
      terminalId: "tid-qa088",
      label: "Example Sidecar",
      isMainChat: false,
      tabId: "tab-qa088",
      projectId: "proj-skin",
    };
    vi.mocked(getAllSessions)
      .mockResolvedValueOnce({ ok: true, data: [sess] })
      .mockResolvedValueOnce({
        ok: true,
        data: [{ ...sess, label: "notes" }],
      });
    vi.mocked(setSessionLabel).mockResolvedValue({ ok: true, data: { success: true } });
    vi.mocked(setTabTitle).mockResolvedValue({ ok: true, data: { success: true } });
    const extra = {
      id: "/ws::skin-test-a/qa088",
      name: "Skin Test A",
      initial: "ST",
      path: "/ws",
      addr: "skin-test-a/qa088",
      chatTitle: "Example Sidecar",
      joinMiss: null,
      kind: "agent" as const,
      tabId: "tab-qa088",
      projectId: "proj-skin",
      terminalId: "tid-qa088",
    };
    render(
      <MemoryRouter>
        <Zen />
      </MemoryRouter>
    );
    await waitFor(() =>
      expect(useZenStore.getState().agentSource).toBe("stub")
    );
    act(() => {
      useZenStore.setState({
        agentSource: "live",
        agents: [extra],
        screen: "thread",
        agentId: extra.id,
        agentError: null,
        thread: [],
        threadSource: "live",
      });
    });
    // A separate session swaps the agent name for <Agent>/<sidecar> (the
    // composer placeholder's addr suffix), with the pencil beside it.
    expect(screen.getByTestId("chat-header-title").textContent).toBe("Skin Test A/qa088");
    expect(screen.getByTestId("chat-rename-open")).not.toBeNull();
    expect(screen.getByTestId("chat-hide")).not.toBeNull();
    const row = screen.getByTestId("chat-header-title-row");
    expect(row.contains(screen.getByTestId("chat-rename-open"))).toBe(true);
    // The text truncates; the pencil never shrinks.
    expect(screen.getByTestId("chat-header-title").className).toContain("truncate");
    expect(screen.getByTestId("chat-header-title").className).toContain("min-w-0");
    expect(screen.getByTestId("chat-rename-open").className).toContain("shrink-0");
    // No session line under the right-hand buttons any more.
    const right = screen.getByTestId("chat-header-right");
    expect(right.children.length).toBe(1);
    expect(right.firstElementChild).toBe(screen.getByTestId("chat-header-buttons"));
    expect(screen.queryByTestId("chat-session-line")).toBeNull();
    expect(screen.queryByTestId("chat-sidecar-title")).toBeNull();
    expect(screen.getByTestId("chat-rename-open").style.color).toBe("var(--color-text-primary)");
    expect(screen.getByTestId("chat-rename-open").getAttribute("aria-label")).toBe(
      "Rename Example Sidecar"
    );
    fireEvent.click(screen.getByTestId("chat-rename-open"));
    expect(screen.getByTestId("chat-rename-input")).not.toBeNull();
    fireEvent.change(screen.getByTestId("chat-rename-input"), {
      target: { value: "notes" },
    });
    fireEvent.click(screen.getByTestId("chat-rename-save"));
    await waitFor(() => {
      expect(useZenStore.getState().agents[0]?.chatTitle).toBe("notes");
    });
    expect(setSessionLabel).toHaveBeenCalledWith(expect.anything(), "tid-qa088", "notes");
    expect(setTabTitle).toHaveBeenCalledWith(expect.anything(), "proj-skin", "tab-qa088", "notes");
    fireEvent.click(screen.getByTestId("chat-hide"));
    expect(useZenStore.getState().screen).toBe("list");
  });

  it("keeps the rename sheet open when K2 does not take the name", async () => {
    setSessionToken("");
    vi.mocked(getAllSessions).mockResolvedValue({
      ok: true,
      data: [
        {
          cwd: "/ws",
          workspaceName: "Skin Test A",
          workspaceId: "skin-test-a",
          workspaceColor: "#000",
          agentName: "qa088",
          terminalId: "tid-qa088",
          label: "qa088",
          isMainChat: false,
          tabId: "tab-qa088",
          projectId: "proj-skin",
        },
      ],
    });
    vi.mocked(setSessionLabel).mockResolvedValue({ ok: false, error: "locked" });
    vi.mocked(setTabTitle).mockResolvedValue({ ok: false, error: "locked" });
    const extra = {
      id: "/ws::skin-test-a/qa088",
      name: "Skin Test A",
      initial: "ST",
      path: "/ws",
      addr: "skin-test-a/qa088",
      chatTitle: "qa088",
      joinMiss: null,
      kind: "agent" as const,
      tabId: "tab-qa088",
      projectId: "proj-skin",
      terminalId: "tid-qa088",
    };
    render(
      <MemoryRouter>
        <Zen />
      </MemoryRouter>
    );
    await waitFor(() =>
      expect(useZenStore.getState().agentSource).toBe("stub")
    );
    act(() => {
      useZenStore.setState({
        agentSource: "live",
        agents: [extra],
        screen: "thread",
        agentId: extra.id,
        agentError: null,
        thread: [],
        threadSource: "live",
      });
    });
    fireEvent.click(screen.getByTestId("chat-rename-open"));
    fireEvent.change(screen.getByTestId("chat-rename-input"), {
      target: { value: "notes" },
    });
    fireEvent.click(screen.getByTestId("chat-rename-save"));
    await waitFor(() => {
      expect(screen.getByTestId("chat-rename-error").textContent).toBe("locked");
    });
    expect(useZenStore.getState().agents[0]?.chatTitle).toBe("qa088");
    expect(screen.getByTestId("chat-rename")).not.toBeNull();
  });

  it("main chat header is the workspace name with no Hide", async () => {
    setSessionToken("");
    render(
      <MemoryRouter>
        <Zen />
      </MemoryRouter>
    );
    await waitFor(() =>
      expect(useZenStore.getState().agentSource).toBe("stub")
    );
    act(() => {
      useZenStore.setState({
        agentSource: "live",
        agents: [
          {
            id: "/ws::skin-test-a",
            name: "Skin Test A",
            initial: "ST",
            path: "/ws",
            addr: "skin-test-a",
            chatTitle: null,
            joinMiss: null,
            kind: "agent",
          },
        ],
        screen: "thread",
        agentId: "/ws::skin-test-a",
        agentError: null,
        thread: [],
        threadSource: "live",
      });
    });
    expect(screen.getByTestId("chat-header-title").textContent).toBe("Skin Test A");
    expect(screen.queryByTestId("chat-rename-open")).toBeNull();
    expect(screen.queryByTestId("chat-session-line")).toBeNull();
    expect(screen.queryByTestId("chat-sidecar-title")).toBeNull();
    expect(screen.queryByTestId("chat-hide")).toBeNull();
  });
});

describe("Zen thread terminal button", () => {
  it("opens the glass Zen terminal page with the agent in router state", async () => {
    const { Routes, Route, useLocation } = await import("react-router-dom");
    const { readZenThread } = await import("../zen/terminalJump");
    function TermLoc() {
      const loc = useLocation();
      const st = loc.state as { agent?: { agentId: string; name: string; color?: string } } | null;
      return (
        <div data-testid="term-loc">
          {`${loc.pathname}|${st?.agent?.agentId}|${st?.agent?.name}|${st?.agent?.color}`}
        </div>
      );
    }
    setSessionToken("");
    const aspen = { ...STUB_AGENTS[0], path: "/ws/aspen", addr: "aspen", color: "#123456" };
    vi.mocked(getAllSessions).mockResolvedValue({
      ok: true,
      data: [
        {
          terminalId: "t-main",
          cwd: "/ws/aspen",
          isMainChat: true,
          workspaceName: "aspen",
          workspaceId: "w",
          workspaceColor: "#000",
          agentName: "aspen",
          label: "main",
        },
      ],
    } as never);
    useZenStore.setState({ agentSource: "stub", agents: [aspen], screen: "list", agentError: null });
    render(
      <MemoryRouter initialEntries={[`/zen?thread=${aspen.id}`]}>
        <Routes>
          <Route path="/zen" element={<Zen />} />
          <Route path="/zen/terminal/:terminalId" element={<TermLoc />} />
          <Route path="*" element={<div data-testid="term-loc">elsewhere</div>} />
        </Routes>
      </MemoryRouter>
    );
    await waitFor(() => expect(useZenStore.getState().screen).toBe("thread"));
    act(() => {
      useZenStore.setState({ agents: [aspen], agentId: aspen.id });
    });
    fireEvent.click(screen.getByRole("button", { name: "Terminal" }));
    await waitFor(() => expect(screen.getByTestId("term-loc")).not.toBeNull());
    expect(screen.getByTestId("term-loc").textContent).toBe(
      `/zen/terminal/t-main|${aspen.id}|${aspen.name}|#123456`
    );
    expect(readZenThread()).toBe(aspen.id);
    vi.mocked(getAllSessions).mockResolvedValue({ ok: true, data: [] } as never);
  });
});

describe("Zen thread left-edge swipe", () => {
  // jsdom: innerWidth 1024, so a drag past ~359px completes.
  const at = (x: number) => ({
    touches: [{ clientX: x, clientY: 300 }],
    changedTouches: [{ clientX: x, clientY: 300 }],
  });
  const dragTo = (el: HTMLElement, x: number) => {
    fireEvent.touchStart(el, at(5));
    fireEvent.touchMove(el, at(60));
    fireEvent.touchMove(el, at(x));
  };
  const release = (el: HTMLElement, x: number) =>
    fireEvent.touchEnd(el, { touches: [], changedTouches: [{ clientX: x, clientY: 300 }] });

  async function openStubThread() {
    setSessionToken("");
    useZenStore.setState({
      agentSource: "stub",
      agents: STUB_AGENTS,
      screen: "list",
      agentError: null,
      filesOpen: false,
      openFileIds: [],
    });
    render(
      <MemoryRouter>
        <Zen />
      </MemoryRouter>
    );
    await waitFor(() => expect(useZenStore.getState().agentSource).toBe("stub"));
    act(() => {
      useZenStore.getState().setAgent(STUB_AGENTS[0].id);
    });
    expect(screen.getByTestId("chat-back")).not.toBeNull();
    return screen.getByTestId("thread-home");
  }

  it("is the back chevron: the chats list peeks during the drag, release goes back", async () => {
    const home = await openStubThread();
    dragTo(home, 700);
    expect(home.style.transform).toBe("translateX(695px)");
    // The list under the thread shows while it is dragged aside.
    expect(screen.getByTestId("chats-layer").hasAttribute("data-peek")).toBe(true);
    // Parallax + dim go on ChatsList's own fixed root. No ANCESTOR of it
    // carries a transform / will-change (that would make it the fixed
    // root's containing block: the list would sit off its real spot for
    // the slide and snap into place the frame the transform clears).
    const chatsHome = screen.getByTestId("chats-home");
    expect(chatsHome.style.transform).toMatch(/^translateX\(-/);
    expect(Number(chatsHome.style.opacity)).toBeLessThan(1);
    const noContainingBlockAbove = () => {
      for (let n = chatsHome.parentElement; n; n = n.parentElement) {
        expect(n.style.transform).toBe("");
        expect(n.style.willChange).toBe("");
        expect(n.style.filter).toBe("");
      }
    };
    noContainingBlockAbove();
    act(() => {
      release(home, 700);
    });
    // The release animates the rest of the way off first (no snap): the
    // thread is still mounted, sliding to the full width, the list under it.
    expect(useZenStore.getState().screen).toBe("thread");
    expect(home.style.transform).toBe("translateX(1024px)");
    expect(home.style.transition).toMatch(/^transform \d+ms cubic-bezier/);
    expect(screen.getByTestId("chats-layer").hasAttribute("data-peek")).toBe(true);
    // The list animates to exact identity: its last slide frame is its
    // first frame after Back.
    expect(chatsHome.style.transform).toBe("");
    expect(chatsHome.style.opacity).toBe("");
    noContainingBlockAbove();
    // ...then Back lands.
    await waitFor(() => expect(useZenStore.getState().screen).toBe("list"));
    expect(screen.queryByTestId("thread-home")).toBeNull();
    const chats = screen.getByTestId("chats-layer");
    // Same element, nothing left on it (no transition on the reset).
    expect(screen.getByTestId("chats-home")).toBe(chatsHome);
    expect(chatsHome.style.transform).toBe("");
    expect(chatsHome.style.opacity).toBe("");
    expect(chatsHome.style.transition).toBe("");
    expect(chatsHome.style.willChange).toBe("");
    expect(chats.style.transform).toBe("");
    expect(chats.hasAttribute("data-peek")).toBe(false);
    expect(chats.getAttribute("aria-hidden")).not.toBe("true");
    expect(chats.style.visibility).toBe("");
  });

  it("a short drag springs home and hides the list again", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const home = await openStubThread();
      dragTo(home, 80);
      release(home, 80);
      expect(useZenStore.getState().screen).toBe("thread");
      act(() => {
        vi.advanceTimersByTime(300);
      });
      expect(screen.getByTestId("chats-layer").hasAttribute("data-peek")).toBe(false);
      expect(screen.getByTestId("chats-layer").style.visibility).toBe("hidden");
    } finally {
      vi.useRealTimers();
    }
  });

  it("is still Done on a drawer-picked chat, over black (no list peek)", async () => {
    const home = await openStubThread();
    act(() => {
      useZenStore.setState({ drawerOrigin: STUB_AGENTS[1].id });
    });
    expect(screen.getByTestId("chat-done")).not.toBeNull();
    dragTo(home, 700);
    expect(screen.getByTestId("chats-layer").hasAttribute("data-peek")).toBe(false);
    act(() => {
      release(home, 700);
    });
    await waitFor(() => expect(useZenStore.getState().agentId).toBe(STUB_AGENTS[1].id));
    expect(useZenStore.getState().screen).toBe("thread");
    expect(useZenStore.getState().drawerOrigin).toBeNull();
  });

  it("does nothing while the Sessions drawer is open", async () => {
    const home = await openStubThread();
    fireEvent.click(screen.getByTestId("chat-sessions"));
    await waitFor(() => screen.getByTestId("sessions-pane"));
    dragTo(home, 700);
    release(home, 700);
    expect(home.style.transform).toBe("");
    expect(useZenStore.getState().screen).toBe("thread");
  });

  it("does nothing while the Files drawer is open", async () => {
    const home = await openStubThread();
    fireEvent.click(screen.getByRole("button", { name: "Files" }));
    expect(useZenStore.getState().filesOpen).toBe(true);
    dragTo(home, 700);
    release(home, 700);
    expect(useZenStore.getState().screen).toBe("thread");
  });

  it("does nothing while any other layer is registered above the chat", async () => {
    const home = await openStubThread();
    const off = pushBackHandler(() => {}); // a sheet / menu / overlay
    dragTo(home, 700);
    release(home, 700);
    expect(home.style.transform).toBe("");
    expect(useZenStore.getState().screen).toBe("thread");
    off();
    act(() => {
      dragTo(home, 700);
      release(home, 700);
    });
    await waitFor(() => expect(useZenStore.getState().screen).toBe("list"));
    expect(backHandlerCount()).toBe(0);
  });

  it("does nothing while the rename sheet is open", async () => {
    setSessionToken("");
    const extra = {
      id: "/ws::skin-test-a/qa088",
      name: "Skin Test A",
      initial: "ST",
      path: "/ws",
      addr: "skin-test-a/qa088",
      chatTitle: "Example Sidecar",
      joinMiss: null,
      kind: "agent" as const,
      tabId: "tab-qa088",
      projectId: "proj-skin",
      terminalId: "tid-qa088",
    };
    render(
      <MemoryRouter>
        <Zen />
      </MemoryRouter>
    );
    await waitFor(() => expect(useZenStore.getState().agentSource).toBe("stub"));
    act(() => {
      useZenStore.setState({
        agentSource: "live",
        agents: [extra],
        screen: "thread",
        agentId: extra.id,
        agentError: null,
        thread: [],
        threadSource: "live",
      });
    });
    fireEvent.click(screen.getByTestId("chat-rename-open"));
    expect(screen.getByTestId("chat-rename")).not.toBeNull();
    const home = screen.getByTestId("thread-home");
    dragTo(home, 700);
    release(home, 700);
    expect(useZenStore.getState().screen).toBe("thread");
    expect(screen.getByTestId("chat-rename")).not.toBeNull();
  });
});
