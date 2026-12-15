import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// MA21: Zen's server is a fake scope (`zen()`), not mocked globals.
vi.mock("./zenScope", async () => (await import("../test/zenScopeMock")).zenScopeModule);

vi.mock("../api/client", () => ({
  getAgentList: vi.fn(),
  getCliProjectsList: vi.fn(),
  getWorkspaceResources: vi.fn(),
  getFsReadFile: vi.fn(),
  getThread: vi.fn(),
  postThread: vi.fn(),
  answerThread: vi.fn(),
  getAllSessions: vi.fn(async () => ({ ok: true, data: [] })),
  spawnSidecarSession: vi.fn(),
  getSidecarList: vi.fn(async () => ({ ok: false, status: 404, error: "route not found" })),
  ensureCanonicalSession: vi.fn(),
  uploadFsBinary: vi.fn(),
  setTabTitle: vi.fn(async () => ({ ok: true, data: { success: true } })),
  setSessionLabel: vi.fn(async () => ({ ok: true, data: { success: true } })),
}));

vi.mock("../api/projectGroups", () => ({
  fetchProjectGroupResources: vi.fn(async () => ({ ok: true, data: { docs: [] } })),
  fetchProjectGroups: vi.fn(async () => ({ ok: true, data: [] })),
  fetchProjectGroupMessages: vi.fn(async () => ({
    ok: true,
    data: { messages: [], truncated: false },
  })),
  postProjectGroupMessage: vi.fn(),
}));

import {
  getAgentList,
  getAllSessions,
  getCliProjectsList,
  getWorkspaceResources,
  getFsReadFile,
  getThread,
  postThread,
  answerThread,
  ensureCanonicalSession,
  setSessionLabel,
  setTabTitle,
  spawnSidecarSession,
  getSidecarList,
} from "../api/client";
import { SIDECAR_STORAGE_KEY, readRememberedSidecars, rememberSidecar } from "./sidecarRows";
import {
  fetchProjectGroupMessages,
  fetchProjectGroupResources,
  fetchProjectGroups,
  postProjectGroupMessage,
} from "../api/projectGroups";
import { JOIN_NO_AGENT, JOIN_NO_PROJECT } from "./agentRow";
import { resetLastAtQueue } from "./lastAtFetch";
import { STUB_AGENTS, STUB_FILES } from "./stubData";
import { resetThreadPreviewQueue, useZenStore } from "./zenStore";
import { NO_WORKSPACE_PATH, PATH_NOT_OWNED } from "./workspacePath";
import { fakeScope } from "../test/fakeScope";
import { setZenScope, zen } from "../test/zenScopeMock";
import { setChatCacheForTests } from "./chatCache";
import { __resetListCacheForTests, writeListCache } from "./listCache";

// A fresh fake server per test (was: getActiveServer / getToken mocks).
beforeEach(() => {
  __resetListCacheForTests();
  setZenScope(fakeScope({ id: "s1", username: "", token: "" }));
  setChatCacheForTests(null);
});


function liveAt(path: string, id = "ag") {
  return {
    agentSource: "live" as const,
    agentId: id,
    agents: [
      { id, name: id, initial: "A", path, addr: null as string | null },
    ],
  };
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((ok, err) => {
    resolve = ok;
    reject = err;
  });
  return { promise, resolve, reject };
}

function dir(name: string, path: string) {
  return {
    ok: true as const,
    data: { ok: true, docs: [{ fileName: name, filePath: path, addedAt: 1, missing: false }] },
  };
}

function reset() {
  useZenStore.setState({
    agentSource: "stub",
    fileSource: "stub",
    agents: STUB_AGENTS,
    files: STUB_FILES,
    agentError: null,
    fileError: null,
    filesGen: 0,
    screen: "list",
    agentId: STUB_AGENTS[0].id,
    filesOpen: true,
    openFileIds: [],
    focusId: null,
    fileReturn: "chat",
    lastAtByKey: {},
    pinnedIds: [],
    threadConversationId: null,
    threadAddr: null,
    threadGroupId: null,
    thread: [],
  });
}

describe("signed-in hydrate never exposes the stub catalogue", () => {
  beforeEach(() => {
    reset();
    zen().setToken("tok");
    vi.mocked(getAgentList).mockReset();
    vi.mocked(getCliProjectsList).mockReset();
    vi.mocked(getCliProjectsList).mockResolvedValue({ ok: true, data: [] });
    vi.mocked(getAllSessions).mockReset();
    vi.mocked(getAllSessions).mockResolvedValue({ ok: true, data: [] });
    vi.mocked(spawnSidecarSession).mockReset();
    vi.mocked(fetchProjectGroups).mockReset();
    vi.mocked(fetchProjectGroups).mockResolvedValue({ ok: true, data: [] });
    vi.mocked(fetchProjectGroupMessages).mockReset();
    vi.mocked(fetchProjectGroupMessages).mockResolvedValue({
      ok: true,
      data: { messages: [], truncated: false },
    });
    vi.mocked(postProjectGroupMessage).mockReset();
    vi.mocked(getWorkspaceResources).mockReset();
    vi.mocked(getThread).mockReset();
    vi.mocked(getThread).mockResolvedValue({ ok: true, data: { items: [] } });
  });

  it("does not install stub; joins handle from /cli/projects/list on path", async () => {
    vi.mocked(getAgentList).mockResolvedValue({
      ok: true,
      data: {
        ok: true,
        agents: [
          { enabled: true, live: false, mode: "local", name: "aspen", path: "/Users/Bob/Aspen" },
          { enabled: true, live: false, mode: "local", name: "Skin Test A", path: "/ws/skin-a" },
          { enabled: true, live: false, mode: "local", name: "K2 Companion QA", path: "/qa" },
          { enabled: true, live: false, mode: "local", name: "Orbit", path: "/orbit" },
        ],
      },
    });
    vi.mocked(getCliProjectsList).mockResolvedValue({
      ok: true,
      data: [
        { name: "aspen", handle: "aspen", path: "/Users/Bob/Aspen" },
        { name: "Skin Test A", handle: "skin-test-a", path: "/ws/skin-a" },
        { name: "K2 Companion QA", handle: "k2so-companion-qa", path: "/qa" },
        { name: "Orbit", handle: "manager-2", path: "/orbit" },
      ],
    });
    await useZenStore.getState().hydrateAgents();
    const mid = useZenStore.getState();
    expect(mid.agentSource).toBe("live");
    expect(mid.agents.map((a) => [a.name, a.addr, a.joinMiss])).toEqual([
      ["aspen", "aspen", null],
      ["Skin Test A", "skin-test-a", null],
      ["K2 Companion QA", "k2so-companion-qa", null],
      ["Orbit", "manager-2", null],
    ]);
    expect(mid.screen).toBe("list");
    expect(mid.agentError).toBeNull();
    expect(mid.agents.some((a) => a.id.startsWith("stub-"))).toBe(false);
    expect(getAgentList).toHaveBeenCalledOnce();
    expect(getCliProjectsList).toHaveBeenCalledOnce();
    expect(getThread).not.toHaveBeenCalled();
    expect(mid.agents[0]).toMatchObject({
      name: "aspen",
      mode: "local",
      enabled: true,
      live: false,
    });
  });

  it("hydrateAgents with resumeId keeps the thread instead of flashing the list", async () => {
    vi.mocked(getAgentList).mockResolvedValue({
      ok: true,
      data: {
        ok: true,
        agents: [
          { enabled: true, live: false, mode: "local", name: "aspen", path: "/Users/Bob/Aspen" },
        ],
      },
    });
    vi.mocked(getCliProjectsList).mockResolvedValue({
      ok: true,
      data: [{ name: "aspen", handle: "aspen", path: "/Users/Bob/Aspen" }],
    });
    await useZenStore.getState().hydrateAgents({
      resumeId: "/Users/Bob/Aspen",
    });
    const s = useZenStore.getState();
    expect(s.screen).toBe("thread");
    expect(s.agentId).toBe("/Users/Bob/Aspen");
    expect(s.agentSource).toBe("live");
    // The chat's read follows a device-cache lookup (a few microtasks).
    await vi.waitFor(() => expect(getThread).toHaveBeenCalled());
  });

  it("ensureLastAt GETs thread limit=1 once and stores created_at", async () => {
    resetLastAtQueue();
    resetThreadPreviewQueue();
    useZenStore.setState({ agentSource: "live", previewByKey: {} });
    vi.mocked(getThread).mockResolvedValue({
      ok: true,
      data: {
        items: [
          {
            seq: 22,
            doc: { seq: 22, from: "bob", body: "hi", created_at: 1700000000 },
          },
        ],
      },
    });
    useZenStore.getState().ensureLastAt("s1|t:aspen");
    useZenStore.getState().ensureLastAt("s1|t:aspen");
    await vi.waitFor(() => {
      expect(useZenStore.getState().lastAtByKey["s1|t:aspen"]).toBe(1700000000);
    });
    expect(getThread).toHaveBeenCalledTimes(1);
    expect(getThread).toHaveBeenCalledWith(expect.anything(), "aspen", 1);
    // The key's server is the scope it fetched on (MA6).
    expect((vi.mocked(getThread).mock.calls[0][0] as { id: string }).id).toBe("s1");
    // The same answer feeds line two (no server feature list: per-row read).
    expect(useZenStore.getState().previewByKey["s1|t:aspen"]).toMatchObject({ text: "hi", seq: 22 });
  });

  it("a skills enumerator plus a non-array projects body is a shape error, not a rail", async () => {
    vi.mocked(getAgentList).mockResolvedValue({
      ok: true,
      data: [{ name: "k2-cli", agentType: "skill" }],
    });
    vi.mocked(getCliProjectsList).mockResolvedValue({
      ok: true,
      data: { ok: true, agents: [] },
    });
    await useZenStore.getState().hydrateAgents();
    const mid = useZenStore.getState();
    expect(mid.agentSource).toBe("error");
    expect(mid.agents).toEqual([]);
    // The first notice is shown: the agent list's, naming what came back.
    expect(mid.agentError).toMatch(/agent list came back in a form the app can't read \(a list of 1 whose first item has keys name, agentType\)/);
  });

  it("no token is the only path that installs the stub catalogue", async () => {
    zen().setToken("");
    await useZenStore.getState().hydrateAgents();
    expect(useZenStore.getState().agentSource).toBe("stub");
    expect(useZenStore.getState().agents).toEqual(STUB_AGENTS);
  });
});

describe("Workspace Resources ask only for this agent's own path", () => {
  beforeEach(() => {
    reset();
    zen().setToken("tok");
    vi.mocked(getWorkspaceResources).mockReset();
  });

  it("does not request resources for /, ~, or a handle", async () => {
    useZenStore.setState(liveAt("/"));
    await useZenStore.getState().hydrateFiles("/");
    useZenStore.setState(liveAt("~"));
    await useZenStore.getState().hydrateFiles("~");
    useZenStore.setState(liveAt("~/Aspen"));
    await useZenStore.getState().hydrateFiles("~/Aspen");
    useZenStore.setState(liveAt("aspen"));
    await useZenStore.getState().hydrateFiles("aspen");
    expect(getWorkspaceResources).not.toHaveBeenCalled();
    expect(useZenStore.getState().fileSource).toBe("error");
    expect(useZenStore.getState().files).toEqual([]);
    expect(useZenStore.getState().fileError).toBe(NO_WORKSPACE_PATH);
  });

  it("refuses a path that is not this agent's own row path", async () => {
    useZenStore.setState(liveAt("/Users/Bob/Aspen", "aspen"));
    await useZenStore.getState().hydrateFiles("/Users/Bob");
    expect(getWorkspaceResources).not.toHaveBeenCalled();
    expect(useZenStore.getState().files).toEqual([]);
    expect(useZenStore.getState().fileError).toBe(PATH_NOT_OWNED);
  });

  it("setAgent with / does not request resources", async () => {
    useZenStore.setState({
      agentSource: "live",
      agents: [
        { id: "aspen", name: "aspen", initial: "A", path: "/", addr: null },
      ],
    });
    useZenStore.getState().setAgent("aspen");
    expect(getWorkspaceResources).not.toHaveBeenCalled();
    expect(useZenStore.getState().files).toEqual([]);
    expect(useZenStore.getState().fileError).toBe(NO_WORKSPACE_PATH);
  });

  it("sends this agent's own absolute path, not path=.", async () => {
    useZenStore.setState(liveAt("/Users/Bob/Aspen", "aspen"));
    vi.mocked(getWorkspaceResources).mockResolvedValue(
      dir("AGENTS.md", "/Users/Bob/Aspen/AGENTS.md")
    );
    await useZenStore.getState().hydrateFiles("/Users/Bob/Aspen");
    expect(getWorkspaceResources).toHaveBeenCalledWith(expect.anything(), "/Users/Bob/Aspen");
    expect(useZenStore.getState().fileSource).toBe("live");
    expect(useZenStore.getState().files.map((f) => f.name)).toEqual(["AGENTS.md"]);
  });
});

describe("hydrateFiles generation token", () => {
  beforeEach(() => {
    reset();
    zen().setToken("");
    vi.mocked(getWorkspaceResources).mockReset();
  });

  it("in-flight hydrate is loading, not LIVE empty", async () => {
    const pending = deferred<ReturnType<typeof dir>>();
    vi.mocked(getWorkspaceResources).mockImplementationOnce(() => pending.promise);
    useZenStore.setState({
      ...liveAt("/ws-new"),
      fileSource: "live",
      files: [{ id: "/old/a.txt", name: "a.txt", body: "" }],
    });
    const p = useZenStore.getState().hydrateFiles("/ws-new");
    const mid = useZenStore.getState();
    expect(mid.files).toEqual([]);
    expect(mid.fileSource).toBe("loading");
    pending.resolve(dir("b.txt", "/ws-new/b.txt"));
    await p;
    expect(useZenStore.getState().fileSource).toBe("live");
    expect(useZenStore.getState().files.map((f) => f.name)).toEqual(["b.txt"]);
  });

  it("drops a slower older resources read so the later agent wins", async () => {
    const first = deferred<ReturnType<typeof dir>>();
    const second = deferred<ReturnType<typeof dir>>();
    vi.mocked(getWorkspaceResources)
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);

    useZenStore.setState({
      agentSource: "live",
      agentId: "a",
      agents: [
        { id: "a", name: "a", initial: "A", path: "/ws-a", addr: null },
        { id: "b", name: "b", initial: "B", path: "/ws-b", addr: null },
      ],
    });
    const p1 = useZenStore.getState().hydrateFiles("/ws-a");
    useZenStore.setState({ agentId: "b" });
    const p2 = useZenStore.getState().hydrateFiles("/ws-b");

    second.resolve(dir("from-b.txt", "/ws-b/from-b.txt"));
    await p2;
    first.resolve(dir("from-a.txt", "/ws-a/from-a.txt"));
    await p1;

    const s = useZenStore.getState();
    expect(s.files.map((f) => f.name)).toEqual(["from-b.txt"]);
    expect(s.fileSource).toBe("live");
    expect(s.filesGen).toBe(2);
  });

  it("also drops an older success that arrives before the newer one resolves", async () => {
    const first = deferred<ReturnType<typeof dir>>();
    const second = deferred<ReturnType<typeof dir>>();
    vi.mocked(getWorkspaceResources)
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);

    useZenStore.setState({
      agentSource: "live",
      agentId: "a",
      agents: [
        { id: "a", name: "a", initial: "A", path: "/ws-a", addr: null },
        { id: "b", name: "b", initial: "B", path: "/ws-b", addr: null },
      ],
    });
    const p1 = useZenStore.getState().hydrateFiles("/ws-a");
    useZenStore.setState({ agentId: "b" });
    const p2 = useZenStore.getState().hydrateFiles("/ws-b");

    first.resolve(dir("from-a.txt", "/ws-a/from-a.txt"));
    await Promise.resolve();
    expect(useZenStore.getState().files).toEqual([]);

    second.resolve(dir("from-b.txt", "/ws-b/from-b.txt"));
    await Promise.all([p1, p2]);
    expect(useZenStore.getState().files.map((f) => f.name)).toEqual(["from-b.txt"]);
  });
});

