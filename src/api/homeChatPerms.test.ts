// `myPerms` on every answer that carries it (summary and channels rows,
// the dm answer, the messages answer) and the `perms` frame: parsed, and
// handed to the store per server and conversation; files allowed again
// clears a stale files-denied refusal.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ServerScope } from "./scope";

const http = vi.hoisted(() => ({ scopedFetch: vi.fn() }));
vi.mock("./scopedFetch", () => ({ ...http, NOT_CONNECTED: "Not connected" }));

import { fetchHomeChatChannels, fetchHomeChatMessages, fetchHomeChatSummary, openHomeChatDm } from "./homeChat";
import { parseHomeChatFrame } from "./homeChatEvents";
import { myPermsOf, parseHomeChatChannel, parseHomeChatPage, parseHomeChatSummaryRow } from "./homeChatPure";
import { noteHomeChatPerms, onHomeChatPerms, type HomeChatPermsNote } from "./homeChatPerms";
import { resetHomeChatStore, useHomeChatStore } from "../zen/homeChat/homeChatStore";
import { convKey } from "../zen/homeChat/homeChatModel";

const scope = { id: "s1", supports: () => true } as unknown as ServerScope;
const answer = (body: unknown) => http.scopedFetch.mockResolvedValueOnce({ status: 200, ok: true, text: JSON.stringify(body) });

let heard: HomeChatPermsNote[] = [];
let stop: () => void = () => {};
beforeEach(() => {
  http.scopedFetch.mockReset();
  resetHomeChatStore();
  heard = [];
  stop();
  stop = onHomeChatPerms((n) => heard.push(n));
});

describe("parsing", () => {
  it("reads the decimal-string bitset; absent stays absent, junk reads null", () => {
    expect(myPermsOf({ myPerms: "68" })).toEqual({ myPerms: "68" });
    expect(myPermsOf({ myPerms: 4 })).toEqual({ myPerms: "4" });
    expect(myPermsOf({ myPerms: "x" })).toEqual({ myPerms: null });
    expect(myPermsOf({})).toEqual({});
    expect(parseHomeChatSummaryRow({ conv: "9", kind: "dm", myPerms: "64" })?.myPerms).toBe("64");
    expect(parseHomeChatSummaryRow({ conv: "9", kind: "dm" })).not.toHaveProperty("myPerms");
    expect(parseHomeChatChannel({ conv: "7", name: "g", myPerms: "4" })?.myPerms).toBe("4");
    expect(parseHomeChatPage({ conv: "9", page: { items: [] }, myPerms: "68" }).myPerms).toBe("68");
  });

  it("the perms frame", () => {
    expect(parseHomeChatFrame({ type: "perms", conv: "9", myPerms: "68" })).toEqual({ type: "perms", conv: "9", myPerms: "68" });
    expect(parseHomeChatFrame({ type: "perms", conv: "9" })).toBeNull();
    expect(parseHomeChatFrame({ type: "perms", myPerms: "68" })).toBeNull();
  });
});

describe("each answer hands its myPerms on", () => {
  it("summary rows", async () => {
    answer({ ok: true, chat: "live", convs: [{ conv: "9", kind: "dm", myPerms: "68" }, { conv: "7", kind: "channel" }] });
    await fetchHomeChatSummary(scope);
    expect(heard).toEqual([{ serverId: "s1", conv: "9", myPerms: "68" }]);
  });

  it("channels rows", async () => {
    answer({ ok: true, channels: [{ conv: "7", name: "general", myPerms: "4" }] });
    await fetchHomeChatChannels(scope);
    expect(heard).toEqual([{ serverId: "s1", conv: "7", myPerms: "4" }]);
  });

  it("the dm answer", async () => {
    answer({ ok: true, conv: "12", created: false, myPerms: "68" });
    const r = await openHomeChatDm(scope, "k2:connect:ana");
    expect(r).toMatchObject({ ok: true, conv: "12", myPerms: "68" });
    expect(heard).toEqual([{ serverId: "s1", conv: "12", myPerms: "68" }]);
  });

  it("the messages answer (beside page and conv)", async () => {
    answer({ ok: true, conv: "9", page: { items: [], has_more: false }, myPerms: "4" });
    await fetchHomeChatMessages(scope, "9");
    expect(heard).toEqual([{ serverId: "s1", conv: "9", myPerms: "4" }]);
    answer({ ok: true, conv: "9", page: { items: [] } });
    await fetchHomeChatMessages(scope, "9");
    expect(heard).toHaveLength(1);
  });
});

describe("the store", () => {
  const KEY = convKey("s1", "9");

  it("keeps them per server and conversation", () => {
    noteHomeChatPerms("s1", "9", "68");
    noteHomeChatPerms("s2", "9", "4");
    expect(useHomeChatStore.getState().perms).toEqual({ [KEY]: "68", [convKey("s2", "9")]: "4" });
  });

  it("files allowed again clears a stale files-denied ＋; not allowed leaves it", () => {
    useHomeChatStore.getState().setNoFiles(KEY, "You can't send files in this conversation.");
    noteHomeChatPerms("s1", "9", "4");
    expect(useHomeChatStore.getState().noFiles[KEY]).toBeDefined();
    noteHomeChatPerms("s1", "9", null);
    expect(useHomeChatStore.getState().noFiles[KEY]).toBeDefined();
    noteHomeChatPerms("s1", "9", "68");
    expect(useHomeChatStore.getState().noFiles[KEY]).toBeUndefined();
  });
});
