// @vitest-environment jsdom
// A Thread send with a link preview (K2 0.46.19 `link-preview-v1`): the
// composer's card goes as `linkPreview`; with no card, one fetch on Send
// capped at LINK_PREVIEW_SEND_CAP_MS, then the message goes without; K2's
// notes about the preview are never an error; no feature, nothing.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

vi.mock("../api/scope", async (orig) => ({
  ...(await orig<typeof import("../api/scope")>()),
  ensureBootStatus: vi.fn(async () => null),
}));

vi.mock("../lib/shareTargets", async (orig) => ({
  ...(await orig<typeof import("../lib/shareTargets")>()),
  noteShareSend: vi.fn(),
}));

// The link preview fetch goes through the real api/linkPreview (its cap);
// only the wire is faked.
const wire = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock("../api/scopedFetch", async (orig) => ({
  ...(await orig<typeof import("../api/scopedFetch")>()),
  scopedFetch: (_scope: unknown, path: string, opts: unknown) =>
    path === "/cli/link-preview/fetch"
      ? wire.fetch(path, opts)
      : Promise.resolve({ status: 404, ok: false, text: "{}" }),
}));

import { getThread, postThread } from "../api/client";
import { __resetLinkPreviewForTests } from "../api/linkPreview";
import { LINK_PREVIEW_SEND_CAP_MS } from "../api/linkPreviewPure";
import type { DaemonFeature } from "../api/scope";
import { useZenStore } from "./zenStore";
import { fakeScope } from "../test/fakeScope";
import { setZenScope } from "../test/zenScopeMock";

const REF = `lp:sha256-${"ab".repeat(32)}`;
const B64 = "iVBORw0KGgo=";
const TEXT = "look https://a.example/x";
const CARD = {
  url: "https://a.example/x",
  title: "X",
  image: { ref: REF, width: 10, height: 10, mime: "image/png" as const, base64: B64 },
};

function openRoom(features: DaemonFeature[]) {
  setZenScope(fakeScope({ id: "s1", username: "alice", features }));
  useZenStore.setState({
    agentSource: "live",
    threadSource: "live",
    screen: "thread",
    agentId: "aspen",
    threadAddr: "aspen",
    threadGroupId: null,
    agents: [],
    thread: [],
    outbox: [],
    sendError: null,
    sending: false,
  });
}

/** The post lands; the re-read finds it as this login's. */
function landed(answer: Record<string, unknown> = {}) {
  vi.mocked(postThread).mockResolvedValueOnce({ ok: true, data: { id: "m1", ...answer } } as never);
  vi.mocked(getThread).mockResolvedValueOnce({
    ok: true,
    data: { items: [{ id: "m1", seq: 1, doc: { id: "m1", seq: 1, from: "alice", body: TEXT, created_at: 1_800_000_000 } }] },
  } as never);
}