describe("live failure never shows the stub catalog", () => {
  beforeEach(() => {
    reset();
    zen().setToken("tok");
    vi.mocked(getWorkspaceResources).mockReset();
    vi.mocked(getThread).mockReset();
    vi.mocked(getThread).mockResolvedValue({ ok: true, data: { items: [] } });
    vi.mocked(getAllSessions).mockReset();
    vi.mocked(getAllSessions).mockResolvedValue({ ok: true, data: [] });
  });

  it("resources fail → empty files + error, not STUB_FILES", async () => {
    useZenStore.setState({
      ...liveAt("/ws", "alpha"),
      agents: [{ id: "alpha", name: "alpha", initial: "A", path: "/ws" }],
    });
    vi.mocked(getWorkspaceResources).mockResolvedValue({
      ok: false,
      error: "HTTP 500",
      status: 500,
    });
    await useZenStore.getState().hydrateFiles("/ws");
    const s = useZenStore.getState();
    expect(s.fileSource).toBe("error");
    expect(s.files).toEqual([]);
    expect(s.fileError).toMatch(/HTTP 500/);
    expect(s.files).not.toBe(STUB_FILES);
  });

  it("signed-in list is empty and honest, not STUB_AGENTS", async () => {
    vi.mocked(getAgentList).mockResolvedValue({
      ok: false,
      error: "GET /cli/agent/list failed",
    });
    vi.mocked(getCliProjectsList).mockResolvedValue({
      ok: false,
      error: "GET /cli/projects/list failed",
    });
    await useZenStore.getState().hydrateAgents();
    const s = useZenStore.getState();
    expect(s.agentSource).toBe("error");
    expect(s.agents).toEqual([]);
    expect(s.files).toEqual([]);
    expect(s.fileSource).toBe("error");
    expect(s.agentError).toMatch(/agent\/list/);
    expect(s.agents).not.toBe(STUB_AGENTS);
  });

  it("agent-only path stays on the list as not chattable", async () => {
    vi.mocked(getAgentList).mockResolvedValue({
      ok: true,
      data: {
        ok: true,
        agents: [{ name: "aspen", path: "/Users/Bob/Aspen" }],
      },
    });
    vi.mocked(getCliProjectsList).mockResolvedValue({ ok: true, data: [] });
    await useZenStore.getState().hydrateAgents();
    const s = useZenStore.getState();
    expect(s.agentSource).toBe("live");
    expect(s.agents).toHaveLength(1);
    expect(s.agents[0].name).toBe("aspen");
    expect(s.agents[0].addr).toBeNull();
    expect(s.agents[0].joinMiss).toBe(JOIN_NO_PROJECT);
  });

  it("project-only path stays on the list as not chattable and does not use its handle", async () => {
    vi.mocked(getAgentList).mockResolvedValue({
      ok: true,
      data: { ok: true, agents: [] },
    });
    vi.mocked(getCliProjectsList).mockResolvedValue({
      ok: true,
      data: [
        { name: "Skin Test A", handle: "skin-test-a", path: "/ws/skin-a" },
      ],
    });
    await useZenStore.getState().hydrateAgents();
    const s = useZenStore.getState();
    expect(s.agentSource).toBe("live");
    expect(s.agents).toHaveLength(1);
    expect(s.agents[0].name).toBe("Skin Test A");
    expect(s.agents[0].addr).toBeNull();
    expect(s.agents[0].joinMiss).toBe(JOIN_NO_AGENT);
  });

  it("matching names with different paths do not transfer a handle", async () => {
    vi.mocked(getAgentList).mockResolvedValue({
      ok: true,
      data: {
        ok: true,
        agents: [{ name: "Orbit", path: "/Users/Bob/AI Projects/Orbit" }],
      },
    });
    vi.mocked(getCliProjectsList).mockResolvedValue({
      ok: true,
      data: [{ name: "Orbit", handle: "manager-2", path: "/not/orbit" }],
    });
    await useZenStore.getState().hydrateAgents();
    const s = useZenStore.getState();
    expect(s.agents).toHaveLength(2);
    expect(s.agents.every((a) => a.addr == null)).toBe(true);
    expect(s.agents.map((a) => a.joinMiss)).toEqual([JOIN_NO_PROJECT, JOIN_NO_AGENT]);
  });

  it("no token still uses the labelled stub catalog", async () => {
    zen().setToken("");
    await useZenStore.getState().hydrateAgents();
    const s = useZenStore.getState();
    expect(s.agentSource).toBe("stub");
    expect(s.fileSource).toBe("stub");
    expect(s.agents).toEqual(STUB_AGENTS);
    expect(s.files).toEqual(STUB_FILES);
  });
});

describe("hydrateThread", () => {
  beforeEach(() => {
    reset();
    vi.mocked(getThread).mockReset();
  });

  it("loads Skin-shaped items as live bubbles", async () => {
    useZenStore.setState({ agentSource: "live", agentId: "k2so-Skin-Test-A" });
    vi.mocked(getThread).mockResolvedValue({
      ok: true,
      data: {
        conversation_id: "conv-skin-a",
        items: [
          {
            id: "m1",
            seq: 1,
            doc: { from: "k2so-Skin-Test-A", body: "hello", created_at: 1759198521 },
          },
        ],
      },
    });
    await useZenStore.getState().hydrateThread("k2so-Skin-Test-A");
    const s = useZenStore.getState();
    expect(s.threadSource).toBe("live");
    expect(s.thread.map((m) => m.text)).toEqual(["hello"]);
    expect(s.threadConversationId).toBe("conv-skin-a");
    expect(vi.mocked(getThread).mock.calls[0][1]).toBe("k2so-Skin-Test-A");
  });

  it("thread fail is error + empty, never stub copy", async () => {
    useZenStore.setState({ agentSource: "live", agentId: "alpha", thread: [] });
    vi.mocked(getThread).mockResolvedValue({ ok: false, error: "thread failed" });
    await useZenStore.getState().hydrateThread("alpha");
    const s = useZenStore.getState();
    expect(s.threadSource).toBe("error");
    expect(s.thread).toEqual([]);
    expect(s.threadError).toMatch(/thread failed/);
  });

  it("ingestThreadRaw appends an unseen socket item", async () => {
    useZenStore.setState({ agentSource: "live", agentId: "aspen" });
    vi.mocked(getThread).mockResolvedValue({
      ok: true,
      data: {
        conversation_id: "conv-a",
        items: [
          { id: "a", seq: 1, doc: { from: "aspen", body: "old", created_at: 1 } },
        ],
      },
    });
    await useZenStore.getState().hydrateThread("aspen");
    useZenStore.getState().ingestThreadRaw({
      id: "b",
      seq: 2,
      doc: { from: "aspen", body: "live", created_at: 2 },
    });
    expect(useZenStore.getState().thread.map((m) => m.id)).toEqual(["a", "b"]);
  });

  it("refreshOpenThread merges without wiping the open thread", async () => {
    useZenStore.setState({ agentSource: "live", agentId: "aspen" });
    vi.mocked(getThread).mockResolvedValueOnce({
      ok: true,
      data: {
        conversation_id: "conv-a",
        items: [
          { id: "a", seq: 1, doc: { from: "aspen", body: "old", created_at: 1 } },
        ],
      },
    });
    await useZenStore.getState().hydrateThread("aspen");
    const shown = useZenStore.getState().thread;
    vi.mocked(getThread).mockResolvedValueOnce({
      ok: true,
      data: {
        conversation_id: "conv-a",
        items: [
          { id: "a", seq: 1, doc: { from: "aspen", body: "old", created_at: 1 } },
          { id: "b", seq: 2, doc: { from: "aspen", body: "new", created_at: 2 } },
        ],
      },
    });
    await useZenStore.getState().refreshOpenThread();
    const s = useZenStore.getState();
    expect(s.threadSource).toBe("live");
    expect(s.thread.map((m) => m.id)).toEqual(["a", "b"]);
    expect(s.thread[0]).toBe(shown[0]);
    expect(s.threadConversationId).toBe("conv-a");
  });

  it("refreshOpenThread keeps the thread when GET fails", async () => {
    useZenStore.setState({ agentSource: "live", agentId: "aspen" });
    vi.mocked(getThread).mockResolvedValueOnce({
      ok: true,
      data: {
        conversation_id: "conv-a",
        items: [
          { id: "a", seq: 1, doc: { from: "aspen", body: "old", created_at: 1 } },
        ],
      },
    });
    await useZenStore.getState().hydrateThread("aspen");
    vi.mocked(getThread).mockResolvedValueOnce({ ok: false, error: "down" });
    await useZenStore.getState().refreshOpenThread();
    const s = useZenStore.getState();
    expect(s.threadSource).toBe("live");
    expect(s.thread.map((m) => m.id)).toEqual(["a"]);
  });
});

