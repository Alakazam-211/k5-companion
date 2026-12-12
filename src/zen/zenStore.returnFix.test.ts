import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Return fix, edge B1: a chat re-read on the way back (a resume after the
// daemon restarted, a deep link, a reconnect) must not open again once Back
// closed it while the read was out.

vi.mock("./zenScope", async () => (await import("../test/zenScopeMock")).zenScopeModule);

vi.mock("../api/client", () => ({
  getAgentList: vi.fn(),
  getCliProjectsList: vi.fn(),
  getWorkspaceResources: vi.fn(async () => ({ ok: true, data: { entries: [] } })),
  getFsReadFile: vi.fn(),
  getThread: vi.fn(async () => ({ ok: true, data: { items: [] } })),
  postThread: vi.fn(),
  answerThread: vi.fn(),
  getAllSessions: vi.fn(async () => ({ ok: true, data: [] })),
  spawnSidecarSession: vi.fn(),
  uploadFsBinary: vi.fn(),
  setTabTitle: vi.fn(async () => ({ ok: true, data: { success: true } })),
  setSessionLabel: vi.fn(async () => ({ ok: true, data: { success: true } })),
}));

vi.mock("../api/projectGroups", () => ({
  fetchProjectGroupResources: vi.fn(async () => ({ ok: true, data: { docs: [] } })),
  fetchProjectGroups: vi.fn(async () => ({ ok: true, data: [] })),
  fetchProjectGroupMessages: vi.fn(async () => ({ ok: true, data: { messages: [], truncated: false } })),
  postProjectGroupMessage: vi.fn(),
}));

import { getAgentList, getCliProjectsList } from "../api/client";
import { rememberReturnFix } from "../lib/returnFix";
import { fakeScope } from "../test/fakeScope";
import { setZenScope } from "../test/zenScopeMock";
import { setChatCacheForTests } from "./chatCache";
import { __resetListCacheForTests } from "./listCache";
import { resumeSessionThread } from "./sessionReturn";
import { useZenStore } from "./zenStore";

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}
const AGENTS = {
  ok: true,
  data: { ok: true, agents: [{ enabled: true, live: true, mode: "local", name: "aspen", path: "/w/aspen" }] },
} as never;
const PROJECTS = { ok: true, data: [{ name: "aspen", handle: "aspen", path: "/w/aspen" }] } as never;

beforeEach(() => {
  __resetListCacheForTests();
  setChatCacheForTests(null);
  setZenScope(fakeScope({ id: "s1", username: "me", token: "tok" }));
  vi.mocked(getCliProjectsList).mockResolvedValue(PROJECTS);
  useZenStore.setState({ agentSource: "live", screen: "thread", agentId: "aspen", agents: [] });
});
afterEach(() => {
  rememberReturnFix(true);
  vi.clearAllMocks();
});

/** The chat re-reads (as on a return), Back lands while it reads. */
async function backDuringRead(): Promise<void> {
  const list = deferred<unknown>();
  vi.mocked(getAgentList).mockReturnValueOnce(list.promise as never);
  const read = useZenStore.getState().hydrateAgents({ resumeId: "aspen" });
  expect(useZenStore.getState().screen).toBe("thread");
  useZenStore.getState().closeChat(); // Back
  list.resolve(AGENTS);
  await read;
  await Promise.resolve();
}

describe("Back while the open chat re-reads (B1)", () => {
  it("stays on the list; the list itself is read", async () => {
    await backDuringRead();
    const s = useZenStore.getState();
    expect(s.screen).toBe("list");
    expect(s.agentId).toBe("");
    expect(s.agentSource).toBe("live");
    expect(s.agents.some((a) => a.addr === "aspen")).toBe(true);
  });

  it("with the switch off: the chat comes back over the list, as before", async () => {
    rememberReturnFix(false);
    await backDuringRead();
    expect(useZenStore.getState().screen).toBe("thread");
  });

  it("a read nobody left still opens the chat", async () => {
    vi.mocked(getAgentList).mockResolvedValueOnce(AGENTS);
    await useZenStore.getState().hydrateAgents({ resumeId: "aspen" });
    expect(useZenStore.getState().screen).toBe("thread");
    expect(useZenStore.getState().agentId).toBe("aspen");
  });

  it("a session's chat (terminal Done, a push) left the same way stays closed", async () => {
    const list = deferred<unknown>();
    vi.mocked(getAgentList).mockReturnValueOnce(list.promise as never);
    const open = resumeSessionThread("aspen", null);
    useZenStore.getState().closeChat();
    list.resolve(AGENTS);
    await open;
    expect(useZenStore.getState().screen).toBe("list");
  });
});
