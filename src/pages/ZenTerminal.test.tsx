// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect, useRef, type MutableRefObject } from "react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { __resetViewportForTests } from "../lib/useViewportHeight";

// TerminalView opens sockets — stand in with a prop recorder whose
// reload seam is a spy. Its touch layer is simulated with the real
// gesture classifier (sgrMouse) and the real tapRequestsDrive gate, the
// same calls TerminalView's onTouchEnd makes.
const reloadSpy = vi.fn();
const termProps: Array<{
  terminalId: string;
  projectPath: string;
  drive?: boolean;
  hasTapWhileViewing: boolean;
}> = [];
/** The left-edge strip the terminal leaves to the page's swipe-back. */
const leaveEdge: { px: number | undefined } = { px: undefined };
vi.mock("../components/TerminalView", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../components/TerminalView")>();
  const { movedBeyond, classifyRelease, LONG_PRESS_MS } = await import("../lib/sgrMouse");
  type Gest = { x: number; y: number; t: number; moved: boolean; longPress: boolean };
  return {
    ...actual,
    TerminalView: (p: {
      terminalId: string;
      projectPath: string;
      drive?: boolean;
      onReloadRef?: MutableRefObject<(() => void) | null>;
      onTapWhileViewing?: () => void;
      leaveLeftEdge?: number;
    }) => {
      leaveEdge.px = p.leaveLeftEdge;
      termProps.push({
        terminalId: p.terminalId,
        projectPath: p.projectPath,
        drive: p.drive,
        hasTapWhileViewing: typeof p.onTapWhileViewing === "function",
      });
      useEffect(() => {
        if (p.onReloadRef) p.onReloadRef.current = reloadSpy;
      });
      const gest = useRef<Gest | null>(null);
      const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
      const selectionUp = useRef(false);
      const stopTimer = () => {
        if (timer.current) clearTimeout(timer.current);
        timer.current = null;
      };
      return (
        <div
          data-testid="terminal-view"
          data-drive={String(Boolean(p.drive))}
          onTouchStart={(e) => {
            const t = e.touches[0];
            gest.current = { x: t.clientX, y: t.clientY, t: Date.now(), moved: false, longPress: false };
            timer.current = setTimeout(() => {
              const g = gest.current;
              if (!g || g.moved) return;
              g.longPress = true;
              selectionUp.current = true;
            }, LONG_PRESS_MS);
          }}
          onTouchMove={(e) => {
            const g = gest.current;
            const t = e.touches[0];
            if (g && !g.moved && movedBeyond(g, t.clientX, t.clientY)) {
              g.moved = true;
              stopTimer();
            }
          }}
          onTouchEnd={() => {
            stopTimer();
            const g = gest.current;
            gest.current = null;
            if (!g) return;
            const kind = classifyRelease({
              moved: g.moved,
              longPressFired: g.longPress,
              durationMs: Date.now() - g.t,
            });
            if (kind === "tap" && selectionUp.current) {
              selectionUp.current = false; // tap clears the selection
              return;
            }
            if (
              actual.tapRequestsDrive({
                kind,
                selectionUp: selectionUp.current,
                drive: Boolean(p.drive),
              })
            ) {
              p.onTapWhileViewing?.();
            }
          }}
        />
      );
    },
  };
});

vi.mock("../api/sendMessage", () => ({
  sendMessageToSession: vi.fn(async () => ({ ok: true })),
}));

vi.mock("../api/client", () => ({
  getProjects: vi.fn(),
  getAgentList: vi.fn(),
  getCliProjectsList: vi.fn(),
  getWorkspaceResources: vi.fn(),
  getFsReadFile: vi.fn(),
  getThread: vi.fn(),
  postThread: vi.fn(),
  answerThread: vi.fn(),
  inspectProjectsSummary: vi.fn(),
  getAllSessions: vi.fn(async () => ({ ok: true, data: [] })),
  spawnSidecarSession: vi.fn(),
  uploadFsBinary: vi.fn(),
  getThreadActivity: vi.fn(async () => ({ ok: true, data: { turn: null } })),
  setTabTitle: vi.fn(),
  setSessionLabel: vi.fn(),
  ensurePinnedChat: vi.fn(),
  getActivePresets: vi.fn(async () => ({ ok: true, data: [] })),
}));

vi.mock("../api/projectGroups", () => ({
  fetchProjectGroups: vi.fn(async () => ({ ok: true, data: [] })),
  fetchProjectGroupMessages: vi.fn(async () => ({
    ok: true,
    data: { messages: [], truncated: false },
  })),
  postProjectGroupMessage: vi.fn(),
}));

import { ensurePinnedChat, getActivePresets, getAllSessions, uploadFsBinary } from "../api/client";
import type { GlobalSession } from "../api/client";
import { getDirectHandles } from "../lib/sendMode";
import { EMPTY_ACTIVITY } from "../zen/agentActivity";
import { sendMessageToSession } from "../api/sendMessage";
import { useServersStore } from "../stores/servers";
import { useWorkspacesStore } from "../stores/workspaces";
import { STUB_AGENTS } from "../zen/stubData";
import { rememberZenThread, zenTerminalPath, type ZenTerminalAgent } from "../zen/terminalJump";
import { useZenStore } from "../zen/zenStore";
import { ThreadPane } from "../zen/ThreadPane";
import { Zen } from "./Zen";
import { ZenTerminal } from "./ZenTerminal";

/** MA21: the session token lives in the servers store (Zen reads it from
 *  its scope), not a mocked `getToken`. "" = signed out (stub list). */
function setSessionToken(token: string) {
  useServersStore.setState((s) => ({
    tokens: token ? { ...s.tokens, s1: token } : {},
  }));
}


const AGENT: ZenTerminalAgent = {
  agentId: STUB_AGENTS[0].id,
  name: "Aspen",
  initial: "A",
  color: "#123456",
  iconUrl: "https://example.k2.dev/icon.png",
  chatTitle: null,
  projectPath: "/ws/aspen",
};

function Loc() {
  const loc = useLocation();
  return <div data-testid="loc">{`${loc.pathname}${loc.search}`}</div>;
}

function renderAt(entry: { pathname: string; state?: unknown } | string, withZen = false) {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/zen/terminal/:terminalId" element={<ZenTerminal />} />
        <Route path="/zen" element={withZen ? <Zen /> : <Loc />} />
        <Route path="*" element={<Loc />} />
      </Routes>
    </MemoryRouter>
  );
}

