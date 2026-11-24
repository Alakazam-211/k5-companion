// @vitest-environment jsdom
// Rev 2 part replies on the Voice & Chat route: the checked selection goes
// as `replyQuote`; a 400 `reply_quote_not_in_target` posts once more as a
// whole reply (that route refuses header text), never twice more.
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

import { postThread } from "../api/client";
import { fetchSharedList } from "../api/shared";
import { __resetServerRolesForTests, noteServerRole } from "../api/serverRole";
import { useZenStore } from "./zenStore";
import { fakeScope } from "../test/fakeScope";
import { setZenScope } from "../test/zenScopeMock";
import { FOCUS_OFF } from "./serverPins";
import { formatThreadReply } from "./threadReply";

const PART = formatThreadReply({ id: "m5", seq: 5, from: "demo", text: "All green.", part: true }, "Good.");

beforeEach(async () => {
  localStorage.clear();
  __resetServerRolesForTests();
  setZenScope(fakeScope({ id: "s1", username: "alice", label: "Box", features: ["voice-chat-role-v1", "thread-reply-to-v1"] }));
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

describe("a part reply on the Voice & Chat route", () => {
  it("goes as the words, replyTo and replyQuote", async () => {
    vi.mocked(postThread).mockReturnValue(new Promise(() => {}));
    const id = useZenStore.getState().queueOutgoing({ text: PART, replyTo: 5, replyQuote: "All green." });
    void useZenStore.getState().sendThread(PART, { localId: id });
    await vi.waitFor(() => expect(postThread).toHaveBeenCalledTimes(1));
    expect(vi.mocked(postThread).mock.calls[0].slice(1)).toEqual(["demo", "Good.", undefined, undefined, 5, "All green."]);
  });

  it("400 reply_quote_not_in_target: once more as a whole reply", async () => {
    vi.mocked(postThread)
      .mockResolvedValueOnce({ ok: false, status: 400, error: "not in #5", code: "reply_quote_not_in_target" } as never)
      .mockReturnValue(new Promise(() => {}));
    const id = useZenStore.getState().queueOutgoing({ text: PART, replyTo: 5, replyQuote: "All green." });
    void useZenStore.getState().sendThread(PART, { localId: id });
    await vi.waitFor(() => expect(postThread).toHaveBeenCalledTimes(2));
    expect(vi.mocked(postThread).mock.calls[1].slice(1)).toEqual(["demo", "Good.", undefined, undefined, 5]);
  });

  it("a selection the phone couldn't find in the target: the reply's text (the route reads it as a whole reply)", async () => {
    vi.mocked(postThread).mockReturnValue(new Promise(() => {}));
    const id = useZenStore.getState().queueOutgoing({ text: PART });
    void useZenStore.getState().sendThread(PART, { localId: id });
    await vi.waitFor(() => expect(postThread).toHaveBeenCalledTimes(1));
    expect(vi.mocked(postThread).mock.calls[0].slice(1)).toEqual(["demo", PART]);
  });
});