describe("hydrateAgents stays off /cli/skin/agents until owner content is counted", () => {
  beforeEach(() => {
    reset();
    zen().setToken("tok");
    vi.mocked(getWorkspaceResources).mockReset();
    vi.mocked(getThread).mockReset();
    vi.mocked(getThread).mockResolvedValue({ ok: true, data: { items: [] } });
    vi.mocked(postThread).mockReset();
    zen().setUsername("");
    vi.mocked(getAllSessions).mockReset();
    vi.mocked(getAllSessions).mockResolvedValue({ ok: true, data: [] });
    vi.mocked(spawnSidecarSession).mockReset();
  });

  it("setAgent threads the handle, never a display name", async () => {
    useZenStore.setState({
      agentSource: "live",
      agents: [
        {
          id: "skin-test-a",
          name: "Skin Test A",
          initial: "ST",
          path: "skin-test-a",
          addr: "skin-test-a",
        },
        {
          id: "NoAddr",
          name: "NoAddr",
          initial: "N",
          path: "NoAddr",
          addr: null,
        },
      ],
      agentId: "skin-test-a",
    });
    vi.mocked(getThread).mockClear();
    useZenStore.getState().setAgent("NoAddr");
    expect(vi.mocked(getThread)).not.toHaveBeenCalled();
    expect(useZenStore.getState().threadError).toBe("Not chattable");
    useZenStore.getState().setAgent("skin-test-a");
    await vi.waitFor(() =>
      expect(vi.mocked(getThread).mock.calls.map((c) => c[1])).toEqual(["skin-test-a"])
    );
  });

  it("a failed send leaves the thread unchanged and shows the wire reason", async () => {
    useZenStore.setState({
      agentSource: "live",
      threadSource: "live",
      threadAddr: "skin-test-a",
      thread: [
        {
          id: "old",
          seq: 1,
          text: "already here",
          from: "aspen",
          at: 1,
          mine: false,
          kind: "text",
          choice: null,
        },
      ],
      sendError: null,
      sending: false,
    });
    vi.mocked(postThread).mockResolvedValue({
      ok: false,
      error: "unknown overlay addr 'nope'",
    });
    await useZenStore.getState().sendThread("hello");
    const s = useZenStore.getState();
    expect(s.thread.map((m) => m.id)).toEqual(["old"]);
    expect(s.sendError).toMatch(/unknown overlay addr/);
    expect(s.sending).toBe(false);
    expect(getThread).not.toHaveBeenCalled();
  });

  it("POSTs to a live room that is not a named test addr", async () => {
    zen().setId("s"); zen().setUsername("bob");
    useZenStore.setState({
      agentSource: "live",
      threadSource: "live",
      threadAddr: "aspen",
      thread: [],
      sendError: null,
      sending: false,
    });
    vi.mocked(postThread).mockResolvedValue({
      ok: true,
      data: { id: "n1", seq: 40, body: "hello" },
    });
    vi.mocked(getThread).mockResolvedValue({
      ok: true,
      data: {
        items: [
          {
            id: "n1",
            seq: 40,
            doc: { id: "n1", from: "bob", body: "hello", created_at: 3 },
          },
        ],
      },
    });
    await useZenStore.getState().sendThread("hello");
    const s = useZenStore.getState();
    expect(postThread).toHaveBeenCalledWith(expect.anything(), "aspen", "hello");
    expect(s.sendError).toBeNull();
    expect(s.thread.map((m) => m.id)).toEqual(["n1"]);
    expect(s.sending).toBe(false);
  });

  it("does not fall back when via=compose is refused", async () => {
    useZenStore.setState({
      agentSource: "live",
      threadSource: "live",
      threadAddr: "k2so-companion-qa",
      thread: [],
      sendError: null,
    });
    vi.mocked(postThread).mockResolvedValue({
      ok: false,
      error: "skin tokens cannot use via=compose",
    });
    await useZenStore.getState().sendThread("hello");
    const s = useZenStore.getState();
    expect(s.thread).toEqual([]);
    expect(s.sendError).toBe("skin tokens cannot use via=compose");
    expect(s.sending).toBe(false);
    expect(getThread).not.toHaveBeenCalled();
    expect(postThread).toHaveBeenCalledTimes(1);
  });

  it("does not treat a POST ack as delivered until GET shows the id", async () => {
    useZenStore.setState({
      agentSource: "live",
      threadSource: "live",
      threadAddr: "skin-test-a",
      thread: [],
      sendError: null,
    });
    vi.mocked(postThread).mockResolvedValue({
      ok: true,
      data: { id: "ghost", seq: 9, body: "hello" },
    });
    vi.mocked(getThread).mockResolvedValue({
      ok: true,
      data: { items: [] },
    });
    await useZenStore.getState().sendThread("hello");
    const s = useZenStore.getState();
    expect(s.thread).toEqual([]);
    expect(s.sendError).toBe("sent but not on the wire");
  });

  it("does not treat a POST ack as delivered when GET shows the id as the agent", async () => {
    useZenStore.setState({
      agentSource: "live",
      threadSource: "live",
      threadAddr: "skin-test-a",
      thread: [
        {
          id: "old",
          seq: 1,
          text: "already here",
          from: "owner",
          at: 1,
          mine: true,
          kind: "text",
          choice: null,
        },
      ],
      sendError: null,
      sending: false,
    });
    vi.mocked(postThread).mockResolvedValue({
      ok: true,
      data: { id: "66fa", seq: 20, body: "hello" },
    });
    vi.mocked(getThread).mockResolvedValue({
      ok: true,
      data: {
        items: [
          {
            id: "old",
            seq: 1,
            doc: { id: "old", from: "owner", body: "already here", created_at: 1 },
          },
          {
            id: "66fa",
            seq: 20,
            doc: {
              id: "66fa",
              from: "k2so-companion-qa",
              body: "hello",
              created_at: 2,
            },
          },
        ],
      },
    });
    await useZenStore.getState().sendThread("hello");
    const s = useZenStore.getState();
    expect(s.thread.map((m) => m.id)).toEqual(["old"]);
    expect(s.sendError).toBe(
      "sent but the speaker was wrong (from='k2so-companion-qa')"
    );
    expect(s.sending).toBe(false);
  });

  it("rejects the room agent even when the signed-in username is that handle", async () => {
    zen().setId("s"); zen().setUsername("k2so-companion-qa");
    useZenStore.setState({
      agentSource: "live",
      threadSource: "live",
      threadAddr: "k2so-companion-qa",
      thread: [],
      sendError: null,
    });
    vi.mocked(postThread).mockResolvedValue({
      ok: true,
      data: { id: "66fa", seq: 20, body: "hello" },
    });
    vi.mocked(getThread).mockResolvedValue({
      ok: true,
      data: {
        items: [
          {
            id: "66fa",
            seq: 20,
            doc: {
              id: "66fa",
              from: "k2so-companion-qa",
              body: "hello",
              created_at: 2,
            },
          },
        ],
      },
    });
    await useZenStore.getState().sendThread("hello");
    const s = useZenStore.getState();
    expect(s.thread).toEqual([]);
    expect(s.sendError).toBe(
      "sent but the speaker was wrong (from='k2so-companion-qa')"
    );
  });

  it("accepts from= the signed-in username as owner authorship", async () => {
    zen().setId("s"); zen().setUsername("bob");
    useZenStore.setState({
      agentSource: "live",
      threadSource: "live",
      threadAddr: "k2so-companion-qa",
      thread: [],
      sendError: null,
    });
    vi.mocked(postThread).mockResolvedValue({
      ok: true,
      data: { id: "ok1", seq: 21, body: "hello" },
    });
    vi.mocked(getThread).mockResolvedValue({
      ok: true,
      data: {
        items: [
          {
            id: "ok1",
            seq: 21,
            doc: { id: "ok1", from: "bob", body: "hello", created_at: 1 },
          },
        ],
      },
    });
    await useZenStore.getState().sendThread("hello");
    const s = useZenStore.getState();
    expect(s.sendError).toBeNull();
    expect(s.thread.map((m) => [m.id, m.from, m.mine])).toEqual([
      ["ok1", "bob", true],
    ]);
  });

  it("appends a send only after GET returns the posted id", async () => {
    useZenStore.setState({
      agentSource: "live",
      threadSource: "live",
      threadAddr: "skin-test-a",
      thread: [],
      sendError: null,
    });
    vi.mocked(postThread).mockResolvedValue({
      ok: true,
      data: { id: "ed60", seq: 31, body: "hello" },
    });
    vi.mocked(getThread).mockResolvedValue({
      ok: true,
      data: {
        items: [
          {
            id: "ed60",
            seq: 31,
            doc: { id: "ed60", from: "owner", body: "hello", created_at: 1 },
          },
        ],
      },
    });
    await useZenStore.getState().sendThread("hello");
    const s = useZenStore.getState();
    expect(s.sendError).toBeNull();
    expect(s.thread.map((m) => [m.id, m.text, m.mine])).toEqual([
      ["ed60", "hello", true],
    ]);
  });

  it("empty text and stub do not POST", async () => {
    useZenStore.setState({
      agentSource: "stub",
      threadSource: "stub",
      threadAddr: "stub-1",
    });
    await useZenStore.getState().sendThread("   ");
    await useZenStore.getState().sendThread("hello");
    expect(postThread).not.toHaveBeenCalled();
  });

  it("loadEarlier prepends older items and keeps the ones already shown", async () => {
    useZenStore.setState({ agentSource: "live" });
    vi.mocked(getThread).mockResolvedValueOnce({
      ok: true,
      data: {
        has_more: true,
        items: [
          { id: "n", seq: 10, doc: { from: "aspen", body: "new", created_at: 2 } },
        ],
      },
    });
    await useZenStore.getState().hydrateThread("aspen");
    expect(useZenStore.getState().threadHasMore).toBe(true);
    vi.mocked(getThread).mockResolvedValueOnce({
      ok: true,
      data: {
        has_more: false,
        items: [
          { id: "o", seq: 1, doc: { from: "aspen", body: "old", created_at: 1 } },
        ],
      },
    });
    await useZenStore.getState().loadEarlier();
    expect(useZenStore.getState().thread.map((m) => m.id)).toEqual(["o", "n"]);
    expect(vi.mocked(getThread).mock.calls[1][3]).toBe(10);
    expect(useZenStore.getState().threadHasMore).toBe(false);
  });

  it("stub setAgent still loads the stub thread", async () => {
    zen().setToken("");
    await useZenStore.getState().hydrateAgents();
    useZenStore.getState().setAgent(STUB_AGENTS[1].id);
    const s = useZenStore.getState();
    expect(s.threadSource).toBe("stub");
    expect(s.threadError).toBeNull();
    expect(s.thread.length).toBeGreaterThan(0);
  });
});

