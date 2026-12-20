// @vitest-environment jsdom
// Rows from another saved server (MS15, MS39): loaded on THAT server's
// scope with the shared row builder, keeping the last good rows on a
// failure, per-server pins / focus / hidden extras, the Q7 snapshot only
// with `daemon-activity`, and pictures (MA24) at most once a day.

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../api/client", () => ({
  getAgentList: vi.fn(),
  getCliProjectsList: vi.fn(),
  getAllSessions: vi.fn(),
  getAppSettings: vi.fn(),
  getFocusGroupsList: vi.fn(),
  getActivitySnapshot: vi.fn(),
  getProjectIcon: vi.fn(),
}));
vi.mock("../../api/projectGroups", () => ({ fetchProjectGroups: vi.fn() }));

import {
  getActivitySnapshot,
  getAgentList,
  getAllSessions,
  getAppSettings,
  getCliProjectsList,
  getFocusGroupsList,
  getProjectIcon,
} from "../../api/client";
import { fetchProjectGroups } from "../../api/projectGroups";
import { __resetScopesForTests, noteBootStatus } from "../../api/scope";
import { useServersStore } from "../../stores/servers";
import { __resetListScrollForTests, noteListScroll, settleListScroll } from "../../lib/listScroll";
import { __resetShareReadsForTests, sharePruneRequests } from "../../lib/shareReads";
import { hideSidecarAddr } from "../overlayExtras";
import { rememberSidecar } from "../sidecarRows";
import {
  __resetRemoteRowsForTests,
  forgetServerRows,
  loadServerRows,
  MAX_SERVER_LOADS,
  refreshServerSnapshot,
  rowsErrorKind,
  rowsStale,
  serverLoadsRunning,
  selectRemoteFocusGroup,
  useRemoteRows,
  ROWS_MAX_AGE_MS,
} from "./remoteRows";
import {
  __resetRemoteIconsForTests,
  ensureRemoteIcon,
  ICON_FAILURE_BACKOFF_MS,
  ICON_REFRESH_MS,
  remoteIconFor,
  useRemoteIcons,
} from "./remoteIcons";

const PROJECTS = [
  { id: "pk", name: "K2", handle: "k2", path: "/srv/k2", pinned: 1, tab_order: 0, focusGroupId: "work" },
  { id: "pd", name: "Docs", handle: "docs", path: "/srv/docs", pinned: 0, tab_order: 1, focusGroupId: "home" },
];
const AGENTS = {
  ok: true,
  agents: [
    { name: "k2", path: "/srv/k2", mode: "pod", enabled: true, live: true },
    { name: "docs", path: "/srv/docs", mode: "pod", enabled: true, live: true },
  ],
};