beforeEach(() => {
  termProps.length = 0;
  reloadSpy.mockReset();
  useServersStore.setState({
    servers: [
      { id: "s1", nickname: "test", url: "https://example.k2.dev", username: "u", rememberPassword: false },
    ],
    activeServerId: "s1",
    hydrated: true,
    tokens: { s1: "t" },
    recovery: { s1: "connected" },
  });
  // The old `getToken` mock defaulted to "" (signed out).
  setSessionToken("");
  useWorkspacesStore.setState({ allSessions: [], projects: [] });
  useZenStore.setState({ agents: [], agentId: "", screen: "list" });
  rememberZenThread(null);
  vi.mocked(sendMessageToSession).mockClear();
  vi.mocked(uploadFsBinary).mockReset();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("ZenTerminal", () => {
  it("renders the glass header: back arrow, avatar, name, Terminal subtitle, Viewer/Claimer, reload", () => {
    renderAt({ pathname: zenTerminalPath("t1"), state: { agent: AGENT } });
    const header = screen.getByTestId("zen-terminal-header");
    const blur = screen.getByTestId("zen-terminal-header-blur");
    expect(header.contains(blur)).toBe(true);
    expect(blur.querySelectorAll("[class^='zen-header-blur-']").length).toBe(4);
    expect(blur.querySelector(".zen-header-tint")).not.toBeNull();

    expect(screen.getByTestId("zen-terminal-title").textContent).toBe("Aspen");
    expect(screen.getByTestId("zen-terminal-subtitle").textContent).toBe("Terminal");
    expect(
      screen.getByTestId("zen-terminal-avatar").querySelector("img")?.getAttribute("src")
    ).toBe(AGENT.iconUrl);

    const done = screen.getByTestId("zen-terminal-done");
    expect(done.getAttribute("aria-label")).toBe("Back");
    expect(done.className).toMatch(/zen-glass/);
    expect(done.className).toMatch(/zen-glass-pill/);
    expect(done.style.height).toBe("34px");
    expect(screen.queryByRole("button", { name: "Back to chat" })).toBeNull();

    const group = screen.getByRole("group", { name: "Viewer or claimer" });
    expect(group.className).toMatch(/zen-glass/);
    expect(screen.getByRole("button", { name: "Reload session" }).className).toMatch(/zen-glass/);
    // No thread door in this header — Done is the only way out.
    expect(screen.queryByRole("button", { name: "Chat" })).toBeNull();

    expect(termProps[termProps.length - 1]).toEqual({ terminalId: "t1", projectPath: "/ws/aspen", drive: true, hasTapWhileViewing: true });
  });

  it("opens in Drive (the pencil), with nothing focused", () => {
    renderAt({ pathname: zenTerminalPath("t1"), state: { agent: AGENT } });
    expect(
      screen.getByRole("button", { name: "Claimer — type and resize" }).getAttribute("aria-pressed")
    ).toBe("true");
    expect(
      screen.getByRole("button", { name: "Viewer — watch only" }).getAttribute("aria-pressed")
    ).toBe("false");
    // From the first render: never Watch first.
    expect(termProps.every((p) => p.drive === true)).toBe(true);
    expect(document.activeElement).toBe(document.body);
  });

  it("Viewer/Claimer switches drive on the same TerminalView", () => {
    renderAt({ pathname: zenTerminalPath("t1"), state: { agent: AGENT } });
    const watch = screen.getByRole("button", { name: "Viewer — watch only" });
    const claim = screen.getByRole("button", { name: "Claimer — type and resize" });
    fireEvent.click(watch);
    expect(watch.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("terminal-view").getAttribute("data-drive")).toBe("false");
    fireEvent.click(claim);
    expect(claim.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("terminal-view").getAttribute("data-drive")).toBe("true");
  });

  it("focusing the composer in Watch switches to Drive (pencil), keeping focus", () => {
    renderAt({ pathname: zenTerminalPath("t1"), state: { agent: AGENT } });
    const claim = screen.getByRole("button", { name: "Claimer — type and resize" });
    const input = screen.getByTestId("terminal-composer-input") as HTMLTextAreaElement;
    fireEvent.click(screen.getByRole("button", { name: "Viewer — watch only" }));
    expect(claim.getAttribute("aria-pressed")).toBe("false");
    expect(termProps[termProps.length - 1].drive).toBe(false);
    act(() => input.focus());
    expect(claim.getAttribute("aria-pressed")).toBe("true");
    expect(termProps[termProps.length - 1].drive).toBe(true);
    expect(screen.getByTestId("terminal-view").getAttribute("data-drive")).toBe("true");
    // Same field, still focused — no blur, no re-mount (keyboard stays up).
    expect(screen.getByTestId("terminal-composer-input")).toBe(input);
    expect(document.activeElement).toBe(input);
  });

  it("focusing the composer in Drive mode is a no-op, and never flips back to view", () => {
    renderAt({ pathname: zenTerminalPath("t1"), state: { agent: AGENT } });
    const claim = screen.getByRole("button", { name: "Claimer — type and resize" });
    fireEvent.click(claim);
    expect(claim.getAttribute("aria-pressed")).toBe("true");
    const renders = termProps.length;
    const input = screen.getByTestId("terminal-composer-input") as HTMLTextAreaElement;
    act(() => input.focus());
    act(() => input.blur());
    act(() => input.focus());
    expect(claim.getAttribute("aria-pressed")).toBe("true");
    expect(termProps.length).toBe(renders);
    expect(screen.getByTestId("terminal-view").getAttribute("data-drive")).toBe("true");
  });

  describe("tapping the terminal in view mode claims Drive", () => {
    const touch = (x: number, y: number) => ({ touches: [{ clientX: x, clientY: y }] });
    const tap = (el: HTMLElement) => {
      fireEvent.touchStart(el, touch(100, 100));
      fireEvent.touchEnd(el, { touches: [] });
      fireEvent.click(el); // the synthetic click iOS sends after a tap
    };
    const setup = () => {
      renderAt({ pathname: zenTerminalPath("t1"), state: { agent: AGENT } });
      fireEvent.click(screen.getByRole("button", { name: "Viewer — watch only" }));
      return {
        claim: screen.getByRole("button", { name: "Claimer — type and resize" }),
        watch: screen.getByRole("button", { name: "Viewer — watch only" }),
        term: () => screen.getByTestId("terminal-view"),
      };
    };
    afterEach(() => {
      vi.useRealTimers();
    });

    it("a tap switches to Drive (pencil pressed), same as the pencil", () => {
      const { claim, watch, term } = setup();
      expect(claim.getAttribute("aria-pressed")).toBe("false");
      tap(term());
      expect(claim.getAttribute("aria-pressed")).toBe("true");
      expect(watch.getAttribute("aria-pressed")).toBe("false");
      expect(term().getAttribute("data-drive")).toBe("true");
      expect(termProps[termProps.length - 1].drive).toBe(true);
    });

    it("direct send: the tap focuses the live input in the same gesture", () => {
      const { claim, term } = setup();
      fireEvent.click(screen.getByRole("button", { name: "Switch to direct typing" }));
      const capture = screen
        .getByTestId("zen-terminal-direct-bar")
        .querySelector("input") as HTMLInputElement;
      expect(document.activeElement).not.toBe(capture);
      // touchend alone (no synthetic click) — focus is synchronous there.
      fireEvent.touchStart(term(), touch(100, 100));
      fireEvent.touchEnd(term(), { touches: [] });
      expect(claim.getAttribute("aria-pressed")).toBe("true");
      expect(document.activeElement).toBe(capture);
      fireEvent.click(screen.getByRole("button", { name: "Switch to safe send" }));
    });

    it("a scroll drag does not switch", () => {
      const { claim, term } = setup();
      fireEvent.touchStart(term(), touch(100, 100));
      fireEvent.touchMove(term(), touch(100, 130));
      fireEvent.touchMove(term(), touch(100, 200));
      fireEvent.touchEnd(term(), { touches: [] });
      expect(claim.getAttribute("aria-pressed")).toBe("false");
      expect(term().getAttribute("data-drive")).toBe("false");
    });

    it("a small wobble within the tap slop still counts as a tap", () => {
      const { claim, term } = setup();
      fireEvent.touchStart(term(), touch(100, 100));
      fireEvent.touchMove(term(), touch(104, 105));
      fireEvent.touchEnd(term(), { touches: [] });
      expect(claim.getAttribute("aria-pressed")).toBe("true");
    });

    it("a long-press selection does not switch, nor does the tap that clears it", () => {
      vi.useFakeTimers();
      const { claim, term } = setup();
      fireEvent.touchStart(term(), touch(100, 100));
      act(() => {
        vi.advanceTimersByTime(600);
      });
      fireEvent.touchMove(term(), touch(160, 100)); // drag the selection
      fireEvent.touchEnd(term(), { touches: [] });
      expect(claim.getAttribute("aria-pressed")).toBe("false");
      tap(term()); // tap-elsewhere clears the selection, nothing else
      expect(claim.getAttribute("aria-pressed")).toBe("false");
      tap(term()); // the next plain tap claims
      expect(claim.getAttribute("aria-pressed")).toBe("true");
    });

    it("in Drive a tap is a no-op, and it never flips back to view", () => {
      const { claim, term } = setup();
      fireEvent.click(claim);
      const renders = termProps.length;
      tap(term());
      tap(term());
      expect(claim.getAttribute("aria-pressed")).toBe("true");
      expect(termProps.length).toBe(renders);
      expect(term().getAttribute("data-drive")).toBe("true");
    });
  });

  it("Viewer/Claimer is a segmented control: the selected thumb stays inside the pill", () => {
    renderAt({ pathname: zenTerminalPath("t1"), state: { agent: AGENT } });
    const group = screen.getByRole("group", { name: "Viewer or claimer" });
    // Container clips and pads; fixed iOS segmented height.
    expect(group.className).toMatch(/zen-glass-pill/);
    expect(group.style.overflow).toBe("hidden");
    expect(group.style.position).toBe("relative");
    const pad = parseFloat(group.style.padding);
    expect(pad).toBeGreaterThanOrEqual(2);
    expect(pad).toBeLessThanOrEqual(3);
    const h = parseFloat(group.style.height);
    expect(h).toBeGreaterThanOrEqual(30);
    expect(h).toBeLessThanOrEqual(32);

    // Thumb is inset by the padding, its corner parallel to the pill's.
    const thumb = group.querySelector("[data-k2='watch-drive-thumb']") as HTMLElement;
    expect(thumb).not.toBeNull();
    expect(thumb.getAttribute("aria-hidden")).toBe("true");
    expect(thumb.style.position).toBe("absolute");
    expect(thumb.style.top).toBe(`${pad}px`);
    expect(thumb.style.bottom).toBe(`${pad}px`);
    expect(thumb.style.left).toBe(`${pad}px`);
    expect(thumb.style.width).toBe(`calc(50% - ${pad}px)`);
    expect(thumb.style.borderRadius).toBe("var(--radius-pill)");
    expect(thumb.className).toContain("k2-pill-in");

    // Buttons carry no fill of their own — only the inset thumb highlights.
    const watch = screen.getByRole("button", { name: "Viewer — watch only" });
    const claim = screen.getByRole("button", { name: "Claimer — type and resize" });
    expect(watch.style.background).toBe("");
    expect(claim.style.background).toBe("");
    expect(watch.style.width).toBe(claim.style.width);

    // Toggling slides the thumb and moves the selection.
    fireEvent.click(watch);
    expect(thumb.style.transform).toBe("translateX(0%)");
    expect(watch.hasAttribute("data-selected")).toBe(true);
    expect(claim.hasAttribute("data-selected")).toBe(false);
    fireEvent.click(claim);
    expect(thumb.style.transform).toBe("translateX(100%)");
    expect(claim.hasAttribute("data-selected")).toBe(true);
    expect(watch.hasAttribute("data-selected")).toBe(false);
    fireEvent.click(watch);
    expect(thumb.style.transform).toBe("translateX(0%)");
  });

  it("compact header: one row, Done → small avatar → name over Terminal → controls", () => {
    renderAt({ pathname: zenTerminalPath("t1"), state: { agent: AGENT } });
    const row = screen.getByTestId("zen-terminal-header-row");
    expect(row.className).toMatch(/\bflex\b/);
    expect(row.className).not.toMatch(/\bgrid\b/);
    const h = parseInt(row.style.height, 10);
    expect(h).toBeGreaterThanOrEqual(44);
    expect(h).toBeLessThanOrEqual(48);

    const kids = Array.from(row.children);
    const done = screen.getByTestId("zen-terminal-done");
    const avatar = screen.getByTestId("zen-terminal-avatar");
    const titles = screen.getByTestId("zen-terminal-titles");
    expect(kids.indexOf(done)).toBe(0);
    expect(kids.indexOf(avatar)).toBe(1);
    expect(kids.indexOf(titles)).toBe(2);
    expect(kids[3].contains(screen.getByRole("group", { name: "Viewer or claimer" }))).toBe(true);
    expect(kids[3].contains(screen.getByRole("button", { name: "Reload session" }))).toBe(true);

    // Avatar shrank to ~28px; name and "Terminal" stack to its right.
    const img = avatar.querySelector("img") as HTMLElement;
    expect((img.parentElement as HTMLElement).style.width || img.style.width).toBe("28px");
    const title = screen.getByTestId("zen-terminal-title");
    const sub = screen.getByTestId("zen-terminal-subtitle");
    expect(Array.from(titles.children)).toEqual([title, sub]);
    expect(titles.className).toMatch(/flex-col/);
    expect(title.className).toMatch(/text-\[15px\]/);
    expect(title.className).toMatch(/font-semibold/);
    expect(title.className).toMatch(/truncate/);
    expect(sub.className).toMatch(/text-\[12px\]/);
    expect(sub.textContent).toBe("Terminal");
  });

  it("Done restores the agent's Zen thread, not /sessions", async () => {
    renderAt({ pathname: zenTerminalPath("t1"), state: { agent: AGENT } }, true);
    fireEvent.click(screen.getByTestId("zen-terminal-done"));
    await waitFor(() => expect(useZenStore.getState().screen).toBe("thread"));
    expect(useZenStore.getState().agentId).toBe(AGENT.agentId);
    expect(screen.getByTestId("thread-column")).not.toBeNull();
    expect(screen.queryByTestId("zen-terminal")).toBeNull();
  });

  it("a swipe from the left edge is Back too: the page follows the finger and lands on the chat", async () => {
    rememberZenThread("/ws/remembered");
    renderAt(zenTerminalPath("t1"));
    const page = screen.getByTestId("zen-terminal");
    const at = (x: number) => ({ touches: [{ clientX: x, clientY: 300 }], changedTouches: [{ clientX: x, clientY: 300 }] });
    fireEvent.touchStart(page, at(5));
    fireEvent.touchMove(page, at(60));
    fireEvent.touchMove(page, at(700));
    expect(page.style.transform).toBe("translateX(695px)");
    act(() => {
      fireEvent.touchEnd(page, { touches: [], changedTouches: [{ clientX: 700, clientY: 300 }] });
    });
    await waitFor(() => expect(screen.getByTestId("loc").textContent).toBe("/zen?thread=%2Fws%2Fremembered"));
  });

  it("the terminal leaves the left edge strip to that swipe", () => {
    renderAt({ pathname: zenTerminalPath("t1"), state: { agent: AGENT } });
    expect(leaveEdge.px).toBe(24);
  });

  it("without router state, back uses the remembered thread", () => {
    rememberZenThread("/ws/remembered");
    renderAt(zenTerminalPath("t1"));
    fireEvent.click(screen.getByTestId("zen-terminal-done"));
    expect(screen.getByTestId("loc").textContent).toBe("/zen?thread=%2Fws%2Fremembered");
  });

  it("without router state, looks the agent up in the Zen store by terminal id", () => {
    useZenStore.setState({
      agents: [{ id: "/ws/b::b-2", name: "Bee", initial: "B", path: "/ws/b", addr: "b-2", terminalId: "t9" }],
    });
    renderAt(zenTerminalPath("t9"));
    expect(screen.getByTestId("zen-terminal-title").textContent).toBe("Bee");
    fireEvent.click(screen.getByTestId("zen-terminal-done"));
    expect(screen.getByTestId("loc").textContent).toBe("/zen?thread=%2Fws%2Fb%3A%3Ab-2");
  });

  it("with nothing to go on, shows a generic header and back goes to /zen", () => {
    renderAt(zenTerminalPath("t1"));
    expect(screen.getByTestId("zen-terminal-title").textContent).toBe("Terminal");
    fireEvent.click(screen.getByTestId("zen-terminal-done"));
    expect(screen.getByTestId("loc").textContent).toBe("/zen");
  });

  it("reload calls the TerminalView reload seam", async () => {
    vi.useFakeTimers();
    renderAt({ pathname: zenTerminalPath("t1"), state: { agent: AGENT } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Reload session" }));
    });
    expect(reloadSpy).toHaveBeenCalledTimes(1);
    await act(async () => {
      vi.advanceTimersByTime(900);
    });
  });

  it("a respawned main chat stays on the Zen terminal page with its agent", async () => {
    const main = {
      terminalId: "t-old",
      cwd: "/ws/aspen",
      isMainChat: true,
      workspaceName: "aspen",
      workspaceId: "w",
      workspaceColor: "#000",
      agentName: "aspen",
      label: "main",
    };
    useWorkspacesStore.setState({ allSessions: [main] });
    vi.mocked(getAllSessions).mockResolvedValueOnce({
      ok: true,
      data: [{ ...main, terminalId: "t-new" }],
    } as never);
    vi.mocked(ensurePinnedChat).mockResolvedValueOnce({
      ok: true,
      data: { sessionId: "t-new" },
    } as never);
    renderAt({ pathname: zenTerminalPath("t-old"), state: { agent: AGENT } });
    fireEvent.click(screen.getByRole("button", { name: "Reload session" }));
    await waitFor(() => expect(termProps[termProps.length - 1]?.terminalId).toBe("t-new"));
    expect(ensurePinnedChat).toHaveBeenCalledWith(expect.anything(), "/ws/aspen", { forceRespawn: true });
    expect(screen.getByTestId("zen-terminal-title").textContent).toBe("Aspen");
  });

  it("composer is the thread's glass field: ＋ and send inside, send disabled when empty", () => {
    renderAt({ pathname: zenTerminalPath("t1"), state: { agent: AGENT } });
    const field = screen.getByTestId("terminal-composer-field");
    const attach = screen.getByTestId("terminal-composer-attach");
    const input = screen.getByTestId("terminal-composer-input");
    const send = screen.getByTestId("terminal-composer-send");
    expect(Array.from(field.children)).toEqual([attach, input, send]);
    expect(field.className).toMatch(/k2-tile/);
    expect(field.style.borderRadius).toBe("var(--radius-composer)");
    expect(attach.textContent).toBe("＋");
    expect(send.getAttribute("type")).toBe("submit");
    expect(send).toHaveProperty("disabled", true);
    fireEvent.change(input, { target: { value: "  " } });
    expect(send).toHaveProperty("disabled", true);
    fireEvent.change(input, { target: { value: "ls" } });
    expect(send).toHaveProperty("disabled", false);
    expect(send.classList.contains("k2-accent-tile")).toBe(true);
    expect(screen.getByTestId("terminal-composer-bar").className).toMatch(/zen-composer-bar/);
    expect(input.closest("[data-k2-variant='zen']")).not.toBeNull();
    // Send keeps the keyboard up.
    const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    send.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
  });

  it("composer markup matches the Zen thread composer", () => {
    const shape = (prefix: string) => {
      const field = screen.getByTestId(`${prefix}-field`);
      return {
        bar: screen.getByTestId(`${prefix}-bar`).className,
        form: screen.getByTestId(`${prefix}-form`).className,
        field: field.className,
        // The Thread's stash button (empty field) is the Thread's own.
        kids: Array.from(field.children)
          .filter((el) => el.getAttribute("data-testid") !== "stash-button")
          .map((el) => [
          el.tagName,
          el.className,
          el.getAttribute("type"),
          el.getAttribute("aria-label"),
        ]),
        inputStyle: screen.getByTestId(`${prefix}-input`).getAttribute("style"),
      };
    };
    renderAt({ pathname: zenTerminalPath("t1"), state: { agent: AGENT } });
    const term = shape("terminal-composer");
    cleanup();
    useZenStore.setState({
      threadSource: "live",
      threadAddr: "aspen",
      threadGroupId: null,
      threadError: null,
      sendError: null,
      sending: false,
      thread: [],
    });
    useZenStore.setState({
      agentId: STUB_AGENTS[0].id,
      agents: [{ ...STUB_AGENTS[0], name: "Aspen", addr: "aspen" }],
    });
    render(<ThreadPane />);
    // Same placeholder rule: both read "Message Aspen" (aria-label too).
    expect(screen.getByTestId("composer-input").getAttribute("placeholder")).toBe(
      "Message Aspen"
    );
    expect(shape("composer")).toEqual(term);
  });

  it("composer placeholder: Message <Agent> on a main terminal", () => {
    renderAt({ pathname: zenTerminalPath("t1"), state: { agent: { ...AGENT, addr: "aspen" } } });
    const input = screen.getByTestId("terminal-composer-input");
    expect(input.getAttribute("placeholder")).toBe("Message Aspen");
    expect(input.getAttribute("aria-label")).toBe("Message Aspen");
  });

  it("composer placeholder: Message <Agent>/<sidecar> on a sidecar terminal", () => {
    renderAt({
      pathname: zenTerminalPath("t1"),
      state: { agent: { ...AGENT, addr: "aspen/reviewer", chatTitle: "Renamed" } },
    });
    expect(screen.getByTestId("terminal-composer-input").getAttribute("placeholder")).toBe(
      "Message Aspen/reviewer"
    );
  });

  it("composer placeholder: a drawer terminal (main addr) uses its title", () => {
    renderAt({
      pathname: zenTerminalPath("t1"),
      state: { agent: { ...AGENT, addr: "aspen", chatTitle: "codex" } },
    });
    expect(screen.getByTestId("terminal-composer-input").getAttribute("placeholder")).toBe(
      "Message Aspen/codex"
    );
  });

  it("composer placeholder falls back to Message without a name", () => {
    renderAt({ pathname: zenTerminalPath("t1"), state: { agent: { ...AGENT, name: "" } } });
    expect(screen.getByTestId("terminal-composer-input").getAttribute("placeholder")).toBe(
      "Message"
    );
  });

  it("the Zen thread composer is unaffected by the terminal's focus-to-Drive", () => {
    useZenStore.setState({
      threadSource: "live",
      threadAddr: "aspen",
      threadGroupId: null,
      threadError: null,
      sendError: null,
      sending: false,
      thread: [],
    });
    render(<ThreadPane />);
    const input = screen.getByTestId("composer-input") as HTMLTextAreaElement;
    act(() => input.focus());
    expect(document.activeElement).toBe(input);
    expect(screen.queryByTestId("terminal-view")).toBeNull();
    expect(screen.queryByRole("group", { name: "Viewer or claimer" })).toBeNull();
    expect(termProps.length).toBe(0);
  });

  it("sending goes through the terminal send path (sendMessageToSession)", async () => {
    renderAt({ pathname: zenTerminalPath("t1"), state: { agent: AGENT } });
    const input = screen.getByPlaceholderText("Message Aspen");
    fireEvent.change(input, { target: { value: "line one\nline two" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(sendMessageToSession).toHaveBeenCalledWith(expect.anything(), "t1", "line one\nline two")
    );
    await waitFor(() => expect((input as HTMLTextAreaElement).value).toBe(""));
  });

  it("Send clears the field at once, before the send answers", async () => {
    let answer!: (v: { ok: true }) => void;
    vi.mocked(sendMessageToSession).mockImplementationOnce(
      () => new Promise((ok) => (answer = ok as never))
    );
    renderAt({ pathname: zenTerminalPath("t1"), state: { agent: AGENT } });
    const input = screen.getByPlaceholderText("Message Aspen") as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "hello" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(input.value).toBe("");
    expect(input.disabled).toBe(false);
    await act(async () => answer({ ok: true }));
    expect(input.value).toBe("");
  });

  it("a failed send puts the text back and says why", async () => {
    let answer!: (v: unknown) => void;
    vi.mocked(sendMessageToSession).mockImplementationOnce(
      () => new Promise((ok) => (answer = ok as never))
    );
    renderAt({ pathname: zenTerminalPath("t1"), state: { agent: AGENT } });
    const input = screen.getByPlaceholderText("Message Aspen") as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "hello" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(input.value).toBe("");
    // Typed more while it was in flight: nothing is lost.
    fireEvent.change(input, { target: { value: "next" } });
    await act(async () => answer({ ok: false, message: "session gone" }));
    expect(input.value).toBe("hello\nnext");
    expect(screen.getByText("session gone")).not.toBeNull();
  });

  it("＋ uploads into the agent workspace .k2/downloads and puts the path in the draft", async () => {
    vi.mocked(uploadFsBinary).mockResolvedValueOnce({
      ok: true,
      data: { path: "/ws/aspen/.k2/downloads/note.txt" },
    } as never);
    renderAt({
      pathname: zenTerminalPath("t1"),
      state: { agent: { ...AGENT, addr: "aspen" } },
    });
    const attach = screen.getByTestId("terminal-composer-attach");
    expect(attach).toHaveProperty("disabled", false);
    const input = screen.getByTestId("terminal-composer-input") as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "read this" } });
    const file = new File(["hi"], "note.txt", { type: "text/plain" });
    fireEvent.change(screen.getByTestId("terminal-composer-file-input"), {
      target: { files: [file] },
    });
    await waitFor(() => expect(input.value).toBe("read this /ws/aspen/.k2/downloads/note.txt "));
    // Same folder and naming as the thread composer (`uploadDirOf`).
    expect(vi.mocked(uploadFsBinary).mock.calls[0].slice(1, 4)).toEqual([
      "aspen",
      "/ws/aspen/.k2/downloads",
      "note.txt",
    ]);
    expect(sendMessageToSession).not.toHaveBeenCalled();
  });

  it("＋ is disabled without a workspace (no addr)", () => {
    renderAt({ pathname: zenTerminalPath("t1"), state: { agent: AGENT } });
    expect(screen.getByTestId("terminal-composer-attach")).toHaveProperty("disabled", true);
  });

  it("switching send mode keeps an open keyboard open: focus moves to the new field", () => {
    renderAt({ pathname: zenTerminalPath("t1"), state: { agent: AGENT } });
    const composer = screen.getByTestId("terminal-composer-input") as HTMLTextAreaElement;
    act(() => composer.focus());
    const toDirect = screen.getByRole("button", { name: "Switch to direct typing" });
    // The tap must not blur the field before the switch.
    expect(fireEvent.pointerDown(toDirect)).toBe(false);
    expect(fireEvent.mouseDown(toDirect)).toBe(false);
    fireEvent.click(toDirect);
    const capture = screen.getByLabelText("Terminal keyboard input");
    expect(document.activeElement).toBe(capture);
    fireEvent.click(screen.getByRole("button", { name: "Switch to safe send" }));
    expect(document.activeElement).toBe(screen.getByTestId("terminal-composer-input"));
  });

  it("the mode toggle shows the mode a tap switches to", () => {
    renderAt({ pathname: zenTerminalPath("t1"), state: { agent: AGENT } });
    const toDirect = screen.getByRole("button", { name: "Switch to direct typing" });
    // Message field up: the terminal prompt glyph, no keyboard picture.
    expect(toDirect.textContent).toContain(">_");
    expect(toDirect.querySelector("svg")).toBeNull();
    fireEvent.click(toDirect);
    const toSafe = screen.getByRole("button", { name: "Switch to safe send" });
    // Direct typing: the keyboard picture.
    expect(toSafe.textContent).not.toContain(">_");
    expect(toSafe.querySelector("svg")).not.toBeNull();
    // The mode is kept per terminal across tests: put it back.
    fireEvent.click(toSafe);
  });

  it("switching send mode keeps a closed keyboard closed", () => {
    renderAt({ pathname: zenTerminalPath("t1"), state: { agent: AGENT } });
    fireEvent.click(screen.getByRole("button", { name: "Switch to direct typing" }));
    expect(document.activeElement).not.toBe(screen.getByLabelText("Terminal keyboard input"));
    fireEvent.click(screen.getByRole("button", { name: "Switch to safe send" }));
    expect(document.activeElement).not.toBe(screen.getByTestId("terminal-composer-input"));
  });

  it("direct mode: scrolling the key strip sideways keeps the keyboard up", () => {
    renderAt({ pathname: zenTerminalPath("t1"), state: { agent: AGENT } });
    fireEvent.click(screen.getByRole("button", { name: "Switch to direct typing" }));
    const capture = screen.getByLabelText("Terminal keyboard input") as HTMLInputElement;
    act(() => capture.focus());
    expect(document.activeElement).toBe(capture);
    const blur = vi.spyOn(HTMLElement.prototype, "blur");
    const page = screen.getByTestId("zen-terminal");
    const bar = screen.getByRole("toolbar", { name: "Terminal keys" });
    const key = (id: string) => bar.querySelector(`[data-k2-key="${id}"]`) as HTMLElement;
    const at = (x: number, y: number) => ({
      touches: [{ clientX: x, clientY: y }],
      changedTouches: [{ clientX: x, clientY: y }],
    });
    // One sideways pan the way WebKit delivers it: the pointer is
    // cancelled once the strip starts scrolling, and no click follows.
    const pan = (el: HTMLElement, from: number, to: number) => {
      const y = 700;
      fireEvent.pointerDown(el, { pointerId: 1, clientX: from, clientY: y });
      fireEvent.touchStart(el, at(from, y));
      const mid = from + (to - from) / 4;
      fireEvent.pointerMove(el, { pointerId: 1, clientX: mid, clientY: y + 2 });
      fireEvent.touchMove(el, at(mid, y + 2));
      fireEvent.pointerCancel(el, { pointerId: 1 });
      fireEvent.touchMove(el, at(to, y + 6));
      act(() => {
        fireEvent.touchEnd(el, { touches: [], changedTouches: [{ clientX: to, clientY: y + 6 }] });
      });
    };
    try {
      // Back toward the strip's start, from a key at the screen's left
      // edge (where the swipe-back arms).
      pan(key("paste"), 12, 160);
      // On to the keys further along, from the middle.
      pan(key("tab"), 300, 80);
      expect(blur).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(capture);
      // The page never followed the finger, and it is still the terminal.
      expect(page.style.transform).toBe("");
      expect(screen.getByTestId("zen-terminal")).toBe(page);
      expect(screen.queryByTestId("loc")).toBeNull();
    } finally {
      blur.mockRestore();
      // The mode is kept per terminal across tests: put it back.
      fireEvent.click(screen.getByRole("button", { name: "Switch to safe send" }));
    }
  });

  it("direct mode: accessory keys are glass pills, no casing around the row", () => {
    renderAt({ pathname: zenTerminalPath("t1"), state: { agent: AGENT } });
    fireEvent.click(screen.getByRole("button", { name: "Switch to direct typing" }));
    const bar = screen.getByRole("toolbar", { name: "Terminal keys" });
    const wrap = screen.getByTestId("zen-terminal-direct-bar");
    for (const el of [wrap, bar, bar.parentElement as HTMLElement]) {
      expect(el.className).not.toMatch(/k2-tile|zen-glass|border|shadow/);
    }
    for (const key of Array.from(bar.querySelectorAll("button"))) {
      expect(key.className).toMatch(/zen-glass zen-glass-pill/);
      expect(key.style.height).toBe("32px");
    }
    expect(screen.getByRole("button", { name: "Return" })).not.toBeNull();
    // Keyboard down (direct mode never auto-opens it): the pill opens it.
    expect(screen.getByRole("button", { name: "Show keyboard" })).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Hide keyboard" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Switch to safe send" }));
  });
});