const GROUP_ROW = {
  id: "pg1",
  name: "K2 Companion",
  pocWorkspaceId: null,
  pinned: false,
  color: null,
  sortOrder: 0,
  createdAt: 0,
  updatedAt: 0,
  memberCount: 3,
};

describe("OPEN 8 project groups in hydrateAgents", () => {
  beforeEach(() => {
    reset();
    zen().setToken("tok");
    vi.mocked(getAgentList).mockReset();
    vi.mocked(getCliProjectsList).mockReset();
    vi.mocked(getAllSessions).mockReset();
    vi.mocked(getAllSessions).mockResolvedValue({ ok: true, data: [] });
    vi.mocked(spawnSidecarSession).mockReset();
    vi.mocked(fetchProjectGroups).mockReset();
    vi.mocked(fetchProjectGroupMessages).mockReset();
    vi.mocked(postProjectGroupMessage).mockReset();
    vi.mocked(postThread).mockReset();
    zen().setUsername("");
  });

  it("prepends project groups ahead of agent rows", async () => {
    vi.mocked(getAgentList).mockResolvedValue({
      ok: true,
      data: {
        ok: true,
        agents: [{ name: "aspen", path: "/ws", enabled: true, live: true, mode: "custom" }],
      },
    });
    vi.mocked(getCliProjectsList).mockResolvedValue({
      ok: true,
      data: [{ name: "aspen", handle: "aspen", path: "/ws" }],
    });
    vi.mocked(fetchProjectGroups).mockResolvedValue({ ok: true, data: [GROUP_ROW] });
    await useZenStore.getState().hydrateAgents();
    const s = useZenStore.getState();
    expect(s.agentSource).toBe("live");
    expect(s.agents.map((a) => [a.id, a.kind, a.name])).toEqual([
      ["group:pg1", "group", "K2 Companion"],
      ["/ws", "agent", "aspen"],
    ]);
    expect(s.agents[0].groupId).toBe("pg1");
    expect(s.agents[0].memberCount).toBe(3);
    expect(s.agents[0].addr).toBeNull();
  });

  it("a group-only list is live, not an empty error", async () => {
    vi.mocked(getAgentList).mockResolvedValue({ ok: true, data: { ok: true, agents: [] } });
    vi.mocked(getCliProjectsList).mockResolvedValue({ ok: true, data: [] });
    vi.mocked(fetchProjectGroups).mockResolvedValue({ ok: true, data: [GROUP_ROW] });
    await useZenStore.getState().hydrateAgents();
    const s = useZenStore.getState();
    expect(s.agentSource).toBe("live");
    expect(s.agents).toHaveLength(1);
    expect(s.agents[0].kind).toBe("group");
    expect(s.agentError).toBeNull();
  });

  it("opening a project chat hydrates messages, shows no resources, and sends via project-group/msg", async () => {
    zen().setId("s1"); zen().setUsername("bob");
    vi.mocked(fetchProjectGroupMessages).mockResolvedValue({
      ok: true,
      data: {
        messages: [
          { id: "m1", groupId: "pg1", author: "owner", body: "hello", createdAt: 10 },
        ],
        truncated: false,
      },
    });
    useZenStore.setState({
      agentSource: "live",
      agents: [
        {
          id: "group:pg1",
          name: "K2 Companion",
          initial: "K",
          kind: "group",
          groupId: "pg1",
          memberCount: 3,
          addr: null,
          joinMiss: null,
        },
      ],
      threadAddr: "leftover",
      sendError: null,
    });
    useZenStore.getState().setAgent("group:pg1");
    // Files: the group's own resources (none here, so the empty note).
    await vi.waitFor(() => expect(useZenStore.getState().fileSource).toBe("live"));
    expect(useZenStore.getState().fileError).toBeNull();
    expect(useZenStore.getState().files).toEqual([]);
    expect(fetchProjectGroupResources).toHaveBeenCalledWith(expect.anything(), "pg1");
    expect(getWorkspaceResources).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(useZenStore.getState().threadSource).toBe("live"));
    expect(fetchProjectGroupMessages).toHaveBeenCalledWith(expect.anything(), "pg1", { limit: 50 });
    expect(useZenStore.getState().thread.map((m) => m.text)).toEqual(["hello"]);
    expect(useZenStore.getState().thread[0].mine).toBe(true);
    expect(useZenStore.getState().threadAddr).toBeNull();
    expect(useZenStore.getState().threadGroupId).toBe("pg1");
    vi.mocked(postProjectGroupMessage).mockResolvedValue({
      ok: true,
      data: {
        id: "m2",
        groupId: "pg1",
        author: "bob",
        body: "nope",
        createdAt: 11,
        delivered: true,
        deliveryReason: null,
        deliveredSessionId: null,
      },
    });
    await useZenStore.getState().sendThread("nope");
    expect(postThread).not.toHaveBeenCalled();
    expect(postProjectGroupMessage).toHaveBeenCalledWith(expect.anything(), "pg1", "nope");
    expect(useZenStore.getState().sendError).toBeNull();
    expect(useZenStore.getState().thread.map((m) => m.text)).toEqual(["hello", "nope"]);
  });

  it("Chat return resume clears leftover thread to loading before fetch", async () => {
    const d = deferred<{ ok: true; data: { ok: true; agents: unknown[] } }>();
    vi.mocked(getAgentList).mockReturnValue(d.promise as never);
    vi.mocked(getCliProjectsList).mockResolvedValue({ ok: true, data: [] });
    vi.mocked(fetchProjectGroups).mockResolvedValue({ ok: true, data: [] });
    useZenStore.setState({
      agentSource: "live",
      threadSource: "live",
      threadAddr: "aspen",
      thread: [
        {
          id: "stale",
          seq: 1,
          text: "STALE",
          from: "aspen",
          at: 1,
          mine: false,
          kind: "text",
          choice: null,
        },
      ],
    });
    const p = useZenStore.getState().hydrateAgents({ resumeId: "/ws" });
    expect(useZenStore.getState().threadSource).toBe("loading");
    expect(useZenStore.getState().thread).toEqual([]);
    d.resolve({ ok: true, data: { ok: true, agents: [] } });
    await p;
  });
});

describe("answerChoice", () => {
  it("POSTs the option text and marks the card answered", async () => {
    vi.mocked(answerThread).mockResolvedValue({ ok: true, data: {} });
    useZenStore.setState({
      agentSource: "live",
      threadSource: "live",
      threadAddr: "aspen",
      threadGroupId: null,
      answeringId: null,
      answerError: null,
      thread: [
        {
          id: "card-1",
          seq: 9,
          text: "",
          from: "aspen",
          at: 1,
          mine: false,
          kind: "choice",
          choice: { prompt: "Approve?", options: ["Yes", "No"], answer: null },
        },
      ],
    });
    await useZenStore.getState().answerChoice("card-1", "Yes");
    expect(answerThread).toHaveBeenCalledWith(expect.anything(), "aspen", "card-1", "Yes");
    const s = useZenStore.getState();
    expect(s.thread[0]?.choice?.answer).toBe("Yes");
    expect(s.answeringId).toBeNull();
    expect(s.answerError).toBeNull();
  });

  it("does not POST when the card is already answered", async () => {
    vi.mocked(answerThread).mockClear();
    useZenStore.setState({
      agentSource: "live",
      threadSource: "live",
      threadAddr: "aspen",
      thread: [
        {
          id: "card-1",
          seq: 9,
          text: "",
          from: "aspen",
          at: 1,
          mine: false,
          kind: "choice",
          choice: { prompt: "Approve?", options: ["Yes", "No"], answer: "Yes" },
        },
      ],
    });
    await useZenStore.getState().answerChoice("card-1", "No");
    expect(answerThread).not.toHaveBeenCalled();
  });
});

