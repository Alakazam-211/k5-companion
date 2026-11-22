import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const scoped = vi.fn();
vi.mock("./scopedFetch", () => ({
  NOT_CONNECTED: "Not connected",
  scopedFetch: (...a: unknown[]) => scoped(...a),
}));

import { fakeScope } from "../test/fakeScope";
import { DAEMON_FEATURES } from "./scope";
import {
  FEATURE_VOICE_CHAT_ROLE,
  SHARED_CARD_KIND,
  SHARED_POST_EVERY_MS,
  SHARED_TEXT_MAX,
  __resetSharedForTests,
  fetchSharedList,
  fetchSharedThread,
  onSharedActivity,
  parseSharedAgent,
  parseSharedError,
  parseSharedList,
  parseSharedThread,
  postSharedThread,
  parseSharedRead,
  postSharedRead,
  sharedAgentGone,
  sharedAgentOfAddr,
  sharedPushAgent,
  sharedPushSupported,
  sharedItem,
  sharedLastReadOk,
  sharedPostAt,
  sharedPostText,
  sharedPostWaitCode,
  sharedReadAt,
  sharedSupported,
} from "./shared";

const ok = (body: unknown) => ({ ok: true, status: 200, text: JSON.stringify(body) });
const refuse = (status: number, code: string, retryAfterMs?: number) => ({
  ok: false,
  status,
  text: JSON.stringify({ ok: false, error: { code, hint: `${code} hint`, ...(retryAfterMs != null ? { retryAfterMs } : {}) } }),
});

const AGENT = {
  id: "p-1",
  address: "demo",
  name: "Demo",
  color: "#0D9488",
  icon: "data:image/png;base64,AAAA",
  activity: "working",
  conversationId: "vc:p-1:alice",
  conversationAddress: "vc:demo:alice",
};