describe("ZenTerminal keyboard — mobile chat kit forward play", () => {
  const vv = Object.assign(new EventTarget(), { height: window.innerHeight, offsetTop: 0 });
  beforeEach(() => {
    vv.height = window.innerHeight;
    Object.defineProperty(window, "visualViewport", { configurable: true, value: vv });
    __resetViewportForTests();
  });
  afterEach(() => {
    __resetViewportForTests();
    delete (window as unknown as Record<string, unknown>).visualViewport;
    vi.useRealTimers();
  });
  const will = (d: Record<string, unknown>) =>
    act(() => {
      (window as unknown as { __k2KeyboardWill: (d: unknown) => void }).__k2KeyboardWill(d);
    });
  const FULL = window.innerHeight;

  it("show: the composer plays up while the column (and grid) hold; one commit at the end", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    renderAt({ pathname: zenTerminalPath("t1"), state: { agent: AGENT } });
    const column = screen.getByTestId("zen-terminal-column");
    const bar = screen.getByTestId("terminal-composer-bar");
    will({ height: 336, duration: 250, curve: 7, show: true });
    expect(column.style.height).toBe(`${FULL}px`); // held: the grid does not re-fit yet
    expect(bar.style.transform).toBe("translate3d(0, -336px, 0)");
    expect(bar.style.transition).toMatch(/^transform 250ms /);
    vv.height = FULL - 336;
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(column.style.height).toBe(`${FULL - 336}px`);
    expect(bar.style.transform).toBe("");
  });

  it("hide: the grid's box is pinned at its old height during the motion, released once", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    renderAt({ pathname: zenTerminalPath("t1"), state: { agent: AGENT } });
    will({ height: 336, duration: 250, curve: 7, show: true });
    vv.height = FULL - 336;
    act(() => {
      vi.advanceTimersByTime(400);
    });
    const wrapper = screen.getByTestId("terminal-view").parentElement as HTMLElement;
    const bar = screen.getByTestId("terminal-composer-bar");
    wrapper.getBoundingClientRect = () => ({ height: 600 }) as DOMRect;
    will({ height: 0, duration: 250, curve: 7, show: false });
    expect(screen.getByTestId("zen-terminal-column").style.height).toBe(`${FULL}px`);
    expect(wrapper.style.flex).toBe("0 0 auto");
    expect(wrapper.style.height).toBe(`${600 - 336}px`);
    expect(bar.style.transform).toBe("translate3d(0, 336px, 0)");
    vv.height = FULL;
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(wrapper.style.height).toBe("");
    expect(wrapper.style.flex).not.toBe("0 0 auto");
    expect(bar.style.transform).toBe("");
  });

  it("a tap on the output closes the keyboard in safe send", () => {
    renderAt({ pathname: zenTerminalPath("t1"), state: { agent: AGENT } });
    const field = screen.getByTestId("terminal-composer-input") as HTMLTextAreaElement;
    act(() => field.focus());
    const out = screen.getByTestId("terminal-view");
    const ev = (type: string, t: number) => {
      const e = new Event(type, { bubbles: true });
      Object.defineProperty(e, "pointerId", { value: 1 });
      Object.defineProperty(e, "clientX", { value: 5 });
      Object.defineProperty(e, "clientY", { value: 5 });
      Object.defineProperty(e, "timeStamp", { value: t });
      act(() => {
        out.dispatchEvent(e);
      });
    };
    ev("pointerdown", 100);
    ev("pointerup", 160);
    expect(document.activeElement).not.toBe(field);
  });
});

