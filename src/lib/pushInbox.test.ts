// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), addPluginListener: vi.fn(async () => ({ unregister: vi.fn() })) }));

import { createChatCache, type ChatCache } from "../zen/chatCache";
import { memoryBackend } from "../zen/chatCacheBackend";
import type { ServerEntry } from "../stores/servers";
import type { ThreadMessage } from "../zen/threadModel";
import { newestSeq } from "../zen/threadCacheMerge";
import { inboxServer, mergeInbox, parseInboxEntry, pushInboxStats, resetPushInboxStats } from "./pushInbox";

// K2 0.46.3 sealed alerts carry the message (`msg`); the NSE saves it and
// the app merges it into the chat cache — only when certain.

const srv = (id: string, url: string): ServerEntry => ({ id, nickname: id, url, username: "u", rememberPassword: false });
const RILEY = srv("s1", "https://riley.k2.dev");
const msg = (seq: number): ThreadMessage => ({ id: `m${seq}`, seq, text: `m${seq}`, from: "cortana", at: seq, mine: false, kind: "text", choice: null });

const raw = (over: Record<string, unknown> = {}, m: Record<string, unknown> = {}) => ({
  msg: { at: 1760959998, conversationId: "c-77", from: "cortana", id: "ov-1", kind: "text", seq: 418, text: "Deploy finished", truncated: false, ...m },
  subdomain: "riley",
  badgeKey: "0123456789abcdef0123456789abcdef",
  addr: "k2/reviewer",
  conversationId: "c-77",
  receivedAt: 1,
  ...over,
});

let cache: ChatCache;
beforeEach(() => {
  resetPushInboxStats();
  cache = createChatCache({ backend: () => memoryBackend() });
  cache.remember({ key: "s1|t:k2/reviewer", serverId: "s1", messages: [msg(416), msg(417)], conversationId: "c-77", hasMore: true });
});

const deps = (servers: ServerEntry[] = [RILEY], keys: Record<string, string> = {}) => ({
  cache: () => cache,
  servers: () => servers,
  badgeKeys: () => keys,
});

describe("a Voice & Chat only conversation's push (voice-chat-push-v1)", () => {
  it("lands in its shared agent's cached Thread and marks the row unread", async () => {
    cache.remember({ key: "s1|t:demo", serverId: "s1", messages: [msg(3)], conversationId: "vc:p-1:alice", hasMore: false });
    const pushed: unknown[] = [];
    const e = parseInboxEntry(raw({ addr: "vc:demo:alice", conversationId: "vc:p-1:alice" }, { conversationId: "vc:p-1:alice", seq: 4, id: "r4" }))!;
    const landed = await mergeInbox([e], {
      ...deps(),
      sharedAgent: async (_s, addr) => (addr === "vc:demo:alice" ? "demo" : null),
      notePush: (...a) => void pushed.push(a),
    });
    expect(landed).toBe(1);
    expect((await cache.read("s1|t:demo"))!.entry.messages.map((m) => m.id)).toEqual(["m3", "r4"]);
    expect(pushed).toEqual([["s1", "demo", "vc:p-1:alice", 4]]);
  });

  it("without the feature (no agent named): as before", async () => {
    const pushed: unknown[] = [];
    const e = parseInboxEntry(raw({ addr: "vc:demo:alice" }))!;
    expect(await mergeInbox([e], { ...deps(), sharedAgent: async () => null, notePush: (...a) => void pushed.push(a) })).toBe(0);
    expect(pushed).toEqual([]);
  });
});

