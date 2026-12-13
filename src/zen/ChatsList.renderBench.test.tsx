// @vitest-environment jsdom
// Render cost of the Agents list under live traffic: a 60-row list gets a
// burst of activity_changed snapshots (one agent's counts tick each time)
// and one unread change. Counts list commits, row marks drawn (each row's
// ActivityMark), IntersectionObserver rebuilds, and time. Prints one
// `LIST_BENCH {...}` line for before / after comparisons.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Profiler } from "react";
import { MemoryRouter } from "react-router-dom";

const counts = vi.hoisted(() => ({ marks: 0, ioBuilt: 0, ioObserved: 0, whens: 0 }));

// Row times are formatted in the list's own body: a count of these calls
// is a count of list body renders (times rows).
vi.mock("./threadModel", async (orig) => {
  const m = await orig<typeof import("./threadModel")>();
  return {
    ...m,
    mountainListWhen: (at: number | null) => {
      counts.whens += 1;
      return m.mountainListWhen(at);
    },
  };
});

vi.mock("./ActivityMark", async (orig) => {
  const m = await orig<typeof import("./ActivityMark")>();
  function CountedMark(p: Parameters<typeof m.ActivityMark>[0]) {
    counts.marks += 1;
    return m.ActivityMark(p);
  }
  return { ...m, ActivityMark: CountedMark };
});

vi.mock("../api/client", () => ({
  inspectProjectsSummary: vi.fn(),
  getAgentList: vi.fn(),
  getCliProjectsList: vi.fn(async () => ({ ok: false, error: "x" })),
  getProjects: vi.fn(),
  getWorkspaceResources: vi.fn(),
  getFsReadFile: vi.fn(),
  getThread: vi.fn(),
  postThread: vi.fn(),
  answerThread: vi.fn(async () => ({ ok: true, data: {} })),
  getAllSessions: vi.fn(async () => ({ ok: true, data: [] })),
  spawnSidecarSession: vi.fn(),
  uploadFsBinary: vi.fn(),
  setTabTitle: vi.fn(async () => ({ ok: true, data: { success: true } })),
  setSessionLabel: vi.fn(async () => ({ ok: true, data: { success: true } })),
  setProjectPinned: vi.fn(async () => ({ ok: true, data: {} })),
  reorderProjects: vi.fn(async () => ({ ok: true, data: {} })),
  assignFocusGroup: vi.fn(async () => ({ ok: true, data: {} })),
  createFocusGroup: vi.fn(),
  getAppSettings: vi.fn(async () => ({ ok: true, data: {} })),
  getFocusGroupsList: vi.fn(async () => ({ ok: true, data: [] })),
  createWorkspace: vi.fn(),
  getFsInfo: vi.fn(async () => ({ ok: true, data: { home: "/Users/r" } })),
  updateProjectLook: vi.fn(),
  ensurePinnedChat: vi.fn(),
}));

vi.mock("../api/projectGroups", () => ({
  fetchProjectGroups: vi.fn(async () => ({ ok: true, data: [] })),
  fetchProjectGroupMessages: vi.fn(async () => ({ ok: true, data: { messages: [], truncated: false } })),
  postProjectGroupMessage: vi.fn(),
}));

vi.mock("../lib/revive", () => ({ connectServer: vi.fn(async () => "still-valid") }));

import { useMultiServerPrefs } from "./multi/prefs";
import { useServersStore } from "../stores/servers";
import { ChatsList } from "./ChatsList";
import { useZenStore } from "./zenStore";
import { FOCUS_OFF, type ServerProject } from "./serverPins";
import { lastAtKey } from "./lastAtFetch";
import type { ActivitySnapshot } from "./agentActivity";
import { useUnreadStore } from "./unreadStore";
import { unreadKey } from "./unread";
import { mountainListWhen } from "./threadModel";

const N = 60;
const BUSY = 10;
const FRAMES = 30;

class CountingIO {
  constructor() {
    counts.ioBuilt += 1;
  }
  observe() {
    counts.ioObserved += 1;
  }
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return [];
  }
}

const agents = Array.from({ length: N }, (_, i) => ({
  id: `/w${i}`,
  name: `agent${i}`,
  initial: "A",
  path: `/w${i}`,
  addr: `agent${i}`,
  kind: "agent" as const,
}));
const projects: ServerProject[] = agents.map((a, i) => ({
  id: `p${i}`,
  name: a.name,
  path: a.path,
  handle: a.addr,
  pinned: false,
  tabOrder: N - i,
  focusGroupId: null,
}));

/** A fresh snapshot (as a parsed frame is): agent `tick % BUSY` has `tick` tools. */
function snapshot(tick: number): ActivitySnapshot {
  const bySession: ActivitySnapshot["bySession"] = {};
  for (let i = 0; i < BUSY; i++) {
    bySession[`s${i}`] = {
      display: "working",
      path: `/w${i}`,
      agentName: `agent${i}`,
      counts: { subagents: 0, tools: i === tick % BUSY ? tick + 1 : 1, commands: 0 },
    };
  }
  return { byPath: {}, bySession };
}

