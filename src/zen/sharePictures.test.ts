// @vitest-environment jsdom
// The share sheet's pictures: the ones the app draws (agent picture store,
// person pictures), queued under share|<conversation id> on any server,
// on the color drawn behind them, SVGs drawn as PNG first (an empty drawing
// skipped), and a landed picture refreshing the suggestions.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const share = vi.hoisted(() => ({ refresh: vi.fn((..._a: unknown[]) => 0) }));
vi.mock("../lib/shareTargets", async (orig) => ({
  ...(await orig<typeof import("../lib/shareTargets")>()),
  refreshKnownShareDonations: share.refresh,
}));

import {
  __pendingAvatarKeysForTests,
  __setAvatarCacheDepsForTests,
  flushAvatarCache,
  iconRevFallback,
  type AvatarItem,
} from "../lib/avatarCache";
import type { ShareAgentSource, ShareDmSource } from "../lib/shareTargets";
import { useAgentPictures, type AgentPicture } from "./agentPictureStore";
import { pictureKey, usePersonPictures } from "./homeChat/personPictures";
import {
  SHARE_PICTURE_BG,
  __resetSharePicturesForTests,
  heldShareAvatars,
  isBlankPixels,
  queueSharePictures,
  sharePictureBg,
  sharePictureItems,
  sharePictureRev,
  sharePictureSources,
  startSharePictures,
} from "./sharePictures";

const PNG = "data:image/png;base64,iVBORw0KGgo=";
const PNG2 = "data:image/png;base64,AAAAAAAA";
const JPG = "data:image/jpeg;base64,/9j/4AAQ";
const SVG = "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=";
const DRAWN = "data:image/png;base64,ZHJhd24=";

function pic(serverId: string, id: string, url: string | null, rev: string, src = "inline"): AgentPicture {
  return { key: `${serverId}|p:${id}`, serverId, kind: "project", id, rev, src, url, fetchedAt: 1 };
}

let calls: AvatarItem[][];

function nativeCache() {
  __setAvatarCacheDepsForTests({
    enabled: () => true,
    availability: async () => ({ available: true, platform: "ios" }),
    call: async (items) => {
      calls.push(items);
      return { available: true };
    },
    flushMs: 60_000,
  });
}

const agent = (addr: string, over: Partial<ShareAgentSource> = {}): ShareAgentSource => ({ serverId: "s1", addr, name: addr, ...over });
const dm = (conv: string, ext: string, hasPicture: boolean): ShareDmSource => ({ serverId: "s1", conv, ext, name: conv, hasPicture });

beforeEach(() => {
  calls = [];
  share.refresh.mockClear();
  __resetSharePicturesForTests();
  nativeCache();
  useAgentPictures.setState({
    pics: {
      "s1|p:P1": pic("s1", "P1", PNG, "ir1"),
      "s1|p:P2": pic("s1", "P2", JPG, "ir2"),
      "s1|p:P4": pic("s1", "P4", PNG, "ir4", "get-icon"),
      "s1|p:P6": pic("s1", "P6", null, "ir6", "get-icon"),
    },
    bySrc: {},
    colors: {},
  });
  usePersonPictures.setState({ pics: { [pictureKey("s1", "k2:connect:ana")]: { rev: "pr1", url: JPG } } });
});

afterEach(() => {
  __setAvatarCacheDepsForTests(null);
  __resetSharePicturesForTests(null);
  useAgentPictures.setState({ pics: {}, bySrc: {}, colors: {} });
  usePersonPictures.setState({ pics: {} });
});

