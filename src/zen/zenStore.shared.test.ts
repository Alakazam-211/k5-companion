// @vitest-environment jsdom
// A Voice & Chat only login (K2 0.46.10): the Agents list is what the owner
// shared with it (`/cli/shared`), never the four list reads K2 refuses it;
// a member's list is read as always.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./zenScope", async () => (await import("../test/zenScopeMock")).zenScopeModule);

vi.mock("../api/client", () => ({
  getAgentList: vi.fn(async () => ({ ok: true, data: { ok: true, agents: [{ name: "alpha", path: "/a" }] } })),
  getCliProjectsList: vi.fn(async () => ({ ok: true, data: [{ id: "pa", name: "alpha", handle: "alpha", path: "/a" }] })),
  getActivitySnapshot: vi.fn(async () => ({ ok: false, status: 404 })),
  getAllSessions: vi.fn(async () => ({ ok: true, data: [] })),
  getWorkspaceResources: vi.fn(),
  getFsReadFile: vi.fn(),
  getThread: vi.fn(async () => ({ ok: true, data: { items: [] } })),
  postThread: vi.fn(),
  answerThread: vi.fn(),
  getAppSettings: vi.fn(async () => ({ ok: true, data: { focusGroupsEnabled: false } })),
  getFocusGroupsList: vi.fn(async () => ({ ok: true, data: [] })),
  setProjectPinned: vi.fn(),
  reorderProjects: vi.fn(),
  assignFocusGroup: vi.fn(),
  createFocusGroup: vi.fn(),
}));

vi.mock("../api/projectGroups", () => ({
  fetchProjectGroups: vi.fn(async () => ({ ok: true, data: [] })),
  fetchProjectGroupMessages: vi.fn(),
  postProjectGroupMessage: vi.fn(),
}));

vi.mock("../api/shared", async (orig) => ({
  ...(await orig<typeof import("../api/shared")>()),
  fetchSharedList: vi.fn(),
}));

vi.mock("../api/scope", async (orig) => ({
  ...(await orig<typeof import("../api/scope")>()),
  ensureBootStatus: vi.fn(async () => null),
}));

import { getAgentList, getAllSessions, getAppSettings, getCliProjectsList, getThread, postThread } from "../api/client";
import { fetchProjectGroups } from "../api/projectGroups";
import { fetchSharedList } from "../api/shared";
import { __resetServerRolesForTests, noteServerRole } from "../api/serverRole";
import { useZenStore } from "./zenStore";
import { fakeScope } from "../test/fakeScope";
import { setZenScope, zen } from "../test/zenScopeMock";
import { sharedNeedsUpdateCopy } from "./sharedChat";
import { FOCUS_OFF } from "./serverPins";

const SHARED = {
  ok: true,
  data: {
    role: "voice_chat",
    agents: [
      {
        id: "p-1",
        address: "demo",
        name: "Demo",
        color: "#0d9488",
        icon: null,
        activity: "working" as const,
        conversationId: "vc:p-1:alice",
        conversationAddress: "vc:demo:alice",
      },
    ],
    gardens: [],
  },
};

function listReads() {
  return [getAgentList, getCliProjectsList, fetchProjectGroups, getAllSessions].map((f) => vi.mocked(f).mock.calls.length);
}

beforeEach(() => {
  localStorage.clear();
  __resetServerRolesForTests();
  setZenScope(fakeScope({ id: "s1", username: "alice", label: "Box", features: ["voice-chat-role-v1"] }));
  vi.mocked(getAgentList).mockClear();
  vi.mocked(getCliProjectsList).mockClear();
  vi.mocked(fetchProjectGroups).mockClear();
  vi.mocked(getAllSessions).mockClear();
  vi.mocked(getAppSettings).mockClear();
  vi.mocked(fetchSharedList).mockReset();
  vi.mocked(fetchSharedList).mockResolvedValue(SHARED as never);
  useZenStore.setState({
    agentSource: "stub",
    agents: [],
    serverProjects: [],
    pinnedIds: [],
    focus: FOCUS_OFF,
    screen: "list",
    agentId: "",
    outbox: [],
  });
});