describe("sidecar rows come from the session list, not invented / 1", () => {
  const mem = new Map<string, string>();
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  beforeEach(() => {
    reset();
    mem.clear();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => {
        mem.set(k, v);
      },
      removeItem: (k: string) => {
        mem.delete(k);
      },
    });
    zen().setToken("tok");
    vi.mocked(getAgentList).mockReset();
    vi.mocked(getCliProjectsList).mockReset();
    vi.mocked(getAllSessions).mockReset();
    vi.mocked(setTabTitle).mockReset();
    vi.mocked(setSessionLabel).mockReset();
    vi.mocked(spawnSidecarSession).mockReset();
    vi.mocked(fetchProjectGroups).mockReset();
    vi.mocked(fetchProjectGroups).mockResolvedValue({ ok: true, data: [] });
    vi.mocked(getThread).mockReset();
    vi.mocked(getThread).mockResolvedValue({ ok: true, data: { items: [] } });
  });

  it("aspen/1 from the server survives hydrate with the workspace name and the session title", async () => {
    vi.mocked(getAgentList).mockResolvedValue({
      ok: true,
      data: {
        ok: true,
        agents: [
          { name: "aspen", path: "/Users/Bob/Aspen", enabled: true, live: true, mode: "custom" },
        ],
      },
    });
    vi.mocked(getCliProjectsList).mockResolvedValue({
      ok: true,
      data: [{ name: "aspen", handle: "aspen", path: "/Users/Bob/Aspen" }],
    });
    vi.mocked(getAllSessions).mockResolvedValue({
      ok: true,
      data: [
        {
          cwd: "/Users/Bob/Aspen",
          workspaceName: "aspen",
          agentName: "aspen",
          label: "main chat tab",
          isMainChat: true,
        },
        {
          cwd: "/Users/Bob/Aspen",
          workspaceName: "aspen",
          agentName: "1",
          label: "1",
          isMainChat: false,
        },
      ] as never,
    });
    await useZenStore.getState().hydrateAgents();
    const s = useZenStore.getState();
    expect(s.agentSource).toBe("live");
    const side = s.agents.find((a) => a.addr === "aspen/1");
    expect(side).toMatchObject({
      name: "aspen",
      addr: "aspen/1",
      chatTitle: "1",
      path: "/Users/Bob/Aspen",
    });
    expect(side?.name).not.toBe("aspen / 1");
    expect(s.agents.some((a) => a.addr === "aspen")).toBe(true);
  });

  it("hydrate stamps the live sidecar label over a join-derived suffix title", async () => {
    vi.mocked(getAgentList).mockResolvedValue({
      ok: true,
      data: {
        ok: true,
        agents: [
          {
            name: "Skin Test A",
            path: "/Users/Bob/AI Projects/Skin Test A",
            enabled: true,
            live: true,
            mode: "custom",
          },
        ],
      },
    });
    vi.mocked(getCliProjectsList).mockResolvedValue({
      ok: true,
      data: [
        {
          name: "Skin Test A",
          handle: "skin-test-a",
          path: "/Users/Bob/AI Projects/Skin Test A",
        },
        {
          name: "qa088",
          handle: "skin-test-a/qa088",
          path: "/Users/Bob/AI Projects/Skin Test A",
        },
      ],
    });
    vi.mocked(getAllSessions).mockResolvedValue({
      ok: true,
      data: [
        {
          cwd: "/Users/Bob/AI Projects/Skin Test A",
          workspaceName: "Skin Test A",
          agentName: "qa088",
          label: "Example Sidecar",
          isMainChat: false,
          tabId: "tab-example",
          projectId: "proj-skin",
        },
      ] as never,
    });
    await useZenStore.getState().hydrateAgents();
    const extra = useZenStore.getState().agents.find((a) => a.addr === "skin-test-a/qa088");
    expect(extra).toMatchObject({
      name: "Skin Test A",
      chatTitle: "Example Sidecar",
      tabId: "tab-example",
      projectId: "proj-skin",
    });
  });

  it("renameSidecarTitle writes the PTY label and only keeps it when GET sessions agrees", async () => {
    useZenStore.setState({
      agentSource: "live",
      agents: [
        {
          id: "/ws::skin-test-a/qa088",
          name: "Skin Test A",
          initial: "ST",
          path: "/ws",
          addr: "skin-test-a/qa088",
          chatTitle: "qa088",
          joinMiss: null,
          kind: "agent",
          tabId: "tab-qa088",
          projectId: "proj-skin",
          terminalId: "tid-qa088",
        },
      ],
    });
    const before = {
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
    };
    vi.mocked(getAllSessions)
      .mockResolvedValueOnce({ ok: true, data: [before] })
      .mockResolvedValueOnce({
        ok: true,
        data: [{ ...before, label: "Example Sidecar" }],
      });
    vi.mocked(setSessionLabel).mockResolvedValue({ ok: true, data: { success: true } });
    vi.mocked(setTabTitle).mockResolvedValue({ ok: true, data: { success: true } });
    const r = await useZenStore
      .getState()
      .renameSidecarTitle("/ws::skin-test-a/qa088", "Example Sidecar");
    expect(r).toEqual({ ok: true });
    expect(setSessionLabel).toHaveBeenCalledWith(expect.anything(), "tid-qa088", "Example Sidecar");
    expect(setTabTitle).toHaveBeenCalledWith(expect.anything(), "proj-skin", "tab-qa088", "Example Sidecar");
    expect(useZenStore.getState().agents[0]?.chatTitle).toBe("Example Sidecar");
  });

  it("renameSidecarTitle leaves the old title when GET sessions still returns it", async () => {
    useZenStore.setState({
      agentSource: "live",
      agents: [
        {
          id: "/ws::skin-test-a/qa088",
          name: "Skin Test A",
          initial: "ST",
          path: "/ws",
          addr: "skin-test-a/qa088",
          chatTitle: "qa088",
          joinMiss: null,
          kind: "agent",
          terminalId: "tid-qa088",
        },
      ],
    });
    const sess = {
      cwd: "/ws",
      workspaceName: "Skin Test A",
      workspaceId: "skin-test-a",
      workspaceColor: "#000",
      agentName: "qa088",
      terminalId: "tid-qa088",
      label: "qa088",
      isMainChat: false,
    };
    vi.mocked(getAllSessions).mockResolvedValue({ ok: true, data: [sess] });
    vi.mocked(setSessionLabel).mockResolvedValue({ ok: true, data: { success: true } });
    const r = await useZenStore
      .getState()
      .renameSidecarTitle("/ws::skin-test-a/qa088", "qa118");
    expect(r).toEqual({ ok: false, error: "K2 did not take the new name" });
    expect(useZenStore.getState().agents[0]?.chatTitle).toBe("qa088");
  });

  it("openSidecar spawns the next unused suffix and does not invent name / 1", async () => {
    useZenStore.setState({
      agentSource: "live",
      agents: [
        {
          id: "/ws",
          name: "aspen",
          initial: "A",
          path: "/ws",
          addr: "aspen",
          joinMiss: null,
          kind: "agent",
        },
        {
          id: "/ws::aspen/1",
          name: "aspen",
          initial: "A",
          path: "/ws",
          addr: "aspen/1",
          chatTitle: "1",
          joinMiss: null,
          kind: "agent",
        },
      ],
    });
    vi.mocked(spawnSidecarSession).mockResolvedValue({
      ok: true,
      data: { sessionId: "sid-2", agentName: "2" },
    });
    vi.mocked(getAgentList).mockResolvedValue({
      ok: true,
      data: {
        ok: true,
        agents: [{ name: "aspen", path: "/ws", enabled: true, live: true, mode: "custom" }],
      },
    });
    vi.mocked(getCliProjectsList).mockResolvedValue({
      ok: true,
      data: [{ name: "aspen", handle: "aspen", path: "/ws" }],
    });
    vi.mocked(getAllSessions).mockResolvedValue({
      ok: true,
      data: [
        { cwd: "/ws", agentName: "1", label: "1", isMainChat: false },
        { cwd: "/ws", agentName: "2", label: "2", isMainChat: false },
      ] as never,
    });
    const result = await useZenStore.getState().openSidecar("/ws");
    expect(result.ok).toBe(true);
    expect(spawnSidecarSession).toHaveBeenCalledWith(expect.anything(), "/ws", "2", "2");
    const s = useZenStore.getState();
    const side = s.agents.find((a) => a.addr === "aspen/2");
    expect(side).toMatchObject({ name: "aspen", addr: "aspen/2", chatTitle: "2" });
    expect(s.agents.some((a) => a.name === "aspen / 1" || a.name === "aspen / 2")).toBe(false);
    expect(s.agentId).toBe("/ws#aspen/2");
    expect(s.screen).toBe("thread");
  });

  it("openSidecar does not invent a row when spawn fails", async () => {
    useZenStore.setState({
      agentSource: "live",
      agents: [
        {
          id: "/ws",
          name: "aspen",
          initial: "A",
          path: "/ws",
          addr: "aspen",
          joinMiss: null,
          kind: "agent",
        },
      ],
    });
    vi.mocked(spawnSidecarSession).mockResolvedValue({
      ok: false,
      error: "unknown overlay addr 'aspen/1'",
    });
    const result = await useZenStore.getState().openSidecar("/ws");
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/unknown overlay addr|Could not start/i);
    expect(useZenStore.getState().agents.some((a) => a.addr === "aspen/1")).toBe(false);
  });

  it("a remembered sidecar stays on the list after the Mac tab closes", async () => {
    localStorage.setItem(
      SIDECAR_STORAGE_KEY,
      JSON.stringify([
        {
          addr: "aspen/1",
          path: "/Users/Bob/Aspen",
          name: "aspen",
          chatTitle: "1",
        },
      ])
    );
    vi.mocked(getAgentList).mockResolvedValue({
      ok: true,
      data: {
        ok: true,
        agents: [
          { name: "aspen", path: "/Users/Bob/Aspen", enabled: true, live: true, mode: "custom" },
        ],
      },
    });
    vi.mocked(getCliProjectsList).mockResolvedValue({
      ok: true,
      data: [{ name: "aspen", handle: "aspen", path: "/Users/Bob/Aspen" }],
    });
    vi.mocked(getAllSessions).mockResolvedValue({ ok: true, data: [] });
    await useZenStore.getState().hydrateAgents();
    const side = useZenStore.getState().agents.find((a) => a.addr === "aspen/1");
    expect(side).toMatchObject({
      name: "aspen",
      addr: "aspen/1",
      chatTitle: "1",
      path: "/Users/Bob/Aspen",
      hostLive: false,
    });
  });

  it("ensureSidecarHost respawns the PTY when the Mac tab is gone", async () => {
    vi.mocked(getAllSessions).mockResolvedValue({ ok: true, data: [] });
    vi.mocked(spawnSidecarSession).mockResolvedValue({
      ok: true,
      data: { sessionId: "sid-1", agentName: "1" },
    });
    const result = await useZenStore.getState().ensureSidecarHost({
      path: "/Users/Bob/Aspen",
      addr: "aspen/1",
      chatTitle: "1",
    });
    expect(spawnSidecarSession).toHaveBeenCalledWith(expect.anything(), 
      "/Users/Bob/Aspen",
      "1",
      "1"
    );
    expect(result.ok).toBe(true);
    expect(result.terminalId).toBe("sid-1");
  });

  it("ensureSidecarHost marks a remembered extra live after respawn", async () => {
    useZenStore.setState({
      agents: [
        {
          id: "/Users/Bob/Aspen::aspen/1",
          name: "aspen",
          initial: "A",
          path: "/Users/Bob/Aspen",
          addr: "aspen/1",
          joinMiss: null,
          kind: "agent",
          chatTitle: "1",
          hostLive: false,
        },
      ],
    });
    vi.mocked(getAllSessions).mockResolvedValue({ ok: true, data: [] });
    vi.mocked(spawnSidecarSession).mockResolvedValue({
      ok: true,
      data: { sessionId: "sid-1", agentName: "1" },
    });
    await useZenStore.getState().ensureSidecarHost({
      path: "/Users/Bob/Aspen",
      addr: "aspen/1",
      chatTitle: "1",
    });
    expect(useZenStore.getState().agents[0]?.hostLive).toBe(true);
  });

  it("ensureSidecarHost respawns when only the workspace main chat is live", async () => {
    vi.mocked(getAllSessions).mockResolvedValue({
      ok: true,
      data: [
        {
          cwd: "/Users/Bob/AI Projects/Skin Test A",
          workspaceName: "Skin Test A",
          workspaceId: "skin-test-a",
          workspaceColor: "#000",
          agentName: "6fe8c8c6-a207-4612-930c-efa5c8051931",
          terminalId: "main-tid",
          label: "main chat",
          isMainChat: true,
        },
      ],
    });
    vi.mocked(spawnSidecarSession).mockResolvedValue({
      ok: true,
      data: { sessionId: "qa088-tid", agentName: "qa088" },
    });
    const result = await useZenStore.getState().ensureSidecarHost({
      path: "/Users/Bob/AI Projects/Skin Test A",
      addr: "skin-test-a/qa088",
      chatTitle: "qa088",
    });
    expect(spawnSidecarSession).toHaveBeenCalledWith(expect.anything(), 
      "/Users/Bob/AI Projects/Skin Test A",
      "qa088",
      "qa088"
    );
    expect(result).toEqual({ ok: true, terminalId: "qa088-tid" });
  });

  it("ensureSidecarHost does not spawn when the host session is already live", async () => {
    vi.mocked(getAllSessions).mockResolvedValue({
      ok: true,
      data: [
        {
          cwd: "/Users/Bob/Aspen",
          workspaceName: "aspen",
          workspaceId: "aspen",
          workspaceColor: "#000",
          agentName: "1",
          terminalId: "term-1",
          label: "1",
          isMainChat: false,
        },
      ],
    });
    const result = await useZenStore.getState().ensureSidecarHost({
      path: "/Users/Bob/Aspen",
      addr: "aspen/1",
      chatTitle: "1",
    });
    expect(spawnSidecarSession).not.toHaveBeenCalled();
    expect(result).toEqual({ ok: true, terminalId: "term-1" });
  });

  it("ensureMainHost starts a main agent that isn't running and finds its terminal", async () => {
    vi.mocked(ensureCanonicalSession).mockReset();
    vi.mocked(ensureCanonicalSession).mockResolvedValue({
      ok: true,
      data: { session_id: "sid-main", reused: false },
    });
    vi.mocked(getAllSessions).mockResolvedValue({
      ok: true,
      data: [
        {
          cwd: "/Users/Bob/Aspen",
          workspaceName: "Aspen",
          workspaceId: "aspen",
          workspaceColor: "#000",
          agentName: "aspen",
          terminalId: "main-tid",
          label: "main chat",
          isMainChat: true,
        },
      ],
    });
    const result = await useZenStore.getState().ensureMainHost({
      path: "/Users/Bob/Aspen",
      addr: "aspen",
      kind: "agent",
    });
    expect(ensureCanonicalSession).toHaveBeenCalledWith(expect.anything(), "/Users/Bob/Aspen");
    expect(result).toEqual({ ok: true, terminalId: "main-tid" });
  });

  it("ensureMainHost falls back to the started session id", async () => {
    vi.mocked(ensureCanonicalSession).mockReset();
    vi.mocked(ensureCanonicalSession).mockResolvedValue({
      ok: true,
      data: { session_id: "sid-main", reused: false },
    });
    vi.mocked(getAllSessions).mockResolvedValue({ ok: true, data: [] });
    const result = await useZenStore.getState().ensureMainHost({
      path: "/Users/Bob/Aspen",
      addr: "aspen",
    });
    expect(result).toEqual({ ok: true, terminalId: "sid-main" });
  });

  it("ensureMainHost passes K2's refusal through", async () => {
    vi.mocked(ensureCanonicalSession).mockReset();
    vi.mocked(ensureCanonicalSession).mockResolvedValue({
      ok: false,
      error: "folder trust is held",
      status: 409,
    });
    const result = await useZenStore.getState().ensureMainHost({
      path: "/Users/Bob/Aspen",
      addr: "aspen",
    });
    expect(result).toEqual({ ok: false, terminalId: null, error: "folder trust is held" });
  });

  it("ensureMainHost leaves sidecars, conversations, groups and read-only rows alone", async () => {
    vi.mocked(ensureCanonicalSession).mockReset();
    const store = useZenStore.getState();
    const rows = [
      { path: "/Users/Bob/Aspen", addr: "aspen/1" },
      { path: "/Users/Bob/Aspen", addr: "6fe8c8c6-a207-4612-930c-efa5c8051931" },
      { path: "/Users/Bob/Aspen", addr: "aspen", kind: "group" as const },
      { path: "/Users/Bob/Aspen", addr: "aspen", hostLive: false },
      { path: "", addr: "aspen" },
    ];
    for (const row of rows) {
      expect(await store.ensureMainHost(row)).toEqual({ ok: true, terminalId: null });
    }
    expect(ensureCanonicalSession).not.toHaveBeenCalled();
  });

  describe("a Codex sidecar stays Codex", () => {
    const CODEX = { command: "codex", args: ["--yolo"] };
    const flush = () => new Promise((r) => setTimeout(r, 0));
    const NO_LIST = { ok: false as const, status: 404, error: "route not found" };
    beforeEach(() => {
      vi.mocked(getSidecarList).mockReset();
      vi.mocked(getSidecarList).mockResolvedValue(NO_LIST);
    });
    function listing(sidecars: Record<string, unknown>[]) {
      vi.mocked(getSidecarList).mockResolvedValue({ ok: true, data: { ok: true, sidecars } });
    }
    function sideRow(extra: Record<string, unknown> = {}) {
      return {
        id: "/ws#k2/1",
        name: "k2",
        initial: "K",
        path: "/ws",
        addr: "k2/1",
        chatTitle: "1",
        joinMiss: null,
        kind: "agent" as const,
        hostLive: false,
        ...extra,
      };
    }
    function serverLists() {
      vi.mocked(getAgentList).mockResolvedValue({
        ok: true,
        data: {
          ok: true,
          agents: [{ name: "k2", path: "/ws", enabled: true, live: true, mode: "custom" }],
        },
      });
      vi.mocked(getCliProjectsList).mockResolvedValue({
        ok: true,
        data: [{ name: "k2", handle: "k2", path: "/ws" }],
      });
    }
    function mainRow() {
      return {
        id: "/ws",
        name: "k2",
        initial: "K",
        path: "/ws",
        addr: "k2",
        joinMiss: null,
        kind: "agent" as const,
      };
    }

    it("openSidecar keeps the spawn's PTY id and launch through the list rebuild", async () => {
      useZenStore.setState({ agentSource: "live", agents: [mainRow()] });
      serverLists();
      vi.mocked(spawnSidecarSession).mockResolvedValue({
        ok: true,
        data: { sessionId: "codex-tid", agentName: "1" },
      });
      // The server lists the Codex PTY, but not under the sidecar's name.
      vi.mocked(getAllSessions).mockResolvedValue({
        ok: true,
        data: [{ cwd: "/ws", agentName: "tab-x", terminalId: "codex-tid", isMainChat: false }] as never,
      });
      const r = await useZenStore.getState().openSidecar("/ws", { launch: CODEX });
      await flush();
      expect(r).toMatchObject({ ok: true, addr: "k2/1" });
      const side = useZenStore.getState().agents.find((a) => a.addr === "k2/1");
      expect(side).toMatchObject({ terminalId: "codex-tid", launch: CODEX, hostLive: true });
      // Opening it found its own PTY: no second host.
      expect(spawnSidecarSession).toHaveBeenCalledTimes(1);
      expect(spawnSidecarSession).toHaveBeenCalledWith(expect.anything(), "/ws", "1", "1", CODEX);
      expect(readRememberedSidecars("s1").find((x) => x.addr === "k2/1")?.launch).toEqual(CODEX);
    });

    it("the server's answer names the sidecar, not the suffix the phone asked for", async () => {
      useZenStore.setState({ agentSource: "live", agents: [mainRow()] });
      serverLists();
      vi.mocked(spawnSidecarSession).mockResolvedValue({
        ok: true,
        data: { sessionId: "codex-tid", agentName: "k2/3" },
      });
      vi.mocked(getAllSessions).mockResolvedValue({ ok: true, data: [] });
      const r = await useZenStore.getState().openSidecar("/ws", { launch: CODEX });
      await flush();
      expect(r).toMatchObject({ ok: true, addr: "k2/3" });
      expect(vi.mocked(spawnSidecarSession).mock.calls[0].slice(1)).toEqual(["/ws", "1", "1", CODEX]);
      const s = useZenStore.getState();
      expect(s.agents.some((a) => a.addr === "k2/1")).toBe(false);
      const side = s.agents.find((a) => a.addr === "k2/3");
      expect(side).toMatchObject({ id: "/ws#k2/3", chatTitle: "3", launch: CODEX });
      expect(s.agentId).toBe("/ws#k2/3");
      const remembered = readRememberedSidecars("s1");
      expect(remembered.map((x) => x.addr)).toEqual(["k2/3"]);
      expect(remembered[0]).toMatchObject({ chatTitle: "3", launch: CODEX });
      // A later wake (no live PTY) uses k2/3 and Codex.
      await useZenStore.getState().ensureSidecarHost(side!);
      const calls = vi.mocked(spawnSidecarSession).mock.calls;
      expect(calls.length).toBeGreaterThan(1);
      for (const call of calls.slice(1)) {
        expect(call.slice(1)).toEqual(["/ws", "3", "3", CODEX]);
      }
    });

    it("with sidecarSpawnAddress the answer's address is used as-is, not tab-… agentName", async () => {
      zen().setFeatures(["sidecarSpawnAddress"]);
      useZenStore.setState({ agentSource: "live", agents: [mainRow()] });
      serverLists();
      vi.mocked(spawnSidecarSession).mockResolvedValue({
        ok: true,
        data: { sessionId: "pty-39", agentName: "tab-pg1", address: "k2/39" },
      });
      vi.mocked(getAllSessions).mockResolvedValue({
        ok: true,
        data: [{ cwd: "/ws", agentName: "tab-pg1", terminalId: "pty-39", isMainChat: false }] as never,
      });
      const r = await useZenStore.getState().openSidecar("/ws", { launch: CODEX });
      await flush();
      expect(r).toMatchObject({ ok: true, addr: "k2/39" });
      const s = useZenStore.getState();
      expect(s.agents.some((a) => (a.addr || "").includes("tab-"))).toBe(false);
      expect(s.agents.find((a) => a.addr === "k2/39")).toMatchObject({
        id: "/ws#k2/39",
        chatTitle: "39",
        terminalId: "pty-39",
        hostLive: true,
      });
      expect(s.agentId).toBe("/ws#k2/39");
      expect(readRememberedSidecars("s1").map((x) => x.addr)).toEqual(["k2/39"]);
      // Its own PTY is found again: never a second spawn.
      expect(spawnSidecarSession).toHaveBeenCalledTimes(1);
    });

    it("with sidecarSpawnAddress a missing or malformed address fails the open", async () => {
      zen().setFeatures(["sidecarSpawnAddress"]);
      serverLists();
      vi.mocked(getAllSessions).mockResolvedValue({ ok: true, data: [] });
      for (const data of [
        { sessionId: "pty-1", agentName: "tab-pg1" },
        { sessionId: "pty-1", agentName: "tab-pg1", address: "k2/tab-pg1" },
        { sessionId: "pty-1", agentName: "1", address: "39" },
      ]) {
        vi.mocked(spawnSidecarSession).mockReset();
        vi.mocked(spawnSidecarSession).mockResolvedValue({ ok: true, data } as never);
        useZenStore.setState({ agentSource: "live", agents: [mainRow()] });
        const r = await useZenStore.getState().openSidecar("/ws", { launch: CODEX });
        await flush();
        expect(r.ok).toBe(false);
        expect(r.error).toMatch(/did not say its address/);
        expect(useZenStore.getState().agents.map((a) => a.addr)).toEqual(["k2"]);
        expect(readRememberedSidecars("s1")).toEqual([]);
        expect(spawnSidecarSession).toHaveBeenCalledTimes(1);
      }
    });

    it("sleeping sidecars hold their numbers: k2/1 and k2/2 listed → asks for 3", async () => {
      useZenStore.setState({ agentSource: "live", agents: [mainRow()] });
      serverLists();
      listing([
        { address: "k2/1", handle: "1", harness: "codex", state: "asleep", sessionId: null },
        { address: "k2/2", handle: "2", harness: "claude", state: "live", sessionId: "pty-2" },
        { address: null, handle: null, state: "asleep" },
      ]);
      vi.mocked(getAllSessions).mockResolvedValue({ ok: true, data: [] });
      vi.mocked(spawnSidecarSession).mockResolvedValue({
        ok: true,
        data: { sessionId: "pty-3", agentName: "3" },
      });
      const r = await useZenStore.getState().openSidecar("/ws", { launch: CODEX });
      expect(r).toMatchObject({ ok: true, addr: "k2/3" });
      expect(vi.mocked(spawnSidecarSession).mock.calls[0].slice(1, 4)).toEqual(["/ws", "3", "3"]);
      expect(vi.mocked(getSidecarList).mock.calls[0][1]).toBe("/ws");
    });

    it("a sidecar list 404 keeps the old picking", async () => {
      useZenStore.setState({ agentSource: "live", agents: [mainRow()] });
      serverLists();
      vi.mocked(getAllSessions).mockResolvedValue({ ok: true, data: [] });
      vi.mocked(spawnSidecarSession).mockResolvedValue({
        ok: true,
        data: { sessionId: "pty-1", agentName: "1" },
      });
      const r = await useZenStore.getState().openSidecar("/ws");
      expect(r).toMatchObject({ ok: true, addr: "k2/1" });
      expect(vi.mocked(spawnSidecarSession).mock.calls[0].slice(1, 4)).toEqual(["/ws", "1", "1"]);
    });

    it("a wake uses the listed session when it is live, without spawning", async () => {
      useZenStore.setState({ agents: [mainRow(), sideRow()] });
      listing([{ address: "k2/1", harness: "codex", state: "live", sessionId: "pty-7" }]);
      vi.mocked(getAllSessions).mockResolvedValue({
        ok: true,
        data: [{ cwd: "/ws", agentName: "tab-pg7", terminalId: "pty-7", isMainChat: false }] as never,
      });
      const r = await useZenStore.getState().ensureSidecarHost(sideRow());
      expect(r).toEqual({ ok: true, terminalId: "pty-7" });
      expect(spawnSidecarSession).not.toHaveBeenCalled();
      expect(useZenStore.getState().agents.find((a) => a.addr === "k2/1")).toMatchObject({
        terminalId: "pty-7",
        hostLive: true,
      });
    });

    it("a wake's launch: the row's, then the remembered one, then the list's harness, then Claude", async () => {
      const REMEMBERED = { command: "remembered-cli", args: ["-x"] };
      vi.mocked(getAllSessions).mockResolvedValue({ ok: true, data: [] });
      vi.mocked(spawnSidecarSession).mockResolvedValue({
        ok: true,
        data: { sessionId: "pty-n", agentName: "1" },
      });
      const lastLaunch = () => {
        const calls = vi.mocked(spawnSidecarSession).mock.calls;
        return calls[calls.length - 1][4];
      };
      listing([{ address: "k2/1", harness: "gemini", state: "asleep", sessionId: null }]);
      rememberSidecar("s1", { addr: "k2/1", path: "/ws", name: "k2", chatTitle: "1", launch: REMEMBERED });
      // 1. The row's own launch.
      useZenStore.setState({ agents: [mainRow(), sideRow({ launch: CODEX })] });
      await useZenStore.getState().ensureSidecarHost(sideRow({ launch: CODEX }));
      expect(lastLaunch()).toEqual(CODEX);
      // 2. No row launch: the remembered one (step 1 re-remembered Codex).
      rememberSidecar("s1", { addr: "k2/1", path: "/ws", name: "k2", chatTitle: "1", launch: REMEMBERED });
      useZenStore.setState({ agents: [mainRow(), sideRow()] });
      await useZenStore.getState().ensureSidecarHost(sideRow());
      expect(lastLaunch()).toEqual(REMEMBERED);
      // 3. Nothing remembered: the list's harness.
      mem.clear();
      useZenStore.setState({ agents: [mainRow(), sideRow()] });
      await useZenStore.getState().ensureSidecarHost(sideRow());
      expect(lastLaunch()).toEqual({ command: "gemini", args: [] });
      // 4. A Claude (or unknown) sidecar: the old default, no launch sent.
      mem.clear();
      listing([{ address: "k2/1", harness: "claude", state: "asleep", sessionId: null }]);
      useZenStore.setState({ agents: [mainRow(), sideRow()] });
      await useZenStore.getState().ensureSidecarHost(sideRow());
      const calls = vi.mocked(spawnSidecarSession).mock.calls;
      expect(calls[calls.length - 1]).toHaveLength(4);
    });

    it("a wake with no live PTY respawns Codex, not Claude", async () => {
      useZenStore.setState({
        agents: [
          mainRow(),
          {
            id: "/ws#k2/1",
            name: "k2",
            initial: "K",
            path: "/ws",
            addr: "k2/1",
            chatTitle: "1",
            joinMiss: null,
            kind: "agent",
            terminalId: "gone-tid",
            launch: CODEX,
            hostLive: false,
          },
        ],
      });
      vi.mocked(getAllSessions).mockResolvedValue({ ok: true, data: [] });
      vi.mocked(spawnSidecarSession).mockResolvedValue({
        ok: true,
        data: { sessionId: "codex-2", agentName: "1" },
      });
      const r = await useZenStore.getState().ensureSidecarHost({
        path: "/ws",
        addr: "k2/1",
        chatTitle: "1",
        terminalId: "gone-tid",
      });
      expect(spawnSidecarSession).toHaveBeenCalledWith(expect.anything(), "/ws", "1", "1", CODEX);
      expect(r).toEqual({ ok: true, terminalId: "codex-2" });
    });

    it("after an app restart the remembered launch is respawned", async () => {
      rememberSidecar("s1", { addr: "k2/1", path: "/ws", name: "k2", chatTitle: "1", launch: CODEX });
      useZenStore.setState({ agents: [] });
      serverLists();
      vi.mocked(getAllSessions).mockResolvedValue({ ok: true, data: [] });
      await useZenStore.getState().hydrateAgents();
      const side = useZenStore.getState().agents.find((a) => a.addr === "k2/1");
      expect(side).toMatchObject({ hostLive: false, launch: CODEX });
      // The list rebuild writes the launch back.
      expect(readRememberedSidecars("s1").find((x) => x.addr === "k2/1")?.launch).toEqual(CODEX);
      vi.mocked(spawnSidecarSession).mockResolvedValue({
        ok: true,
        data: { sessionId: "codex-3", agentName: "1" },
      });
      // A caller that passes only the address still gets Codex.
      useZenStore.setState({ agents: [] });
      await useZenStore.getState().ensureSidecarHost({ path: "/ws", addr: "k2/1", chatTitle: "1" });
      expect(spawnSidecarSession).toHaveBeenCalledWith(expect.anything(), "/ws", "1", "1", CODEX);
    });
  });
});

