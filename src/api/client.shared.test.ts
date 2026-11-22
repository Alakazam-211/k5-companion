// @vitest-environment jsdom
// A Voice & Chat only login's Thread reads and posts ride `/cli/shared*`
// (K2 0.46.10); every other login's go to `/cli/thread*` as before.
import { beforeEach, describe, expect, it, vi } from "vitest";

const scoped = vi.fn();
vi.mock("./scopedFetch", () => ({
  NOT_CONNECTED: "Not connected",
  scopedFetch: (...a: unknown[]) => scoped(...a),
}));

import { getThread, postThread } from "./client";
import { fetchThreadDelta } from "./threadDelta";
import { __resetServerRolesForTests, noteServerRole } from "./serverRole";
import { __resetSharedForTests } from "./shared";
import { fakeScope } from "../test/fakeScope";

const ok = (body: unknown) => ({ ok: true, status: 200, text: JSON.stringify(body) });
const scope = () => fakeScope({ id: "s1", username: "alice", features: ["thread-delta-v1", "voice-chat-role-v1"] });

beforeEach(() => {
  localStorage.clear();
  __resetServerRolesForTests();
  __resetSharedForTests();
  scoped.mockReset();
});

describe("Voice & Chat only: the shared routes, never /cli/thread", () => {
  beforeEach(() => noteServerRole("s1", "voice_chat", "alice"));

  it("reads the newest page and older pages (before_seq)", async () => {
    scoped.mockResolvedValue(ok({ conversation_id: "vc:p:alice", has_more: true, items: [{ seq: 2, id: "a", doc: { body: "x" } }] }));
    const r = await getThread(scope(), "demo");
    expect(scoped.mock.calls[0][1]).toBe("/cli/shared/thread");
    expect(scoped.mock.calls[0][2].query).toEqual({ agent: "demo", limit: "50" });
    expect(r.ok).toBe(true);
    expect(r.data?.conversation_id).toBe("vc:p:alice");
    expect(r.data?.has_more).toBe(true);
    await getThread(scope(), "demo", 50, 20);
    expect(scoped.mock.calls[1][2].query).toEqual({ agent: "demo", limit: "50", before_seq: "20" });
  });

  it("reads deltas after the newest seq held", async () => {
    scoped.mockResolvedValue(
      ok({ conversation_id: "vc:p:alice", items: [{ seq: 6, id: "n" }], changed: [], removed: [{ id: "d", seq: 2 }], has_more: false })
    );
    const r = await fetchThreadDelta(scope(), "demo", 5);
    expect(scoped.mock.calls[0][1]).toBe("/cli/shared/thread");
    expect(scoped.mock.calls[0][2].query).toEqual({ agent: "demo", after_seq: "5", limit: "50" });
    expect(r.data).toMatchObject({ hasMore: false, conversationId: "vc:p:alice", removed: [{ id: "d", seq: 2 }] });
    expect(r.data?.items).toHaveLength(1);
  });

  it("posts the words as itself, no files", async () => {
    scoped.mockResolvedValue(ok({ id: "m1", seq: 7, via: "compose", from: "alice" }));
    const r = await postThread(scope(), "demo", "hello", ["a.txt"], "cid-1");
    expect(scoped.mock.calls[0][1]).toBe("/cli/shared/thread/post");
    expect(JSON.parse(scoped.mock.calls[0][2].body)).toEqual({ agent: "demo", text: "hello", via: "compose", clientMsgId: "cid-1" });
    expect(r.ok).toBe(true);
  });

  it("asks no /cli/thread route at all", async () => {
    scoped.mockResolvedValue(ok({ items: [] }));
    await getThread(scope(), "demo");
    await fetchThreadDelta(scope(), "demo", 1);
    for (const c of scoped.mock.calls) expect(String(c[1]).startsWith("/cli/thread")).toBe(false);
  });
});

describe("any other login: unchanged", () => {
  it("member reads and posts go to /cli/thread", async () => {
    noteServerRole("s1", "member", "alice");
    scoped.mockResolvedValue(ok({ items: [] }));
    await getThread(scope(), "demo");
    expect(String(scoped.mock.calls[0][1])).toMatch(/^\/cli\/thread\?addr=demo&limit=50$/);
    await fetchThreadDelta(scope(), "demo", 3);
    expect(scoped.mock.calls[1][1]).toBe("/cli/thread");
    await postThread(scope(), "demo", "hi");
    expect(String(scoped.mock.calls[2][1])).toBe("/cli/thread/post");
    expect(JSON.parse(scoped.mock.calls[2][2].body)).toEqual({ addr: "demo", text: "hi", via: "compose" });
  });
});