describe("the Agents list for a Voice & Chat only login", () => {
  it("lists only /cli/shared's agents and never reads the member lists", async () => {
    noteServerRole("s1", "voice_chat", "alice");
    await useZenStore.getState().hydrateAgents();
    const s = useZenStore.getState();
    expect(s.agentSource).toBe("live");
    expect(s.agents).toEqual([
      expect.objectContaining({ id: "demo", addr: "demo", name: "Demo", color: "#0d9488", shared: true }),
    ]);
    expect(s.pinnedIds).toEqual([]);
    expect(fetchSharedList).toHaveBeenCalledTimes(1);
    expect(listReads()).toEqual([0, 0, 0, 0]);
    // No focus groups, pins or activity reads follow.
    await new Promise((r) => setTimeout(r, 0));
    await useZenStore.getState().refreshPins();
    await useZenStore.getState().refreshFocus();
    await useZenStore.getState().refreshActivity();
    expect(getAppSettings).not.toHaveBeenCalled();
    expect(getCliProjectsList).not.toHaveBeenCalled();
  });

  it("a server without voice-chat-role-v1 says it needs an update, asking nothing", async () => {
    zen().setFeatures([]);
    noteServerRole("s1", "voice_chat", "alice");
    await useZenStore.getState().hydrateAgents();
    const s = useZenStore.getState();
    expect(s.agentSource).toBe("error");
    expect(s.agentError).toBe(sharedNeedsUpdateCopy("Box", "K2"));
    expect(fetchSharedList).not.toHaveBeenCalled();
    expect(listReads()).toEqual([0, 0, 0, 0]);
  });

  it("a member's list is read as always (no /cli/shared)", async () => {
    noteServerRole("s1", "member", "alice");
    await useZenStore.getState().hydrateAgents();
    expect(listReads()).toEqual([1, 1, 1, 1]);
    expect(fetchSharedList).not.toHaveBeenCalled();
    expect(useZenStore.getState().agents.some((a) => a.shared)).toBe(false);
  });

  it("an unknown role reads as a member does", async () => {
    await useZenStore.getState().hydrateAgents();
    expect(listReads()).toEqual([1, 1, 1, 1]);
    expect(fetchSharedList).not.toHaveBeenCalled();
  });

  it("K2 says the login is no longer Voice & Chat only: the usual lists", async () => {
    noteServerRole("s1", "voice_chat", "alice");
    vi.mocked(fetchSharedList).mockResolvedValueOnce({ ok: false, status: 403, error: "x", code: "voice_chat_only" } as never);
    await useZenStore.getState().hydrateAgents();
    expect(listReads()).toEqual([1, 1, 1, 1]);
    expect(useZenStore.getState().agentSource).toBe("live");
  });
});

