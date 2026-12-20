import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A plain localStorage for the node test environment (sends' recency).
vi.hoisted(() => {
  const m = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    writable: true,
    value: {
      getItem: (k: string) => (m.has(k) ? (m.get(k) as string) : null),
      setItem: (k: string, v: string) => void m.set(k, String(v)),
      removeItem: (k: string) => void m.delete(k),
      clear: () => m.clear(),
    },
  });
});

const core = vi.hoisted(() => ({ invoke: vi.fn(async (..._args: unknown[]) => ({ ok: true }) as unknown), isTauri: vi.fn(() => true) }));
vi.mock("@tauri-apps/api/core", () => core);
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: vi.fn() }));
const servers = vi.hoisted(() => ({
  state: {
    servers: [
      { id: "s1", url: "https://box.k2.dev", nickname: "Box", username: "sam" },
      { id: "s2", url: "https://other.example.com", nickname: "", username: "sam" },
    ],
    tokens: { s1: "t1", s2: "t2" },
    activeServerId: "s1",
  },
}));
vi.mock("../stores/servers", () => ({ useServersStore: { getState: () => servers.state } }));

import {
  SHARE_MAX_CONVERSATIONS,
  __resetShareTargetsForTests,
  __setShareIosForTests,
  buildShareSnapshot,
  forgetShareServer,
  noteShareSend,
  onShareSent,
  parseShareConversationId,
  pruneShareDonations,
  SHARE_SEED_RECENT_MS,
  refreshKnownShareDonations,
  refreshShareDonations,
  shareConversationId,
  shareRefreshTarget,
  shareSentAt,
  withShareAvatars,
  writeShareSnapshot,
  type ShareInputs,
  type ShareServer,
} from "./shareTargets";
import { __setAvatarCacheDepsForTests, flushAvatarCache, queueShareAvatars, shareAvatarKey } from "./avatarCache";
import { __resetShareReadsForTests, forgetShareReads, noteShareAgentsRead, noteShareChatRead, SHARE_READ_FRESH_MS } from "./shareReads";

const S1: ShareServer = { id: "s1", url: "https://box.k2.dev", label: "Box", role: null, attachments: true, clientMsgId: true, homeChatFiles: true };
const S2: ShareServer = { id: "s2", url: "https://other.example.com", label: "other.example.com", role: "voice_chat", attachments: false, clientMsgId: false };

function inputs(over: Partial<ShareInputs> = {}): ShareInputs {
  return { now: 1_800_000_000_000, servers: [S1, S2], agents: [], dms: [], channels: [], sentAt: {}, ...over };
}

beforeEach(() => {
  __resetShareTargetsForTests();
  __resetShareReadsForTests();
  core.invoke.mockClear();
  core.invoke.mockImplementation(async () => ({ ok: true }));
});
afterEach(() => {
  __setShareIosForTests(null);
  __setAvatarCacheDepsForTests(null);
});

const PNG = "data:image/png;base64,iVBORw0KGgo=";

/** The avatar cache on iOS, with a native side that takes everything. */
function nativeCache() {
  __setAvatarCacheDepsForTests({
    enabled: () => true,
    availability: async () => ({ available: true, platform: "ios" }),
    call: async () => ({ available: true }),
    flushMs: 60_000,
  });
}

/** `id`'s share picture under `rev`: queued, and landed unless `land` is false. */
async function sharePicture(id: string, rev: string, land = true) {
  queueShareAvatars([{ key: shareAvatarKey(id), rev, dataUrl: PNG }]);
  if (land) await flushAvatarCache();
}

function donations() {
  return core.invoke.mock.calls
    .filter((c) => (c[1] as { op?: string } | undefined)?.op === "donate")
    .map((c) => c[1] as Record<string, unknown>);
}

