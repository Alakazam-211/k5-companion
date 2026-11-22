// @vitest-environment jsdom
// The person's own accepted Thread post tells the iOS share sheet (its
// suggestions row and the snapshot's recency); a refused one doesn't.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./zenScope", async () => (await import("../test/zenScopeMock")).zenScopeModule);

vi.mock("../api/client", () => ({
  getAgentList: vi.fn(async () => ({ ok: true, data: { ok: true, agents: [] } })),
  getCliProjectsList: vi.fn(async () => ({ ok: true, data: [] })),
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

const share = vi.hoisted(() => ({ noteShareSend: vi.fn() }));
vi.mock("../lib/shareTargets", async (orig) => ({
  ...(await orig<typeof import("../lib/shareTargets")>()),
  noteShareSend: share.noteShareSend,
}));

import { getThread, postThread } from "../api/client";
import { fetchSharedList } from "../api/shared";
import { __resetServerRolesForTests, noteServerRole } from "../api/serverRole";
import { useZenStore } from "./zenStore";
import { fakeScope } from "../test/fakeScope";
import { setZenScope } from "../test/zenScopeMock";
import { FOCUS_OFF } from "./serverPins";

beforeEach(async () => {
  localStorage.clear();
  __resetServerRolesForTests();
  setZenScope(fakeScope({ id: "s1", username: "alice", label: "Box", features: ["voice-chat-role-v1"] }));
  share.noteShareSend.mockClear();
  vi.mocked(postThread).mockReset();
  vi.mocked(fetchSharedList).mockReset();
  vi.mocked(fetchSharedList).mockResolvedValue({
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
          activity: "idle",
          conversationId: "vc:p-1:alice",
          conversationAddress: "vc:demo:alice",
        },
      ],
      gardens: [],
    },
  } as never);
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
});

describe("a Thread send and the share sheet", () => {
  it("an accepted post names the agent for the share sheet", async () => {
    vi.mocked(postThread).mockResolvedValueOnce({ ok: true, data: { id: "m1", doc: { id: "m1" } } } as never);
    // The re-read after the post finds it.
    vi.mocked(getThread).mockResolvedValueOnce({
      ok: true,
      data: { items: [{ id: "m1", seq: 1, doc: { id: "m1", seq: 1, from: "alice", body: "hello", created_at: 1_800_000_000 } }] },
    } as never);
    const id = useZenStore.getState().queueOutgoing({ text: "hello" });
    expect(await useZenStore.getState().sendThread("hello", { localId: id })).toBe(true);
    expect(share.noteShareSend).toHaveBeenCalledTimes(1);
    expect(share.noteShareSend).toHaveBeenCalledWith({
      kind: "agent",
      serverId: "s1",
      addr: "demo",
      name: "Demo",
      projectId: "p-1",
      color: "#0d9488",
    });
  });

  it("a refused post doesn't", async () => {
    vi.mocked(postThread).mockResolvedValueOnce({ ok: false, status: 429, error: "busy", code: "agent_busy", retryAfterMs: 5000 } as never);
    const id = useZenStore.getState().queueOutgoing({ text: "hello" });
    expect(await useZenStore.getState().sendThread("hello", { localId: id })).toBe(false);
    expect(share.noteShareSend).not.toHaveBeenCalled();
  });
});