function okAll() {
  vi.mocked(getAgentList).mockResolvedValue({ ok: true, data: AGENTS });
  vi.mocked(getCliProjectsList).mockResolvedValue({ ok: true, data: PROJECTS });
  vi.mocked(fetchProjectGroups).mockResolvedValue({ ok: true, data: [{ id: "g1", name: "Team", memberCount: 2 }] } as never);
  vi.mocked(getAllSessions).mockResolvedValue({ ok: true, data: [] });
  vi.mocked(getAppSettings).mockResolvedValue({ ok: true, data: { focusGroupsEnabled: true, activeFocusGroupId: "work" } });
  vi.mocked(getFocusGroupsList).mockResolvedValue({
    ok: true,
    data: [
      { id: "work", name: "Work", color: null, tabOrder: 0 },
      { id: "home", name: "Home", color: null, tabOrder: 1 },
    ],
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  __resetScopesForTests();
  __resetRemoteRowsForTests();
  __resetRemoteIconsForTests();
  __resetListScrollForTests();
  useServersStore.setState({
    servers: [
      { id: "sa", nickname: "Alpha", url: "https://a.k2.dev", username: "u", rememberPassword: false },
      { id: "sb", nickname: "Bravo", url: "https://b.k2.dev", username: "u", rememberPassword: false },
    ],
    activeServerId: "sa",
    tokens: { sa: "ta", sb: "tb" },
    recovery: {},
  });
  okAll();
});

describe("S3b: at most 4 servers load at once (HM5)", () => {
  it("queues the 5th and 6th server until a slot frees, each on its own scope", async () => {
    const ids = ["s1", "s2", "s3", "s4", "s5", "s6"];
    useServersStore.setState({
      servers: [
        { id: "sa", nickname: "Alpha", url: "https://a.k2.dev", username: "u", rememberPassword: false },
        ...ids.map((id) => ({ id, nickname: id, url: `https://${id}.k2.dev`, username: "u", rememberPassword: false })),
      ],
      activeServerId: "sa",
      tokens: Object.fromEntries([["sa", "ta"], ...ids.map((id) => [id, `t-${id}`])]),
      recovery: {},
    });
    const gates = new Map<string, () => void>();
    let inFlight = 0;
    let peak = 0;
    vi.mocked(getAgentList).mockImplementation(async (scope) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise<void>((r) => gates.set((scope as { id: string }).id, r));
      inFlight -= 1;
      return { ok: true, data: AGENTS };
    });
    const all = ids.map((id) => loadServerRows(id));
    await new Promise((r) => setTimeout(r, 0));
    expect(MAX_SERVER_LOADS).toBe(4);
    expect(serverLoadsRunning()).toBe(4);
    expect([...gates.keys()]).toEqual(["s1", "s2", "s3", "s4"]);
    // Queued servers already show "Loading…" (their load has started).
    expect(useRemoteRows.getState().byServer.s5.loadStartedAt).not.toBeNull();
    gates.get("s2")!();
    await new Promise((r) => setTimeout(r, 0));
    expect([...gates.keys()]).toEqual(["s1", "s2", "s3", "s4", "s5"]);
    expect(serverLoadsRunning()).toBe(4);
    for (const id of ["s1", "s3", "s4", "s5"]) gates.get(id)!();
    await new Promise((r) => setTimeout(r, 0));
    gates.get("s6")!();
    await Promise.all(all);
    expect(peak).toBe(4);
    expect(serverLoadsRunning()).toBe(0);
    // Every server read on its own scope, never the active one.
    expect(vi.mocked(getAgentList).mock.calls.map(([sc]) => (sc as { id: string }).id).sort()).toEqual(ids);
    for (const id of ids) expect(useRemoteRows.getState().byServer[id].status).toBe("live");
  });

  it("a forgotten server frees its queued slot without reading", async () => {
    const gates: (() => void)[] = [];
    vi.mocked(getAgentList).mockImplementation(async () => {
      await new Promise<void>((r) => gates.push(r));
      return { ok: true, data: AGENTS };
    });
    useServersStore.setState({
      servers: ["sa", "s1", "s2", "s3", "s4", "s5"].map((id) => ({
        id,
        nickname: id,
        url: `https://${id}.k2.dev`,
        username: "u",
        rememberPassword: false,
      })),
      activeServerId: "sa",
      tokens: { sa: "ta", s1: "t", s2: "t", s3: "t", s4: "t", s5: "t" },
      recovery: {},
    });
    const loads = ["s1", "s2", "s3", "s4", "s5"].map((id) => loadServerRows(id));
    await new Promise((r) => setTimeout(r, 0));
    forgetServerRows("s5");
    gates.forEach((g) => g());
    await Promise.all(loads);
    expect(vi.mocked(getAgentList)).toHaveBeenCalledTimes(4);
    expect(serverLoadsRunning()).toBe(0);
    expect(useRemoteRows.getState().byServer.s5).toBeUndefined();
  });
});

describe("S3b: why a first load failed (picker section states)", () => {
  it("maps statuses like desktop listingForError", () => {
    expect(rowsErrorKind([{ ok: false, status: 401 }, { ok: false, status: 500 }])).toBe("signin");
    expect(rowsErrorKind([{ ok: false, status: 403, error: "forbidden" }])).toBe("no-access");
    expect(rowsErrorKind([{ ok: false, status: 403, error: "password_change_required" }])).toBe("signin");
    expect(rowsErrorKind([{ ok: false, error: "Could not reach server: refused" }, { ok: false }])).toBe("offline");
    expect(rowsErrorKind([{ ok: false, status: 502 }, { ok: false }])).toBe("failed");
    expect(rowsErrorKind([{ ok: true }, { ok: false, status: 500 }])).toBe("failed");
    expect(rowsErrorKind([{ ok: true }, { ok: true }])).toBe("empty");
  });

  it("an all-failed first load records its kind; a good load clears it", async () => {
    for (const fn of [getAgentList, getCliProjectsList, fetchProjectGroups, getAllSessions]) {
      vi.mocked(fn).mockResolvedValue({ ok: false, error: "Unauthorized", status: 401 } as never);
    }
    await loadServerRows("sb");
    expect(useRemoteRows.getState().byServer.sb.errorKind).toBe("signin");
    okAll();
    await loadServerRows("sb");
    expect(useRemoteRows.getState().byServer.sb.errorKind).toBe(null);
  });
});