describe("ZenTerminal — plain shell vs agent", () => {
  const counts = { subagents: 0, tools: 0, commands: 0 };
  const realRefresh = useZenStore.getState().refreshActivity;
  const refreshActivity = vi.fn(async () => {});
  const sess = (over: Partial<GlobalSession>): GlobalSession => ({
    workspaceName: "Aspen",
    workspaceId: "p1",
    workspaceColor: "#123456",
    agentName: "tab-1",
    terminalId: "x",
    label: "zsh",
    isMainChat: false,
    command: null,
    cwd: "/ws/aspen",
    ...over,
  });
  const toggle = () => document.querySelector('[data-k2="mode-toggle"]');
  const expectShell = () => {
    expect(toggle()).toBeNull();
    expect(screen.queryByRole("button", { name: "Switch to direct typing" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Switch to safe send" })).toBeNull();
    expect(screen.getByTestId("zen-terminal-direct-bar")).not.toBeNull();
    expect(screen.getByRole("toolbar", { name: "Terminal keys" })).not.toBeNull();
    expect(screen.queryByTestId("terminal-composer-input")).toBeNull();
  };

  beforeEach(() => {
    refreshActivity.mockClear();
    useZenStore.setState({ refreshActivity, activity: EMPTY_ACTIVITY });
    vi.mocked(getActivePresets).mockClear();
  });
  afterEach(() => {
    useZenStore.setState({ refreshActivity: realRefresh, activity: EMPTY_ACTIVITY });
    useWorkspacesStore.setState({ allSessions: [] });
  });

  it("a shell opens in direct typing with no mode toggle, and nothing is saved", () => {
    useWorkspacesStore.setState({ allSessions: [sess({ terminalId: "sh1", command: "/bin/zsh" })] });
    renderAt({
      pathname: zenTerminalPath("sh1"),
      state: { agent: { ...AGENT, addr: "aspen", chatTitle: "zsh" } },
    });
    expectShell();
    // Derived, not written into the user's modes.
    expect(getDirectHandles().has("s1|sh1")).toBe(false);
    // No presets read for a plain shell.
    expect(getActivePresets).not.toHaveBeenCalled();
  });

  it("a shell: a tap on the output focuses the live input, and a later tap keeps it", () => {
    useWorkspacesStore.setState({ allSessions: [sess({ terminalId: "sh3" })] });
    renderAt({ pathname: zenTerminalPath("sh3"), state: { agent: AGENT } });
    const out = screen.getByTestId("terminal-view");
    fireEvent.click(out);
    const capture = screen.getByLabelText("Terminal keyboard input");
    expect(document.activeElement).toBe(capture);
    // The kit's tap-to-dismiss stays off in direct typing.
    const ev = (type: string, t: number) => {
      const e = new Event(type, { bubbles: true });
      Object.defineProperty(e, "pointerId", { value: 1 });
      Object.defineProperty(e, "clientX", { value: 5 });
      Object.defineProperty(e, "clientY", { value: 5 });
      Object.defineProperty(e, "timeStamp", { value: t });
      act(() => {
        out.dispatchEvent(e);
      });
    };
    ev("pointerdown", 100);
    ev("pointerup", 160);
    expect(document.activeElement).toBe(capture);
  });

  it("a shell re-reads activity so a hand-started LLM can be seen", () => {
    useWorkspacesStore.setState({ allSessions: [sess({ terminalId: "sh4" })] });
    renderAt({ pathname: zenTerminalPath("sh4"), state: { agent: AGENT } });
    expect(refreshActivity).toHaveBeenCalled();
  });

  it("an agent (known LLM command) keeps the toggle and safe send", () => {
    useWorkspacesStore.setState({
      allSessions: [sess({ terminalId: "ag1", command: "claude --dangerously-skip-permissions" })],
    });
    renderAt({ pathname: zenTerminalPath("ag1"), state: { agent: AGENT } });
    expect(screen.getByRole("button", { name: "Switch to direct typing" })).not.toBeNull();
    expect(screen.getByTestId("terminal-composer-input")).not.toBeNull();
    expect(refreshActivity).not.toHaveBeenCalled();
  });

  it("a main chat keeps the toggle even with no command", () => {
    useWorkspacesStore.setState({
      allSessions: [sess({ terminalId: "ag2", isMainChat: true, agentName: "p1" })],
    });
    renderAt({ pathname: zenTerminalPath("ag2"), state: { agent: AGENT } });
    expect(screen.getByRole("button", { name: "Switch to direct typing" })).not.toBeNull();
  });

  it("unknown (not listed yet) keeps today's behaviour: toggle, safe send", () => {
    useWorkspacesStore.setState({ allSessions: [sess({ terminalId: "other" })] });
    renderAt({ pathname: zenTerminalPath("un1"), state: { agent: AGENT } });
    expect(screen.getByRole("button", { name: "Switch to direct typing" })).not.toBeNull();
    expect(screen.getByTestId("terminal-composer-input")).not.toBeNull();
  });

  it("shell → agent: the toggle appears and typing stays direct until the user switches", () => {
    useWorkspacesStore.setState({ allSessions: [sess({ terminalId: "sh2" })] });
    renderAt({ pathname: zenTerminalPath("sh2"), state: { agent: AGENT } });
    expectShell();
    act(() => {
      useZenStore.setState({
        activity: {
          byPath: {},
          bySession: { sh2: { display: "working", counts, harness: "claude" } },
        },
      });
    });
    expect(screen.getByRole("button", { name: "Switch to safe send" })).not.toBeNull();
    expect(screen.getByTestId("zen-terminal-direct-bar")).not.toBeNull();
    expect(screen.queryByTestId("terminal-composer-input")).toBeNull();
    // Now an agent: that direct is the user's remembered mode.
    expect(getDirectHandles().has("s1|sh2")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Switch to safe send" }));
    expect(screen.getByTestId("terminal-composer-input")).not.toBeNull();
    expect(getDirectHandles().has("s1|sh2")).toBe(false);
  });

  it("old server (no isMainChat, no command): the agent's Terminal button is its main chat", () => {
    const old = sess({ terminalId: "old1", agentName: "", command: null });
    delete (old as { isMainChat?: boolean }).isMainChat;
    useWorkspacesStore.setState({ allSessions: [old] });
    renderAt({
      pathname: zenTerminalPath("old1"),
      state: { agent: { ...AGENT, addr: "aspen", chatTitle: null } },
    });
    expect(screen.getByRole("button", { name: "Switch to direct typing" })).not.toBeNull();
  });

  it("old server: a drawer tab (titled) with no agent signal is a shell", () => {
    const old = sess({ terminalId: "old2", agentName: "tab-9", command: null });
    delete (old as { isMainChat?: boolean }).isMainChat;
    useWorkspacesStore.setState({ allSessions: [old] });
    renderAt({
      pathname: zenTerminalPath("old2"),
      state: { agent: { ...AGENT, addr: "aspen", chatTitle: "zsh" } },
    });
    expectShell();
  });

  it("an unknown program follows the server's presets", async () => {
    vi.mocked(getActivePresets).mockResolvedValueOnce({
      ok: true,
      data: [{ id: "c", name: "Clawg", command: "clawg --fast" }],
    } as unknown as Awaited<ReturnType<typeof getActivePresets>>);
    useWorkspacesStore.setState({ allSessions: [sess({ terminalId: "cl1", command: "clawg" })] });
    renderAt({ pathname: zenTerminalPath("cl1"), state: { agent: AGENT } });
    await waitFor(() => expect(getActivePresets).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Switch to direct typing" })).not.toBeNull()
    );
  });

  it("an unknown program that is no preset is a shell", async () => {
    useWorkspacesStore.setState({
      allSessions: [sess({ terminalId: "vi1", command: "vim notes.md" })],
    });
    renderAt({ pathname: zenTerminalPath("vi1"), state: { agent: AGENT } });
    await waitFor(() => expect(toggle()).toBeNull());
    expectShell();
  });

  it("a direct pick on an agent survives a sessions refresh (scoped prune)", () => {
    const live = sess({ terminalId: "ag3", command: "codex" });
    useWorkspacesStore.setState({ allSessions: [live] });
    renderAt({ pathname: zenTerminalPath("ag3"), state: { agent: AGENT } });
    fireEvent.click(screen.getByRole("button", { name: "Switch to direct typing" }));
    act(() => {
      useWorkspacesStore.setState({ allSessions: [{ ...live }] });
    });
    expect(screen.getByRole("button", { name: "Switch to safe send" })).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Switch to safe send" }));
  });
});
