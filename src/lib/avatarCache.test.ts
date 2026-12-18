import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async () => {
    throw new Error("no tauri in tests");
  }),
  isTauri: vi.fn(() => false),
}));
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: vi.fn() }));
vi.mock("../stores/servers", () => ({
  useServersStore: { getState: () => ({ servers: [], tokens: {}, activeServerId: null }) },
}));

import {
  AVATAR_CHUNK,
  __pendingAvatarKeysForTests,
  __setAvatarCacheDepsForTests,
  avatarItemsFromProjects,
  avatarKey,
  flushAvatarCache,
  iconRevFallback,
  isCacheableIcon,
  missingAvatarSources,
  onAvatarsTaken,
  personAvatarItems,
  personAvatarKey,
  queueAvatar,
  queuePersonAvatars,
  queueServerAvatars,
  queueShareAvatars,
  queuedAvatarRev,
  shareAvatarKey,
  subdomainOfServerUrl,
  takenAvatarRev,
  type AvatarItem,
} from "./avatarCache";

const PNG = "data:image/png;base64,iVBORw0KGgo=";
const JPG = "data:image/jpeg;base64,/9j/4AAQ";

const urls: Record<string, string> = {
  s1: "https://Alice.k2.dev",
  s2: "https://bob.k2.dev:443/",
  lan: "http://192.168.1.50:60710",
  connect: "https://alice.app.k2.dev",
};

function rows(...r: Record<string, unknown>[]) {
  return r.map((x, i) => ({ name: `w${i}`, handle: `w${i}`, path: `/w${i}`, ...x }));
}

let calls: AvatarItem[][];
let callImpl: (items: AvatarItem[]) => Promise<{ available: boolean; reason?: string }>;
let avail: { available: boolean; platform: string };

