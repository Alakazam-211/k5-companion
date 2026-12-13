import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async () => {
    throw new Error("no tauri in tests");
  }),
  isTauri: vi.fn(() => false),
}));
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: vi.fn() }));
vi.mock("../api/client", () => ({ getProjectIcon: vi.fn() }));
vi.mock("../api/projectGroups", () => ({ fetchProjectGroupIcon: vi.fn() }));

import { getProjectIcon } from "../api/client";
import { fetchProjectGroupIcon } from "../api/projectGroups";
import {
  AGENT_PICTURE_MAX,
  PICTURE_REFRESH_MS,
  PICTURE_RETRY_MS,
  __forgetServerPicturesForTests,
  __resetAgentPicturesForTests,
  __settleAgentPicturesForTests,
  dropGroupPictures,
  ensureGroupPicture,
  ensureProjectPicture,
  indexedDbPictureBackend,
  listPictures,
  loadAgentPictures,
  memoryPictureBackend,
  needListDownload,
  needPictureFetch,
  notePictures,
  noteGroupColors,
  shrinkStoredPictures,
  storedPicture,
  withPictureMemoryFallback,
  withPictureRefs,
  type AgentPictureBackend,
} from "./agentPictures";
import {
  groupPictureKey,
  pictureRef,
  projectPictureKey,
  shownIcon,
  storedGroupColor,
  storedProjectColor,
  useAgentPictures,
  type AgentColor,
  type AgentPicture,
} from "./agentPictureStore";
import { PICTURE_STORE_PX } from "./pictureShrink";
import { iconRevFallback } from "../lib/avatarCache";

const PNG1 = "data:image/png;base64,AAA1";
const PNG2 = "data:image/png;base64,AAA2";
const HTTP1 = "https://cdn.k2.example/alice.png";

let saved: Map<string, AgentPicture>;
let savedColors: Map<string, AgentColor>;
let puts: number;
let downloads: string[];
let downloadAnswer: (url: string) => Promise<string | null>;
let nse: Array<{ serverId: string; projectId: string; rev: string }>;
let byRev: boolean;
let t: number;

function backend(): AgentPictureBackend {
  return {
    kind: "memory",
    loadAll: async () => [...saved.values()],
    put: async (row) => {
      puts++;
      saved.set(row.key, row);
    },
    delete: async (keys) => {
      for (const k of keys) saved.delete(k);
    },
    loadColors: async () => [...savedColors.values()],
    putColors: async (rows) => {
      for (const r of rows) savedColors.set(r.key, r);
    },
    deleteColors: async (keys) => {
      for (const k of keys) savedColors.delete(k);
    },
  };
}

function install() {
  __resetAgentPicturesForTests({
    backend: backend(),
    now: () => t,
    download: (url) => {
      downloads.push(url);
      return downloadAnswer(url);
    },
    byRev: () => byRev,
    toNse: (serverId, projectId, _url, rev) => nse.push({ serverId, projectId, rev }),
  });
}

function row(over: Partial<AgentPicture> & Pick<AgentPicture, "key" | "serverId" | "id">): AgentPicture {
  return { kind: "project", rev: "r1", src: "get-icon", url: PNG1, fetchedAt: t, ...over };
}

const pics = () => useAgentPictures.getState().pics;

beforeEach(() => {
  vi.clearAllMocks();
  saved = new Map();
  savedColors = new Map();
  puts = 0;
  downloads = [];
  downloadAnswer = async () => PNG1;
  nse = [];
  byRev = false;
  t = 1_000_000;
  install();
});