describe("the conversation id", () => {
  it("is <serverId>|<kind>|<key>, the same on iOS and Android", () => {
    expect(shareConversationId("s1", "agent", "atlas")).toBe("s1|agent|atlas");
    expect(shareConversationId("s1", "dm", "42")).toBe("s1|dm|42");
    expect(shareConversationId("s1", "channel", " 7 ")).toBe("s1|channel|7");
    expect(shareConversationId("", "agent", "atlas")).toBeNull();
    expect(shareConversationId("s1", "agent", "")).toBeNull();
    expect(shareConversationId("a|b", "agent", "x")).toBeNull();
  });

  it("parses back, keeping a key with bars in it", () => {
    expect(parseShareConversationId("s1|agent|vc:demo:sam")).toEqual({ serverId: "s1", kind: "agent", key: "vc:demo:sam" });
    expect(parseShareConversationId("s1|dm|4|2")).toEqual({ serverId: "s1", kind: "dm", key: "4|2" });
    expect(parseShareConversationId("thread:atlas")).toBeNull();
    expect(parseShareConversationId("s1|room|1")).toBeNull();
  });
});

describe("the snapshot", () => {
  it("lists agents, DMs and channels newest first, with their pictures' keys", () => {
    const snap = buildShareSnapshot(
      inputs({
        agents: [
          { serverId: "s1", addr: "atlas", name: "Atlas", projectId: "P1", path: "/work/atlas", color: "#123456", lastAt: 1_700_000_000 },
          { serverId: "s1", addr: "nova", name: "Nova", projectId: "P2", path: "/work/nova", lastAt: null },
        ],
        dms: [{ serverId: "s1", conv: "42", ext: "k2:connect:ana", name: "Ana Lee", username: "ana", hasPicture: true, color: "#3a9e96", lastAt: 1_750_000_000_000 }],
        channels: [{ serverId: "s1", conv: "7", name: "#general", lastAt: 1_760_000_000_000 }],
      })
    );
    expect(snap.v).toBe(1);
    expect(snap.conversations.map((c) => c.id)).toEqual(["s1|channel|7", "s1|dm|42", "s1|agent|atlas", "s1|agent|nova"]);
    const [channel, dm, atlas, nova] = snap.conversations;
    expect(channel).toMatchObject({ kind: "channel", title: "general", conv: "7", avatarKey: null });
    expect(dm).toMatchObject({ kind: "dm", title: "Ana Lee", conv: "42", ext: "k2:connect:ana", avatarKey: "box|person:k2:connect:ana", initials: "AL" });
    // Seconds become ms.
    expect(atlas).toMatchObject({
      kind: "agent",
      addr: "atlas",
      avatarKey: "box|p1",
      color: "#123456",
      lastAt: 1_700_000_000_000,
      workspace: "atlas",
      uploadDir: "/work/atlas/.k2/downloads",
    });
    expect(nova.lastAt).toBeNull();
  });

  it("holds no tokens and no message text", () => {
    const snap = buildShareSnapshot(
      inputs({ agents: [{ serverId: "s1", addr: "atlas", name: "Atlas", path: "/work/atlas" }] })
    );
    const json = JSON.stringify(snap);
    expect(json).not.toMatch(/t1|t2|token/i);
    expect(Object.keys(snap.servers[0]).sort()).toEqual(["attachments", "clientMsgId", "homeChatFiles", "id", "label", "role", "url"]);
  });

  it("a Voice & Chat login's agents take no files", () => {
    const snap = buildShareSnapshot(inputs({ agents: [{ serverId: "s2", addr: "demo", name: "Demo", shared: true, path: "/x" }] }));
    expect(snap.conversations[0]).toMatchObject({ id: "s2|agent|demo", workspace: null, uploadDir: null, avatarKey: null });
  });

  it("a send from this phone counts as recent", () => {
    const snap = buildShareSnapshot(
      inputs({
        agents: [
          { serverId: "s1", addr: "atlas", name: "Atlas", lastAt: 1_000_000_000_000 },
          { serverId: "s1", addr: "nova", name: "Nova", lastAt: null },
        ],
        sentAt: { "s1|agent|nova": 1_799_000_000_000 },
      })
    );
    expect(snap.conversations[0]).toMatchObject({ id: "s1|agent|nova", lastAt: 1_799_000_000_000 });
  });

  it("keeps at most the newest SHARE_MAX_CONVERSATIONS, and drops unknown servers and repeats", () => {
    const agents = Array.from({ length: SHARE_MAX_CONVERSATIONS + 10 }, (_, i) => ({
      serverId: "s1",
      addr: `a${i}`,
      name: `Agent ${i}`,
      lastAt: 1_700_000_000_000 + i,
    }));
    agents.push({ serverId: "gone", addr: "x", name: "X", lastAt: 1_900_000_000_000 });
    agents.push({ ...agents[0] });
    const snap = buildShareSnapshot(inputs({ agents }));
    expect(snap.conversations).toHaveLength(SHARE_MAX_CONVERSATIONS);
    expect(snap.conversations[0].id).toBe(`s1|agent|a${SHARE_MAX_CONVERSATIONS + 9}`);
    expect(snap.conversations.some((c) => c.server === "gone")).toBe(false);
  });

  it("is written for the extension only on iOS, and only when it changed", async () => {
    const snap = buildShareSnapshot(inputs({ agents: [{ serverId: "s1", addr: "atlas", name: "Atlas" }] }));
    __setShareIosForTests(false);
    expect(await writeShareSnapshot(snap)).toBe(false);
    expect(core.invoke).not.toHaveBeenCalled();

    __setShareIosForTests(true);
    expect(await writeShareSnapshot(snap)).toBe(true);
    expect(core.invoke).toHaveBeenCalledTimes(1);
    const [cmd, args] = core.invoke.mock.calls[0] as [string, { op: string; json: string }];
    expect(cmd).toBe("plugin:k2-push|share_op");
    expect(args.op).toBe("snapshot");
    expect(JSON.parse(args.json)).toEqual(snap);
    // Only the time changed: not written again.
    await writeShareSnapshot({ ...snap, at: snap.at + 5000 });
    expect(core.invoke).toHaveBeenCalledTimes(1);
  });
});