function install(over: Record<string, unknown> = {}) {
  __setAvatarCacheDepsForTests({
    enabled: () => true,
    availability: async () => avail,
    call: (items) => {
      calls.push(items);
      return callImpl(items);
    },
    serverUrl: (id) => urls[id] ?? null,
    flushMs: 10,
    download: async () => null,
    fillIn: () => {},
    ...over,
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  calls = [];
  avail = { available: true, platform: "ios" };
  callImpl = async () => ({ available: true });
  install();
});

afterEach(() => {
  __setAvatarCacheDepsForTests(null);
  vi.useRealTimers();
});

async function tick() {
  await vi.advanceTimersByTimeAsync(20);
}

describe("keys and subdomains", () => {
  it("avatarKey is <subdomain>|<projectId>, lowercased and trimmed", () => {
    expect(avatarKey(" Alice ", "Proj-ABC")).toBe("alice|proj-abc");
  });

  it("subdomain is the first label of a <label>.k2.dev host only", () => {
    expect(subdomainOfServerUrl("https://Alice.k2.dev")).toBe("alice");
    expect(subdomainOfServerUrl("https://bob.k2.dev:443/")).toBe("bob");
    expect(subdomainOfServerUrl("https://alice.app.k2.dev")).toBeNull();
    expect(subdomainOfServerUrl("http://192.168.1.50:60710")).toBeNull();
    expect(subdomainOfServerUrl("https://k2.dev")).toBeNull();
    expect(subdomainOfServerUrl("not a url")).toBeNull();
    expect(subdomainOfServerUrl(null)).toBeNull();
  });
});

describe("rev", () => {
  it("fallback hash is stable and changes with the icon", () => {
    expect(iconRevFallback(PNG)).toBe(iconRevFallback(`${PNG}`));
    expect(iconRevFallback(PNG)).not.toBe(iconRevFallback(JPG));
    expect(iconRevFallback(PNG)).not.toBe(iconRevFallback(`${PNG}A`));
    expect(iconRevFallback("")).toMatch(/^h0-[0-9a-f]{8}$/);
  });

  it("uses the row's iconRev when present, else the hash", () => {
    const items = avatarItemsFromProjects(
      "alice",
      rows({ id: "p1", iconUrl: PNG, iconRev: "rev-9" }, { id: "p2", iconUrl: JPG })
    );
    expect(items).toEqual([
      { key: "alice|p1", rev: "rev-9", dataUrl: PNG },
      { key: "alice|p2", rev: iconRevFallback(JPG), dataUrl: JPG },
    ]);
  });

  it("skips rows without an id or without a raster data: icon", () => {
    const items = avatarItemsFromProjects(
      "alice",
      rows(
        { iconUrl: PNG },
        { id: "p-http", iconUrl: "https://example.com/a.png" },
        { id: "p-svg", iconUrl: "data:image/svg+xml;base64,PHN2Zz4=" },
        { id: "p-none" },
        { id: "p-ok", iconUrl: PNG }
      )
    );
    expect(items.map((i) => i.key)).toEqual(["alice|p-ok"]);
    expect(isCacheableIcon("data:image/webp;base64,UklG")).toBe(true);
    expect(isCacheableIcon("data:text/plain,hi")).toBe(false);
  });

  it("an unrecognised projects/list body yields nothing", () => {
    expect(avatarItemsFromProjects("alice", { ok: true, agents: [] })).toEqual([]);
    expect(avatarItemsFromProjects("alice", null)).toEqual([]);
  });
});

describe("queue + flush", () => {
  it("coalesces several loads into one call, last icon per key wins", async () => {
    queueServerAvatars("s1", rows({ id: "p1", iconUrl: PNG }));
    queueServerAvatars("s1", rows({ id: "p1", iconUrl: JPG }, { id: "p2", iconUrl: PNG }));
    queueServerAvatars("s2", rows({ id: "p1", iconUrl: PNG }));
    expect(calls).toHaveLength(0);
    await tick();
    expect(calls).toHaveLength(1);
    expect(calls[0].map((i) => [i.key, i.dataUrl])).toEqual([
      ["alice|p1", JPG],
      ["alice|p2", PNG],
      ["bob|p1", PNG],
    ]);
  });

  it("a flush with nothing queued doesn't stop later flushes", async () => {
    await flushAvatarCache();
    queueServerAvatars("s1", rows({ id: "p1", iconUrl: PNG }));
    await flushAvatarCache();
    expect(calls).toHaveLength(1);
    // A queued picture taken back (its sent rev again) before the timer:
    // the timer's flush finds nothing, and the cache still works after.
    queueServerAvatars("s1", rows({ id: "p1", iconUrl: JPG }));
    queueServerAvatars("s1", rows({ id: "p1", iconUrl: PNG }));
    expect(__pendingAvatarKeysForTests()).toEqual([]);
    await tick();
    queueServerAvatars("s1", rows({ id: "p2", iconUrl: PNG }));
    await tick();
    expect(calls.map((c) => c.map((i) => i.key))).toEqual([["alice|p1"], ["alice|p2"]]);
  });

  it("does not resend an unchanged rev; a changed icon goes again", async () => {
    queueServerAvatars("s1", rows({ id: "p1", iconUrl: PNG }));
    await tick();
    queueServerAvatars("s1", rows({ id: "p1", iconUrl: PNG }));
    await tick();
    expect(calls).toHaveLength(1);
    queueServerAvatars("s1", rows({ id: "p1", iconUrl: JPG }));
    await tick();
    expect(calls).toHaveLength(2);
    expect(calls[1][0].dataUrl).toBe(JPG);
  });

  it("servers off <label>.k2.dev are skipped (no push subdomain to match)", async () => {
    queueServerAvatars("lan", rows({ id: "p1", iconUrl: PNG }));
    queueServerAvatars("connect", rows({ id: "p1", iconUrl: PNG }));
    queueServerAvatars("gone", rows({ id: "p1", iconUrl: PNG }));
    expect(__pendingAvatarKeysForTests()).toEqual([]);
    await tick();
    expect(calls).toHaveLength(0);
  });

  it("splits big batches into chunks", async () => {
    const many = Array.from({ length: AVATAR_CHUNK + 3 }, (_, i) => ({ id: `p${i}`, iconUrl: PNG }));
    queueServerAvatars("s1", rows(...many));
    await tick();
    expect(calls.map((c) => c.length)).toEqual([AVATAR_CHUNK, 3]);
  });

  it("a get-icon fill-in is queued with a hashed rev", async () => {
    queueAvatar("s1", "P9", JPG);
    queueAvatar("s1", null, JPG);
    queueAvatar("s1", "p10", "https://x/y.png");
    await tick();
    expect(calls).toEqual([[{ key: "alice|p9", rev: iconRevFallback(JPG), dataUrl: JPG }]]);
  });

  it("a plugin error keeps items unsent so the next load retries", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    callImpl = async () => {
      throw new Error("boom");
    };
    queueServerAvatars("s1", rows({ id: "p1", iconUrl: PNG }));
    await tick();
    callImpl = async () => ({ available: true });
    queueServerAvatars("s1", rows({ id: "p1", iconUrl: PNG }));
    await tick();
    expect(calls).toHaveLength(2);
    warn.mockRestore();
  });
});