describe("openFileFromPath", () => {
  beforeEach(() => {
    reset();
    vi.mocked(getFsReadFile).mockReset();
    vi.mocked(getFsReadFile).mockResolvedValue({
      ok: true,
      data: {
        content: "charter\n",
        path: "/Users/Bob/Aspen/AGENTS.md",
        name: "AGENTS.md",
      },
    });
  });

  it("opens a mentioned file the same way as a tree tap", async () => {
    useZenStore.setState({
      fileSource: "live",
      agentId: "aspen",
      agents: [
        {
          id: "aspen",
          name: "aspen",
          initial: "A",
          path: "/Users/Bob/Aspen",
          addr: "aspen",
        },
      ],
      files: [
        { id: "/Users/Bob/Aspen/AGENTS.md", name: "AGENTS.md", body: "" },
      ],
      openFileIds: [],
      focusId: null,
      filesOpen: false,
    });
    useZenStore.getState().openFileFromPath("AGENTS.md");
    expect(useZenStore.getState().openFileIds).toEqual([
      "/Users/Bob/Aspen/AGENTS.md",
    ]);
    expect(useZenStore.getState().focusId).toBe("/Users/Bob/Aspen/AGENTS.md");
    expect(useZenStore.getState().filesOpen).toBe(true);
    await Promise.resolve();
    expect(getFsReadFile).toHaveBeenCalledWith(expect.anything(), "/Users/Bob/Aspen/AGENTS.md");
  });

  it("opens a nested path that is not in the current listing", async () => {
    useZenStore.setState({
      fileSource: "live",
      agentId: "aspen",
      agents: [
        {
          id: "aspen",
          name: "aspen",
          initial: "A",
          path: "/Users/Bob/Aspen",
          addr: "aspen",
        },
      ],
      files: [
        { id: "/Users/Bob/Aspen/AGENTS.md", name: "AGENTS.md", body: "" },
      ],
      openFileIds: [],
      focusId: null,
      filesOpen: false,
    });
    useZenStore.getState().openFileFromPath("src/zen/ThreadPane.tsx");
    const id = "/Users/Bob/Aspen/src/zen/ThreadPane.tsx";
    expect(useZenStore.getState().openFileIds).toEqual([id]);
    expect(useZenStore.getState().files.some((f) => f.id === id)).toBe(true);
    await Promise.resolve();
    expect(getFsReadFile).toHaveBeenCalledWith(expect.anything(), id);
  });

  it("does not open a path outside the workspace", () => {
    useZenStore.setState({
      fileSource: "live",
      agentId: "aspen",
      agents: [
        {
          id: "aspen",
          name: "aspen",
          initial: "A",
          path: "/Users/Bob/Aspen",
          addr: "aspen",
        },
      ],
      files: [],
      openFileIds: [],
    });
    useZenStore.getState().openFileFromPath("/etc/passwd");
    expect(useZenStore.getState().openFileIds).toEqual([]);
    expect(getFsReadFile).not.toHaveBeenCalled();
  });
});