describe("loadServerRows: the share sheet's complete reads", () => {
  it("a complete load notes every address on B, asked when the load began", async () => {
    __resetShareReadsForTests();
    await loadServerRows("sb", () => 1_800_000_000_000);
    expect(sharePruneRequests(new Set(["sb"]), 1_800_000_000_000)).toEqual([
      { server: "sb", kinds: ["agent"], keep: expect.arrayContaining(["sb|agent|k2", "sb|agent|docs"]), readAt: 1_800_000_000_000 },
    ]);
  });

  it("a load that lands after B's login changed (signed out, someone else) notes nothing", async () => {
    const changes: { tokens: Record<string, string>; user?: string }[] = [
      { tokens: { sa: "ta" } },
      { tokens: { sa: "ta", sb: "tb2" }, user: "someone" },
    ];
    for (const change of changes) {
      __resetShareReadsForTests();
      okAll();
      useServersStore.setState({
        servers: [
          { id: "sa", nickname: "Alpha", url: "https://a.k2.dev", username: "u", rememberPassword: false },
          { id: "sb", nickname: "Bravo", url: "https://b.k2.dev", username: "u", rememberPassword: false },
        ],
        tokens: { sa: "ta", sb: "tb" },
      });
      let release: () => void = () => {};
      vi.mocked(getAgentList).mockImplementation(async () => {
        await new Promise<void>((r) => (release = r));
        return { ok: true, data: AGENTS };
      });
      const load = loadServerRows("sb", () => 1_800_000_000_000);
      await new Promise((r) => setTimeout(r, 0));
      useServersStore.setState((st) => ({
        tokens: change.tokens,
        servers: st.servers.map((x) => (x.id === "sb" && change.user ? { ...x, username: change.user } : x)),
      }));
      release();
      await load;
      expect(sharePruneRequests(new Set(["sb"]), 1_800_000_000_000)).toEqual([]);
    }
  });

  it("a load whose agent or workspace list failed notes nothing (no suggestion is lost)", async () => {
    __resetShareReadsForTests();
    vi.mocked(getCliProjectsList).mockResolvedValue({ ok: false, error: "down", status: 502 });
    await loadServerRows("sb", () => 1_800_000_000_000);
    expect(sharePruneRequests(new Set(["sb"]), 1_800_000_000_000)).toEqual([]);
    okAll();
    vi.mocked(getAgentList).mockResolvedValue({ ok: false, error: "down", status: 502 });
    await loadServerRows("sb", () => 1_800_000_000_000);
    expect(sharePruneRequests(new Set(["sb"]), 1_800_000_000_000)).toEqual([]);
  });
});

