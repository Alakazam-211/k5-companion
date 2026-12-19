// @vitest-environment jsdom
// The terminal page with the REAL TerminalView and grid socket, on a fake
// WebSocket and a fake layout: what a cold open in Drive puts on the wire
// and on the screen.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";

/** `fatal`: this device can't draw with WebGL, and says so on mount. */
const painter = vi.hoisted(() => ({ fatal: false, drawn: [] as { cols: number; text: string }[] }));
vi.mock("../kessel/webgl/webglPainter", () => ({
  createWebglPainter: () => {
    let failed: (reason: string) => void = () => {};
    return {
      onFatal: (cb: (reason: string) => void) => void (failed = cb),
      mount: () => {
        if (painter.fatal) failed("webgl2-unavailable");
      },
      setMetrics: () => {},
      render: (f: { snapshot: { cols: number; grid: { text: string }[][] } }) =>
        void painter.drawn.push({
          cols: f.snapshot.cols,
          text: f.snapshot.grid.map((r) => r.map((c) => c.text).join("")).join("\n"),
        }),
      dispose: () => {},
    };
  },
}));
const copied = vi.hoisted(() => [] as string[]);
vi.mock("../lib/clipboard", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/clipboard")>()),
  copyPlainText: vi.fn(async (text: string) => {
    copied.push(text);
    return "written" as const;
  }),
}));
vi.mock("../api/sendMessage", () => ({ sendMessageToSession: vi.fn(async () => ({ ok: true })) }));
vi.mock("../api/client", () => ({
  getCompanionCapabilities: vi.fn(async () => ({ ok: false, data: null })),
  companionTokenFor: vi.fn(() => ""),
  readTerminal: vi.fn(async () => ({ ok: false })),
  clearTerminalPin: vi.fn(async () => ({ ok: true })),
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

import * as api from "../api/client";
import { __resetDialQueueForTests } from "../api/dialQueue";
import { useServersStore } from "../stores/servers";
import { useWorkspacesStore } from "../stores/workspaces";
import { useZenStore } from "../zen/zenStore";
import { EMPTY_ACTIVITY } from "../zen/agentActivity";
import { zenTerminalPath } from "../zen/terminalJump";
import { initialClaimState, reduceClaim } from "../lib/claimState";
import { ZenTerminal } from "./ZenTerminal";

type Frame = { action: string; mode?: string; active?: boolean; cols?: number; rows?: number };

class MockWS extends EventTarget {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static all: MockWS[] = [];
  readyState = 0;
  sent: Frame[] = [];
  binaryType = "";
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onclose: ((e?: unknown) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public url: string) {
    super();
    MockWS.all.push(this);
  }
  send(data: string) {
    this.sent.push(JSON.parse(data) as Frame);
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.dispatchEvent(new Event("close"));
    this.onclose?.({ code: 1006 });
  }
}

/** The terminal's live socket (the newest grid dial). */
const grid = () => {
  const all = MockWS.all.filter((w) => w.url.includes("/sessions/grid"));
  return all[all.length - 1];
};
const open = (ws = grid()) =>
  act(() => {
    ws.readyState = 1;
    ws.dispatchEvent(new Event("open"));
    ws.onopen?.();
  });
const recv = (event: string, payload: unknown, ws = grid()) =>
  act(() => ws.onmessage?.({ data: JSON.stringify({ event, payload }) }));
const run = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const sizes = (ws = grid()) => ws.sent.filter((f) => f.cols !== undefined).map((f) => `${f.cols}x${f.rows}`);
const claims = (ws = grid()) => ws.sent.filter((f) => f.action === "set_active" && f.active);
const snapshot = (cols: number, rows: number, version: number) => ({
  paneId: "p",
  cols,
  rows,
  grid: Array.from({ length: rows }, () => [
    { text: "x".repeat(cols), fg: null, bg: null, bold: false, italic: false, underline: false, inverse: false, dim: false, strikeout: false },
  ]),
  scrollback: [],
  cursor: { row: 0, col: 0, visible: true },
  version,
  displayOffset: 0,
});
const scale = () => {
  const el = screen.getByTestId("zen-terminal-column").querySelector<HTMLElement>('[style*="scale("]');
  return el ? Number(/scale\(([\d.]+)\)/.exec(el.style.transform)?.[1]) : null;
};

/** The scale of the output the person sees; null: none is visible. */
const seen = () => {
  const layers = [...screen.getByTestId("zen-terminal-column").querySelectorAll<HTMLElement>("div")].filter((el) =>
    el.style.transform.startsWith("scale(")
  );
  const visible = layers.filter((el) => {
    for (let e: HTMLElement | null = el; e; e = e.parentElement) if (e.style.visibility === "hidden") return false;
    return true;
  });
  return visible.length ? Number(/scale\(([\d.]+)\)/.exec(visible[0].style.transform)?.[1]) : null;
};

// A phone pane of 390 x 600 usable px with a 6 x 12 px cell: 65 x 50.
const box = { w: 394, h: 604 };
let cellPx = 6;
const observers = new Set<() => void>();
const layoutChanged = () => act(() => observers.forEach((fn) => fn()));

const eye = () => screen.getByRole("button", { name: "Viewer — watch only" });
const pencil = () => screen.getByRole("button", { name: "Claimer — type and resize" });
const pressed = (el: HTMLElement) => el.getAttribute("aria-pressed") === "true";

const agent = { agentId: "/ws/alpha", name: "Alpha", initial: "A", chatTitle: null, projectPath: "/ws/alpha" };
let go: (id: string) => void = () => {};
function Nav() {
  const navigate = useNavigate();
  go = (id) => void navigate(zenTerminalPath(id), { state: { agent } });
  return null;
}
async function openPage(id = "t1") {
  const view = render(
    <MemoryRouter initialEntries={[{ pathname: zenTerminalPath(id), state: { agent } }]}>
      <Nav />
      <Routes>
        <Route path="/zen/terminal/:terminalId" element={<ZenTerminal />} />
        <Route path="*" element={<div />} />
      </Routes>
    </MemoryRouter>
  );
  await run(0);
  return view;
}

beforeEach(() => {
  vi.useFakeTimers();
  MockWS.all = [];
  copied.length = 0;
  painter.fatal = false;
  painter.drawn.length = 0;
  __resetDialQueueForTests();
  observers.clear();
  box.w = 394;
  box.h = 604;
  cellPx = 6;
  vi.stubGlobal("WebSocket", MockWS);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private cb: () => void) {}
      observe() {
        observers.add(this.cb);
      }
      unobserve() {}
      disconnect() {
        observers.delete(this.cb);
      }
    }
  );
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(() => box.w);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(() => box.h);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    () => ({ width: cellPx, height: 12, x: 0, y: 0, top: 0, left: 0, right: cellPx, bottom: 12 }) as DOMRect
  );
  vi.spyOn(console, "warn").mockImplementation(() => {});
  useServersStore.setState({
    servers: [
      { id: "s1", nickname: "test", url: "https://example.k2.dev", username: "u", rememberPassword: false },
    ],
    activeServerId: "s1",
    hydrated: true,
    tokens: { s1: "t" },
    recovery: { s1: "connected" },
  });
  useWorkspacesStore.setState({ allSessions: [], projects: [] });
  useZenStore.setState({
    agents: [],
    agentId: "",
    screen: "list",
    activity: EMPTY_ACTIVITY,
    refreshActivity: vi.fn(async () => {}),
  });
});

