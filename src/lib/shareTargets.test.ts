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
  redonateWithPicture,
  rememberShareTargets,
  shareConversationId,
  shareSentAt,
  withShareAvatars,
  writeShareSnapshot,
  type ShareInputs,
  type ShareServer,
} from "./shareTargets";
import { __setAvatarCacheDepsForTests, flushAvatarCache, queueShareAvatars, shareAvatarKey } from "./avatarCache";

const S1: ShareServer = { id: "s1", url: "https://box.k2.dev", label: "Box", role: null, attachments: true, clientMsgId: true, homeChatFiles: true };
const S2: ShareServer = { id: "s2", url: "https://other.example.com", label: "other.example.com", role: "voice_chat", attachments: false, clientMsgId: false };

function inputs(over: Partial<ShareInputs> = {}): ShareInputs {
  return { now: 1_800_000_000_000, servers: [S1, S2], agents: [], dms: [], channels: [], sentAt: {}, ...over };
}

beforeEach(() => {
  __resetShareTargetsForTests();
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

describe("donating again when a picture lands", () => {
  const atlas = () =>
    buildShareSnapshot(inputs({ agents: [{ serverId: "s2", addr: "atlas", name: "Atlas", color: "#123456" }] })).conversations;

  /** A send from before (no donation: off iOS), then the app on iOS. */
  function sentBefore(addr = "atlas") {
    __setShareIosForTests(false);
    noteShareSend({ kind: "agent", serverId: "s2", addr, name: "Atlas" }, 10);
    __setShareIosForTests(true);
  }

  it("donates a sent-to conversation again with its picture, once per rev", () => {
    sentBefore();
    rememberShareTargets(atlas());
    expect(redonateWithPicture("s2|agent|atlas", "r1")).toBe(true);
    expect(redonateWithPicture("s2|agent|atlas", "r1")).toBe(false);
    expect(donations()).toEqual([
      { op: "donate", id: "s2|agent|atlas", title: "Atlas", avatarKey: "share|s2|agent|atlas", color: "#123456", initials: "A", ext: null },
    ]);
    // A new picture: once more.
    expect(redonateWithPicture("s2|agent|atlas", "r2")).toBe(true);
    expect(donations()).toHaveLength(2);
  });

  it("is remembered across launches for the same rev", () => {
    sentBefore();
    rememberShareTargets(atlas());
    expect(redonateWithPicture("s2|agent|atlas", "r1")).toBe(true);
    // A relaunch: the in-memory guard is gone, the stored rev is not.
    const sent = localStorage.getItem("k2.share.sent.v1");
    const done = localStorage.getItem("k2.share.redonated.v1");
    __resetShareTargetsForTests();
    localStorage.setItem("k2.share.sent.v1", sent as string);
    localStorage.setItem("k2.share.redonated.v1", done as string);
    __setShareIosForTests(true);
    rememberShareTargets(atlas());
    expect(redonateWithPicture("s2|agent|atlas", "r1")).toBe(false);
    expect(redonateWithPicture("s2|agent|atlas", "r2")).toBe(true);
  });

  it("never for a conversation not sent to, one not known, or off iOS", () => {
    __setShareIosForTests(true);
    rememberShareTargets(atlas());
    expect(redonateWithPicture("s2|agent|atlas", "r1")).toBe(false);
    expect(redonateWithPicture("s2|agent|atlas", "")).toBe(false);
    sentBefore();
    __setShareIosForTests(false);
    expect(redonateWithPicture("s2|agent|atlas", "r1")).toBe(false);
    // A relaunch whose snapshot doesn't hold it yet: nothing to name it by.
    const sent = localStorage.getItem("k2.share.sent.v1");
    __resetShareTargetsForTests();
    localStorage.setItem("k2.share.sent.v1", sent as string);
    __setShareIosForTests(true);
    expect(redonateWithPicture("s2|agent|atlas", "r1")).toBe(false);
    expect(donations()).toEqual([]);
  });

  it("a send that already carried the picture isn't donated again for it; one without it is", async () => {
    __setShareIosForTests(true);
    nativeCache();
    await sharePicture("s2|agent|atlas", "r1");
    noteShareSend({ kind: "agent", serverId: "s2", addr: "atlas", name: "Atlas" }, 10);
    expect(donations()[0].avatarKey).toBe("share|s2|agent|atlas");
    expect(redonateWithPicture("s2|agent|atlas", "r1")).toBe(false);

    // Before its picture is cached: the landing donates again.
    noteShareSend({ kind: "agent", serverId: "s2", addr: "demo", name: "Demo" }, 11);
    expect(donations()[1].avatarKey).toBeNull();
    expect(redonateWithPicture("s2|agent|demo", "r1")).toBe(true);
    expect(donations()[2].avatarKey).toBe("share|s2|agent|demo");
  });

  it("a removed server forgets what it donated", async () => {
    __setShareIosForTests(true);
    noteShareSend({ kind: "agent", serverId: "s2", addr: "atlas", name: "Atlas" }, 10);
    await forgetShareServer("s2");
    expect(redonateWithPicture("s2|agent|atlas", "r1")).toBe(false);
  });

  it("never throws, even when the plugin fails", () => {
    __setShareIosForTests(true);
    noteShareSend({ kind: "agent", serverId: "s2", addr: "atlas", name: "Atlas" }, 10);
    core.invoke.mockImplementation(async () => {
      throw new Error("no plugin");
    });
    expect(() => redonateWithPicture("s2|agent|atlas", "r1")).not.toThrow();
  });
});
