// @vitest-environment jsdom
// The share sheet's pictures: the ones the app draws (agent picture store,
// person pictures), queued under share|<conversation id> on any server,
// SVGs drawn as PNG first, and a landed picture donating again.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const share = vi.hoisted(() => ({ redonate: vi.fn((..._a: unknown[]) => true) }));
vi.mock("../lib/shareTargets", async (orig) => ({
  ...(await orig<typeof import("../lib/shareTargets")>()),
  redonateWithPicture: share.redonate,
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
  __resetSharePicturesForTests,
  heldShareAvatars,
  queueSharePictures,
  sharePictureItems,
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
  share.redonate.mockClear();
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
    expect(sources).toEqual([
      { id: "s1|agent|inline", rev: "ir1", url: PNG },
      { id: "s1|agent|byrev", rev: "ir2", url: JPG },
      { id: "s1|agent|stored", rev: "ir4", url: PNG },
      { id: "s1|agent|bare", rev: iconRevFallback(PNG2), url: PNG2 },
      { id: "s1|dm|42", rev: "pr1", url: JPG },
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
    const { ready, svg } = sharePictureItems([
      { id: "S1|agent|A", rev: "r", url: PNG },
      { id: "s1|agent|v", rev: "r", url: SVG },
      { id: "s1|agent|x", rev: "r", url: "data:image/png" },
    ]);
    expect(ready).toEqual([{ key: "share|s1|agent|a", rev: "r", dataUrl: PNG }]);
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
    expect(calls).toEqual([[{ key: "share|s1|agent|v", rev: iconRevFallback(SVG), dataUrl: DRAWN }]]);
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

describe("a picture landing", () => {
  it("donates its conversation again with the rev that landed", async () => {
    const stop = startSharePictures();
    queueSharePictures({ agents: [agent("Atlas", { projectId: "P1" })], dms: [] }, new Set(["s1|agent|Atlas"]));
    await flushAvatarCache();
    // The key is lowercased; the conversation id keeps its case.
    expect(share.redonate).toHaveBeenCalledWith("s1|agent|Atlas", "ir1");
    stop();
  });
});