beforeEach(() => {
  counts.marks = 0;
  counts.ioBuilt = 0;
  counts.ioObserved = 0;
  vi.stubGlobal("IntersectionObserver", CountingIO);
  useMultiServerPrefs.setState({ multiServer: false });
  useServersStore.setState({
    servers: [{ id: "s1", nickname: "test", url: "https://example.k2.dev", username: "u", rememberPassword: false }],
    activeServerId: "s1",
    hydrated: true,
    tokens: { s1: "t" },
    recovery: { s1: "connected" },
  });
  const now = Date.now();
  const lastAtByKey: Record<string, number> = {};
  agents.forEach((a, i) => {
    // Today, this week, and older, spread over the rows.
    lastAtByKey[lastAtKey("s1", "thread", a.addr)] = now - i * 6 * 3_600_000;
  });
  useZenStore.setState({
    agentSource: "live",
    agents,
    agentError: null,
    screen: "list",
    serverProjects: projects,
    pinnedIds: [],
    hiddenSidecarAddrs: [],
    focus: FOCUS_OFF,
    focusGroupsEnabled: false,
    pinError: null,
    lastAtByKey,
    refreshActivity: vi.fn(async () => {}),
    refreshThreadPreviews: vi.fn(async () => {}),
    activity: snapshot(0),
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useZenStore.setState({ activity: { byPath: {}, bySession: {} } });
});

describe("Agents list render cost (benchmark)", () => {
  it("60 rows: a burst of activity frames and an unread change", () => {
    let commits = 0;
    let renderMs = 0;
    const onRender = (_id: string, _phase: string, actual: number) => {
      commits += 1;
      renderMs += actual;
    };
    render(
      <MemoryRouter>
        <Profiler id="list" onRender={onRender}>
          <ChatsList />
        </Profiler>
      </MemoryRouter>
    );
    expect(document.querySelectorAll("[data-agent-row]").length).toBe(N);
    const base = { commits, marks: counts.marks, io: counts.ioBuilt, observed: counts.ioObserved, ms: renderMs };

    const t0 = performance.now();
    for (let f = 1; f <= FRAMES; f++) {
      act(() => {
        useZenStore.setState({ activity: snapshot(f) });
      });
    }
    act(() => {
      useUnreadStore.getState().noteAddr("s1", "agent3", "c3");
      useUnreadStore.setState((s) => ({
        servers: {
          ...s.servers,
          s1: {
            byKey: {
              [unreadKey("thread", "c3")]: {
                kind: "thread",
                id: "c3",
                projectId: null,
                lastReadSeq: 0,
                lastSeq: 2,
                unread: 2,
                waiting: 0,
                muted: false,
                mutedUntil: null,
              },
            },
            total: 2,
            waitingTotal: 0,
            loaded: true,
          },
        },
      }));
    });
    const wall = performance.now() - t0;
    const out = {
      rows: N,
      frames: FRAMES,
      listCommits: commits - base.commits,
      rowMarkRenders: counts.marks - base.marks,
      ioRebuilds: counts.ioBuilt - base.io,
      ioObserveCalls: counts.ioObserved - base.observed,
      reactRenderMs: Math.round(renderMs - base.ms),
      wallMs: Math.round(wall),
    };
    console.log(`LIST_BENCH ${JSON.stringify(out)}`);
    expect(out.listCommits).toBeGreaterThan(0);
    // Each frame changes two rows' counts (the one that ticked, the one
    // that settled back). The rows draw no counts, so none of them draws
    // again (the store write here skips the commit's own equality check,
    // which drops count-only changes before any render); only the unread
    // row does (a little slack for its pin and mark).
    expect(out.rowMarkRenders).toBeLessThanOrEqual(4);
    expect(out.ioRebuilds).toBe(0);
  });

  it("mountainListWhen: 60 rows x 50 renders", () => {
    const now = Date.now();
    const ats = agents.map((_, i) => now - i * 6 * 3_600_000);
    const t0 = performance.now();
    let n = 0;
    for (let r = 0; r < 50; r++) for (const at of ats) n += mountainListWhen(at).length;
    const ms = performance.now() - t0;
    console.log(`WHEN_BENCH ${JSON.stringify({ calls: 50 * ats.length, totalMs: Math.round(ms), perRenderMs: +(ms / 50).toFixed(2) })}`);
    expect(n).toBeGreaterThan(0);
  });

  it("scrolling off the top and pulling down do not re-render the list", () => {
    render(
      <MemoryRouter>
        <ChatsList />
      </MemoryRouter>
    );
    const list = screen.getByTestId("chats-list");
    const blur = screen.getByTestId("chats-header-blur");
    const before = counts.whens;
    for (const top of [0, 10, 40, 400, 40, 0, 0, 30]) {
      list.scrollTop = top;
      fireEvent.scroll(list);
    }
    expect(blur.dataset.scrolled).toBe("1");
    list.scrollTop = 0;
    fireEvent.scroll(list);
    expect(blur.dataset.scrolled).toBeUndefined();
    // A pull from the top: the spinner shows, the rows don't re-render.
    fireEvent.touchStart(list, { touches: [{ clientX: 100, clientY: 100 }] });
    for (const y of [110, 130, 160, 200]) fireEvent.touchMove(list, { touches: [{ clientX: 100, clientY: y }] });
    expect(screen.getByTestId("chats-pull-refresh").dataset.state).toBe("armed");
    fireEvent.touchCancel(list, { touches: [] });
    expect(screen.queryByTestId("chats-pull-refresh")).toBeNull();
    expect(counts.whens - before).toBe(0);
  });
});
