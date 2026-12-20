// @vitest-environment jsdom
// The share sheet's snapshot from the app's stores: signed-in servers, the
// Agents list's main agents, Home chat's DMs and channels; rewritten a
// moment after a change; a removed server's suggestions deleted.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./zenScope", async () => (await import("../test/zenScopeMock")).zenScopeModule);

const share = vi.hoisted(() => ({
  writeShareSnapshot: vi.fn(async (..._a: unknown[]) => true),
  forgetShareServer: vi.fn(async (..._a: unknown[]) => {}),
  refreshShareDonations: vi.fn((..._a: unknown[]) => 0),
  pruneShareDonations: vi.fn((..._a: unknown[]) => 0),
}));
vi.mock("../lib/shareTargets", async (orig) => ({
  ...(await orig<typeof import("../lib/shareTargets")>()),
  writeShareSnapshot: share.writeShareSnapshot,
  forgetShareServer: share.forgetShareServer,
  refreshShareDonations: share.refreshShareDonations,
  pruneShareDonations: share.pruneShareDonations,
}));

import { useServersStore, type ServerEntry } from "../stores/servers";
import { useZenStore } from "./zenStore";
import { seedHomeChatServer, useHomeChatRowsStore } from "./homeChat/homeChatRowsStore";
import { buildShareSnapshot, noteShareSend, __resetShareTargetsForTests, type ShareSnapshot } from "../lib/shareTargets";
import { __resetShareWiringForTests, collectShareInputs, shareableAgent, startShareTargets } from "./shareTargetsWiring";
import { personColor } from "./homeChat/homeChatModel";
import { setZenScope } from "../test/zenScopeMock";
import { fakeScope } from "../test/fakeScope";
import type { StubAgent } from "./stubData";
import { __resetShareReadsForTests, noteShareAgentsRead, sharePruneRequests } from "../lib/shareReads";

const entry = (id: string, url: string, nickname = ""): ServerEntry => ({
  id,
  url,
  nickname,
  username: "sam",
  rememberPassword: false,
});

const AGENTS: StubAgent[] = [
  { id: "atlas", name: "Atlas", initial: "A", addr: "atlas", path: "/w/atlas", projectId: "P1", color: "#123456" },
  { id: "nova", name: "Nova", initial: "N", addr: "nova", path: "/w/nova", projectId: "P2" },
  { id: "atlas/2", name: "Atlas 2", initial: "A", addr: "atlas/2", path: "/w/atlas" },
  { id: "g1", name: "Team", initial: "T", kind: "group", groupId: "g1" },
  { id: "lost", name: "Lost", initial: "L", addr: null, joinMiss: "no handle" },
];

beforeEach(() => {
  vi.useFakeTimers();
  __resetShareTargetsForTests();
  __resetShareWiringForTests();
  share.writeShareSnapshot.mockClear();
  share.forgetShareServer.mockClear();
  share.refreshShareDonations.mockClear();
  share.pruneShareDonations.mockClear();
  __resetShareReadsForTests();
  setZenScope(fakeScope({ id: "s1", username: "sam", label: "Box" }));
  useServersStore.setState({
    servers: [entry("s1", "https://box.k2.dev", "Box"), entry("s2", "https://out.k2.dev")],
    tokens: { s1: "tok" },
    activeServerId: "s1",
  });
  useZenStore.setState({
    agentSource: "live",
    agents: AGENTS,
    lastAtByKey: { "s1|t:atlas": 1_700_000_000_000 },
  });
  useHomeChatRowsStore.setState({ byServer: {}, rowNotes: {}, deleted: {} });
  seedHomeChatServer("s1", {
    summary: {
      chat: "live",
      convs: [
        { conv: "42", kind: "dm", unread: false, badge: { kind: "none" } as never, lastAt: null, lastAtMs: 1_750_000_000_000, lastMessageId: null, with: "k2:connect:ana", inviteOnly: null },
        { conv: "7", kind: "channel", unread: false, badge: { kind: "none" } as never, lastAt: null, lastAtMs: 1_760_000_000_000, lastMessageId: null, with: null, inviteOnly: false },
        { conv: "8", kind: "channel", unread: false, badge: { kind: "none" } as never, lastAt: null, lastAtMs: 1_770_000_000_000, lastMessageId: null, with: null, inviteOnly: false },
      ],
    },
    people: {
      me: { ext: "k2:owner", memberId: "1" },
      people: [
        { ext: "k2:connect:ana", username: "ana", displayName: "Ana Lee", picture: null, pictureRev: "r1", role: null, ready: true, memberId: "3" },
      ],
    },
    channels: [{ conv: "7", name: "general", open: true, inviteOnly: false, archived: false, home: true, allowAgents: false }],
  });
});

afterEach(() => vi.useRealTimers());