describe("where the pictures come from", () => {
  it("an agent's is what its avatar draws, else its workspace's stored picture; a DM's is the person's", () => {
    const sources = sharePictureSources({
      agents: [
        agent("inline", { projectId: "P1", iconUrl: PNG }),
        agent("byrev", { projectId: "P2", iconUrl: "k2-picture:s1|p:P2" }),
        agent("http", { projectId: "P3", iconUrl: "https://box.example/icon.png" }),
        agent("stored", { projectId: "P4", iconUrl: null }),
        agent("bare", { iconUrl: PNG2 }),
        agent("none", { projectId: "P6" }),
      ],
      dms: [dm("42", "k2:connect:ana", true), dm("43", "k2:connect:ana", false), dm("44", "k2:connect:bo", true)],
    });
    const bg = SHARE_PICTURE_BG;
    expect(sources).toEqual([
      { id: "s1|agent|inline", rev: "ir1", url: PNG, bg },
      { id: "s1|agent|byrev", rev: "ir2", url: JPG, bg },
      { id: "s1|agent|stored", rev: "ir4", url: PNG, bg },
      { id: "s1|agent|bare", rev: iconRevFallback(PNG2), url: PNG2, bg },
      { id: "s1|dm|42", rev: "pr1", url: JPG, bg },
    ]);
  });

  it("only the conversations wanted", () => {
    const sources = sharePictureSources(
      { agents: [agent("a", { projectId: "P1" }), agent("b", { projectId: "P2" })], dms: [dm("42", "k2:connect:ana", true)] },
      new Set(["s1|agent|b"])
    );
    expect(sources.map((s) => s.id)).toEqual(["s1|agent|b"]);
  });

  it("raster pictures go as they are, SVGs are drawn first, anything else is skipped", () => {
    const bg = "#123456";
    const { ready, svg } = sharePictureItems([
      { id: "S1|agent|A", rev: "r", url: PNG, bg },
      { id: "s1|agent|v", rev: "r", url: SVG, bg },
      { id: "s1|agent|x", rev: "r", url: "data:image/png", bg },
    ]);
    expect(ready).toEqual([{ key: "share|s1|agent|a", rev: "r~#123456", dataUrl: PNG, bg }]);
    expect(svg.map((s) => s.id)).toEqual(["s1|agent|v"]);
  });
});