describe("files per conversation (myPerms)", () => {
  it("a DM or channel whose myPerms lack ATTACH_FILES says filesAllowed: false; allowed or unknown says nothing", () => {
    const snap = buildShareSnapshot(
      inputs({
        dms: [
          { serverId: "s1", conv: "42", ext: "k2:connect:ana", name: "Ana", filesAllowed: false },
          { serverId: "s1", conv: "43", ext: "k2:connect:ben", name: "Ben", filesAllowed: true },
        ],
        channels: [
          { serverId: "s1", conv: "7", name: "general", filesAllowed: false },
          { serverId: "s1", conv: "8", name: "random", filesAllowed: null },
        ],
      })
    );
    const by = new Map(snap.conversations.map((c) => [c.id, c] as const));
    expect(by.get("s1|dm|42")?.filesAllowed).toBe(false);
    expect(by.get("s1|channel|7")?.filesAllowed).toBe(false);
    expect(by.get("s1|dm|43")).not.toHaveProperty("filesAllowed");
    expect(by.get("s1|channel|8")).not.toHaveProperty("filesAllowed");
  });
});

describe("a send", () => {
  it("donates an outgoing message for an agent, with its picture key", () => {
    __setShareIosForTests(true);
    noteShareSend({ kind: "agent", serverId: "s1", addr: "atlas", name: "Atlas", projectId: "P1", color: "#123456" }, 1000);
    expect(core.invoke).toHaveBeenCalledWith("plugin:k2-push|share_op", {
      op: "donate",
      id: "s1|agent|atlas",
      title: "Atlas",
      avatarKey: "box|p1",
      color: "#123456",
      initials: "A",
      ext: null,
    });
    expect(shareSentAt()).toEqual({ "s1|agent|atlas": 1000 });
  });

  it("donates a DM as the person and a channel by name", () => {
    __setShareIosForTests(true);
    noteShareSend({ kind: "dm", serverId: "s1", conv: "42", name: "Ana Lee", ext: "k2:connect:ana", hasPicture: false, color: "#3a9e96" });
    noteShareSend({ kind: "channel", serverId: "s2", conv: "7", name: "#general" });
    expect(core.invoke).toHaveBeenNthCalledWith(1, "plugin:k2-push|share_op", {
      op: "donate",
      id: "s1|dm|42",
      title: "Ana Lee",
      avatarKey: null,
      color: "#3a9e96",
      initials: "AL",
      ext: "k2:connect:ana",
    });
    expect(core.invoke).toHaveBeenNthCalledWith(2, "plugin:k2-push|share_op", {
      op: "donate",
      id: "s2|channel|7",
      title: "general",
      avatarKey: null,
      color: null,
      initials: "G",
      ext: null,
    });
  });

  it("off iOS: no donation, but the recency and the snapshot's refresh still happen", () => {
    __setShareIosForTests(false);
    const heard = vi.fn();
    onShareSent(heard);
    noteShareSend({ kind: "agent", serverId: "s1", addr: "atlas", name: "Atlas" }, 5);
    expect(core.invoke).not.toHaveBeenCalled();
    expect(heard).toHaveBeenCalledTimes(1);
    expect(shareSentAt()["s1|agent|atlas"]).toBe(5);
  });

  it("a removed server's suggestions and sends go", async () => {
    __setShareIosForTests(true);
    noteShareSend({ kind: "agent", serverId: "s1", addr: "atlas", name: "Atlas" }, 5);
    noteShareSend({ kind: "agent", serverId: "s2", addr: "demo", name: "Demo" }, 6);
    core.invoke.mockClear();
    await forgetShareServer("s1");
    expect(core.invoke).toHaveBeenCalledWith("plugin:k2-push|share_op", { op: "forget", server: "s1" });
    expect(shareSentAt()).toEqual({ "s2|agent|demo": 6 });
  });

  it("never throws into the send, even when the plugin fails", () => {
    __setShareIosForTests(true);
    core.invoke.mockImplementation(async () => {
      throw new Error("no plugin");
    });
    expect(() => noteShareSend({ kind: "agent", serverId: "s1", addr: "atlas" })).not.toThrow();
  });
});

