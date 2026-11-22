// @vitest-environment jsdom
// A Voice & Chat only login's own unread (voice-chat-push-v1): reading its
// conversation with a shared agent through `/cli/shared/thread/read`, only
// forward, and the row dots its read answers and pushes give.
import { beforeEach, describe, expect, it, vi } from "vitest";

const scoped = vi.fn();
vi.mock("../api/scopedFetch", () => ({
  NOT_CONNECTED: "Not connected",
  scopedFetch: (...a: unknown[]) => scoped(...a),
}));

import { __resetScopesForTests, noteBootStatus, scopeFor } from "../api/scope";
import { __resetServerRolesForTests, noteServerRole } from "../api/serverRole";
import { __resetSharedForTests } from "../api/shared";
import { useServersStore } from "../stores/servers";
import { __resetUnreadStoreForTests, sharedReadsOn, useUnreadStore } from "./unreadStore";
import { rowUnreadFor } from "./unread";

const answer = (over: Record<string, unknown> = {}) => ({
  ok: true,
  status: 200,
  text: JSON.stringify({
    ok: true,
    conversationId: "vc:p-1:alice",
    lastReadSeq: 7,
    lastSeq: 7,
    unread: 0,
    moved: true,
    unreadTotal: 2,
    ...over,
  }),
});

const readCalls = () => scoped.mock.calls.filter((c) => c[1] === "/cli/shared/thread/read");

function serverWith(features: string[], role = "voice_chat") {
  useServersStore.setState({
    servers: [{ id: "s1", nickname: "Box", url: "https://box.k2.example", username: "alice", rememberPassword: false }],
    tokens: { s1: "tok" },
    activeServerId: "s1",
    recovery: {},
  });
  noteServerRole("s1", role, "alice");
  noteBootStatus("s1", { phase: "ready", features });
}

beforeEach(() => {
  localStorage.clear();
  scoped.mockReset();
  scoped.mockResolvedValue(answer());
  __resetServerRolesForTests();
  __resetScopesForTests();
  __resetSharedForTests();
  __resetUnreadStoreForTests();
});

describe("reading a shared conversation", () => {
  it("POSTs exactly {agent, upToSeq} and keeps what K2 answered", async () => {
    serverWith(["voice-chat-role-v1", "voice-chat-push-v1"]);
    expect(sharedReadsOn("s1")).toBe(true);
    await useUnreadStore.getState().markSharedRead("s1", "demo", 7);
    expect(readCalls()).toHaveLength(1);
    const [scope, path, opts] = readCalls()[0];
    expect((scope as { id: string }).id).toBe("s1");
    expect(path).toBe("/cli/shared/thread/read");
    expect(opts.method).toBe("POST");
    expect(JSON.parse(opts.body)).toEqual({ agent: "demo", upToSeq: 7 });
    expect(Object.keys(JSON.parse(opts.body)).sort()).toEqual(["agent", "upToSeq"]);
    // The badge share is the login's own total; the agent maps to its conversation.
    const s = useUnreadStore.getState();
    expect(s.servers.s1.total).toBe(2);
    expect(s.servers.s1.waitingTotal).toBe(0);
    expect(s.addrs.s1.demo).toBe("vc:p-1:alice");
    // No Thread read route, ever.
    expect(scoped.mock.calls.some((c) => String(c[1]).startsWith("/cli/thread"))).toBe(false);
  });

  it("only forward of the cursor K2 answered", async () => {
    serverWith(["voice-chat-role-v1", "voice-chat-push-v1"]);
    await useUnreadStore.getState().markSharedRead("s1", "demo", 7);
    await useUnreadStore.getState().markSharedRead("s1", "demo", 7);
    await useUnreadStore.getState().markSharedRead("s1", "demo", 5);
    expect(readCalls()).toHaveLength(1);
    scoped.mockResolvedValueOnce(answer({ lastReadSeq: 9, lastSeq: 9, unreadTotal: 0 }));
    await useUnreadStore.getState().markSharedRead("s1", "demo", 9);
    expect(readCalls()).toHaveLength(2);
    expect(JSON.parse(readCalls()[1][2].body)).toEqual({ agent: "demo", upToSeq: 9 });
    expect(useUnreadStore.getState().servers.s1.total).toBe(0);
  });

  it("a newer seq seen while one read runs follows it, once", async () => {
    serverWith(["voice-chat-role-v1", "voice-chat-push-v1"]);
    let release: (v: unknown) => void = () => {};
    scoped.mockImplementationOnce(() => new Promise((r) => (release = r)));
    const first = useUnreadStore.getState().markSharedRead("s1", "demo", 7);
    void useUnreadStore.getState().markSharedRead("s1", "demo", 8);
    void useUnreadStore.getState().markSharedRead("s1", "demo", 9);
    release(answer());
    scoped.mockResolvedValueOnce(answer({ lastReadSeq: 9, lastSeq: 9 }));
    await first;
    expect(readCalls().map((c) => JSON.parse(c[2].body).upToSeq)).toEqual([7, 9]);
  });

  it("gated: without voice-chat-push-v1, or for any other login, nothing is sent", async () => {
    serverWith(["voice-chat-role-v1"]);
    expect(sharedReadsOn("s1")).toBe(false);
    await useUnreadStore.getState().markSharedRead("s1", "demo", 7);
    serverWith(["voice-chat-role-v1", "voice-chat-push-v1"], "member");
    expect(sharedReadsOn("s1")).toBe(false);
    await useUnreadStore.getState().markSharedRead("s1", "demo", 7);
    expect(scoped).not.toHaveBeenCalled();
    expect(scopeFor("s1").id).toBe("s1");
  });
});

describe("row dots from pushes and reads", () => {
  it("a push marks its agent's row unread; a read clears it", async () => {
    serverWith(["voice-chat-role-v1", "voice-chat-push-v1"]);
    useUnreadStore.getState().noteSharedPush("s1", "demo", "vc:p-1:alice", 4);
    const dot = () => {
      const s = useUnreadStore.getState();
      return rowUnreadFor(s.servers, s.addrs, "s1", { kind: "agent", addr: "demo" });
    };
    expect(dot()).not.toBeNull();
    await useUnreadStore.getState().markSharedRead("s1", "demo", 4);
    expect(dot()).toBeNull();
    // A push at or below the read cursor never marks it again.
    useUnreadStore.getState().noteSharedPush("s1", "demo", "vc:p-1:alice", 6);
    expect(dot()).toBeNull();
  });

  it("a push on a server without the feature changes nothing", () => {
    serverWith(["voice-chat-role-v1"]);
    useUnreadStore.getState().noteSharedPush("s1", "demo", "vc:p-1:alice", 4);
    expect(useUnreadStore.getState().servers.s1).toBeUndefined();
  });

  it("the summary refresh keeps the login's own unread (no summary route for it)", async () => {
    serverWith(["voice-chat-role-v1", "voice-chat-push-v1", "thread-read-v1"]);
    useUnreadStore.getState().noteSharedPush("s1", "demo", "vc:p-1:alice", 4);
    await useUnreadStore.getState().refresh("s1");
    expect(useUnreadStore.getState().servers.s1).toBeDefined();
    expect(scoped).not.toHaveBeenCalled();
  });
});