describe("Workspace Resources in the Files pane", () => {
  const WS = "/Users/Bob/Aspen";

  beforeEach(() => {
    reset();
    zen().setToken("tok");
    vi.mocked(getWorkspaceResources).mockReset();
    vi.mocked(getFsReadFile).mockReset();
    vi.mocked(getFsReadFile).mockResolvedValue({
      ok: true,
      data: { content: "body\n", path: `${WS}/docs/plan.md`, name: "plan.md" },
    });
    vi.mocked(getThread).mockReset();
    vi.mocked(getThread).mockResolvedValue({ ok: true, data: { items: [] } });
  });

  it("lists pinned docs with their folder and missing flag", async () => {
    useZenStore.setState(liveAt(WS, "aspen"));
    vi.mocked(getWorkspaceResources).mockResolvedValue({
      ok: true,
      data: {
        ok: true,
        workspaceId: "w1",
        docs: [
          { filePath: `${WS}/docs/plan.md`, fileName: "plan.md", addedAt: 1791702163, missing: false },
          { filePath: `${WS}/gone.md`, fileName: "gone.md", addedAt: 1791702164, missing: true },
        ],
      },
    });
    await useZenStore.getState().hydrateFiles(WS);
    const s = useZenStore.getState();
    expect(s.fileSource).toBe("live");
    expect(s.fileError).toBeNull();
    expect(s.files).toEqual([
      { id: `${WS}/docs/plan.md`, name: "plan.md", body: "", hint: "docs", missing: false },
      { id: `${WS}/gone.md`, name: "gone.md", body: "", hint: null, missing: true },
    ]);
  });

  it("an empty list is live and empty, so the note shows", async () => {
    useZenStore.setState(liveAt(WS, "aspen"));
    vi.mocked(getWorkspaceResources).mockResolvedValue({
      ok: true,
      data: { ok: true, workspaceId: "w1", docs: [] },
    });
    await useZenStore.getState().hydrateFiles(WS);
    const s = useZenStore.getState();
    expect(s.fileSource).toBe("live");
    expect(s.files).toEqual([]);
    expect(s.fileError).toBeNull();
  });

  it("an older server without the route (404) shows the note, not an error", async () => {
    useZenStore.setState(liveAt(WS, "aspen"));
    vi.mocked(getWorkspaceResources).mockResolvedValue({
      ok: false,
      error: "route not found",
      status: 404,
    });
    await useZenStore.getState().hydrateFiles(WS);
    const s = useZenStore.getState();
    expect(s.fileSource).toBe("live");
    expect(s.files).toEqual([]);
    expect(s.fileError).toBeNull();
  });

  it("an unknown workspace (404 not_found) also shows the note", async () => {
    useZenStore.setState(liveAt(WS, "aspen"));
    vi.mocked(getWorkspaceResources).mockResolvedValue({
      ok: false,
      error: "no agent/workspace named '/Users/Bob/Aspen'",
      status: 404,
    });
    await useZenStore.getState().hydrateFiles(WS);
    expect(useZenStore.getState().fileSource).toBe("live");
    expect(useZenStore.getState().fileError).toBeNull();
  });

  it("a 200 that is not a resources answer shows the note", async () => {
    useZenStore.setState(liveAt(WS, "aspen"));
    vi.mocked(getWorkspaceResources).mockResolvedValue({ ok: true, data: [] as never });
    await useZenStore.getState().hydrateFiles(WS);
    expect(useZenStore.getState().fileSource).toBe("live");
    expect(useZenStore.getState().files).toEqual([]);
  });

  it("tapping a resource opens it through read-file", async () => {
    useZenStore.setState({
      ...liveAt(WS, "aspen"),
      fileSource: "live",
      files: [{ id: `${WS}/docs/plan.md`, name: "plan.md", body: "", hint: "docs" }],
      openFileIds: [],
      focusId: null,
    });
    useZenStore.getState().openFile(`${WS}/docs/plan.md`);
    expect(useZenStore.getState().openFileIds).toEqual([`${WS}/docs/plan.md`]);
    expect(useZenStore.getState().focusId).toBe(`${WS}/docs/plan.md`);
    expect(getFsReadFile).toHaveBeenCalledWith(expect.anything(), `${WS}/docs/plan.md`);
    await Promise.resolve();
    await Promise.resolve();
    expect(useZenStore.getState().files[0].body).toBe("body\n");
  });

  it("a pinned file outside the workspace folder still opens", async () => {
    useZenStore.setState({
      ...liveAt(WS, "aspen"),
      fileSource: "live",
      files: [{ id: "/Users/Bob/notes/brief.md", name: "brief.md", body: "", hint: "/Users/Bob/notes" }],
      openFileIds: [],
    });
    useZenStore.getState().openFile("/Users/Bob/notes/brief.md");
    expect(getFsReadFile).toHaveBeenCalledWith(expect.anything(), "/Users/Bob/notes/brief.md");
  });

  it("a missing resource does not open", () => {
    useZenStore.setState({
      ...liveAt(WS, "aspen"),
      fileSource: "live",
      files: [{ id: `${WS}/gone.md`, name: "gone.md", body: "", missing: true }],
      openFileIds: [],
    });
    useZenStore.getState().openFile(`${WS}/gone.md`);
    expect(useZenStore.getState().openFileIds).toEqual([]);
    expect(getFsReadFile).not.toHaveBeenCalled();
  });

  it("a chat link opens any workspace file, marked linked so it is not listed", () => {
    useZenStore.setState({
      ...liveAt(WS, "aspen"),
      fileSource: "live",
      files: [{ id: `${WS}/docs/plan.md`, name: "plan.md", body: "" }],
      openFileIds: [],
    });
    useZenStore.getState().openFileFromPath("src/zen/ThreadPane.tsx");
    const id = `${WS}/src/zen/ThreadPane.tsx`;
    expect(useZenStore.getState().openFileIds).toEqual([id]);
    expect(useZenStore.getState().files.find((f) => f.id === id)?.linked).toBe(true);
    expect(getFsReadFile).toHaveBeenCalledWith(expect.anything(), id);
  });

  it("a chat link still opens after the resources read failed", () => {
    useZenStore.setState({
      ...liveAt(WS, "aspen"),
      fileSource: "error",
      fileError: "HTTP 500",
      files: [],
      openFileIds: [],
    });
    useZenStore.getState().openFileFromPath("AGENTS.md");
    expect(getFsReadFile).toHaveBeenCalledWith(expect.anything(), `${WS}/AGENTS.md`);
  });

  it("opening the pane re-reads the list without dropping an open tab", async () => {
    const open = `${WS}/src/x.ts`;
    useZenStore.setState({
      ...liveAt(WS, "aspen"),
      fileSource: "live",
      filesOpen: false,
      files: [
        { id: `${WS}/old.md`, name: "old.md", body: "" },
        { id: open, name: "x.ts", body: "const x = 1;", linked: true },
      ],
      openFileIds: [open],
      focusId: open,
    });
    const pending = deferred<ReturnType<typeof dir>>();
    vi.mocked(getWorkspaceResources).mockImplementationOnce(() => pending.promise);
    useZenStore.getState().toggleFiles();
    expect(useZenStore.getState().filesOpen).toBe(true);
    expect(getWorkspaceResources).toHaveBeenCalledWith(expect.anything(), WS);
    // Quiet refresh: the old list stays up while the GET is out.
    expect(useZenStore.getState().fileSource).toBe("live");
    expect(useZenStore.getState().files.map((f) => f.name)).toContain("old.md");
    pending.resolve(dir("new.md", `${WS}/new.md`));
    await pending.promise;
    await Promise.resolve();
    const s = useZenStore.getState();
    expect(s.files.map((f) => f.name)).toEqual(["new.md", "x.ts"]);
    expect(s.files.find((f) => f.id === open)).toMatchObject({ body: "const x = 1;", linked: true });
  });

  it("closing the pane does not re-read; stub mode never asks the server", () => {
    useZenStore.setState({ ...liveAt(WS, "aspen"), filesOpen: true });
    useZenStore.getState().toggleFiles();
    expect(getWorkspaceResources).not.toHaveBeenCalled();
    reset();
    useZenStore.setState({ filesOpen: false });
    useZenStore.getState().toggleFiles();
    expect(useZenStore.getState().filesOpen).toBe(true);
    expect(getWorkspaceResources).not.toHaveBeenCalled();
    expect(useZenStore.getState().files).toBe(STUB_FILES);
  });

  it("switching to a project chat drops an older agent's in-flight list", async () => {
    const pending = deferred<ReturnType<typeof dir>>();
    vi.mocked(getWorkspaceResources).mockImplementationOnce(() => pending.promise);
    useZenStore.setState({
      agentSource: "live",
      agentId: "aspen",
      agents: [
        { id: "aspen", name: "aspen", initial: "A", path: WS, addr: null },
        { id: "g:pg1", name: "Group", initial: "G", kind: "group", groupId: "pg1" },
      ],
    });
    const p = useZenStore.getState().hydrateFiles(WS);
    useZenStore.getState().setAgent("g:pg1");
    pending.resolve(dir("plan.md", `${WS}/plan.md`));
    await p;
    await vi.waitFor(() => expect(useZenStore.getState().fileSource).toBe("live"));
    const s = useZenStore.getState();
    expect(s.files).toEqual([]);
    expect(s.fileError).toBeNull();
  });

  it("a project chat's Files are the group's resources (member workspace as the hint)", async () => {
    vi.mocked(fetchProjectGroupResources).mockResolvedValueOnce({
      ok: true,
      data: {
        docs: [
          {
            workspaceId: "w1",
            workspaceName: "K2 Companion",
            agentName: "k2c",
            filePath: "/Users/me/k2c/docs/plan.md",
            fileName: "plan.md",
          },
          { workspaceId: "w2", workspaceName: null, agentName: "site", filePath: "/srv/site/a.html", fileName: "a.html", missing: true },
        ],
      },
    });
    useZenStore.setState({
      agentSource: "live",
      agents: [{ id: "group:pg1", name: "Group", initial: "G", kind: "group", groupId: "pg1" }],
    });
    useZenStore.getState().setAgent("group:pg1");
    await vi.waitFor(() => expect(useZenStore.getState().files).toHaveLength(2));
    const [plan, page] = useZenStore.getState().files;
    expect(plan).toMatchObject({ id: "/Users/me/k2c/docs/plan.md", name: "plan.md", hint: "K2 Companion" });
    expect(page).toMatchObject({ name: "a.html", hint: "site", missing: true });
    expect(getWorkspaceResources).not.toHaveBeenCalled();
    // Re-opening the pane re-reads the group's list.
    const before = vi.mocked(fetchProjectGroupResources).mock.calls.length;
    useZenStore.setState({ filesOpen: false });
    useZenStore.getState().toggleFiles();
    expect(vi.mocked(fetchProjectGroupResources).mock.calls.length).toBe(before + 1);
    expect(fetchProjectGroupResources).toHaveBeenLastCalledWith(expect.anything(), "pg1");
  });

  it("a server without the resources route shows the empty note", async () => {
    vi.mocked(fetchProjectGroupResources).mockResolvedValueOnce({ ok: false, error: "nope", status: 404 });
    useZenStore.setState({
      agentSource: "live",
      agents: [{ id: "group:pg1", name: "Group", initial: "G", kind: "group", groupId: "pg1" }],
    });
    useZenStore.getState().setAgent("group:pg1");
    await vi.waitFor(() => expect(useZenStore.getState().fileSource).toBe("live"));
    expect(useZenStore.getState().fileError).toBeNull();
    expect(useZenStore.getState().files).toEqual([]);
  });
});