describe("loadServerRows", () => {
  it("reads B's four lists on B's scope and builds rows, pins and focus", async () => {
    await loadServerRows("sb");
    for (const fn of [getAgentList, getCliProjectsList, fetchProjectGroups, getAllSessions, getAppSettings]) {
      expect((vi.mocked(fn).mock.calls[0][0] as { id: string }).id).toBe("sb");
    }
    const rows = useRemoteRows.getState().byServer.sb;
    expect(rows.status).toBe("live");
    expect(rows.agents.map((a) => a.id)).toEqual(["group:g1", "/srv/k2", "/srv/docs"]);
    expect(rows.pinnedIds).toEqual(["/srv/k2"]);
    expect([rows.focus.enabled, rows.focus.currentId]).toEqual([true, "work"]);
    expect(rows.loadStartedAt).toBe(null);
    // The active server's slice is never written here.
    expect(useRemoteRows.getState().byServer.sa).toBeUndefined();
  });

  it("uses B's own remembered sidecars and hidden extras", async () => {
    rememberSidecar("sb", { addr: "k2/3", path: "/srv/k2", name: "k2", chatTitle: "three" });
    rememberSidecar("sa", { addr: "k2/9", path: "/srv/k2", name: "k2", chatTitle: "nine" });
    hideSidecarAddr("sb", "k2/3");
    await loadServerRows("sb");
    const rows = useRemoteRows.getState().byServer.sb;
    expect(rows.agents.map((a) => a.addr)).toContain("k2/3");
    expect(rows.agents.map((a) => a.addr)).not.toContain("k2/9");
    expect(rows.hiddenAddrs).toEqual(["k2/3"]);
  });

  it("a failure keeps the last good rows (a slow or failing server never blanks)", async () => {
    await loadServerRows("sb");
    vi.mocked(getAgentList).mockRejectedValue(new Error("Could not reach server"));
    await loadServerRows("sb");
    const rows = useRemoteRows.getState().byServer.sb;
    expect([rows.status, rows.agents.length, rows.error]).toEqual(["live", 3, "Could not reach server"]);
  });

  it("a first load that fails is an error slice", async () => {
    for (const fn of [getAgentList, getCliProjectsList, fetchProjectGroups, getAllSessions]) {
      vi.mocked(fn).mockResolvedValue({ ok: false, error: "HTTP 502" } as never);
    }
    await loadServerRows("sb");
    expect(useRemoteRows.getState().byServer.sb.status).toBe("error");
  });

  it("single-flight per server; a forget drops a late answer", async () => {
    let release!: (v: unknown) => void;
    vi.mocked(getAgentList).mockReturnValue(new Promise((r) => (release = r)) as never);
    const p1 = loadServerRows("sb");
    const p2 = loadServerRows("sb");
    expect(p1).toBe(p2);
    expect(useRemoteRows.getState().byServer.sb.loadStartedAt).not.toBe(null);
    forgetServerRows("sb");
    release({ ok: true, data: AGENTS });
    await p1;
    expect(useRemoteRows.getState().byServer.sb).toBeUndefined();
  });

  it("stale after a minute, never while loading", async () => {
    expect(rowsStale(undefined, 0)).toBe(true);
    await loadServerRows("sb", () => 1_000);
    const rows = useRemoteRows.getState().byServer.sb;
    expect(rowsStale(rows, 1_000 + ROWS_MAX_AGE_MS - 1)).toBe(false);
    expect(rowsStale(rows, 1_000 + ROWS_MAX_AGE_MS)).toBe(true);
    expect(rowsStale({ ...rows, loadStartedAt: 5 }, 10 ** 9)).toBe(false);
  });

  it("the focus pick for B is this device's, kept per server", async () => {
    await loadServerRows("sb");
    selectRemoteFocusGroup("sb", "home");
    expect(useRemoteRows.getState().byServer.sb.focus.currentId).toBe("home");
    expect(localStorage.getItem("zen.focusGroup.sb")).toBe("home");
    expect(localStorage.getItem("zen.focusGroup.sa")).toBe(null);
    selectRemoteFocusGroup("sb", "nope");
    expect(useRemoteRows.getState().byServer.sb.focus.currentId).toBe("home");
  });
});

describe("refreshServerSnapshot (Q7)", () => {
  it("only for a server whose /boot-status lists daemon-activity", async () => {
    await refreshServerSnapshot("sb");
    expect(getActivitySnapshot).not.toHaveBeenCalled();
    noteBootStatus("sb", { version: "0.45.3", features: ["daemon-activity"] });
    vi.mocked(getActivitySnapshot).mockResolvedValue({
      ok: true,
      data: {
        rows: [
          {
            sessionId: "t1",
            agentName: "k2",
            workspacePath: "/srv/k2",
            display: "working",
            counts: { subagents: 1, tools: 2, commands: 0 },
          },
        ],
        workspaces: [],
      },
    });
    await refreshServerSnapshot("sb");
    expect((vi.mocked(getActivitySnapshot).mock.calls[0][0] as { id: string }).id).toBe("sb");
    expect(Object.keys(useRemoteRows.getState().byServer.sb.activity.bySession)).toEqual(["t1"]);
  });
});