describe("what the snapshot is built from", () => {
  it("keeps main agents only (no groups, sidecar sessions or rows without an address)", () => {
    expect(AGENTS.filter(shareableAgent).map((a) => a.id)).toEqual(["atlas", "nova"]);
  });

  it("takes the signed-in servers, their agents and Home chat's DMs and named channels", () => {
    const input = collectShareInputs(1);
    expect(input.servers.map((s) => s.id)).toEqual(["s1"]);
    expect(input.servers[0]).toMatchObject({ url: "https://box.k2.dev", label: "Box", role: null });
    expect(input.agents.map((a) => [a.addr, a.lastAt])).toEqual([
      ["atlas", 1_700_000_000_000],
      ["nova", null],
    ]);
    expect(input.dms).toEqual([
      expect.objectContaining({ conv: "42", ext: "k2:connect:ana", name: "Ana Lee", hasPicture: true, color: personColor("ana") }),
    ]);
    // Channel 8 has no name the app knows: left out.
    expect(input.channels).toEqual([expect.objectContaining({ conv: "7", name: "general" })]);

    const snap = buildShareSnapshot(input);
    expect(snap.conversations.map((c) => c.id)).toEqual(["s1|channel|7", "s1|dm|42", "s1|agent|atlas", "s1|agent|nova"]);
    expect(snap.conversations[1].avatarKey).toBe("box|person:k2:connect:ana");
  });
});

describe("keeping it current", () => {
  it("writes once a moment after start, again after a change, and after a send", async () => {
    const stop = startShareTargets();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(share.writeShareSnapshot).toHaveBeenCalledTimes(1);
    const first = share.writeShareSnapshot.mock.calls[0][0] as ShareSnapshot;
    expect(first.conversations.length).toBe(4);

    useZenStore.setState({ agents: AGENTS.slice(0, 1) });
    useZenStore.setState({ lastAtByKey: {} });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(share.writeShareSnapshot).toHaveBeenCalledTimes(2);
    const second = share.writeShareSnapshot.mock.calls[1][0] as ShareSnapshot;
    expect(second.conversations.map((c) => c.id)).not.toContain("s1|agent|nova");

    noteShareSend({ kind: "agent", serverId: "s1", addr: "atlas", name: "Atlas" });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(share.writeShareSnapshot).toHaveBeenCalledTimes(3);
    const third = share.writeShareSnapshot.mock.calls[2][0] as ShareSnapshot;
    expect(third.conversations[0].id).toBe("s1|agent|atlas");
    stop();
  });

  it("a renamed agent rewrites the snapshot and refreshes the suggestions with the new name", async () => {
    const stop = startShareTargets();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(share.refreshShareDonations).toHaveBeenCalledTimes(1);
    const first = share.refreshShareDonations.mock.calls[0][0] as ShareSnapshot["conversations"];
    expect(first).toBe((share.writeShareSnapshot.mock.calls[0][0] as ShareSnapshot).conversations);
    expect(first.find((c) => c.id === "s1|agent|atlas")?.title).toBe("Atlas");

    useZenStore.setState({ agents: AGENTS.map((a) => (a.id === "atlas" ? { ...a, name: "Atlas Prime" } : a)) });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(share.refreshShareDonations).toHaveBeenCalledTimes(2);
    const second = share.refreshShareDonations.mock.calls[1][0] as ShareSnapshot["conversations"];
    expect(second.find((c) => c.id === "s1|agent|atlas")).toMatchObject({ title: "Atlas Prime", initials: "AP" });
    stop();
  });

  it("after the refresh, suggestions of conversations gone are pruned, for signed-in servers only", async () => {
    const stop = startShareTargets();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(share.pruneShareDonations).toHaveBeenCalledTimes(1);
    expect(share.pruneShareDonations.mock.calls[0][0]).toEqual(new Set(["s1"]));
    // A complete read writes the snapshot (and so prunes) a moment later.
    noteShareAgentsRead("s1", ["atlas", "nova"], Date.now());
    await vi.advanceTimersByTimeAsync(2_000);
    expect(share.pruneShareDonations).toHaveBeenCalledTimes(2);
    stop();
  });

  it("signing out drops that server's reads and its suggestions", async () => {
    const stop = startShareTargets();
    noteShareAgentsRead("s1", ["atlas"], Date.now());
    expect(sharePruneRequests(new Set(["s1"]), Date.now())).toHaveLength(1);
    useServersStore.setState({ tokens: {} });
    expect(sharePruneRequests(new Set(["s1"]), Date.now())).toEqual([]);
    expect(share.forgetShareServer).toHaveBeenCalledWith("s1");
    stop();
  });

  it("signing in as someone else drops them too; the same person's new token doesn't", async () => {
    const stop = startShareTargets();
    noteShareAgentsRead("s1", ["atlas"], Date.now());
    useServersStore.setState({ tokens: { s1: "refreshed" } });
    expect(sharePruneRequests(new Set(["s1"]), Date.now())).toHaveLength(1);
    expect(share.forgetShareServer).not.toHaveBeenCalled();
    useServersStore.setState((st) => ({
      tokens: { s1: "theirs" },
      servers: st.servers.map((x) => (x.id === "s1" ? { ...x, username: "kim" } : x)),
    }));
    expect(sharePruneRequests(new Set(["s1"]), Date.now())).toEqual([]);
    expect(share.forgetShareServer).toHaveBeenCalledWith("s1");
    stop();
  });

  it("a removed server's suggestions are deleted", async () => {
    const stop = startShareTargets();
    useServersStore.getState().removeServer("s2");
    expect(share.forgetShareServer).toHaveBeenCalledWith("s2");
    stop();
  });
});
