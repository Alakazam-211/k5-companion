import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ServerEntry } from "../stores/servers";
import type { Home } from "./homes";
import type { ServerUnread, UnreadEntry } from "./unread";
import {
  HOME_ADDR_RETRY_MS,
  __setHomeBadgeDepsForTests,
  ensureHomeAddrs,
  forgetHomeAddrs,
  homeHandlesByServer,
  homeModeOn,
  homeScopeOf,
} from "./homeBadge";

const servers: ServerEntry[] = [
  { id: "s1", nickname: "", url: "https://dune.k2.dev", username: "bob", rememberPassword: false },
  { id: "s2", nickname: "", url: "https://old.k2.dev", username: "bob", rememberPassword: false },
];

const entry = (over: Partial<UnreadEntry>): UnreadEntry => ({
  kind: "thread",
  id: "c1",
  projectId: "p1",
  lastReadSeq: 0,
  lastSeq: 9,
  unread: 0,
  waiting: 0,
  muted: false,
  mutedUntil: null,
  ...over,
});

const home = (rows: Home["rows"]): Home => ({ id: "g1", name: "Group 1", rows });

describe("Home mode", () => {
  it("is on once any group holds an agent; people and channels alone don't turn it on", () => {
    expect(homeModeOn([])).toBe(false);
    expect(homeModeOn([home([])])).toBe(false);
    expect(homeModeOn([home([{ kind: "person", address: "k2:owner::dune.k2.dev", workspaceId: null, label: "Me" }])])).toBe(false);
    expect(homeModeOn([home([]), home([{ address: "atlas::dune.k2.dev", workspaceId: null, label: "Atlas" }])])).toBe(true);
  });
});

describe("Home agents by server", () => {
  it("every group's agents, by the saved server their host names; signed-out servers and people left out", () => {
    const homes = [
      home([
        { address: "atlas::dune.k2.dev", workspaceId: null, label: "Atlas" },
        { address: "Nova::dune.k2.dev", workspaceId: null, label: "Nova" },
        { kind: "person", address: "k2:owner::dune.k2.dev", workspaceId: null, label: "Me" },
        { address: "zed::nowhere.example", workspaceId: null, label: "Zed" },
      ]),
      { ...home([{ address: "atlas::dune.k2.dev", workspaceId: null, label: "Atlas" }, { address: "rex::old.k2.dev", workspaceId: null, label: "Rex" }]), id: "g2" },
    ];
    const by = homeHandlesByServer(homes, servers, { s1: "tok" });
    expect([...by.keys()]).toEqual(["s1"]);
    expect([...by.get("s1")!].sort()).toEqual(["atlas", "nova"]);
    // Signed in to the second server too: its agent counts there.
    expect([...(homeHandlesByServer(homes, servers, { s1: "tok", s2: "tok" }).get("s2") ?? [])]).toEqual(["rex"]);
  });
});

describe("one server's Home scope", () => {
  const slice: ServerUnread = {
    loaded: true,
    total: 4529,
    waitingTotal: 1,
    byKey: {
      "thread:c-atlas": entry({ id: "c-atlas", unread: 100 }),
      "thread:c-nova": entry({ id: "c-nova", unread: 3, muted: true }),
      "thread:c-card": entry({ id: "c-card", waiting: 1 }),
      "thread:c-side": entry({ id: "c-side", unread: 7 }),
      "thread:c-other": entry({ id: "c-other", unread: 100 }),
    },
  };
  const addrs = { atlas: "c-atlas", nova: "c-nova", card: "c-card", "atlas/side": "c-side", other: "c-other" };

  it("counts each Home chat once: unread and not muted, or a card waiting; nothing outside Home", () => {
    const s = homeScopeOf(new Set(["atlas", "nova", "card"]), slice, addrs, { asOf: 50 });
    expect(s.addrs).toEqual(["atlas", "card", "nova"]);
    expect(s.convs.sort()).toEqual(["c-atlas", "c-card", "c-nova"]);
    expect(s.unread.sort()).toEqual(["c-atlas", "c-card"]);
    expect(s.asOf).toBe(50);
    expect(s.unmapped).toEqual([]);
    expect(s.fresh).toBeUndefined();
  });

  it("a handle with no known conversation is left for the native addr match and listed to map", () => {
    const s = homeScopeOf(new Set(["atlas", "ghost"]), slice, addrs, { asOf: 0 });
    expect(s.unread).toEqual(["c-atlas"]);
    expect(s.addrs).toEqual(["atlas", "ghost"]);
    expect(s.unmapped).toEqual(["ghost"]);
  });

  it("no summary yet: nothing counted, nothing guessed", () => {
    expect(homeScopeOf(new Set(["atlas"]), undefined, addrs, { asOf: 0 }).unread).toEqual([]);
  });

  it("passes on what it was told after the summary (any chat: cards and project chats count too)", () => {
    const s = homeScopeOf(new Set(["atlas", "nova"]), slice, addrs, {
      asOf: 100,
      fresh: { "c-atlas": 150, "c-nova": 90, "c-other": 200, "p:g1": 120 },
    });
    expect(s.fresh).toEqual({ "c-atlas": 150, "c-other": 200, "p:g1": 120 });
  });
});