describe("share pictures", () => {
  it("a conversation names its share key only when one is given; channels never", () => {
    const snap = buildShareSnapshot(
      inputs({
        agents: [
          { serverId: "s1", addr: "atlas", name: "Atlas", projectId: "P1", path: "/w/atlas" },
          { serverId: "s2", addr: "demo", name: "Demo" },
        ],
        dms: [{ serverId: "s1", conv: "42", ext: "k2:connect:ana", name: "Ana", hasPicture: true }],
        channels: [{ serverId: "s1", conv: "7", name: "general" }],
      })
    );
    const out = withShareAvatars(snap, {
      "s2|agent|demo": "share|s2|agent|demo",
      "s1|dm|42": "share|s1|dm|42",
      "s1|channel|7": "share|s1|channel|7",
    });
    const by = new Map(out.conversations.map((c) => [c.id, c.avatarKey] as const));
    // Off a hosted host there was no key at all before.
    expect(by.get("s2|agent|demo")).toBe("share|s2|agent|demo");
    expect(by.get("s1|dm|42")).toBe("share|s1|dm|42");
    expect(by.get("s1|agent|atlas")).toBe("box|p1");
    expect(by.get("s1|channel|7")).toBeNull();
    expect(withShareAvatars(snap, {})).toBe(snap);
  });

  it("a donation names the share key once the picture is in the native cache, else the old key", async () => {
    __setShareIosForTests(true);
    nativeCache();
    await sharePicture("s1|agent|atlas", "r1", false);
    noteShareSend({ kind: "agent", serverId: "s1", addr: "atlas", name: "Atlas", projectId: "P1" });
    expect(donations()[0].avatarKey).toBe("box|p1");
    await flushAvatarCache();
    noteShareSend({ kind: "agent", serverId: "s1", addr: "atlas", name: "Atlas", projectId: "P1" });
    expect(donations()[1].avatarKey).toBe("share|s1|agent|atlas");
    // A non-hosted server's DM: its share picture or nothing.
    await sharePicture("s2|dm|9", "p1");
    noteShareSend({ kind: "dm", serverId: "s2", conv: "9", name: "Bo", ext: "k2:connect:bo", hasPicture: true });
    expect(donations()[2].avatarKey).toBe("share|s2|dm|9");
  });

  it("the agent's name is the title, its address the fallback", () => {
    __setShareIosForTests(true);
    noteShareSend({ kind: "agent", serverId: "s1", addr: "atlas", name: "  " });
    expect(donations()[0].title).toBe("atlas");
  });
});