beforeEach(() => {
  localStorage.clear();
  __resetLinkPreviewForTests();
  wire.fetch.mockReset();
  vi.mocked(postThread).mockReset();
  vi.mocked(getThread).mockReset();
  vi.mocked(getThread).mockResolvedValue({ ok: true, data: { items: [] } } as never);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("a Thread send with a link preview", () => {
  it("the composer's card goes as linkPreview (no fetch on Send)", async () => {
    openRoom(["link-preview-v1"]);
    landed();
    const id = useZenStore.getState().queueOutgoing({ text: TEXT, linkPreview: { kind: "card", preview: CARD } });
    expect(await useZenStore.getState().sendThread(TEXT, { localId: id })).toBe(true);
    expect(wire.fetch).not.toHaveBeenCalled();
    const call = vi.mocked(postThread).mock.calls[0];
    expect(call.slice(1, 7)).toEqual(["aspen", TEXT, undefined, undefined, undefined, undefined]);
    // The client strips image.base64 (client.linkPreview.test).
    expect(call[7]).toEqual(CARD);
  });

  it("no card: fetches once on Send, capped; a timeout sends without a preview", async () => {
    vi.useFakeTimers();
    openRoom(["link-preview-v1"]);
    wire.fetch.mockReturnValue(new Promise(() => {}));
    vi.mocked(postThread).mockReturnValue(new Promise(() => {}));
    const id = useZenStore.getState().queueOutgoing({ text: TEXT, linkPreview: { kind: "auto", url: "https://a.example/x" } });
    void useZenStore.getState().sendThread(TEXT, { localId: id });
    await vi.advanceTimersByTimeAsync(LINK_PREVIEW_SEND_CAP_MS - 1);
    expect(wire.fetch).toHaveBeenCalledTimes(1);
    expect(postThread).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(postThread).toHaveBeenCalledTimes(1);
    expect(vi.mocked(postThread).mock.calls[0].slice(1)).toEqual(["aspen", TEXT]);
    // Resolved for this send: a retry never fetches again.
    expect(useZenStore.getState().outbox.find((o) => o.localId === id)?.linkPreview).toBeUndefined();
  });

  it("no card: a quick fetch rides the post", async () => {
    openRoom(["link-preview-v1"]);
    wire.fetch.mockResolvedValue({ status: 200, ok: true, text: JSON.stringify({ ok: true, url: "https://a.example/x", title: "Fetched" }) });
    landed();
    const id = useZenStore.getState().queueOutgoing({ text: TEXT, linkPreview: { kind: "auto", url: "https://a.example/x" } });
    expect(await useZenStore.getState().sendThread(TEXT, { localId: id })).toBe(true);
    expect(vi.mocked(postThread).mock.calls[0][7]).toEqual({ url: "https://a.example/x", title: "Fetched" });
  });

  it("a refused fetch sends without a preview", async () => {
    openRoom(["link-preview-v1"]);
    wire.fetch.mockResolvedValue({ status: 403, ok: false, text: JSON.stringify({ ok: false, error: { code: "blocked_host" } }) });
    landed();
    const id = useZenStore.getState().queueOutgoing({ text: TEXT, linkPreview: { kind: "auto", url: "https://a.example/x" } });
    expect(await useZenStore.getState().sendThread(TEXT, { localId: id })).toBe(true);
    expect(vi.mocked(postThread).mock.calls[0].slice(1)).toEqual(["aspen", TEXT]);
  });

  it.each([
    ["linkPreviewRefused", { linkPreviewRefused: { code: "blocked_host" } }],
    ["linkPreviewImageDropped stale", { linkPreviewImageDropped: { code: "stale" } }],
    ["linkPreviewImageDropped budget", { linkPreviewImageDropped: { code: "budget" } }],
  ])("%s: the message went, no error (a debug note only)", async (_name, answer) => {
    const debug = vi.spyOn(console, "debug").mockImplementation(() => {});
    openRoom(["link-preview-v1"]);
    landed(answer);
    const id = useZenStore.getState().queueOutgoing({ text: TEXT, linkPreview: { kind: "card", preview: CARD } });
    expect(await useZenStore.getState().sendThread(TEXT, { localId: id })).toBe(true);
    const st = useZenStore.getState();
    expect(st.sendError).toBeNull();
    expect(st.outbox).toEqual([]);
    expect(debug).toHaveBeenCalledWith(expect.stringContaining("[link-preview]"));
  });

  it("without link-preview-v1: no fetch, no linkPreview", async () => {
    openRoom([]);
    landed();
    const id = useZenStore.getState().queueOutgoing({ text: TEXT, linkPreview: { kind: "auto", url: "https://a.example/x" } });
    expect(await useZenStore.getState().sendThread(TEXT, { localId: id })).toBe(true);
    expect(wire.fetch).not.toHaveBeenCalled();
    expect(vi.mocked(postThread).mock.calls[0].slice(1)).toEqual(["aspen", TEXT]);
  });
});