describe("what still buzzes outside Home counts too (the badge is never 0 after a buzz)", () => {
  const slice: ServerUnread = {
    loaded: true,
    total: 4529,
    waitingTotal: 5,
    byKey: {
      "thread:c-atlas": entry({ id: "c-atlas", projectId: "p-atlas", unread: 3, waiting: 1 }),
      "thread:c-side": entry({ id: "c-side", projectId: "p-atlas", waiting: 1 }),
      "thread:c-perm": entry({ id: "c-perm", projectId: "p-perm", waiting: 2 }),
      "thread:c-mute": entry({ id: "c-mute", projectId: "p-mute", waiting: 1, muted: true }),
      "thread:c-talk": entry({ id: "c-talk", projectId: "p-talk", unread: 40 }),
      "project:g-in": entry({ kind: "project", id: "g-in", projectId: null, unread: 2 }),
      "project:g-card": entry({ kind: "project", id: "g-card", projectId: null, waiting: 1 }),
      "project:g-quiet": entry({ kind: "project", id: "g-quiet", projectId: null, unread: 9, muted: true }),
    },
  };
  const addrs = { atlas: "c-atlas", "atlas/side": "c-side", perm: "c-perm", mute: "c-mute", talk: "c-talk" };
  const unreadOf = (handles: string[]) => homeScopeOf(new Set(handles), slice, addrs, { asOf: 0 }).unread;

  it("a project chat the person is in with something new counts, one each (not a muted one)", () => {
    expect(unreadOf([]).filter((k) => k.startsWith("p:"))).toEqual(["p:g-card", "p:g-in"]);
  });

  it("a waiting card counts even when its agent isn't on Home, one per card, muted or not", () => {
    expect(unreadOf(["atlas"]).filter((k) => k.startsWith("card:"))).toEqual(["card:c-mute|0", "card:c-perm|0", "card:c-perm|1"]);
  });

  it("a Home chat that also has a card counts once; a Home agent's sidecar card counts as that chat", () => {
    const u = unreadOf(["atlas"]);
    expect(u.filter((k) => k === "c-atlas")).toHaveLength(1);
    expect(u.some((k) => k.includes("c-side"))).toBe(false);
  });

  it("an agent outside Home with only unread messages still adds nothing (its alerts arrive quietly)", () => {
    expect(unreadOf(["atlas"]).some((k) => k.includes("c-talk"))).toBe(false);
    expect(unreadOf(["atlas"])).toEqual(["c-atlas", "p:g-card", "p:g-in", "card:c-mute|0", "card:c-perm|0", "card:c-perm|1"]);
  });

  it("the sidecar rule also works when the Home chat's workspace comes from elsewhere", () => {
    const thin: ServerUnread = { ...slice, byKey: { "thread:c-side": entry({ id: "c-side", projectId: "p-atlas", waiting: 1 }) } };
    const s = homeScopeOf(new Set(["atlas"]), thin, addrs, { asOf: 0 }, (c) => (c === "c-atlas" ? "p-atlas" : null));
    expect(s.unread).toEqual(["c-atlas"]);
  });
});

describe("mapping Home handles to conversations", () => {
  let now = 1_000_000;
  let calls: string[][] = [];
  beforeEach(() => {
    now = 1_000_000;
    calls = [];
    __setHomeBadgeDepsForTests({
      batched: () => true,
      latest: async (_id, list) => {
        calls.push(list);
        return list.map((a) => (a === "gone" ? { addr: a, error: { code: "no_thread" } } : { addr: a, conversationId: `c-${a}` }));
      },
      now: () => now,
    });
  });

  it("asks thread/latest once for the unmapped handles and notes each answer", async () => {
    const note = vi.fn();
    await ensureHomeAddrs("s1", ["atlas", "gone"], note);
    expect(calls).toEqual([["atlas", "gone"]]);
    expect(note.mock.calls).toEqual([["s1", "atlas", "c-atlas"]]);
    await ensureHomeAddrs("s1", ["atlas", "gone"], note);
    expect(calls).toHaveLength(1);
    now += HOME_ADDR_RETRY_MS;
    await ensureHomeAddrs("s1", ["gone"], note);
    expect(calls).toHaveLength(2);
  });

  it("forgetting a server (removed, signed out, another login) asks again at once", async () => {
    const note = vi.fn();
    await ensureHomeAddrs("s1", ["atlas"], note);
    await ensureHomeAddrs("s1", ["atlas"], note);
    expect(calls).toHaveLength(1);
    forgetHomeAddrs("s1");
    await ensureHomeAddrs("s1", ["atlas"], note);
    expect(calls).toHaveLength(2);
  });

  it("a server without thread/latest is not asked; a failed read is asked again", async () => {
    const note = vi.fn();
    let batched = false;
    let answer: "fail" | "ok" = "fail";
    __setHomeBadgeDepsForTests({
      batched: () => batched,
      latest: async (_id, list) => {
        calls.push(list);
        return answer === "fail" ? null : list.map((a) => ({ addr: a, conversationId: "c9" }));
      },
      now: () => now,
    });
    await ensureHomeAddrs("s1", ["atlas"], note);
    expect(calls).toEqual([]);
    batched = true;
    await ensureHomeAddrs("s1", ["atlas"], note);
    expect(note).not.toHaveBeenCalled();
    answer = "ok";
    await ensureHomeAddrs("s1", ["atlas"], note);
    expect(calls).toEqual([["atlas"], ["atlas"]]);
    expect(note).toHaveBeenCalledWith("s1", "atlas", "c9");
  });
});