beforeEach(() => {
  scoped.mockReset();
  __resetSharedForTests();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("the feature and the parsers", () => {
  it("is gated on voice-chat-role-v1", () => {
    expect(DAEMON_FEATURES).toContain(FEATURE_VOICE_CHAT_ROLE);
    expect(sharedSupported(fakeScope())).toBe(false);
    expect(sharedSupported(fakeScope({ features: ["voice-chat-role-v1"] }))).toBe(true);
  });

  it("reads one shared agent: look, activity and its own conversation", () => {
    expect(parseSharedAgent(AGENT)).toEqual({
      id: "p-1",
      address: "demo",
      name: "Demo",
      color: "#0d9488",
      icon: "data:image/png;base64,AAAA",
      activity: "working",
      conversationId: "vc:p-1:alice",
      conversationAddress: "vc:demo:alice",
      // Without voice-chat-push-v1's counts: null.
      unread: null,
      lastSeq: null,
      lastReadSeq: null,
    });
    // Missing id or address: not a row. A bad colour / non-image icon: null.
    expect(parseSharedAgent({ address: "x" })).toBeNull();
    expect(parseSharedAgent({ id: "x" })).toBeNull();
    const loose = parseSharedAgent({ id: "p", address: "a", color: "red", icon: "https://x.example/i.png", activity: "?" });
    expect(loose).toMatchObject({ name: "a", color: null, icon: null, activity: "idle", conversationId: null });
  });

  it("reads the list, dropping junk and repeats", () => {
    const l = parseSharedList({
      ok: true,
      role: "voice_chat",
      agents: [AGENT, { ...AGENT, name: "again" }, "junk", { id: "p-2", address: "other", activity: "waiting" }],
      gardens: [{ id: "g1", name: "Lab" }, { name: "no id" }],
    });
    expect(l?.role).toBe("voice_chat");
    expect(l?.agents.map((a) => [a.address, a.activity])).toEqual([
      ["demo", "working"],
      ["other", "waiting"],
    ]);
    expect(l?.gardens).toEqual([{ id: "g1", name: "Lab" }]);
    expect(parseSharedList({ ok: false })).toBeNull();
    expect(parseSharedList([])).toBeNull();
  });

  it("reads the list's unread and cursors (voice-chat-push-v1), null when absent or junk", () => {
    const l = parseSharedList({
      ok: true,
      agents: [
        { ...AGENT, unread: 3, lastSeq: 12, lastReadSeq: 9 },
        { id: "p-2", address: "other", unread: -1, lastSeq: 1.5, lastReadSeq: "4" },
      ],
      unreadTotal: 3,
    });
    expect(l?.agents[0]).toMatchObject({ unread: 3, lastSeq: 12, lastReadSeq: 9 });
    expect(l?.agents[1]).toMatchObject({ unread: null, lastSeq: null, lastReadSeq: null });
    expect(l?.unreadTotal).toBe(3);
    expect(parseSharedList({ ok: true, agents: [] })?.unreadTotal).toBeNull();
  });

  it("reads K2's refusals, both shapes", () => {
    expect(parseSharedError(429, JSON.stringify({ ok: false, error: { code: "agent_busy", hint: "h", retryAfterMs: 5000 } }))).toEqual({
      status: 429,
      code: "agent_busy",
      hint: "h",
      retryAfterMs: 5000,
    });
    expect(parseSharedError(403, JSON.stringify({ error: "role_required", message: "m" }))).toMatchObject({
      code: "role_required",
      hint: "m",
      retryAfterMs: null,
    });
    expect(parseSharedError(429, "not json").code).toBe("rate_limited");
  });

  it("a Thread read keeps the delta shape, strips files and turns cards into the desktop fallback", () => {
    const t = parseSharedThread({
      conversation_id: "vc:p-1:alice",
      has_more: true,
      after_seq: 0,
      rev: 3,
      items: [
        { seq: 1, id: "a", doc: { id: "a", body: "hello", attachments: [{ n: 0 }], attachmentCount: 1 } },
        { seq: 2, id: "b", doc: { id: "b", kind: "choice", body: "Pick", choice: { prompt: "Pick", options: ["A"] } } },
        { seq: 3, id: "c", doc: { id: "c", kind: "secret", secret: { name: "KEY", status: "pending" } } },
      ],
      changed: [{ seq: 1, id: "a", doc: { id: "a", kind: "approval", approval: { requestId: "r" } } }],
      removed: [{ id: "z", seq: 9 }],
      activity: "waiting",
      conversationId: "vc:p-1:alice",
      conversationAddress: "vc:demo:alice",
    });
    expect(t).not.toBeNull();
    expect(t!.has_more).toBe(true);
    expect(t!.activity).toBe("waiting");
    expect(t!.conversationId).toBe("vc:p-1:alice");
    expect(t!.conversationAddress).toBe("vc:demo:alice");
    const [a, b, c] = t!.items!;
    expect(a.doc).toEqual({ id: "a", body: "hello" });
    expect(b.doc).toEqual({ id: "b", kind: SHARED_CARD_KIND, body: "Pick" });
    expect(c.doc).toEqual({ id: "c", kind: SHARED_CARD_KIND });
    expect(t!.changed![0].doc).toEqual({ id: "a", kind: SHARED_CARD_KIND });
    expect(t!.removed).toEqual([{ id: "z", seq: 9 }]);
    expect(parseSharedThread({ conversation_id: "x" })).toBeNull();
    // A flat item (no doc) is cleaned the same way.
    expect(sharedItem({ id: "f", kind: "handoff", handoff: {} })).toEqual({ id: "f", kind: SHARED_CARD_KIND });
  });

  it("a reply goes as replyTo + the words; K2 writes the header", () => {
    expect(sharedPostText("  hi  ")).toEqual({ text: "hi" });
    expect(sharedPostText("↩ #42 demo:\n> the quote\n> more\n\nmy words")).toEqual({ text: "my words", replyTo: 42 });
    expect(sharedPostText("↩ part of #7 demo:\n> bit\n\nok")).toEqual({ text: "ok", replyTo: 7 });
    // No #N: the words alone.
    expect(sharedPostText("↩ demo:\n> q\n\nwords")).toEqual({ text: "words" });
    // Not a reply header after all: as typed.
    expect(sharedPostText("↩ not a header")).toEqual({ text: "↩ not a header" });
  });
});

describe("the routes", () => {
  it("GET /cli/shared, Bearer, no revive", async () => {
    scoped.mockResolvedValueOnce(ok({ ok: true, role: "voice_chat", agents: [AGENT], gardens: [] }));
    const r = await fetchSharedList(fakeScope());
    const [, path, opts] = scoped.mock.calls[0];
    expect(path).toBe("/cli/shared");
    expect(opts.method).toBe("GET");
    expect(opts.revive).toBe(false);
    expect(opts.query).toBeUndefined();
    expect(r.ok).toBe(true);
    expect(r.data?.agents[0].address).toBe("demo");
  });

  it("a Thread read names the agent and ONE cursor, each param once", async () => {
    scoped.mockResolvedValue(ok({ items: [], activity: "idle" }));
    await fetchSharedThread(fakeScope(), "demo", { limit: 50, after_seq: 12, before_seq: 3 });
    expect(scoped.mock.calls[0][1]).toBe("/cli/shared/thread");
    expect(scoped.mock.calls[0][2].query).toEqual({ agent: "demo", limit: "50", after_seq: "12" });
    await fetchSharedThread(fakeScope(), "demo", { limit: 50, before_seq: 3 });
    expect(scoped.mock.calls[1][2].query).toEqual({ agent: "demo", limit: "50", before_seq: "3" });
    await fetchSharedThread(fakeScope(), "demo");
    expect(scoped.mock.calls[2][2].query).toEqual({ agent: "demo" });
  });

  it("each read reports the agent's activity", async () => {
    const seen: string[] = [];
    const off = onSharedActivity((s, a, act) => seen.push(`${s}:${a}:${act}`));
    scoped.mockResolvedValueOnce(ok({ items: [], activity: "working" }));
    await fetchSharedThread(fakeScope({ id: "s9" }), "demo");
    off();
    expect(seen).toEqual(["s9:demo:working"]);
  });

  it("a read 429 waits out retryAfterMs on the phone, then reads again", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const s = fakeScope();
    scoped.mockResolvedValueOnce(refuse(429, "rate_limited", 4000));
    const first = await fetchSharedThread(s, "demo", { after_seq: 1 });
    expect(first).toMatchObject({ ok: false, status: 429, code: "rate_limited", retryAfterMs: 4000 });
    expect(sharedReadAt(s.id)).toBe(1_004_000);
    expect(sharedLastReadOk(s.id)).toBe(false);
    // Inside the wait: answered here, nothing sent.
    const held = await fetchSharedThread(s, "demo", { after_seq: 1 });
    expect(held).toMatchObject({ ok: false, status: 429, code: "rate_limited" });
    expect(scoped).toHaveBeenCalledTimes(1);
    vi.setSystemTime(1_004_001);
    scoped.mockResolvedValueOnce(ok({ items: [] }));
    expect((await fetchSharedThread(s, "demo", { after_seq: 1 })).ok).toBe(true);
    expect(scoped).toHaveBeenCalledTimes(2);
    expect(sharedLastReadOk(s.id)).toBe(true);
  });

  it("a post: agent, words, clientMsgId, via compose, replyTo; nothing else", async () => {
    scoped.mockResolvedValueOnce(ok({ id: "m1", seq: 4, via: "compose", from: "alice" }));
    const r = await postSharedThread(fakeScope(), { agent: "demo", text: "↩ #3 demo:\n> q\n\nyes", clientMsgId: "c1" });
    const [, path, opts] = scoped.mock.calls[0];
    expect(path).toBe("/cli/shared/thread/post");
    expect(opts.method).toBe("POST");
    expect(JSON.parse(opts.body)).toEqual({ agent: "demo", text: "yes", via: "compose", clientMsgId: "c1", replyTo: 3 });
    expect(r.ok).toBe(true);
  });

  it("over 2000 characters is refused on the phone, nothing sent", async () => {
    const r = await postSharedThread(fakeScope(), { agent: "demo", text: "x".repeat(SHARED_TEXT_MAX + 1) });
    expect(r).toMatchObject({ ok: false, code: "too_large" });
    expect(scoped).not.toHaveBeenCalled();
    // Exactly the cap goes.
    scoped.mockResolvedValueOnce(ok({ id: "m" }));
    expect((await postSharedThread(fakeScope(), { agent: "demo", text: "x".repeat(SHARED_TEXT_MAX) })).ok).toBe(true);
  });

  it("after a post the next waits 10 s on the phone", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(2_000_000);
    const s = fakeScope();
    scoped.mockResolvedValueOnce(ok({ id: "m" }));
    expect((await postSharedThread(s, { agent: "demo", text: "one" })).ok).toBe(true);
    expect(sharedPostAt(s.id)).toBe(2_000_000 + SHARED_POST_EVERY_MS);
    const second = await postSharedThread(s, { agent: "demo", text: "two" });
    expect(second).toMatchObject({ ok: false, code: "rate_limited", retryAfterMs: SHARED_POST_EVERY_MS });
    expect(scoped).toHaveBeenCalledTimes(1);
  });

  it("agent_busy is reported with no wait; the day's limit holds posts", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(3_000_000);
    const s = fakeScope();
    scoped.mockResolvedValueOnce(refuse(429, "agent_busy", 5000));
    const busy = await postSharedThread(s, { agent: "demo", text: "hi" });
    expect(busy).toMatchObject({ ok: false, status: 429, code: "agent_busy" });
    expect(sharedPostAt(s.id)).toBe(0);
    scoped.mockResolvedValueOnce(refuse(429, "daily_limit", 3_600_000));
    const day = await postSharedThread(s, { agent: "demo", text: "hi" });
    expect(day).toMatchObject({ code: "daily_limit" });
    expect(sharedPostWaitCode(s.id)).toBe("daily_limit");
    const held = await postSharedThread(s, { agent: "demo", text: "hi" });
    expect(held).toMatchObject({ ok: false, code: "daily_limit" });
    expect(scoped).toHaveBeenCalledTimes(2);
    // Reads are not held by the post budget.
    expect(sharedReadAt(s.id)).toBe(0);
  });

  it("not_shared marks the agent gone until a read works again", async () => {
    const s = fakeScope();
    scoped.mockResolvedValueOnce(refuse(403, "not_shared"));
    const r = await fetchSharedThread(s, "demo", { after_seq: 3 });
    expect(r).toMatchObject({ ok: false, status: 403, code: "not_shared" });
    expect(sharedAgentGone(s.id, "demo")).toBe(true);
    expect(sharedAgentGone(s.id, "other")).toBe(false);
    // An empty conversation is a 200 with no items: shared (again).
    scoped.mockResolvedValueOnce(ok({ items: [], conversationId: "vc:p-1:alice", conversationAddress: "vc:demo:alice" }));
    const empty = await fetchSharedThread(s, "demo");
    expect(empty.ok && empty.data?.items).toEqual([]);
    expect(empty.ok && empty.data?.conversationId).toBe("vc:p-1:alice");
    expect(sharedAgentGone(s.id, "demo")).toBe(false);
    // A post refused the same way marks it too (a 404 body reads the same).
    scoped.mockResolvedValueOnce(refuse(404, "not_shared"));
    expect((await postSharedThread(s, { agent: "demo", text: "hi" })).code).toBe("not_shared");
    expect(sharedAgentGone(s.id, "demo")).toBe(true);
  });

  it("the read route: exactly {agent, upToSeq}, its answer parsed", async () => {
    scoped.mockResolvedValueOnce(
      ok({ ok: true, conversationId: "vc:p-1:alice", lastReadSeq: 5, lastSeq: 6, unread: 1, moved: true, unreadTotal: 3 })
    );
    const r = await postSharedRead(fakeScope(), "demo", 5.7);
    const [, path, opts] = scoped.mock.calls[0];
    expect(path).toBe("/cli/shared/thread/read");
    expect(opts.method).toBe("POST");
    expect(JSON.parse(opts.body)).toEqual({ agent: "demo", upToSeq: 5 });
    expect(r.data).toEqual({ conversationId: "vc:p-1:alice", lastReadSeq: 5, lastSeq: 6, unread: 1, moved: true, unreadTotal: 3 });
    expect(parseSharedRead({ lastReadSeq: 1 })).toBeNull();
  });

  it("a push's vc: address names its shared agent, on a server with voice-chat-push-v1 only", async () => {
    expect(sharedAgentOfAddr("vc:demo:alice")).toBe("demo");
    expect(sharedAgentOfAddr(" vc:team-bot:alice ")).toBe("team-bot");
    expect(sharedAgentOfAddr("demo")).toBeNull();
    expect(sharedAgentOfAddr("vc::alice")).toBeNull();
    expect(sharedAgentOfAddr(null)).toBeNull();
    expect(sharedPushSupported(fakeScope({ features: ["voice-chat-push-v1"] }))).toBe(true);
    expect(await sharedPushAgent(fakeScope({ id: "", features: ["voice-chat-push-v1"] }), "vc:demo:alice")).toBe("demo");
    expect(await sharedPushAgent(fakeScope({ id: "", features: ["voice-chat-role-v1"] }), "vc:demo:alice")).toBeNull();
    expect(await sharedPushAgent(fakeScope({ id: "", features: ["voice-chat-push-v1"] }), "k2/reviewer")).toBeNull();
  });

  it("a network failure reads as unreachable", async () => {
    scoped.mockRejectedValueOnce(new Error("offline"));
    const r = await fetchSharedList(fakeScope());
    expect(r).toEqual({ ok: false, error: "Could not reach server: offline" });
  });
});
