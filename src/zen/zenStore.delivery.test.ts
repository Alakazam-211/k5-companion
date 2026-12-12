// `thread-delivery-state-v1` through the store: "Waiting" that was typed in
// while this app was closed or away must go, from the screen and from the
// device's copy, whichever way the news comes.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./zenScope", async () => (await import("../test/zenScopeMock")).zenScopeModule);
vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/client")>();
  return { ...actual, getThread: vi.fn(), postThread: vi.fn() };
});
vi.mock("../api/threadDelta", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/threadDelta")>();
  return { ...actual, fetchThreadDelta: vi.fn() };
});

import { getThread, type ThreadItem } from "../api/client";
import { fetchThreadDelta } from "../api/threadDelta";
import { fakeScope } from "../test/fakeScope";
import { setZenScope } from "../test/zenScopeMock";
import { chatCache, createChatCache, setChatCacheForTests } from "./chatCache";
import { memoryBackend, type ChatCacheBackend } from "./chatCacheBackend";
import { normaliseThreadItem, type ThreadMessage } from "./threadModel";
import { useZenStore } from "./zenStore";

const HELD = { state: "held_at_prompt", since: 1_797_100_000_000 };
const item = (seq: number, delivery?: unknown): ThreadItem =>
  ({ id: `m${seq}`, seq, doc: { id: `m${seq}`, from: "bob", body: `msg ${seq}`, created_at: seq, ...(delivery ? { delivery } : {}) } }) as unknown as ThreadItem;
const msg = (seq: number, delivery?: unknown): ThreadMessage => normaliseThreadItem(item(seq, delivery), "bob")!;
const KEY = "s1|t:aspen";
const states = () => useZenStore.getState().thread.map((m) => m.delivery?.state ?? null);
const delta = (over: Record<string, unknown> = {}) =>
  ({ ok: true, data: { items: [], changed: [], removed: [], hasMore: false, conversationId: "c", bytes: 1, ...over } }) as never;

let backend: ChatCacheBackend;
/** What a next launch would read from the device. */
async function onDevice(): Promise<(string | null)[]> {
  await chatCache().flush();
  const hit = await createChatCache({ backend: () => backend }).read(KEY);
  return (hit?.entry.messages ?? []).map((m) => m.delivery?.state ?? null);
}

/** The app was closed with the newest message waiting. */
async function closedWhileWaiting() {
  const writer = createChatCache({ backend: () => backend });
  writer.remember({ key: KEY, serverId: "s1", messages: [msg(1), msg(2, HELD)], conversationId: "c", hasMore: false });
  await writer.flush();
  setChatCacheForTests(createChatCache({ backend: () => backend }));
}

beforeEach(() => {
  backend = memoryBackend();
  setChatCacheForTests(createChatCache({ backend: () => backend }));
  setZenScope(fakeScope({ id: "s1", username: "bob", features: ["thread-delta-v1", "thread-delivery-state-v1"] }));
  useZenStore.setState({
    agentSource: "live",
    agentId: "aspen",
    screen: "thread",
    thread: [],
    threadCached: false,
    threadSource: "loading",
    threadAddr: null,
    threadGroupId: null,
    threadConversationId: null,
    outbox: [],
  });
});

afterEach(() => vi.clearAllMocks());

describe("typed in while the app was closed", () => {
  it("opening from the device's copy: a delta clears it, on screen and on the device", async () => {
    await closedWhileWaiting();
    vi.mocked(fetchThreadDelta).mockResolvedValue(delta({ changed: [item(2)] }));
    await useZenStore.getState().hydrateThread("aspen");
    expect(vi.mocked(fetchThreadDelta).mock.calls[0][2]).toBe(2);
    expect(states()).toEqual([null, null]);
    expect(await onDevice()).toEqual([null, null]);
  });

  it("the same from a newest page (no delta here)", async () => {
    setZenScope(fakeScope({ id: "s1", username: "bob", features: ["thread-delivery-state-v1"] }));
    await closedWhileWaiting();
    vi.mocked(getThread).mockResolvedValue({ ok: true, data: { conversation_id: "c", items: [item(1), item(2)] } });
    await useZenStore.getState().hydrateThread("aspen");
    expect(states()).toEqual([null, null]);
    expect(await onDevice()).toEqual([null, null]);
  });

  it("the server has to say so: until the read lands the copy shows as it was", async () => {
    await closedWhileWaiting();
    let land!: (v: never) => void;
    vi.mocked(fetchThreadDelta).mockReturnValue(new Promise((r) => (land = r)) as never);
    const done = useZenStore.getState().hydrateThread("aspen");
    await new Promise((r) => setTimeout(r, 0));
    expect(useZenStore.getState().threadCached).toBe(true);
    expect(states()).toEqual([null, "held_at_prompt"]);
    land(delta({ changed: [item(2)] }));
    await done;
    expect(states()).toEqual([null, null]);
  });
});

describe("with the chat open", () => {
  beforeEach(() => {
    useZenStore.setState({ threadAddr: "aspen", threadConversationId: "c", threadSource: "live", thread: [msg(1), msg(2)] });
  });

  it("frames: gained a second later, changed, then gone; same seq, same place", async () => {
    const ingest = useZenStore.getState().ingestThreadRaw;
    const row = () => useZenStore.getState().lastAtByKey;
    const before = row();
    ingest(item(2, HELD));
    expect(states()).toEqual([null, "held_at_prompt"]);
    expect(await onDevice()).toEqual([null, "held_at_prompt"]);
    ingest(item(2, { state: "in_inbox", since: 5 }));
    expect(states()).toEqual([null, "in_inbox"]);
    ingest(item(2));
    expect(states()).toEqual([null, null]);
    expect(useZenStore.getState().thread.map((m) => m.id)).toEqual(["m1", "m2"]);
    expect("delivery" in useZenStore.getState().thread[1]).toBe(false);
    expect(await onDevice()).toEqual([null, null]);
    expect(Object.keys(row())).toEqual(expect.arrayContaining(Object.keys(before)));
  });

  it("the foreground re-read clears it", async () => {
    useZenStore.setState({ thread: [msg(1), msg(2, HELD)] });
    vi.mocked(fetchThreadDelta).mockResolvedValue(delta({ changed: [item(2)] }));
    await useZenStore.getState().refreshOpenThread();
    expect(states()).toEqual([null, null]);
  });

  it("a read taken before the clearing frame doesn't bring it back", async () => {
    useZenStore.setState({ thread: [msg(1), msg(2, HELD)] });
    let land!: (v: never) => void;
    vi.mocked(fetchThreadDelta).mockReturnValue(new Promise((r) => (land = r)) as never);
    const done = useZenStore.getState().refreshOpenThread();
    useZenStore.getState().ingestThreadRaw(item(2));
    land(delta({ changed: [item(2, HELD)] }));
    await done;
    expect(states()).toEqual([null, null]);
  });
});