describe("keeping the suggestions current (rename, new picture)", () => {
  const NOW = 1_800_000_000_000;
  const DAY = 24 * 60 * 60 * 1000;

  function snap(over: { atlasName?: string; atlasAt?: number | null } = {}) {
    return buildShareSnapshot(
      inputs({
        now: NOW,
        agents: [
          { serverId: "s2", addr: "atlas", name: over.atlasName ?? "Atlas", color: "#123456", lastAt: over.atlasAt === undefined ? NOW - DAY : over.atlasAt },
          { serverId: "s2", addr: "old", name: "Old", lastAt: NOW - SHARE_SEED_RECENT_MS - DAY },
        ],
        dms: [{ serverId: "s1", conv: "42", ext: "k2:connect:ana", name: "Ana", hasPicture: true, lastAt: NOW - 2 * DAY }],
        channels: [{ serverId: "s1", conv: "7", name: "general", lastAt: NOW - DAY }],
      })
    ).conversations;
  }

  function refreshes() {
    return core.invoke.mock.calls
      .filter((c) => (c[1] as { op?: string } | undefined)?.op === "refresh")
      .map((c) => (c[1] as { targets: Record<string, unknown>[] }).targets);
  }

  function lastRefresh() {
    const all = refreshes();
    return all[all.length - 1] ?? [];
  }

  it("sends every conversation once, with how to donate one the native log doesn't know", () => {
    __setShareIosForTests(false);
    noteShareSend({ kind: "agent", serverId: "s2", addr: "old", name: "Old" }, 10);
    __setShareIosForTests(true);
    expect(refreshShareDonations(snap(), NOW)).toBe(4);
    const [targets] = refreshes();
    const by = new Map(targets.map((t) => [t.id, t] as const));
    // Recent: "in"; sent to from this phone: "out"; a channel is never "in";
    // anything else only if the log already knows it.
    expect(by.get("s2|agent|atlas")).toEqual({
      id: "s2|agent|atlas",
      title: "Atlas",
      avatarKey: null,
      color: "#123456",
      initials: "A",
      ext: null,
      seed: "in",
    });
    expect(by.get("s2|agent|old")?.seed).toBe("out");
    expect(by.get("s1|dm|42")).toMatchObject({ seed: "in", ext: "k2:connect:ana", avatarKey: "box|person:k2:connect:ana" });
    expect(by.get("s1|channel|7")).not.toHaveProperty("seed");
  });

  it("sends only what changed since: a renamed agent goes again, the rest don't", () => {
    __setShareIosForTests(true);
    refreshShareDonations(snap(), NOW);
    expect(refreshShareDonations(snap(), NOW)).toBe(0);
    expect(refreshShareDonations(snap({ atlasName: "Atlas Prime" }), NOW)).toBe(1);
    expect(lastRefresh()).toEqual([expect.objectContaining({ id: "s2|agent|atlas", title: "Atlas Prime", initials: "AP" })]);
    expect(refreshes()).toHaveLength(2);
  });

  it("a new picture waits until it is in the native cache, then goes with its key", async () => {
    __setShareIosForTests(true);
    nativeCache();
    refreshShareDonations(snap(), NOW);
    await sharePicture("s2|agent|atlas", "r1", false);
    const withPicture = withShareAvatars(
      buildShareSnapshot(inputs({ now: NOW, agents: [{ serverId: "s2", addr: "atlas", name: "Atlas", color: "#123456", lastAt: NOW - DAY }] })),
      { "s2|agent|atlas": "share|s2|agent|atlas" }
    ).conversations;
    // Queued, not landed: nothing yet (it would donate the old picture).
    expect(refreshShareDonations(withPicture, NOW)).toBe(0);
    await flushAvatarCache();
    // Landed (sharePictures calls this): it goes, named by its share key.
    expect(refreshKnownShareDonations(NOW)).toBe(1);
    expect(lastRefresh()).toEqual([expect.objectContaining({ id: "s2|agent|atlas", avatarKey: "share|s2|agent|atlas" })]);
    // The same picture again: nothing.
    await sharePicture("s2|agent|atlas", "r1");
    expect(refreshKnownShareDonations(NOW)).toBe(0);
    // A newer picture under the same key: once more, after it lands.
    await sharePicture("s2|agent|atlas", "r2", false);
    expect(refreshKnownShareDonations(NOW)).toBe(0);
    await flushAvatarCache();
    expect(refreshKnownShareDonations(NOW)).toBe(1);
  });

  it("off iOS nothing is sent; a failed call is tried again with the next snapshot", async () => {
    __setShareIosForTests(false);
    expect(refreshShareDonations(snap(), NOW)).toBe(0);
    expect(refreshes()).toEqual([]);
    __setShareIosForTests(true);
    core.invoke.mockImplementation(async () => {
      throw new Error("no plugin");
    });
    expect(() => refreshShareDonations(snap(), NOW)).not.toThrow();
    await new Promise((r) => setTimeout(r, 0));
    core.invoke.mockImplementation(async () => ({ ok: true }));
    expect(refreshShareDonations(snap(), NOW)).toBe(4);
  });

  it("a removed server's conversations are sent again if it comes back", async () => {
    __setShareIosForTests(true);
    refreshShareDonations(snap(), NOW);
    await forgetShareServer("s2");
    expect(refreshKnownShareDonations(NOW)).toBe(0);
    expect(refreshShareDonations(snap(), NOW)).toBe(2);
  });

  it("tidies the old once-per-rev store away", () => {
    localStorage.setItem("k2.share.redonated.v1", JSON.stringify({ "s2|agent|atlas": "r1" }));
    __setShareIosForTests(true);
    refreshShareDonations([], NOW);
    expect(localStorage.getItem("k2.share.redonated.v1")).toBeNull();
  });

  it("a conversation without a name or a known id is left out", () => {
    const [c] = snap();
    expect(shareRefreshTarget({ ...c, title: "  " }, {}, NOW)).toBeNull();
    expect(shareRefreshTarget({ ...c, id: "nope" }, {}, NOW)).toBeNull();
    expect(shareRefreshTarget({ ...c, lastAt: null }, {}, NOW)).not.toHaveProperty("seed");
  });
});