describe("refreshServerSnapshot: what the list draws, when it is still", () => {
  const body = (display: string, tools: number) => ({
    ok: true as const,
    data: {
      rows: [
        { sessionId: "t1", agentName: "k2", workspacePath: "/srv/k2", display, counts: { subagents: 0, tools, commands: 0 } },
      ],
      workspaces: [],
    },
  });

  beforeEach(() => {
    noteBootStatus("sb", { version: "0.45.3", features: ["daemon-activity"] });
  });

  it("a counts-only change writes nothing", async () => {
    vi.mocked(getActivitySnapshot).mockResolvedValueOnce(body("working", 2));
    await refreshServerSnapshot("sb");
    const shown = useRemoteRows.getState().byServer.sb.activity;
    vi.mocked(getActivitySnapshot).mockResolvedValueOnce(body("working", 9));
    await refreshServerSnapshot("sb");
    expect(useRemoteRows.getState().byServer.sb.activity).toBe(shown);
  });

  it("holds the write while a list scrolls; the latest lands when it settles", async () => {
    vi.mocked(getActivitySnapshot).mockResolvedValueOnce(body("working", 2));
    await refreshServerSnapshot("sb");
    noteListScroll();
    vi.mocked(getActivitySnapshot).mockResolvedValueOnce(body("waiting", 2));
    await refreshServerSnapshot("sb");
    vi.mocked(getActivitySnapshot).mockResolvedValueOnce(body("idle", 2));
    await refreshServerSnapshot("sb");
    expect(useRemoteRows.getState().byServer.sb.activity.bySession.t1.display).toBe("working");
    settleListScroll();
    expect(useRemoteRows.getState().byServer.sb.activity.bySession.t1.display).toBe("idle");
  });

  it("a forgotten server's held write never brings its slot back", async () => {
    noteListScroll();
    vi.mocked(getActivitySnapshot).mockResolvedValueOnce(body("waiting", 2));
    await refreshServerSnapshot("sb");
    forgetServerRows("sb");
    settleListScroll();
    expect(useRemoteRows.getState().byServer.sb).toBeUndefined();
  });
});

describe("remote pictures (MA24)", () => {
  it("asks B's get-icon once a day, backs off 60 s after a failure", async () => {
    vi.mocked(getProjectIcon).mockResolvedValue({ ok: false, error: "HTTP 502" } as never);
    let now = 1_000;
    await ensureRemoteIcon("sb", "pk", "/srv/k2", () => now);
    expect(getProjectIcon).toHaveBeenCalledTimes(1);
    expect((vi.mocked(getProjectIcon).mock.calls[0][0] as { id: string }).id).toBe("sb");
    expect(vi.mocked(getProjectIcon).mock.calls[0].slice(1)).toEqual(["/srv/k2", "pk"]);
    now += ICON_FAILURE_BACKOFF_MS - 1;
    await ensureRemoteIcon("sb", "pk", "/srv/k2", () => now);
    expect(getProjectIcon).toHaveBeenCalledTimes(1);
    now += 1;
    vi.mocked(getProjectIcon).mockResolvedValue({ ok: true, data: { found: true, dataUrl: "data:image/png;base64,AA" } });
    await ensureRemoteIcon("sb", "pk", "/srv/k2", () => now);
    expect(remoteIconFor(useRemoteIcons.getState().icons, "sb", "pk")).toBe("data:image/png;base64,AA");
    now += ICON_REFRESH_MS - 1;
    await ensureRemoteIcon("sb", "pk", "/srv/k2", () => now);
    expect(getProjectIcon).toHaveBeenCalledTimes(2);
    // Not an image → no picture, and not asked again today.
    vi.mocked(getProjectIcon).mockResolvedValue({ ok: true, data: { found: true, dataUrl: "https://x/y.png" } });
    await ensureRemoteIcon("sb", "pd", "/srv/docs", () => now);
    expect(remoteIconFor(useRemoteIcons.getState().icons, "sb", "pd")).toBe(null);
    await ensureRemoteIcon("sb", "pd", "/srv/docs", () => now);
    expect(getProjectIcon).toHaveBeenCalledTimes(3);
  });

  it("no project id or path → never asked", async () => {
    await ensureRemoteIcon("sb", null, "/srv/k2");
    await ensureRemoteIcon("sb", "pk", "");
    expect(getProjectIcon).not.toHaveBeenCalled();
  });
});