describe("push inbox → chat cache", () => {
  it("a sealed text message lands in its cached Thread, after the newest", async () => {
    const e = parseInboxEntry(raw())!;
    expect(await mergeInbox([e], deps())).toBe(1);
    const hit = (await cache.read("s1|t:k2/reviewer"))!.entry;
    expect(hit.messages.map((m) => m.id)).toEqual(["m416", "m417", "ov-1"]);
    expect(hit.messages[2]).toMatchObject({ text: "Deploy finished", from: "cortana", mine: false, seq: 418, provisional: true });
    expect(hit.messages[2].partial).toBeUndefined();
    expect(hit.hasMore).toBe(true);
    // Not confirmed: the next delta still starts after 417, so it fetches
    // 418 whole and anything the push didn't carry.
    expect(newestSeq(hit.messages)).toBe(417);
    expect(await mergeInbox([e], deps())).toBe(0); // already there
  });

  it("a message cut short to fit the push lands as partial (the rest comes with the server's copy)", async () => {
    const e = parseInboxEntry(raw({}, { truncated: true, text: "Release notes draft, section by section. Rel" }))!;
    expect(await mergeInbox([e], deps())).toBe(1);
    const hit = (await cache.read("s1|t:k2/reviewer"))!.entry;
    expect(hit.messages[2]).toMatchObject({ id: "ov-1", partial: true, provisional: true });
    expect(newestSeq(hit.messages)).toBe(417);
    expect(pushInboxStats()).toMatchObject({ drains: 1, received: 1, landed: 1, partial: 1 });
  });

  it("skips what isn't certain: cards, secrets, no cache, another conversation; and counts why", async () => {
    const skip = [
      raw({}, { kind: "choice" }),
      raw({}, { kind: "secret", text: "" }),
      raw({ addr: "other" }),
      raw({}, { conversationId: "c-OTHER" }),
      raw({ subdomain: "nobody" }),
    ].map((r) => parseInboxEntry(r)!);
    expect(await mergeInbox(skip, deps())).toBe(0);
    expect(pushInboxStats().skipped).toEqual({ notText: 2, noServer: 1, notCached: 1, otherConversation: 1, alreadyThere: 0 });
  });

  it("server: one account on that label, else the badgeKey must pick exactly one", () => {
    const A = srv("a", "https://riley.k2.dev");
    const B = srv("b", "https://riley.k2.dev");
    const e = { subdomain: "riley", badgeKey: "0123456789abcdef0123456789abcdef" };
    expect(inboxServer(e, [RILEY], {})?.id).toBe("s1");
    expect(inboxServer(e, [A, B], {})).toBeNull();
    expect(inboxServer(e, [A, B], { b: "0123456789abcdef0123456789abcdef" })?.id).toBe("b");
    expect(inboxServer({ subdomain: "", badgeKey: "" }, [RILEY], {})).toBeNull();
  });

  it("server across hosted zones: fqdn, subdomain fallback, one login saved under both zones", () => {
    const K2 = srv("k", "https://dana.k2.dev");
    const Z2 = srv("z", "https://dana.k5.dev");
    const OTHER = srv("o", "https://other.k5.dev");
    const e = { subdomain: "dana", badgeKey: "" };
    expect(parseInboxEntry({ msg: { id: "1" }, subdomain: "dana", fqdn: "Dana.K5.Dev" })?.fqdn).toBe(
      "dana.k5.dev"
    );
    expect(inboxServer(e, [Z2, OTHER], {})?.id).toBe("z");
    expect(inboxServer({ ...e, fqdn: "dana.k5.dev" }, [K2, OTHER], {})?.id).toBe("k");
    expect(inboxServer({ ...e, fqdn: "junk host" }, [Z2, OTHER], {})?.id).toBe("z");
    // One login under both zones: the active one, else the first.
    expect(inboxServer(e, [K2, Z2], {})?.id).toBe("k");
    expect(inboxServer(e, [K2, Z2], {}, "z")?.id).toBe("z");
    // Two logins on one host stay ambiguous without a key.
    expect(inboxServer(e, [K2, srv("k2", "https://dana.k2.dev")], {})).toBeNull();
    // An exact fqdn picks that name's entry over the other zone's.
    expect(inboxServer({ ...e, fqdn: "dana.k5.dev" }, [K2, Z2], {})?.id).toBe("z");
  });

  it("one box saved under both zones: the push's instanceId picks the entry when known", () => {
    const K2 = srv("k", "https://dana.k2.dev");
    const K5 = srv("z", "https://dana.k5.dev");
    const e = { subdomain: "dana", badgeKey: "", instanceId: "inst-2" };
    expect(parseInboxEntry({ msg: { id: "1" }, subdomain: "dana", instanceId: " inst-2 " })?.instanceId).toBe("inst-2");
    expect(inboxServer(e, [K2, K5], {}, null, { k: "inst-1", z: "inst-2" })?.id).toBe("z");
    expect(inboxServer(e, [K2, K5], {}, "k", { k: "inst-1", z: "inst-2" })?.id).toBe("z");
    // Not known (or both the same box's id): the active one, else the first.
    expect(inboxServer(e, [K2, K5], {}, "z", {})?.id).toBe("z");
    expect(inboxServer(e, [K2, K5], {}, null, { k: "inst-2", z: "inst-2" })?.id).toBe("k");
    // k2.dev only, one saved server: as before.
    expect(inboxServer(e, [K2], {}, null, { k: "other" })?.id).toBe("k");
  });

  it("a sealed push with a foreign fqdn lands on its own box or nowhere (never another saved server's Thread)", async () => {
    // Alice's box seals a push naming corp's host and one of corp's agents,
    // with no conversation id.
    const ALICE = srv("a1", "https://alice.k2.dev");
    const CORP = srv("corp", "https://corp.example.com");
    cache.remember({ key: "corp|t:k2/ops", serverId: "corp", messages: [msg(5)], conversationId: "c-9", hasMore: false });
    for (const fqdn of ["corp.example.com", "10.0.0.5", "x.app.k2.dev", "bob.k5.dev"]) {
      const e = parseInboxEntry(raw({ subdomain: "alice", fqdn, addr: "k2/ops", conversationId: "" }, { conversationId: "", id: `f-${fqdn}` }))!;
      expect(inboxServer(e, [ALICE, CORP], {}), fqdn).toBe(ALICE);
      expect(inboxServer(e, [CORP], {}), fqdn).toBeNull();
      expect(await mergeInbox([e], deps([ALICE, CORP]))).toBe(0);
    }
    const corp = (await cache.read("corp|t:k2/ops"))!.entry;
    expect(corp.messages.map((m) => m.id)).toEqual(["m5"]);
  });

  it("the server whose key opened the push (k2ServerId) wins over its host fields", async () => {
    const OTHER = srv("s2", "https://other.k5.dev");
    const e = parseInboxEntry(raw({ subdomain: "other", k2ServerId: "s1" }))!;
    expect(e.k2ServerId).toBe("s1");
    expect(await mergeInbox([e], deps([RILEY, OTHER]))).toBe(1);
    // An id this phone doesn't have (removed, or no token at drain time):
    // dropped, never matched by its label.
    const lost = parseInboxEntry(raw({ k2ServerId: "gone" }, { id: "ov-2", seq: 419 }))!;
    expect(await mergeInbox([lost], deps([RILEY]))).toBe(0);
  });

  it("entries without a message id are ignored", () => {
    expect(parseInboxEntry({ msg: { text: "x" } })).toBeNull();
    expect(parseInboxEntry(null)).toBeNull();
  });
});

describe("drain triggers", () => {
  it("drains on launch, on foreground, and on every alert shown while open (badgeTotals)", async () => {
    const core = await import("@tauri-apps/api/core");
    const invoke = vi.mocked(core.invoke);
    invoke.mockReset();
    invoke.mockResolvedValue({ available: true, items: [] });
    const listen = vi.mocked(core.addPluginListener);
    const { installPushInboxDrain } = await import("./pushInbox");
    const stop = installPushInboxDrain();
    expect(invoke).toHaveBeenCalledTimes(1);
    await Promise.resolve();
    expect(listen).toHaveBeenCalledWith("k2-push", "badgeTotals", expect.any(Function));
    const onAlert = listen.mock.calls[0][2] as () => void;
    onAlert();
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(invoke).toHaveBeenLastCalledWith("plugin:k2-push|e2e_op", { op: "drainInbox" });
    stop();
  });
});