describe("suggestions of conversations that no longer exist (prune)", () => {
  const NOW = 1_800_000_000_000;
  const DAY = 24 * 60 * 60 * 1000;
  const SIGNED_IN = new Set(["s1", "s2"]);

  /** The agent was renamed from `k2-companion` to `k5-companion` (a new
   *  address): the app's lists, and so its snapshot, know only the new one. */
  function snap() {
    return buildShareSnapshot(
      inputs({
        now: NOW,
        agents: [
          { serverId: "s1", addr: "k5-companion", name: "K5 Companion", color: "#123456", lastAt: NOW - DAY },
          { serverId: "s2", addr: "atlas", name: "Atlas", lastAt: NOW - DAY },
        ],
        dms: [{ serverId: "s1", conv: "42", ext: "k2:connect:ana", name: "Ana", lastAt: NOW - 2 * DAY }],
      })
    ).conversations;
  }

  function prunes() {
    return core.invoke.mock.calls
      .filter((c) => (c[1] as { op?: string } | undefined)?.op === "prune")
      .map((c) => c[1] as Record<string, unknown> & { targets: Record<string, unknown>[] });
  }

  it("a complete agent read goes to the native prune with the addresses that exist and that server's look", async () => {
    __setShareIosForTests(true);
    refreshShareDonations(snap(), NOW);
    noteShareAgentsRead("s1", ["k5-companion", "helper"], NOW - 1_000);
    expect(pruneShareDonations(SIGNED_IN, NOW)).toBe(1);
    await new Promise((r) => setTimeout(r, 0));
    const [p] = prunes();
    expect(p).toMatchObject({
      op: "prune",
      server: "s1",
      kinds: ["agent"],
      keep: ["s1|agent|k5-companion", "s1|agent|helper"],
      readAt: NOW - 1_000,
    });
    // The old address is not kept: natively, its suggestion is deleted.
    expect(p.keep).not.toContain("s1|agent|k2-companion");
    // Only this server's conversations, as the refresh names them (the
    // one-time cleanup donates them again with these).
    expect(p.targets.map((t) => t.id).sort()).toEqual(["s1|agent|k5-companion", "s1|dm|42"]);
    expect(p.targets.find((t) => t.id === "s1|agent|k5-companion")).toMatchObject({ title: "K5 Companion", seed: "in" });
  });

  it("each read goes once; a newer read goes again", async () => {
    __setShareIosForTests(true);
    noteShareAgentsRead("s1", ["k5-companion"], NOW);
    expect(pruneShareDonations(SIGNED_IN, NOW)).toBe(1);
    expect(pruneShareDonations(SIGNED_IN, NOW)).toBe(0);
    noteShareChatRead("s1", "live", [{ conv: "42" }], NOW + 1);
    expect(pruneShareDonations(SIGNED_IN, NOW + 2)).toBe(1);
    await new Promise((r) => setTimeout(r, 0));
    expect(prunes()[1]).toMatchObject({ server: "s1", kinds: ["dm", "channel"], keep: ["s1|dm|42", "s1|channel|42"] });
  });

  it("never for a signed-out server, a stale read, or off iOS", () => {
    noteShareAgentsRead("s1", ["k5-companion"], NOW);
    __setShareIosForTests(false);
    expect(pruneShareDonations(SIGNED_IN, NOW)).toBe(0);
    __setShareIosForTests(true);
    expect(pruneShareDonations(new Set(["s2"]), NOW)).toBe(0);
    expect(pruneShareDonations(SIGNED_IN, NOW + SHARE_READ_FRESH_MS + 1)).toBe(0);
    expect(prunes()).toEqual([]);
  });

  const tick = () => new Promise((r) => setTimeout(r, 0));
  const ops = (op: string) =>
    core.invoke.mock.calls.filter((c) => (c[1] as { op?: string } | undefined)?.op === op).map((c) => c[1] as Record<string, unknown>);

  it("one server's prunes and forget go one at a time (a cleanup is never raced); other servers don't wait", async () => {
    __setShareIosForTests(true);
    const gates: (() => void)[] = [];
    core.invoke.mockImplementation(async (...a: unknown[]) => {
      const op = (a[1] as { op?: string } | undefined)?.op;
      if (op === "prune" || op === "forget") await new Promise<void>((r) => gates.push(r));
      return { ok: true };
    });
    noteShareAgentsRead("s1", ["a"], NOW);
    noteShareChatRead("s1", "live", [{ conv: "9" }], NOW + 1);
    noteShareAgentsRead("s2", ["b"], NOW);
    expect(pruneShareDonations(SIGNED_IN, NOW + 2)).toBe(3);
    await tick();
    const sent = () => ops("prune").map((p) => `${p.server}:${(p.kinds as string[])[0]}`);
    expect(sent()).toEqual(["s1:agent", "s2:agent"]);
    const forgot = forgetShareServer("s1");
    await tick();
    expect(ops("forget")).toEqual([]);
    gates[0](); // s1's agent prune (and its cleanup) finished
    await tick();
    expect(sent()).toEqual(["s1:agent", "s2:agent", "s1:dm"]);
    expect(ops("forget")).toEqual([]);
    gates[2](); // s1's chat prune finished
    await tick();
    expect(ops("forget")).toEqual([{ op: "forget", server: "s1" }]);
    gates[3]();
    gates[1]();
    await forgot;
  });

  it("a queued prune whose read was dropped meanwhile (the login ended) doesn't go", async () => {
    __setShareIosForTests(true);
    const gates: (() => void)[] = [];
    core.invoke.mockImplementation(async (...a: unknown[]) => {
      if ((a[1] as { op?: string } | undefined)?.op === "prune") await new Promise<void>((r) => gates.push(r));
      return { ok: true };
    });
    noteShareAgentsRead("s1", ["a"], NOW);
    noteShareChatRead("s1", "live", [{ conv: "9" }], NOW + 1);
    expect(pruneShareDonations(SIGNED_IN, NOW + 2)).toBe(2);
    await tick();
    forgetShareReads("s1");
    gates[0]();
    await tick();
    expect(ops("prune")).toHaveLength(1);
  });

  it("a failed or refused call is tried again with the next snapshot", async () => {
    __setShareIosForTests(true);
    noteShareAgentsRead("s1", ["k5-companion"], NOW);
    core.invoke.mockImplementation(async () => {
      throw new Error("no plugin");
    });
    expect(pruneShareDonations(SIGNED_IN, NOW)).toBe(1);
    await new Promise((r) => setTimeout(r, 0));
    core.invoke.mockImplementation(async () => ({ ok: false }));
    expect(pruneShareDonations(SIGNED_IN, NOW)).toBe(1);
    await new Promise((r) => setTimeout(r, 0));
    core.invoke.mockImplementation(async () => ({ ok: true }));
    expect(pruneShareDonations(SIGNED_IN, NOW)).toBe(1);
    await new Promise((r) => setTimeout(r, 0));
    expect(pruneShareDonations(SIGNED_IN, NOW)).toBe(0);
  });
});