afterEach(() => {
  cleanup();
  delete (document as unknown as Record<string, unknown>).fonts;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("opening a terminal in Drive", () => {
  it("claims at the measured size when the socket opens; no keys, no keyboard", async () => {
    await openPage();
    expect(pressed(pencil())).toBe(true);
    expect(grid().sent).toEqual([]);
    open();
    expect(grid().sent[0]).toEqual({ action: "set_mode", mode: "claimer" });
    expect(claims()[0]).toEqual({ action: "set_active", active: true, cols: 65, rows: 50 });
    await run(1000);
    expect(new Set(sizes())).toEqual(new Set(["65x50"]));
    expect(grid().sent.some((f) => f.action === "input" || f.mode === "viewer")).toBe(false);
    expect(document.activeElement).toBe(document.body);
  });

  it("a plain shell does the same, and its live input stays unfocused", async () => {
    useWorkspacesStore.setState({
      allSessions: [
        {
          workspaceName: "Alpha",
          workspaceId: "p1",
          workspaceColor: "#123456",
          agentName: "tab-1",
          terminalId: "sh1",
          label: "zsh",
          isMainChat: false,
          command: "/bin/zsh",
          cwd: "/ws/alpha",
        },
      ],
    });
    await openPage("sh1");
    expect(screen.getByTestId("zen-terminal-direct-bar")).not.toBeNull();
    expect(pressed(pencil())).toBe(true);
    open();
    await run(1000);
    expect(new Set(sizes())).toEqual(new Set(["65x50"]));
    expect(grid().sent.some((f) => f.action === "input")).toBe(false);
    expect(document.activeElement).toBe(document.body);
  });

  it("cell metrics that arrive after the socket opened still get the claim out", async () => {
    cellPx = 0;
    await openPage();
    open();
    await run(400);
    expect(grid().sent).toEqual([{ action: "set_mode", mode: "claimer" }]);
    cellPx = 6;
    await run(40);
    expect(claims().length).toBeGreaterThan(0);
    expect(new Set(sizes())).toEqual(new Set(["65x50"]));
  });

  it("a layout that arrives late claims at once, without waiting out the re-fit", async () => {
    box.w = 0;
    box.h = 0;
    await openPage();
    open();
    await run(400);
    expect(sizes()).toEqual([]);
    box.w = 394;
    box.h = 604;
    layoutChanged();
    expect(claims()).toEqual([{ action: "set_active", active: true, cols: 65, rows: 50 }]);
  });

  it("the bundled font landing with another cell width claims again at that size", async () => {
    let landed!: (faces: unknown[]) => void;
    const face = new Promise<unknown[]>((ok) => (landed = ok));
    Object.defineProperty(document, "fonts", { configurable: true, value: { load: () => face } });
    await openPage();
    open();
    await run(400);
    expect(new Set(sizes())).toEqual(new Set(["65x50"]));
    cellPx = 10;
    landed([{}]);
    await run(20);
    expect(sizes().slice(-1)).toEqual(["39x50"]);
  });

  it("the old size isn't painted, however late it comes: the first paint is this phone's, 1:1", async () => {
    await openPage();
    open();
    await run(3000); // a slow link: the snapshot is long after the claim
    recv("snapshot", snapshot(200, 50, 1));
    await run(20);
    expect(seen()).toBeNull();
    expect(screen.queryByText(/Viewing at/)).toBeNull();
    recv("snapshot", snapshot(65, 50, 2));
    await run(20);
    expect(seen()).toBe(1);
  });

  it("a size the phone doesn't get is scaled, never cut off", async () => {
    await openPage();
    open();
    recv("snapshot", snapshot(200, 50, 1));
    await run(2000);
    expect(scale()).toBeCloseTo(390 / 1200, 3);
    expect(pressed(pencil())).toBe(true);
  });

  it("pinned by someone else: stays in Drive, sends no more sizes", async () => {
    await openPage();
    open();
    recv("pin_initial", { cols: 120, rows: 40, set_by: "owner" });
    recv("mode", { mode: "claimer", capable: true });
    recv("snapshot", snapshot(120, 40, 1));
    await run(1000);
    const before = sizes().length;
    box.h = 304;
    layoutChanged();
    await run(1000);
    expect(sizes().length).toBe(before);
    expect(pressed(pencil())).toBe(true);
    expect(scale()).toBeLessThan(1);
  });

  it("leaving the page closes the socket, which lets the size go", async () => {
    const view = await openPage();
    open();
    const ws = grid();
    view.unmount();
    expect(ws.readyState).toBe(3);
    const dials = MockWS.all.length;
    await run(6000);
    expect(MockWS.all.length).toBe(dials);
  });
});

describe("the first paint after opening", () => {
  const chip = () => screen.queryByText(/Viewing at/);
  const other = 390 / 1200; // 200 columns, scaled to this pane

  it("at this phone's size already: painted with the first frame", async () => {
    await openPage();
    open();
    recv("snapshot", snapshot(65, 50, 1));
    await run(20);
    expect(seen()).toBe(1);
  });

  it("no WebGL here, so the letters come out wider than first measured: waits for the size that fits them", async () => {
    // 411 px at 2.625 device px each: 71 columns for WebGL's whole-pixel
    // cell, 67 for the letters as the web view lays them out.
    vi.stubGlobal("devicePixelRatio", 2.625);
    box.w = 411;
    box.h = 724;
    cellPx = 6.02;
    painter.fatal = true;
    await openPage();
    open();
    expect(new Set(sizes())).toEqual(new Set(["71x60"]));
    recv("snapshot", snapshot(71, 60, 1));
    await run(20);
    expect(seen()).toBeNull();
    expect(chip()).toBeNull();
    expect(sizes().slice(-1)).toEqual(["67x60"]);
    await run(600);
    expect(seen()).toBeNull();
    expect(chip()).toBeNull();
    recv("snapshot", snapshot(67, 60, 2));
    await run(20);
    expect(seen()).toBe(1);
    expect(chip()).toBeNull();
  });

  it("the terminal's font lands after the first frame, with wider letters: waits for that size", async () => {
    let landed!: (faces: unknown[]) => void;
    const face = new Promise<unknown[]>((ok) => (landed = ok));
    Object.defineProperty(document, "fonts", { configurable: true, value: { load: () => face } });
    await openPage();
    open();
    recv("snapshot", snapshot(65, 50, 1));
    await run(50);
    expect(seen()).toBeNull();
    cellPx = 10;
    landed([{}]);
    await run(20);
    expect(sizes().slice(-1)).toEqual(["39x50"]);
    expect(seen()).toBeNull();
    recv("snapshot", snapshot(39, 50, 2));
    await run(20);
    expect(seen()).toBe(1);
  });

  it("a size that never comes: one second after the first frame it paints what there is, deltas included", async () => {
    await openPage();
    open();
    recv("snapshot", snapshot(200, 50, 1));
    await run(100);
    const { cursor } = snapshot(200, 50, 2);
    recv("delta", {
      paneId: "p", cols: 200, rows: 50, cursor, version: 2, displayOffset: 0, scrollbackAppended: [],
      damagedRows: [{ row: 3, runs: [{ text: "came meanwhile", fg: null, bg: null, bold: false, italic: false, underline: false, inverse: false, dim: false, strikeout: false }] }],
    });
    await run(800);
    expect(seen()).toBeNull();
    expect(chip()).toBeNull();
    await run(250);
    expect(seen()).toBeCloseTo(other, 3);
    expect(chip()).not.toBeNull();
    expect(painter.drawn[painter.drawn.length - 1].text).toContain("came meanwhile");
  });

  it("the socket dies after one frame: painted at the limit all the same", async () => {
    await openPage();
    open();
    recv("snapshot", snapshot(200, 50, 1));
    await run(50);
    act(() => grid().close());
    await run(1000);
    expect(seen()).toBeCloseTo(other, 3);
  });

  it.each([
    ["the eye", () => void fireEvent.click(eye())],
    ["a refused claim", () => void recv("mode", { mode: "claimer", capable: false })],
    ["a size someone pinned", () => void recv("pin_initial", { cols: 200, rows: 50, set_by: "owner" })],
  ])("%s ends the wait, or never starts one", async (_name, doIt) => {
    await openPage("t1");
    open();
    recv("snapshot", snapshot(200, 50, 1));
    await run(20);
    expect(seen()).toBeNull();
    doIt();
    expect(seen()).toBeCloseTo(other, 3);
    act(() => go("t2"));
    await run(20);
    open();
    doIt();
    recv("snapshot", snapshot(200, 50, 1));
    await run(20);
    expect(seen()).toBeCloseTo(other, 3);
  });

  it("only the first: another size, a reconnect, the eye and the pencil never hide it again", async () => {
    await openPage();
    open();
    recv("snapshot", snapshot(65, 50, 1));
    await run(20);
    recv("snapshot", snapshot(200, 50, 2));
    await run(20);
    expect(seen()).toBeCloseTo(other, 3);
    fireEvent.click(eye());
    expect(seen()).toBeCloseTo(other, 3);
    fireEvent.click(pencil());
    expect(seen()).toBeCloseTo(other, 3);
    const first = grid();
    act(() => first.close());
    await run(6000);
    expect(grid()).not.toBe(first);
    expect(seen()).toBeCloseTo(other, 3);
    open();
    recv("snapshot", snapshot(120, 50, 1));
    await run(20);
    expect(seen()).toBeCloseTo(390 / 720, 3);
  });

  it("the next terminal waits for its own, and never shows the last one's output", async () => {
    await openPage("t1");
    open();
    recv("snapshot", snapshot(65, 50, 1));
    await run(20);
    expect(seen()).toBe(1);
    act(() => go("t2"));
    expect(seen()).toBeNull();
    await run(20);
    open();
    recv("snapshot", snapshot(200, 50, 1));
    await run(20);
    expect(seen()).toBeNull();
    recv("snapshot", snapshot(65, 50, 2));
    await run(20);
    expect(seen()).toBe(1);
  });

  it("output read over HTTP is a first paint: the live grid takes over at once", async () => {
    vi.mocked(api.readTerminal).mockResolvedValue({ ok: true, data: { lines: ["over http"] } } as never);
    await openPage();
    await run(1600);
    expect(screen.getByText("over http")).not.toBeNull();
    open();
    recv("snapshot", snapshot(200, 50, 1));
    await run(20);
    expect(seen()).toBeCloseTo(other, 3);
    vi.mocked(api.readTerminal).mockResolvedValue({ ok: false } as never);
  });
});

describe("when this connection can't drive", () => {
  it("falls back to Watch, and the ack to set_mode doesn't bring Drive back", async () => {
    await openPage();
    open();
    recv("mode", { mode: "claimer", capable: false });
    await run(20);
    expect(pressed(eye())).toBe(true);
    expect(pressed(pencil())).toBe(false);
    expect(pencil()).toHaveProperty("disabled", true);
    expect(grid().sent.slice(-2)).toEqual([
      { action: "set_mode", mode: "viewer" },
      { action: "set_active", active: false },
    ]);
    const before = sizes().length;
    recv("mode", { mode: "claimer", capable: true });
    recv("mode", { mode: "viewer", capable: true });
    box.h = 304;
    layoutChanged();
    await run(1000);
    expect(pressed(eye())).toBe(true);
    expect(sizes().length).toBe(before);
  });

  it("a reconnect stays in Watch until the server says it can, then drives", async () => {
    await openPage();
    open();
    recv("mode", { mode: "claimer", capable: false });
    await run(20);
    const first = grid();
    act(() => first.close());
    await run(6000);
    expect(grid()).not.toBe(first);
    open();
    expect(grid().sent).toEqual([{ action: "set_mode", mode: "viewer" }]);
    recv("mode", { mode: "claimer", capable: true });
    await run(20);
    expect(pressed(pencil())).toBe(true);
    expect(claims().length).toBeGreaterThan(0);
  });

  it("claim state: a connection's first mode event decides, a later one can only refuse", () => {
    let s = reduceClaim(initialClaimState, { type: "mode", mode: "claimer", capable: false });
    s = reduceClaim(s, { type: "mode", mode: "claimer", capable: true });
    expect(s.capable).toBe(false);
    s = reduceClaim(s, { type: "socket_open" });
    expect(s.capable).toBe(false);
    s = reduceClaim(s, { type: "mode", mode: "claimer", capable: true });
    expect(s.capable).toBe(true);
    s = reduceClaim(s, { type: "mode", mode: "claimer", capable: false });
    expect(s.capable).toBe(false);
  });
});

describe("the eye", () => {
  it("holds across a reconnect and the app coming back", async () => {
    await openPage();
    open();
    recv("mode", { mode: "claimer", capable: true });
    fireEvent.click(eye());
    expect(pressed(eye())).toBe(true);
    expect(grid().sent.slice(-1)).toEqual([{ action: "set_active", active: false }]);
    const first = grid();
    act(() => first.close());
    await run(6000);
    expect(grid()).not.toBe(first);
    open();
    recv("mode", { mode: "claimer", capable: true });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("focus"));
    });
    layoutChanged();
    await run(1000);
    expect(pressed(eye())).toBe(true);
    expect(grid().sent).toEqual([{ action: "set_mode", mode: "viewer" }]);
  });

  it("holds when coming back gives the message field its focus event again", async () => {
    await openPage();
    open();
    const field = screen.getByTestId("terminal-composer-input") as HTMLTextAreaElement;
    act(() => field.focus());
    fireEvent.click(eye());
    // The window's own blur and focus: the field stays the active element.
    fireEvent.focusOut(field);
    expect(document.activeElement).toBe(field);
    fireEvent.focusIn(field);
    expect(pressed(eye())).toBe(true);
    // A tap into the field after a real blur still claims.
    act(() => field.blur());
    act(() => field.focus());
    expect(pressed(pencil())).toBe(true);
  });

  it("is for that terminal only: the next one opens in Drive", async () => {
    await openPage("t1");
    open();
    fireEvent.click(eye());
    const first = grid();
    act(() => go("t2"));
    await run(20);
    expect(pressed(pencil())).toBe(true);
    expect(first.readyState).toBe(3);
    expect(grid().url).toContain("session=t2");
    open();
    expect(claims()[0]).toEqual({ action: "set_active", active: true, cols: 65, rows: 50 });
    // Only the live socket spoke for it.
    const others = MockWS.all.filter((w) => w.url.includes("session=t2") && w !== grid());
    expect(others.flatMap((w) => w.sent)).toEqual([]);
  });

  it("a terminal that couldn't drive doesn't hold the next one back", async () => {
    await openPage("t1");
    open();
    recv("mode", { mode: "claimer", capable: false });
    await run(20);
    expect(pressed(eye())).toBe(true);
    act(() => go("t2"));
    await run(20);
    expect(pressed(pencil())).toBe(true);
    open();
    expect(claims().length).toBeGreaterThan(0);
  });
});