describe("no-op when unavailable", () => {
  it("nothing is queued when the gate is closed (not Tauri)", async () => {
    install({ enabled: () => false });
    queueServerAvatars("s1", rows({ id: "p1", iconUrl: PNG }));
    queueAvatar("s1", "p2", PNG);
    expect(__pendingAvatarKeysForTests()).toEqual([]);
    await tick();
    expect(calls).toHaveLength(0);
  });

  it("push unavailable or not iOS: no plugin call, and it stays off", async () => {
    avail = { available: true, platform: "android" };
    queueServerAvatars("s1", rows({ id: "p1", iconUrl: PNG }));
    await tick();
    expect(calls).toHaveLength(0);
    avail = { available: true, platform: "ios" };
    queueServerAvatars("s1", rows({ id: "p2", iconUrl: PNG }));
    await tick();
    expect(calls).toHaveLength(0);

    install();
    avail = { available: false, platform: "ios" };
    queueServerAvatars("s1", rows({ id: "p1", iconUrl: PNG }));
    await tick();
    expect(calls).toHaveLength(0);
  });

  it("native says unavailable (no App Group): stops for the session", async () => {
    callImpl = async () => ({ available: false, reason: "no App Group container" });
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    queueServerAvatars("s1", rows({ id: "p1", iconUrl: PNG }));
    await tick();
    queueServerAvatars("s1", rows({ id: "p2", iconUrl: PNG }));
    await tick();
    expect(calls).toHaveLength(1);
    info.mockRestore();
  });

  it("never throws into callers", async () => {
    install({
      serverUrl: () => {
        throw new Error("store exploded");
      },
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(() => queueServerAvatars("s1", rows({ id: "p1", iconUrl: PNG }))).not.toThrow();
    expect(() => queueAvatar("s1", "p1", PNG)).not.toThrow();
    install({
      availability: async () => {
        throw new Error("probe exploded");
      },
    });
    queueServerAvatars("s1", rows({ id: "p1", iconUrl: PNG }));
    await expect(flushAvatarCache()).resolves.toBeUndefined();
    warn.mockRestore();
  });

  it("default gate: outside Tauri, nothing happens", async () => {
    __setAvatarCacheDepsForTests(null);
    queueServerAvatars("s1", rows({ id: "p1", iconUrl: PNG }));
    expect(__pendingAvatarKeysForTests()).toEqual([]);
  });
});

describe("pictures that are not data: URLs", () => {
  it("lists http(s) icons to download and empty icons to ask get-icon", () => {
    const data = rows(
      { id: "a", iconUrl: PNG },
      { id: "b", iconUrl: "https://cdn.example.com/b.png", iconRev: "r9" },
      { id: "c", iconUrl: "" },
      { id: "d" },
      { id: "e", iconUrl: "data:image/svg+xml;base64,PHN2Zz4=" }
    );
    expect(missingAvatarSources(data)).toEqual([
      { projectId: "b", path: "/w1", url: "https://cdn.example.com/b.png", iconRev: "r9" },
      { projectId: "c", path: "/w2", url: null, iconRev: null },
      { projectId: "d", path: "/w3", url: null, iconRev: null },
    ]);
  });

  it("asks get-icon for an empty icon and caches a downloaded one, once a day per URL", async () => {
    const fillIn = vi.fn();
    const download = vi.fn(async () => JPG);
    install({ fillIn, download });
    const data = rows({ id: "b", iconUrl: "https://cdn.example.com/b.png" }, { id: "c" });
    let t = 1000;
    queueServerAvatars("s1", data, () => t);
    expect(fillIn).toHaveBeenCalledWith("s1", "c", "/w1");
    expect(download).toHaveBeenCalledWith("https://cdn.example.com/b.png");
    await vi.waitFor(() => expect(__pendingAvatarKeysForTests()).toContain(avatarKey("alice", "b")));
    t += 60_000;
    queueServerAvatars("s1", data, () => t);
    expect(download).toHaveBeenCalledTimes(1);
  });

  it("does nothing for a server off k2.dev", () => {
    const fillIn = vi.fn();
    install({ fillIn });
    queueServerAvatars("lan", rows({ id: "c" }));
    expect(fillIn).not.toHaveBeenCalled();
  });
});

describe("Home chat people (person:<ext>)", () => {
  it("the key is <subdomain>|person:<ext>, lowercased", () => {
    expect(personAvatarKey("Alice", " k2:connect:ABC ")).toBe("alice|person:k2:connect:abc");
  });

  it("the rev is K2's pictureRev when sent, else the picture's hash", () => {
    const items = personAvatarItems("alice", [
      { ext: "k2:owner", picture: JPG, pictureRev: " h-owner-1 " },
      { ext: "k2:connect:a", picture: PNG },
      { ext: "k2:connect:b", picture: PNG, pictureRev: null },
      { ext: "k2:connect:none", picture: null, pictureRev: "r" },
      { ext: " ", picture: PNG, pictureRev: "r" },
    ]);
    expect(items).toEqual([
      { key: "alice|person:k2:owner", rev: "h-owner-1", dataUrl: JPG },
      { key: "alice|person:k2:connect:a", rev: iconRevFallback(PNG), dataUrl: PNG },
      { key: "alice|person:k2:connect:b", rev: iconRevFallback(PNG), dataUrl: PNG },
    ]);
  });

  it("a new pictureRev is sent again; the same one is not", async () => {
    queuePersonAvatars("s1", [{ ext: "k2:owner", picture: JPG, pictureRev: "r1" }]);
    await tick();
    queuePersonAvatars("s1", [{ ext: "k2:owner", picture: JPG, pictureRev: "r1" }]);
    await tick();
    queuePersonAvatars("s1", [{ ext: "k2:owner", picture: PNG, pictureRev: "r2" }]);
    await tick();
    expect(calls).toEqual([
      [{ key: "alice|person:k2:owner", rev: "r1", dataUrl: JPG }],
      [{ key: "alice|person:k2:owner", rev: "r2", dataUrl: PNG }],
    ]);
  });
});

describe("subdomain in the k5.dev zone", () => {
  it("reads a k5.dev label the same as k2.dev's (one box, one key)", () => {
    expect(subdomainOfServerUrl("https://Dana.k5.dev")).toBe("dana");
    expect(subdomainOfServerUrl("https://dana.k2.dev")).toBe("dana");
    expect(subdomainOfServerUrl("https://dana.app.k5.dev")).toBeNull();
    expect(subdomainOfServerUrl("https://a.b.k5.dev")).toBeNull();
    expect(subdomainOfServerUrl("https://dana.zone3.test")).toBeNull();
  });
});

describe("share sheet pictures (share|<conversation id>)", () => {
  it("the key is share|<conversation id>, lowercased and trimmed, with no subdomain", () => {
    expect(shareAvatarKey(" S1|agent|Atlas ")).toBe("share|s1|agent|atlas");
    expect(shareAvatarKey("lan|dm|42")).toBe("share|lan|dm|42");
  });

  it("queues on any server (no hosted host needed); SVG and other keys are skipped", async () => {
    queueShareAvatars([
      { key: shareAvatarKey("lan|agent|atlas"), rev: "r1", dataUrl: PNG },
      { key: shareAvatarKey("lan|agent|svg"), rev: "r1", dataUrl: "data:image/svg+xml;base64,PHN2Zz4=" },
      { key: "alice|p1", rev: "r1", dataUrl: PNG },
      { key: shareAvatarKey("lan|agent|norev"), rev: "", dataUrl: PNG },
    ]);
    expect(__pendingAvatarKeysForTests()).toEqual(["share|lan|agent|atlas"]);
    expect(queuedAvatarRev("share|lan|agent|atlas")).toBe("r1");
    expect(takenAvatarRev("share|lan|agent|atlas")).toBeNull();
    await tick();
    expect(calls).toEqual([[{ key: "share|lan|agent|atlas", rev: "r1", dataUrl: PNG }]]);
    expect(queuedAvatarRev("share|lan|agent|atlas")).toBeNull();
    expect(takenAvatarRev("share|lan|agent|atlas")).toBe("r1");
  });

  it("an unchanged rev isn't sent again; a new one is", async () => {
    const key = shareAvatarKey("s1|dm|42");
    queueShareAvatars([{ key, rev: "r1", dataUrl: PNG }]);
    await tick();
    queueShareAvatars([{ key, rev: "r1", dataUrl: PNG }]);
    await tick();
    queueShareAvatars([{ key, rev: "r2", dataUrl: JPG }]);
    await tick();
    expect(calls.map((b) => b.map((it) => it.rev))).toEqual([["r1"], ["r2"]]);
  });

  it("tells listeners what the native side took, and a listener's throw stops nothing", async () => {
    const heard: { key: string; rev: string }[][] = [];
    onAvatarsTaken(() => {
      throw new Error("bad listener");
    });
    const stop = onAvatarsTaken((items) => heard.push(items));
    queueShareAvatars([{ key: shareAvatarKey("s1|agent|a"), rev: "r1", dataUrl: PNG }]);
    await tick();
    expect(heard).toEqual([[{ key: "share|s1|agent|a", rev: "r1" }]]);
    stop();
    queueShareAvatars([{ key: shareAvatarKey("s1|agent|b"), rev: "r1", dataUrl: PNG }]);
    await tick();
    expect(heard).toHaveLength(1);
    expect(takenAvatarRev("share|s1|agent|b")).toBe("r1");
  });

  it("a plugin error tells no one; native unavailable holds nothing", async () => {
    const heard = vi.fn();
    onAvatarsTaken(heard);
    callImpl = async () => {
      throw new Error("plugin");
    };
    queueShareAvatars([{ key: shareAvatarKey("s1|agent|a"), rev: "r1", dataUrl: PNG }]);
    await tick();
    expect(heard).not.toHaveBeenCalled();
    expect(takenAvatarRev("share|s1|agent|a")).toBeNull();

    callImpl = async () => ({ available: false, reason: "no group" });
    queueShareAvatars([{ key: shareAvatarKey("s1|agent|a"), rev: "r1", dataUrl: PNG }]);
    await tick();
    queueShareAvatars([{ key: shareAvatarKey("s1|agent|a"), rev: "r1", dataUrl: PNG }]);
    expect(queuedAvatarRev("share|s1|agent|a")).toBeNull();
    expect(heard).not.toHaveBeenCalled();
  });

  it("nothing is queued when the gate is closed", () => {
    install({ enabled: () => false });
    queueShareAvatars([{ key: shareAvatarKey("s1|agent|a"), rev: "r1", dataUrl: PNG }]);
    expect(__pendingAvatarKeysForTests()).toEqual([]);
    expect(queuedAvatarRev("share|s1|agent|a")).toBeNull();
  });
});