describe("an agent no longer shared (not_shared)", () => {
  it("the conversation says so and the list drops the agent on its next read", async () => {
    noteServerRole("s1", "voice_chat", "alice");
    await useZenStore.getState().hydrateAgents();
    expect(useZenStore.getState().agents.map((a) => a.addr)).toEqual(["demo"]);
    vi.mocked(getThread).mockResolvedValueOnce({
      ok: false,
      status: 403,
      error: "'demo' isn't shared with you on this server",
      code: "not_shared",
    } as never);
    // The next /cli/shared read no longer lists it.
    vi.mocked(fetchSharedList).mockResolvedValue({ ok: true, data: { role: "voice_chat", agents: [], gardens: [] } } as never);
    await useZenStore.getState().hydrateThread("demo");
    const s = useZenStore.getState();
    expect(s.threadSource).toBe("error");
    expect(s.threadError).toBe("Demo is no longer shared with you.");
    expect(s.thread).toEqual([]);
    await vi.waitFor(() => expect(useZenStore.getState().agents).toEqual([]));
    expect(fetchSharedList).toHaveBeenCalledTimes(2);
  });

  it("a post refused not_shared keeps the words and says the same", async () => {
    noteServerRole("s1", "voice_chat", "alice");
    await useZenStore.getState().hydrateAgents();
    useZenStore.setState({ screen: "thread", agentId: "demo", threadAddr: "demo", threadGroupId: null, threadSource: "live", thread: [], outbox: [] });
    vi.mocked(postThread).mockResolvedValueOnce({ ok: false, status: 403, error: "x", code: "not_shared" } as never);
    const id = useZenStore.getState().queueOutgoing({ text: "still there?" });
    expect(await useZenStore.getState().sendThread("still there?", { localId: id })).toBe(false);
    expect(useZenStore.getState().sendError).toBe("Demo is no longer shared with you.");
    expect(useZenStore.getState().outbox.find((x) => x.localId === id)?.sharedCode).toBe("not_shared");
  });
});

describe("posting in a shared conversation", () => {
  async function openShared() {
    noteServerRole("s1", "voice_chat", "alice");
    await useZenStore.getState().hydrateAgents();
    useZenStore.setState({
      screen: "thread",
      agentId: "demo",
      threadAddr: "demo",
      threadGroupId: null,
      threadSource: "live",
      thread: [],
      outbox: [],
    });
  }

  it("agent_busy: not sent, the words kept, the agent named", async () => {
    await openShared();
    vi.mocked(postThread).mockResolvedValueOnce({ ok: false, status: 429, error: "busy", code: "agent_busy", retryAfterMs: 5000 } as never);
    const id = useZenStore.getState().queueOutgoing({ text: "hello" });
    const sent = await useZenStore.getState().sendThread("hello", { localId: id });
    expect(sent).toBe(false);
    const o = useZenStore.getState().outbox.find((x) => x.localId === id);
    expect(o).toMatchObject({ status: "failed", sharedCode: "agent_busy" });
    expect(useZenStore.getState().sendError).toBe("Demo is still answering your last message. Send this when it replies.");
  });

  it("over 2000 characters: refused before sending", async () => {
    await openShared();
    vi.mocked(postThread).mockClear();
    const text = "x".repeat(2001);
    const id = useZenStore.getState().queueOutgoing({ text });
    expect(await useZenStore.getState().sendThread(text, { localId: id })).toBe(false);
    expect(postThread).not.toHaveBeenCalled();
    expect(useZenStore.getState().outbox.find((x) => x.localId === id)?.sharedCode).toBe("too_large");
    expect(useZenStore.getState().sendError).toMatch(/at most 2000 characters/);
  });

  it("the 10 s limit: says when to send again", async () => {
    await openShared();
    vi.mocked(postThread).mockResolvedValueOnce({ ok: false, status: 429, error: "x", code: "rate_limited", retryAfterMs: 6000 } as never);
    const id = useZenStore.getState().queueOutgoing({ text: "again" });
    expect(await useZenStore.getState().sendThread("again", { localId: id })).toBe(false);
    expect(useZenStore.getState().sendError).toBe("You can send again in 6 seconds.");
    expect(useZenStore.getState().outbox.find((x) => x.localId === id)?.sharedCode).toBe("rate_limited");
  });

  it("the day's limit: a clear message", async () => {
    await openShared();
    vi.mocked(postThread).mockResolvedValueOnce({ ok: false, status: 429, error: "x", code: "daily_limit", retryAfterMs: 3_600_000 } as never);
    const id = useZenStore.getState().queueOutgoing({ text: "more" });
    expect(await useZenStore.getState().sendThread("more", { localId: id })).toBe(false);
    expect(useZenStore.getState().sendError).toMatch(/most messages this login can send today/);
  });
});