describe("a program's copy (OSC 52) and the phone's clipboard", () => {
  let n = 0;
  /** The program copies a fresh text; did the phone's clipboard take it? */
  const taken = async () => {
    const text = `copy ${++n}`;
    recv("clipboard", { text });
    await run(0);
    return copied.includes(text);
  };
  const openDriving = async (id = "t1") => {
    await openPage(id);
    open();
    recv("mode", { mode: "claimer", capable: true });
    recv("mode", { mode: "claimer", capable: true });
    recv("snapshot", snapshot(65, 50, 1));
    await run(50);
  };
  const output = () =>
    screen.getByTestId("zen-terminal-column").querySelector<HTMLElement>('[style*="scale("]')!;
  const direct = () => {
    fireEvent.click(screen.getByRole("button", { name: "Switch to direct typing" }));
    return screen.getByLabelText("Terminal keyboard input") as HTMLInputElement;
  };
  const safe = () => fireEvent.click(screen.getByRole("button", { name: "Switch to safe send" }));

  it("is dropped until the person acts: opening, waiting and reconnecting aren't acting", async () => {
    await openDriving();
    expect(pressed(pencil())).toBe(true);
    expect(await taken()).toBe(false);
    const first = grid();
    act(() => first.close());
    await run(6000);
    expect(grid()).not.toBe(first);
    open();
    recv("mode", { mode: "claimer", capable: true });
    expect(await taken()).toBe(false);
    // Nor is the app handing the field its focus back, or switching how to type.
    const field = screen.getByTestId("terminal-composer-input");
    act(() => field.focus());
    direct();
    safe();
    expect(await taken()).toBe(false);
    expect(copied).toEqual([]);
  });

  it.each([
    ["a tap on the output", () => void fireEvent.click(output())],
    ["a tap on the message field", () => void fireEvent.click(screen.getByTestId("terminal-composer-input"))],
    [
      "typing a message",
      () => void fireEvent.change(screen.getByTestId("terminal-composer-input"), { target: { value: "h" } }),
    ],
    ["a tap on the pencil", () => void fireEvent.click(pencil())],
  ])("is applied after %s", async (_name, doIt) => {
    await openDriving();
    expect(await taken()).toBe(false);
    doIt();
    expect(await taken()).toBe(true);
    expect(copied).toHaveLength(1); // the earlier one stays dropped
  });

  it("is applied after typing straight into the terminal", async () => {
    await openDriving();
    const capture = direct();
    expect(await taken()).toBe(false);
    fireEvent.keyDown(capture, { key: "Enter" });
    expect(grid().sent.slice(-1)).toEqual([{ action: "input", text: "\r" }]);
    expect(await taken()).toBe(true);
    safe();
  });

  it("is applied after a key on the strip", async () => {
    await openDriving();
    direct();
    expect(await taken()).toBe(false);
    const strip = screen.getByRole("toolbar", { name: "Terminal keys" });
    fireEvent.click(strip.querySelector('[data-k2-key="tab"]')!);
    expect(await taken()).toBe(true);
    safe();
  });

  it("the eye drops copies again, until the person drives again", async () => {
    await openDriving();
    fireEvent.click(output());
    expect(await taken()).toBe(true);
    fireEvent.click(eye());
    // Before the server has acknowledged the viewer mode, and after.
    expect(await taken()).toBe(false);
    recv("mode", { mode: "viewer", capable: true });
    expect(await taken()).toBe(false);
    fireEvent.click(pencil());
    recv("mode", { mode: "claimer", capable: true });
    expect(await taken()).toBe(true);
  });

  it("acting in one terminal doesn't count in the next", async () => {
    await openDriving("t1");
    fireEvent.click(output());
    expect(await taken()).toBe(true);
    act(() => go("t2"));
    await run(20);
    open();
    recv("mode", { mode: "claimer", capable: true });
    expect(await taken()).toBe(false);
    fireEvent.click(pencil());
    expect(await taken()).toBe(true);
  });
});