describe("full-screen file viewer state", () => {
  const WS = "/Users/Bob/Aspen";

  beforeEach(() => {
    reset();
    vi.mocked(getFsReadFile).mockReset();
    vi.mocked(getFsReadFile).mockResolvedValue({
      ok: true,
      data: { content: "# hi\n", path: `${WS}/a.md`, name: "a.md" },
    });
  });

  it("closing a file opened from chat returns to the chat", () => {
    useZenStore.setState({ ...liveAt(WS, "aspen"), fileSource: "live", files: [], filesOpen: false });
    useZenStore.getState().openFileFromPath("a.md");
    expect(useZenStore.getState().fileReturn).toBe("chat");
    useZenStore.getState().closeFile(`${WS}/a.md`);
    const s = useZenStore.getState();
    expect(s.openFileIds).toEqual([]);
    expect(s.filesOpen).toBe(false);
  });

  it("closing a file opened from the Files list returns to the list", () => {
    useZenStore.setState({
      ...liveAt(WS, "aspen"),
      fileSource: "live",
      files: [{ id: `${WS}/a.md`, name: "a.md", body: "" }],
      filesOpen: true,
    });
    useZenStore.getState().openFile(`${WS}/a.md`);
    useZenStore.getState().closeFile(`${WS}/a.md`);
    expect(useZenStore.getState().filesOpen).toBe(true);
  });

  it("open files stack: closing the top one shows the one under it", () => {
    useZenStore.setState({ ...liveAt(WS, "aspen"), fileSource: "live", files: [], filesOpen: false });
    useZenStore.getState().openFileFromPath("a.md");
    useZenStore.getState().openFileFromPath("b.md");
    expect(useZenStore.getState().focusId).toBe(`${WS}/b.md`);
    useZenStore.getState().closeFile(`${WS}/b.md`);
    expect(useZenStore.getState().focusId).toBe(`${WS}/a.md`);
    expect(useZenStore.getState().fileReturn).toBe("chat");
  });

  it("a PDF skips read-file; the viewer reads its bytes", () => {
    useZenStore.setState({ ...liveAt(WS, "aspen"), fileSource: "live", files: [] });
    useZenStore.getState().openFileFromPath("docs/brief.pdf");
    expect(getFsReadFile).not.toHaveBeenCalled();
    const f = useZenStore.getState().files.find((x) => x.id === `${WS}/docs/brief.pdf`);
    expect(f).toMatchObject({ loaded: true, fsPath: `${WS}/docs/brief.pdf`, readError: null });
  });

  it("a read-file failure is kept as readError, not as the body", async () => {
    vi.mocked(getFsReadFile).mockResolvedValue({ ok: false, error: "Cannot read binary file" });
    useZenStore.setState({ ...liveAt(WS, "aspen"), fileSource: "live", files: [] });
    useZenStore.getState().openFileFromPath("blob.txt");
    await Promise.resolve();
    await Promise.resolve();
    const f = useZenStore.getState().files.find((x) => x.id === `${WS}/blob.txt`);
    expect(f).toMatchObject({ body: "", loaded: true, readError: "Cannot read binary file" });
  });
});

describe("the saved list paints first (listCache, Riley 2026-11-01)", () => {
  const saved = [{ id: "/srv/aspen", name: "aspen", initial: "A", path: "/srv/aspen", addr: "aspen", kind: "agent" as const }];
  let answer: (v: unknown) => void = () => {};
  beforeEach(() => {
    reset();
    zen().setToken("tok");
    vi.mocked(getAgentList).mockReset();
    vi.mocked(getAgentList).mockReturnValue(new Promise((r) => (answer = r)) as never);
    vi.mocked(getCliProjectsList).mockResolvedValue({ ok: true, data: [] });
    vi.mocked(getAllSessions).mockResolvedValue({ ok: true, data: [] });
    vi.mocked(fetchProjectGroups).mockResolvedValue({ ok: true, data: [] });
    writeListCache("s1", { agents: saved, serverProjects: [], chatSessions: { mainByPath: {}, notMain: {} } });
  });

  it("shows the saved rows as live at once; the server's answer replaces them", async () => {
    const done = useZenStore.getState().hydrateAgents();
    await vi.waitFor(() => expect(useZenStore.getState().agentSource).toBe("live"));
    expect(useZenStore.getState().agents.map((a) => a.id)).toEqual(["/srv/aspen"]);
    answer({ ok: true, data: { ok: true, agents: [{ name: "momo", path: "/srv/momo" }] } });
    await done;
    expect(useZenStore.getState().agents.map((a) => a.name)).toEqual(["momo"]);
  });

  it("a failed read keeps the saved rows under the error, never an empty list", async () => {
    const done = useZenStore.getState().hydrateAgents();
    await vi.waitFor(() => expect(useZenStore.getState().agentSource).toBe("live"));
    answer({ ok: false, error: "GET /cli/agent/list failed" });
    await done;
    const s = useZenStore.getState();
    expect(s.agentSource).toBe("error");
    expect(s.agents.map((a) => a.id)).toEqual(["/srv/aspen"]);
  });

  it("a chat opened from the saved rows stays open when the answer lands", async () => {
    const done = useZenStore.getState().hydrateAgents();
    await vi.waitFor(() => expect(useZenStore.getState().agentSource).toBe("live"));
    useZenStore.getState().setAgent("/srv/aspen");
    answer({ ok: true, data: { ok: true, agents: [{ name: "aspen", path: "/srv/aspen" }] } });
    await done;
    expect(useZenStore.getState().screen).toBe("thread");
    expect(useZenStore.getState().agentId).toBe("/srv/aspen");
  });
});