describe("the device store", () => {
  it("uses memory when there is no IndexedDB", async () => {
    expect(indexedDbPictureBackend(undefined)).toBeNull();
    const b = withPictureMemoryFallback(null);
    expect(b.kind).toBe("memory");
    await b.put(row({ key: "a|p:1", serverId: "a", id: "1" }));
    expect((await b.loadAll()).map((r) => r.key)).toEqual(["a|p:1"]);
  });

  it("switches to memory for good at the first IndexedDB failure", async () => {
    const broken: AgentPictureBackend = {
      kind: "indexeddb",
      loadAll: vi.fn(async () => {
        throw new Error("corrupt");
      }),
      put: vi.fn(async () => {
        throw new Error("corrupt");
      }),
      delete: vi.fn(async () => {}),
      loadColors: vi.fn(async () => []),
      putColors: vi.fn(async () => {}),
      deleteColors: vi.fn(async () => {}),
    };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const b = withPictureMemoryFallback(broken);
    expect(b.kind).toBe("indexeddb");
    await b.put(row({ key: "a|p:1", serverId: "a", id: "1" }));
    expect(b.kind).toBe("memory");
    expect((await b.loadAll()).map((r) => r.key)).toEqual(["a|p:1"]);
    expect(broken.loadAll).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("a store that fails to read back still lets lists note pictures", async () => {
    __resetAgentPicturesForTests({
      backend: {
        kind: "indexeddb",
        loadAll: async () => {
          throw new Error("gone");
        },
        put: async () => {
          throw new Error("gone");
        },
        delete: async () => {},
        loadColors: async () => {
          throw new Error("gone");
        },
        putColors: async () => {
          throw new Error("gone");
        },
        deleteColors: async () => {},
      },
      now: () => t,
      byRev: () => false,
      toNse: () => {},
    });
    await notePictures("sa", [{ id: "p1", path: "/srv/a", iconUrl: PNG1 }]);
    expect(pics()[projectPictureKey("sa", "p1")]?.url).toBe(PNG1);
  });

  it("reads saved rows back once, skipping bad ones, and feeds the notification cache", async () => {
    saved.set("sa|p:p1", row({ key: "sa|p:p1", serverId: "sa", id: "p1" }));
    saved.set("sa|p:bad", { ...row({ key: "sa|p:bad", serverId: "sa", id: "bad" }), url: "javascript:x" });
    saved.set("sa|g:g1", row({ key: "sa|g:g1", serverId: "sa", id: "g1", kind: "group", src: "group" }));
    install();
    await loadAgentPictures();
    await loadAgentPictures();
    expect(Object.keys(pics()).sort()).toEqual(["sa|g:g1", "sa|p:p1"]);
    expect(nse).toEqual([{ serverId: "sa", projectId: "p1", rev: "r1" }]);
  });
});

describe("list rows (cap off)", () => {
  it("stores an inline picture under its iconRev; the same rev is a hit, a new rev replaces it", async () => {
    await notePictures("sa", [{ id: "p1", path: "/srv/a", iconUrl: PNG1, iconRev: "v1" }]);
    expect(storedPicture("sa|p:p1")).toMatchObject({ rev: "v1", src: "inline", url: PNG1 });
    expect(puts).toBe(1);
    await notePictures("sa", [{ id: "p1", path: "/srv/a", iconUrl: PNG1, iconRev: "v1" }]);
    expect(puts).toBe(1);
    await notePictures("sa", [{ id: "p1", path: "/srv/a", iconUrl: PNG2, iconRev: "v2" }]);
    expect(storedPicture("sa|p:p1")).toMatchObject({ rev: "v2", url: PNG2 });
    expect(puts).toBe(2);
  });

  it("with no iconRev, an inline picture is keyed by a hash of it", async () => {
    await notePictures("sa", [{ id: "p1", path: "/srv/a", iconUrl: PNG1 }]);
    const rev = storedPicture("sa|p:p1")!.rev;
    expect(rev).toMatch(/^h/);
    await notePictures("sa", [{ id: "p1", path: "/srv/a", iconUrl: PNG1 }]);
    expect(puts).toBe(1);
    await notePictures("sa", [{ id: "p1", path: "/srv/a", iconUrl: PNG2 }]);
    expect(storedPicture("sa|p:p1")!.rev).not.toBe(rev);
  });

  it("downloads an http(s) picture once, then again only when the URL or rev changes or a day passes without a rev", async () => {
    await notePictures("sa", [{ id: "p1", path: "/srv/a", iconUrl: HTTP1 }]);
    expect(downloads).toEqual([HTTP1]);
    expect(storedPicture("sa|p:p1")).toMatchObject({ src: HTTP1, url: PNG1 });
    expect(shownIcon(useAgentPictures.getState(), HTTP1)).toBe(PNG1);
    t += PICTURE_REFRESH_MS - 1;
    await notePictures("sa", [{ id: "p1", path: "/srv/a", iconUrl: HTTP1 }]);
    expect(downloads).toHaveLength(1);
    t += 1;
    await notePictures("sa", [{ id: "p1", path: "/srv/a", iconUrl: HTTP1 }]);
    expect(downloads).toHaveLength(2);
    // A new URL is a new picture.
    await notePictures("sa", [{ id: "p1", path: "/srv/a", iconUrl: `${HTTP1}?v=2` }]);
    expect(downloads).toHaveLength(3);
  });

  it("with an iconRev, an http(s) picture is not downloaded again after a day; a new rev is", async () => {
    await notePictures("sa", [{ id: "p1", path: "/srv/a", iconUrl: HTTP1, iconRev: "v1" }]);
    t += 3 * PICTURE_REFRESH_MS;
    await notePictures("sa", [{ id: "p1", path: "/srv/a", iconUrl: HTTP1, iconRev: "v1" }]);
    expect(downloads).toHaveLength(1);
    await notePictures("sa", [{ id: "p1", path: "/srv/a", iconUrl: HTTP1, iconRev: "v2" }]);
    expect(downloads).toHaveLength(2);
    expect(storedPicture("sa|p:p1")!.rev).toBe("v2");
  });

  it("a failed download waits before it is tried again", async () => {
    downloadAnswer = async () => null;
    await notePictures("sa", [{ id: "p1", path: "/srv/a", iconUrl: HTTP1 }]);
    await notePictures("sa", [{ id: "p1", path: "/srv/a", iconUrl: HTTP1 }]);
    expect(downloads).toHaveLength(1);
    t += PICTURE_RETRY_MS;
    await notePictures("sa", [{ id: "p1", path: "/srv/a", iconUrl: HTTP1 }]);
    expect(downloads).toHaveLength(2);
    expect(storedPicture("sa|p:p1")).toBeNull();
  });

  it("a removed list picture is dropped; a get-icon one keeps its own schedule", async () => {
    await notePictures("sa", [{ id: "p1", path: "/srv/a", iconUrl: PNG1 }]);
    saved.set("sa|p:p2", row({ key: "sa|p:p2", serverId: "sa", id: "p2" }));
    useAgentPictures.setState((s) => ({ pics: { ...s.pics, "sa|p:p2": saved.get("sa|p:p2")! } }));
    await notePictures("sa", [
      { id: "p1", path: "/srv/a", iconUrl: "" },
      { id: "p2", path: "/srv/b", iconUrl: "" },
    ]);
    expect(storedPicture("sa|p:p1")).toBeNull();
    expect(saved.has("sa|p:p1")).toBe(false);
    expect(storedPicture("sa|p:p2")).not.toBeNull();
  });

  it("never throws on a body that is not a list", async () => {
    await expect(notePictures("sa", { ok: true, agents: [] })).resolves.toBeUndefined();
    await expect(notePictures("sa", null)).resolves.toBeUndefined();
    expect(listPictures("sa", { ok: false, error: "x" })).toEqual({ ok: false, error: "x" });
  });

  it("cap off: rows are returned untouched", () => {
    const r = { ok: true, data: [{ id: "p1", path: "/srv/a", iconRev: "v1" }] };
    expect(listPictures("sa", r)).toBe(r);
  });
});

describe("bounds and servers", () => {
  it("keeps at most AGENT_PICTURE_MAX rows, oldest out first", async () => {
    for (let i = 0; i < AGENT_PICTURE_MAX + 2; i++) {
      t += 1;
      await notePictures("sa", [{ id: `p${i}`, path: `/srv/${i}`, iconUrl: PNG1, iconRev: `v${i}` }]);
    }
    expect(Object.keys(pics())).toHaveLength(AGENT_PICTURE_MAX);
    expect(storedPicture("sa|p:p0")).toBeNull();
    expect(storedPicture("sa|p:p1")).toBeNull();
    expect(storedPicture("sa|p:p2")).not.toBeNull();
    expect(saved.has("sa|p:p0")).toBe(false);
    expect(saved.size).toBe(AGENT_PICTURE_MAX);
  });

  it("a removed server drops its pictures (device and memory), others stay", async () => {
    await notePictures("sa", [{ id: "p1", path: "/srv/a", iconUrl: PNG1 }]);
    await notePictures("sb", [{ id: "p1", path: "/srv/a", iconUrl: PNG2 }]);
    __forgetServerPicturesForTests("sa");
    await __settleAgentPicturesForTests();
    expect(storedPicture("sa|p:p1")).toBeNull();
    expect(saved.has("sa|p:p1")).toBe(false);
    expect(storedPicture("sb|p:p1")?.url).toBe(PNG2);
  });

  it("an answer that lands after its server was removed is dropped", async () => {
    let release!: (v: string | null) => void;
    downloadAnswer = () => new Promise((r) => (release = r));
    const p = notePictures("sa", [{ id: "p1", path: "/srv/a", iconUrl: HTTP1 }]);
    await vi.waitFor(() => expect(downloads).toHaveLength(1));
    __forgetServerPicturesForTests("sa");
    release(PNG1);
    await p;
    expect(storedPicture("sa|p:p1")).toBeNull();
  });
});

describe("get-icon", () => {
  it("cold launch: a stored row under a day old is not asked again", async () => {
    saved.set("sb|p:pk", row({ key: "sb|p:pk", serverId: "sb", id: "pk", fetchedAt: t - 1000 }));
    install();
    await ensureProjectPicture("sb", "pk", "/srv/k2");
    expect(getProjectIcon).not.toHaveBeenCalled();
    expect(pics()["sb|p:pk"].url).toBe(PNG1);
    t += PICTURE_REFRESH_MS;
    vi.mocked(getProjectIcon).mockResolvedValue({ ok: true, data: { found: true, dataUrl: PNG2 } });
    await ensureProjectPicture("sb", "pk", "/srv/k2");
    expect(getProjectIcon).toHaveBeenCalledTimes(1);
    // Cap off: the same request as before (no If-None-Match).
    expect(vi.mocked(getProjectIcon).mock.calls[0].slice(1)).toEqual(["/srv/k2", "pk"]);
    expect(storedPicture("sb|p:pk")).toMatchObject({ url: PNG2, src: "get-icon", fetchedAt: t });
  });

  it("stores a miss too, and backs off after a failure", async () => {
    vi.mocked(getProjectIcon).mockResolvedValue({ ok: false, error: "HTTP 502" });
    await ensureProjectPicture("sb", "pk", "/srv/k2");
    await ensureProjectPicture("sb", "pk", "/srv/k2");
    expect(getProjectIcon).toHaveBeenCalledTimes(1);
    t += PICTURE_RETRY_MS;
    vi.mocked(getProjectIcon).mockResolvedValue({ ok: true, data: { found: false } });
    await ensureProjectPicture("sb", "pk", "/srv/k2");
    expect(storedPicture("sb|p:pk")).toMatchObject({ url: null });
    expect(saved.get("sb|p:pk")?.url).toBeNull();
    await ensureProjectPicture("sb", "pk", "/srv/k2");
    expect(getProjectIcon).toHaveBeenCalledTimes(2);
  });
});

describe("pictures by rev (project-icons-rev-v1)", () => {
  beforeEach(() => {
    byRev = true;
  });

  it("points by-rev rows at the stored picture, once each", () => {
    const data = [
      { id: "p1", path: "/srv/a", iconRev: "v1" },
      { id: "p2", path: "/srv/b" },
      { id: "p3", path: "/srv/c", iconUrl: PNG1, iconRev: "v3" },
    ];
    const out = withPictureRefs("sa", data) as Array<{ iconUrl?: string }>;
    expect(out[0].iconUrl).toBe(pictureRef("sa|p:p1"));
    expect(out[1].iconUrl).toBeUndefined();
    expect(out[2].iconUrl).toBe(PNG1);
    expect(data[0]).not.toHaveProperty("iconUrl");
    const wrapped = listPictures("sa", { ok: true, data: { projects: data } });
    expect((wrapped.data as { projects: Array<{ iconUrl?: string }> }).projects[0].iconUrl).toBe(pictureRef("sa|p:p1"));
  });

  it("the same rev as stored: nothing is fetched (cold launch included)", async () => {
    saved.set("sa|p:p1", row({ key: "sa|p:p1", serverId: "sa", id: "p1", rev: "v1", fetchedAt: t - 10 * PICTURE_REFRESH_MS }));
    install();
    await notePictures("sa", [{ id: "p1", path: "/srv/a", iconRev: "v1" }]);
    await ensureProjectPicture("sa", "p1", "/srv/a");
    expect(getProjectIcon).not.toHaveBeenCalled();
    expect(shownIcon(useAgentPictures.getState(), pictureRef("sa|p:p1"))).toBe(PNG1);
  });

  it("a new rev asks get-icon with If-None-Match; 304 keeps the stored picture", async () => {
    saved.set("sa|p:p1", row({ key: "sa|p:p1", serverId: "sa", id: "p1", rev: "v1" }));
    install();
    vi.mocked(getProjectIcon).mockResolvedValue({ ok: true, notModified: true, etag: "v2" });
    await notePictures("sa", [{ id: "p1", path: "/srv/a", iconRev: "v2" }]);
    expect(getProjectIcon).toHaveBeenCalledTimes(1);
    expect(vi.mocked(getProjectIcon).mock.calls[0].slice(1)).toEqual(["/srv/a", "p1", "v1"]);
    expect(storedPicture("sa|p:p1")).toMatchObject({ url: PNG1, rev: "v2" });
  });

  it("a 200 stores the new picture under the ETag's rev", async () => {
    saved.set("sa|p:p1", row({ key: "sa|p:p1", serverId: "sa", id: "p1", rev: "v1" }));
    install();
    vi.mocked(getProjectIcon).mockResolvedValue({ ok: true, data: { found: true, dataUrl: PNG2 }, etag: "v2" });
    await notePictures("sa", [{ id: "p1", path: "/srv/a", iconRev: "v2" }]);
    expect(storedPicture("sa|p:p1")).toMatchObject({ url: PNG2, rev: "v2" });
    expect(saved.get("sa|p:p1")?.url).toBe(PNG2);
  });

  it("nothing stored: asked without If-None-Match", async () => {
    vi.mocked(getProjectIcon).mockResolvedValue({ ok: true, data: { found: true, dataUrl: PNG1 }, etag: "v1" });
    await notePictures("sa", [{ id: "p1", path: "/srv/a", iconRev: "v1" }]);
    expect(vi.mocked(getProjectIcon).mock.calls[0].slice(1)).toEqual(["/srv/a", "p1"]);
  });

  it("a row with no iconRev has no picture: the stored one goes and get-icon is not asked", async () => {
    saved.set("sa|p:p1", row({ key: "sa|p:p1", serverId: "sa", id: "p1", rev: "v1" }));
    install();
    await notePictures("sa", [{ id: "p1", path: "/srv/a" }]);
    expect(storedPicture("sa|p:p1")).toBeNull();
    await ensureProjectPicture("sa", "p1", "/srv/a");
    expect(getProjectIcon).not.toHaveBeenCalled();
  });
});

describe("group icons", () => {
  it("cold launch: the stored picture shows at once and a fresh one is not asked again", async () => {
    saved.set(groupPictureKey("sa", "g1"), row({ key: "sa|g:g1", serverId: "sa", id: "g1", kind: "group", src: "group" }));
    install();
    const show = vi.fn();
    await ensureGroupPicture("sa", "g1", undefined, show);
    expect(show).toHaveBeenCalledWith({ found: true, dataUrl: PNG1 });
    expect(fetchProjectGroupIcon).not.toHaveBeenCalled();
  });

  it("fetches and stores when nothing is stored; a miss is kept as no picture", async () => {
    vi.mocked(fetchProjectGroupIcon).mockResolvedValue({ ok: true, data: { found: false, dataUrl: null } });
    const show = vi.fn();
    await ensureGroupPicture("sa", "g1", undefined, show);
    expect(vi.mocked(fetchProjectGroupIcon).mock.calls[0].slice(1)).toEqual(["g1"]);
    expect(show).toHaveBeenLastCalledWith({ found: false, dataUrl: null });
    expect(storedPicture("sa|g:g1")).toMatchObject({ url: null, kind: "group" });
  });

  it("groups-changed drops the stored picture, so it is fetched again", async () => {
    saved.set("sa|g:g1", row({ key: "sa|g:g1", serverId: "sa", id: "g1", kind: "group", src: "group" }));
    saved.set("sa|g:g2", row({ key: "sa|g:g2", serverId: "sa", id: "g2", kind: "group", src: "group" }));
    install();
    await loadAgentPictures();
    dropGroupPictures("g1", "sa");
    expect(storedPicture("sa|g:g1")).toBeNull();
    expect(storedPicture("sa|g:g2")).not.toBeNull();
    vi.mocked(fetchProjectGroupIcon).mockResolvedValue({ ok: true, data: { found: true, dataUrl: PNG2 } });
    const show = vi.fn();
    await ensureGroupPicture("sa", "g1", undefined, show);
    expect(fetchProjectGroupIcon).toHaveBeenCalledTimes(1);
    expect(show).toHaveBeenLastCalledWith({ found: true, dataUrl: PNG2 });
  });

  it("by rev: the group row's rev decides; 304 keeps the stored picture", async () => {
    byRev = true;
    saved.set("sa|g:g1", row({ key: "sa|g:g1", serverId: "sa", id: "g1", kind: "group", src: "group", rev: "v1" }));
    install();
    const show = vi.fn();
    await ensureGroupPicture("sa", "g1", "v1", show);
    expect(fetchProjectGroupIcon).not.toHaveBeenCalled();
    vi.mocked(fetchProjectGroupIcon).mockResolvedValue({ ok: true, notModified: true, etag: "v2" });
    await ensureGroupPicture("sa", "g1", "v2", show);
    expect(vi.mocked(fetchProjectGroupIcon).mock.calls[0].slice(1)).toEqual(["g1", "v1"]);
    expect(storedPicture("sa|g:g1")).toMatchObject({ url: PNG1, rev: "v2" });
    expect(show).toHaveBeenLastCalledWith({ found: true, dataUrl: PNG1 });
    // null: the list says the group has no picture.
    await ensureGroupPicture("sa", "g1", null, show);
    expect(storedPicture("sa|g:g1")).toBeNull();
    expect(show).toHaveBeenLastCalledWith({ found: false, dataUrl: null });
  });
});

describe("need-bytes rules", () => {
  it("needPictureFetch: exact by rev, else by age", () => {
    const s = row({ key: "k", serverId: "s", id: "i", rev: "v1", fetchedAt: 0 });
    expect(needPictureFetch(null, undefined, 0)).toBe(true);
    expect(needPictureFetch(s, "v1", 10 * PICTURE_REFRESH_MS)).toBe(false);
    expect(needPictureFetch(s, "v2", 0)).toBe(true);
    expect(needPictureFetch(s, undefined, PICTURE_REFRESH_MS - 1)).toBe(false);
    expect(needPictureFetch(s, undefined, PICTURE_REFRESH_MS)).toBe(true);
  });

  it("needListDownload: URL, rev and (without a rev) age", () => {
    const s = row({ key: "k", serverId: "s", id: "i", rev: "v1", src: HTTP1, fetchedAt: 0 });
    expect(needListDownload(s, HTTP1, "v1", true, 10 * PICTURE_REFRESH_MS)).toBe(false);
    expect(needListDownload(s, HTTP1, "v1", false, PICTURE_REFRESH_MS)).toBe(true);
    expect(needListDownload(s, `${HTTP1}?2`, "v1", true, 0)).toBe(true);
    expect(needListDownload({ ...s, url: null }, HTTP1, "v1", true, 0)).toBe(true);
  });

  it("memoryPictureBackend round-trips", async () => {
    const b = memoryPictureBackend();
    await b.put(row({ key: "a", serverId: "s", id: "1" }));
    await b.delete(["a"]);
    expect(await b.loadAll()).toEqual([]);
  });
});

describe("profile colours", () => {
  const colors = () => useAgentPictures.getState().colors;

  it("cold launch: saved colours are there before any list is read", async () => {
    savedColors.set("sb|p:p1", { key: "sb|p:p1", serverId: "sb", kind: "project", id: "p1", color: "#ff8800", at: 1 });
    savedColors.set("sb|g:g1", { key: "sb|g:g1", serverId: "sb", kind: "group", id: "g1", color: "#112233", at: 1 });
    savedColors.set("sb|p:bad", { key: "sb|p:bad", serverId: "sb", kind: "project", id: "bad", color: "url(x)", at: 1 });
    install();
    await loadAgentPictures();
    expect(storedProjectColor(colors(), "sb", "p1")).toBe("#ff8800");
    expect(storedGroupColor(colors(), "sb", "g1")).toBe("#112233");
    expect(colors()).not.toHaveProperty("sb|p:bad");
    expect(getProjectIcon).not.toHaveBeenCalled();
    expect(fetchProjectGroupIcon).not.toHaveBeenCalled();
  });

  it("a list read stores the colour, a change replaces it, a cleared one falls back to none", async () => {
    await notePictures("sa", [{ id: "p1", path: "/srv/a", color: "#ff8800" }]);
    expect(storedProjectColor(colors(), "sa", "p1")).toBe("#ff8800");
    expect(savedColors.get("sa|p:p1")?.color).toBe("#ff8800");
    await notePictures("sa", [{ id: "p1", path: "/srv/a", color: "#00aa00" }]);
    expect(storedProjectColor(colors(), "sa", "p1")).toBe("#00aa00");
    expect(savedColors.get("sa|p:p1")?.color).toBe("#00aa00");
    await notePictures("sa", [{ id: "p1", path: "/srv/a", color: "" }]);
    expect(storedProjectColor(colors(), "sa", "p1")).toBeNull();
    expect(savedColors.has("sa|p:p1")).toBe(false);
  });

  it("by-rev rows keep their colour (it is not part of the picture)", async () => {
    byRev = true;
    vi.mocked(getProjectIcon).mockResolvedValue({ ok: true, data: { found: false } });
    const r = listPictures("sa", { ok: true, data: [{ id: "p1", path: "/srv/a", iconRev: "v1", color: "#ff8800" }] });
    expect((r.data as unknown as Array<{ color: string; iconUrl: string }>)[0]).toMatchObject({
      color: "#ff8800",
      iconUrl: pictureRef("sa|p:p1"),
    });
    await __settleAgentPicturesForTests();
    expect(storedProjectColor(colors(), "sa", "p1")).toBe("#ff8800");
  });

  it("group colours: stored, changed and cleared from the group list", async () => {
    await noteGroupColors("sa", [{ id: "g1", name: "Team", color: "#123456" }, { id: "g2", name: "Ops", color: null }]);
    expect(storedGroupColor(colors(), "sa", "g1")).toBe("#123456");
    expect(storedGroupColor(colors(), "sa", "g2")).toBeNull();
    await noteGroupColors("sa", [{ id: "g1", name: "Team", color: null }]);
    expect(storedGroupColor(colors(), "sa", "g1")).toBeNull();
    expect(savedColors.size).toBe(0);
  });

  it("a removed server drops its colours; other servers keep theirs", async () => {
    await notePictures("sa", [{ id: "p1", path: "/srv/a", color: "#ff8800" }]);
    await noteGroupColors("sa", [{ id: "g1", color: "#123456" }]);
    await notePictures("sb", [{ id: "p1", path: "/srv/a", color: "#00aa00" }]);
    __forgetServerPicturesForTests("sa");
    await __settleAgentPicturesForTests();
    expect(storedProjectColor(colors(), "sa", "p1")).toBeNull();
    expect(storedGroupColor(colors(), "sa", "g1")).toBeNull();
    expect([...savedColors.keys()]).toEqual(["sb|p:p1"]);
    expect(storedProjectColor(colors(), "sb", "p1")).toBe("#00aa00");
  });

  it("a colour store that fails falls back to memory", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const b = withPictureMemoryFallback({
      ...memoryPictureBackend(),
      kind: "indexeddb",
      putColors: async () => {
        throw new Error("quota");
      },
    });
    await b.putColors([{ key: "a|p:1", serverId: "a", kind: "project", id: "1", color: "#ffffff", at: 1 }]);
    expect(b.kind).toBe("memory");
    expect((await b.loadColors()).map((c) => c.color)).toEqual(["#ffffff"]);
    warn.mockRestore();
  });
});

describe("pictures kept small (pictureShrink)", () => {
  const BIG = "data:image/png;base64,BIGBIGBIG";
  const BIG2 = "data:image/png;base64,BIGBIGBIG2";
  const SMALL = "data:image/png;base64,S";
  const SMALL2 = "data:image/png;base64,S2";
  let shrinks: string[];
  let shrinkAnswer: (url: string) => Promise<string | null>;

  function installShrink(later?: (run: () => void) => void) {
    __resetAgentPicturesForTests({
      backend: backend(),
      now: () => t,
      download: (url) => {
        downloads.push(url);
        return downloadAnswer(url);
      },
      byRev: () => byRev,
      toNse: (serverId, projectId, _url, rev) => nse.push({ serverId, projectId, rev }),
      shrink: (url) => {
        shrinks.push(url);
        return shrinkAnswer(url);
      },
      ...(later ? { later } : null),
    });
  }

  beforeEach(() => {
    shrinks = [];
    shrinkAnswer = async (url) => (url === BIG ? SMALL : url === BIG2 ? SMALL2 : url);
    installShrink();
  });

  it("a downloaded picture is stored small, marked checked, and drawn small", async () => {
    downloadAnswer = async () => BIG;
    await notePictures("sa", [{ id: "p1", path: "/srv/a", iconUrl: HTTP1 }]);
    expect(storedPicture("sa|p:p1")).toMatchObject({ url: SMALL, px: PICTURE_STORE_PX, orig: iconRevFallback(BIG) });
    expect(saved.get("sa|p:p1")?.url).toBe(SMALL);
    expect(shownIcon(useAgentPictures.getState(), HTTP1)).toBe(SMALL);
  });

  it("an inline list picture is drawn from its small copy, and the next read is a hit (nothing shrunk again)", async () => {
    await notePictures("sa", [{ id: "p1", path: "/srv/a", iconUrl: BIG }]);
    const rev = storedPicture("sa|p:p1")!.rev;
    expect(rev).toBe(iconRevFallback(BIG));
    expect(storedPicture("sa|p:p1")!.url).toBe(SMALL);
    expect(shownIcon(useAgentPictures.getState(), BIG)).toBe(SMALL);
    expect(puts).toBe(1);
    // A fresh copy of the same text (a new list read).
    await notePictures("sa", [{ id: "p1", path: "/srv/a", iconUrl: `${BIG}` }]);
    expect(puts).toBe(1);
    expect(shrinks).toEqual([BIG]);
    expect(storedPicture("sa|p:p1")!.rev).toBe(rev);
    // A new picture replaces both.
    await notePictures("sa", [{ id: "p1", path: "/srv/a", iconUrl: BIG2 }]);
    expect(storedPicture("sa|p:p1")!.url).toBe(SMALL2);
    expect(shownIcon(useAgentPictures.getState(), BIG2)).toBe(SMALL2);
    expect(useAgentPictures.getState().small.has(BIG)).toBe(false);
  });

  it("after a relaunch the first list read finds the inline picture's small copy", async () => {
    await notePictures("sa", [{ id: "p1", path: "/srv/a", iconUrl: BIG, iconRev: "v1" }]);
    installShrink();
    shrinks = [];
    expect(shownIcon(useAgentPictures.getState(), BIG)).toBe(BIG);
    await notePictures("sa", [{ id: "p1", path: "/srv/a", iconUrl: BIG, iconRev: "v1" }]);
    expect(shrinks).toEqual([]);
    expect(shownIcon(useAgentPictures.getState(), BIG)).toBe(SMALL);
  });

  it("a picture that can't be shrunk here is kept as it is and checked again next time", async () => {
    shrinkAnswer = async () => null;
    downloadAnswer = async () => BIG;
    await notePictures("sa", [{ id: "p1", path: "/srv/a", iconUrl: HTTP1 }]);
    expect(storedPicture("sa|p:p1")!.url).toBe(BIG);
    expect(storedPicture("sa|p:p1")!.px).toBeUndefined();
    shrinkAnswer = async () => {
      throw new Error("no canvas");
    };
    await notePictures("sa", [{ id: "p2", path: "/srv/b", iconUrl: BIG2 }]);
    expect(storedPicture("sa|p:p2")!.url).toBe(BIG2);
  });

  it("a keep still shrinking when a newer picture lands is dropped", async () => {
    let release!: (v: string | null) => void;
    shrinkAnswer = (url) => (url === BIG ? new Promise((r) => (release = r)) : Promise.resolve(SMALL2));
    const first = notePictures("sa", [{ id: "p1", path: "/srv/a", iconUrl: BIG, iconRev: "v1" }]);
    await vi.waitFor(() => expect(shrinks).toEqual([BIG]));
    await notePictures("sa", [{ id: "p1", path: "/srv/a", iconUrl: BIG2, iconRev: "v2" }]);
    release(SMALL);
    await first;
    expect(storedPicture("sa|p:p1")).toMatchObject({ rev: "v2", url: SMALL2 });
  });

  it("a group icon is shown and stored small", async () => {
    vi.mocked(fetchProjectGroupIcon).mockResolvedValue({ ok: true, data: { found: true, dataUrl: BIG } });
    const show = vi.fn();
    await ensureGroupPicture("sa", "g1", undefined, show);
    expect(show).toHaveBeenLastCalledWith({ found: true, dataUrl: SMALL });
    expect(storedPicture("sa|g:g1")!.url).toBe(SMALL);
  });

  it("rows kept before are shrunk once, after launch, and not again", async () => {
    saved.set("sa|p:p1", row({ key: "sa|p:p1", serverId: "sa", id: "p1", url: BIG, src: "inline" }));
    saved.set("sa|p:p2", row({ key: "sa|p:p2", serverId: "sa", id: "p2", url: SMALL, px: PICTURE_STORE_PX }));
    const later: Array<() => void> = [];
    installShrink((run) => later.push(run));
    await loadAgentPictures();
    expect(later).toHaveLength(1);
    expect(storedPicture("sa|p:p1")!.url).toBe(BIG);
    await shrinkStoredPictures(0);
    expect(shrinks).toEqual([BIG]);
    expect(storedPicture("sa|p:p1")).toMatchObject({ url: SMALL, px: PICTURE_STORE_PX, orig: iconRevFallback(BIG) });
    expect(saved.get("sa|p:p1")?.url).toBe(SMALL);
    // An inline row's list read earlier this launch draws the small copy now.
    expect(shownIcon(useAgentPictures.getState(), BIG)).toBe(SMALL);
    await shrinkStoredPictures(0);
    expect(shrinks).toEqual([BIG]);
  });

  it("a removed server's picture still shrinking is not kept", async () => {
    let release!: (v: string | null) => void;
    shrinkAnswer = () => new Promise((r) => (release = r));
    downloadAnswer = async () => BIG;
    const p = notePictures("sa", [{ id: "p1", path: "/srv/a", iconUrl: HTTP1 }]);
    await vi.waitFor(() => expect(shrinks).toHaveLength(1));
    __forgetServerPicturesForTests("sa");
    release(SMALL);
    await p;
    await __settleAgentPicturesForTests();
    expect(storedPicture("sa|p:p1")).toBeNull();
  });
});