describe("queueing and the keys conversations name", () => {
  it("queues the pictures and names share keys only for those queued or cached", async () => {
    const input = { agents: [agent("a", { projectId: "P1" }), agent("n", { projectId: "P6" })], dms: [dm("42", "k2:connect:ana", true)] };
    const wanted = new Set(["s1|agent|a", "s1|agent|n", "s1|dm|42"]);
    expect(queueSharePictures(input, wanted)).toEqual({ "s1|agent|a": "share|s1|agent|a", "s1|dm|42": "share|s1|dm|42" });
    expect(__pendingAvatarKeysForTests().sort()).toEqual(["share|s1|agent|a", "share|s1|dm|42"]);
    await flushAvatarCache();
    // Cached now: still named, and an unchanged rev isn't sent again.
    expect(queueSharePictures(input, wanted)).toEqual({ "s1|agent|a": "share|s1|agent|a", "s1|dm|42": "share|s1|dm|42" });
    expect(__pendingAvatarKeysForTests()).toEqual([]);
    expect(heldShareAvatars(["s1|agent|n"])).toEqual({});
    expect(calls).toHaveLength(1);
  });

  it("nothing is named when the cache is off (not the iOS app)", () => {
    __setAvatarCacheDepsForTests({ enabled: () => false });
    expect(queueSharePictures({ agents: [agent("a", { projectId: "P1" })], dms: [] }, new Set(["s1|agent|a"]))).toEqual({});
  });

  it("an SVG is drawn as PNG, then queued, and the snapshot told", async () => {
    const rasterize = vi.fn(async () => DRAWN);
    __resetSharePicturesForTests({ rasterize });
    const later = vi.fn();
    const input = { agents: [agent("v", { iconUrl: SVG })], dms: [] };
    const wanted = new Set(["s1|agent|v"]);
    expect(queueSharePictures(input, wanted, later)).toEqual({});
    await vi.waitFor(() => expect(later).toHaveBeenCalledTimes(1));
    expect(rasterize).toHaveBeenCalledWith(SVG);
    expect(__pendingAvatarKeysForTests()).toEqual(["share|s1|agent|v"]);
    // Drawn once per rev: the next write names it without drawing again.
    expect(queueSharePictures(input, wanted, later)).toEqual({ "s1|agent|v": "share|s1|agent|v" });
    expect(rasterize).toHaveBeenCalledTimes(1);
    await flushAvatarCache();
    expect(calls).toEqual([
      [{ key: "share|s1|agent|v", rev: `${iconRevFallback(SVG)}~${SHARE_PICTURE_BG}`, dataUrl: DRAWN, bg: SHARE_PICTURE_BG }],
    ]);
  });

  it("an SVG that won't draw is skipped quietly and not tried again", async () => {
    const rasterize = vi.fn(async () => {
      throw new Error("no canvas");
    });
    __resetSharePicturesForTests({ rasterize });
    const later = vi.fn();
    const input = { agents: [agent("v", { iconUrl: SVG })], dms: [] };
    expect(queueSharePictures(input, new Set(["s1|agent|v"]), later)).toEqual({});
    await vi.waitFor(() => expect(rasterize).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(queueSharePictures(input, new Set(["s1|agent|v"]), later)).toEqual({});
    expect(rasterize).toHaveBeenCalledTimes(1);
    expect(later).not.toHaveBeenCalled();
    expect(__pendingAvatarKeysForTests()).toEqual([]);
  });
});

describe("the color behind a picture", () => {
  it("is the agent's or the person's color, else the app's gray; anything else isn't a color", () => {
    const sources = sharePictureSources({
      agents: [agent("a", { projectId: "P1", color: "#AA3300" }), agent("b", { projectId: "P2", color: "var(--x)" })],
      dms: [{ ...dm("42", "k2:connect:ana", true), color: "#3a9e96" }],
    });
    expect(sources.map((s) => s.bg)).toEqual(["#aa3300", SHARE_PICTURE_BG, "#3a9e96"]);
    expect(sharePictureBg("#abc")).toBe("#abc");
    expect(sharePictureBg("#11223344")).toBe("#11223344");
    expect(sharePictureBg("red")).toBe(SHARE_PICTURE_BG);
    expect(sharePictureBg(null)).toBe(SHARE_PICTURE_BG);
  });

  it("is part of the cache rev, so a new color stores the picture again", async () => {
    const input = (color: string) => ({ agents: [agent("a", { projectId: "P1", color })], dms: [] });
    const wanted = new Set(["s1|agent|a"]);
    queueSharePictures(input("#111111"), wanted);
    await flushAvatarCache();
    queueSharePictures(input("#111111"), wanted);
    expect(__pendingAvatarKeysForTests()).toEqual([]);
    queueSharePictures(input("#222222"), wanted);
    await flushAvatarCache();
    expect(calls.map((c) => c.map((it) => [it.rev, it.bg]))).toEqual([
      [["ir1~#111111", "#111111"]],
      [["ir1~#222222", "#222222"]],
    ]);
    expect(sharePictureRev({ rev: "ir1", bg: "#222222" })).toBe("ir1~#222222");
  });
});

describe("an empty drawing", () => {
  it("is every pixel clear; one visible pixel is a drawing", () => {
    expect(isBlankPixels(new Uint8ClampedArray(16))).toBe(true);
    const px = new Uint8ClampedArray(16);
    px[11] = 1;
    expect(isBlankPixels(px)).toBe(false);
    // Color with no alpha is still clear.
    expect(isBlankPixels(Uint8ClampedArray.from([255, 255, 255, 0]))).toBe(true);
  });
});

describe("a picture landing", () => {
  it("refreshes the share sheet's suggestions (its conversation may wait for it)", async () => {
    const stop = startSharePictures();
    queueSharePictures({ agents: [agent("Atlas", { projectId: "P1" })], dms: [] }, new Set(["s1|agent|Atlas"]));
    await flushAvatarCache();
    expect(share.refresh).toHaveBeenCalledTimes(1);
    stop();
  });

  it("not for a picture that isn't a share picture", async () => {
    __setAvatarCacheDepsForTests({
      enabled: () => true,
      availability: async () => ({ available: true, platform: "ios" }),
      call: async () => ({ available: true }),
      serverUrl: () => "https://box.k2.dev",
      flushMs: 60_000,
    });
    // After the deps: setting them forgets the listeners.
    const stop = startSharePictures();
    const { queueAvatar } = await import("../lib/avatarCache");
    queueAvatar("s1", "P1", PNG, "r1");
    await flushAvatarCache();
    expect(share.refresh).not.toHaveBeenCalled();
    stop();
  });
});
