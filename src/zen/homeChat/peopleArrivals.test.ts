// @vitest-environment jsdom
// People arrivals on the phone: a person who DMs you lands in Home's
// People group, from every signed-in server's Home chat summary. No Home
// server: into the local Homes. A Home server: after a pull, through the
// sync push (a DM on a non-Home server too); a Home server with
// `homes-people-group-v1` seeds People itself.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const tauriFetch = vi.fn();
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: (...a: unknown[]) => tauriFetch(...a) }));

import type { HomeChatPeople, HomeChatSummary, HomeChatSummaryRow } from "../../api/homeChatPure";
import { __resetScopesForTests } from "../../api/scope";
import { useServersStore } from "../../stores/servers";
import { fakeHomesServer, type FakeHomesServer } from "../../test/fakeHomesServer";
import { PEOPLE_ID, isPeopleGroup } from "../groups/peopleGroup";
import { useHomeServerIds } from "../homeServerIds";
import { useHomesStore } from "../homes";
import { PUSH_DEBOUNCE_MS, __resetHomesSyncForTests, enableHomesSync, startHomesSync, syncHomesNow, useHomesSyncStore } from "../homesSync";
import { __resetHomeChatRowsStoreForTests, seedHomeChatServer } from "./homeChatRowsStore";
import {
  ARRIVALS_DEBOUNCE_MS,
  arrivalGate,
  dmArrivals,
  landPeopleArrivalsNow,
  peerHasSent,
  startPeopleArrivals,
  stopPeopleArrivals,
} from "./peopleArrivals";

class MockWS {
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public url: string) {}
  close() {}
}

const PHONE = "phone-1";
const BOX1 = "0123456789abcdef"; // the Home server
const BOX2 = "fedcba9876543210"; // another server
const ALEX = "k2:connect:aaaa-1111";
const SAM = "k2:connect:bbbb-2222";

const conv = (p: Partial<HomeChatSummaryRow>): HomeChatSummaryRow => ({
  conv: "100",
  kind: "dm",
  unread: false,
  badge: { kind: "none" },
  lastAt: null,
  lastAtMs: null,
  lastMessageId: null,
  with: null,
  inviteOnly: null,
  ...p,
});
const summary = (convs: HomeChatSummaryRow[]): HomeChatSummary => ({ chat: "live", convs });
const people = (me = "k2:owner"): HomeChatPeople => ({
  me: { ext: me, memberId: "m0" },
  people: [
    { ext: ALEX, username: "alex", displayName: "Alex Kim", picture: null, role: null, ready: true } as HomeChatPeople["people"][number],
    { ext: SAM, username: "sam", displayName: "Sam Lee", picture: null, role: null, ready: true } as HomeChatPeople["people"][number],
  ],
});

const st = () => useHomesStore.getState();
const peopleGroup = () => st().homes.find(isPeopleGroup);
const flush = async (ms = 0) => {
  await vi.advanceTimersByTimeAsync(ms);
};

describe("which DMs are arrivals (pure)", () => {
  it("the other person wrote (unread or badged): their row, built like Add to Home's", () => {
    const rows = dmArrivals(
      { summary: summary([conv({ conv: "1", with: ALEX, unread: true }), conv({ conv: "2", with: SAM, badge: { kind: "count", n: 2 } })]), people: people() },
      BOX2
    );
    expect(rows).toEqual([
      { kind: "person", address: `${ALEX}::${BOX2}`, workspaceId: null, label: "Alex Kim" },
      { kind: "person", address: `${SAM}::${BOX2}`, workspaceId: null, label: "Sam Lee" },
    ]);
  });

  it("the owner's own outgoing-only DM doesn't land", () => {
    expect(peerHasSent(conv({ with: ALEX }))).toBe(false);
    expect(dmArrivals({ summary: summary([conv({ with: ALEX, lastAt: "2026-11-20T10:00:00Z" })]), people: people() }, BOX2)).toEqual([]);
  });

  it("never a channel, a DM with nobody named, this login itself, or a non-person", () => {
    const s = summary([
      conv({ conv: "1", kind: "channel", unread: true }),
      conv({ conv: "2", with: null, unread: true }),
      conv({ conv: "3", with: "k2:owner", unread: true }),
      conv({ conv: "4", with: "k2:workspace:abc", unread: true }),
    ]);
    expect(dmArrivals({ summary: s, people: people("k2:owner") }, BOX2)).toEqual([]);
  });

  it("waits for the people list and the box id", () => {
    const s = summary([conv({ with: ALEX, unread: true })]);
    expect(dmArrivals({ summary: s, people: null }, BOX2)).toEqual([]);
    expect(dmArrivals({ summary: s, people: people() }, null)).toEqual([]);
  });

  it("the gate: no Home server always; a Home server after a pull, not mid-run; its feature means no minting", () => {
    expect(arrivalGate({ serverId: null, status: "off", pulledAt: null, peopleFeature: null })).toEqual({ go: true, mayCreate: true });
    expect(arrivalGate({ serverId: "s1", status: "synced", pulledAt: null, peopleFeature: false }).go).toBe(false);
    expect(arrivalGate({ serverId: "s1", status: "syncing", pulledAt: 5, peopleFeature: false }).go).toBe(false);
    expect(arrivalGate({ serverId: "s1", status: "synced", pulledAt: 5, peopleFeature: false })).toEqual({ go: true, mayCreate: true });
    expect(arrivalGate({ serverId: "s1", status: "offline", pulledAt: 5, peopleFeature: true })).toEqual({ go: true, mayCreate: false });
  });
});

let A: FakeHomesServer;

function pushed() {
  return A.calls.filter((c) => c.path === "/cli/me/homes/push").flatMap((c) => (c.body as { changes: Record<string, unknown>[] }).changes);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  vi.setSystemTime(new Date("2026-11-25T12:00:00Z"));
  vi.stubGlobal("WebSocket", MockWS);
  localStorage.clear();
  __resetScopesForTests();
  tauriFetch.mockReset();
  useServersStore.setState({
    servers: [
      { id: "s1", nickname: "Home box", url: "https://home.k2.dev", username: "r", rememberPassword: false },
      { id: "s2", nickname: "Studio", url: "https://studio.k2.dev", username: "r", rememberPassword: false },
    ],
    activeServerId: "s1",
    tokens: { s1: "t1", s2: "t2" },
    hydrated: true,
  });
  useHomeServerIds.setState({ bySaved: {}, hostByBox: {}, hinted: {} });
  useHomeServerIds.getState().note("s2", BOX2, "studio.k2.dev");
  st().reload();
  __resetHomesSyncForTests({ deviceId: PHONE });
  __resetHomeChatRowsStoreForTests();
});

afterEach(() => {
  stopPeopleArrivals();
  __resetHomesSyncForTests({ deviceId: PHONE });
  __resetHomeChatRowsStoreForTests();
  useHomeServerIds.setState({ bySaved: {}, hostByBox: {}, hinted: {} });
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("no Home server (Homes kept on the phone)", () => {
  it("a new DM lands locally, in a People group made with the defaults", () => {
    st().ensureSeeded();
    seedHomeChatServer("s2", { summary: summary([conv({ with: ALEX, unread: true })]), people: people() });
    expect(landPeopleArrivalsNow()).toEqual([`${ALEX}::${BOX2}`]);
    const p = peopleGroup()!;
    expect(p).toMatchObject({ id: "people", name: "People", icon: "message-circle", updatedAt: 1 });
    expect(p.rows.map((r) => [r.kind, r.address, r.label])).toEqual([["person", `${ALEX}::${BOX2}`, "Alex Kim"]]);
    expect(st().homes[st().homes.length - 1].id).toBe(PEOPLE_ID);
    // Nothing twice.
    expect(landPeopleArrivalsNow()).toEqual([]);
  });

  it("lands on its own when a summary arrives (installed watcher)", async () => {
    st().ensureSeeded();
    startPeopleArrivals();
    await flush(ARRIVALS_DEBOUNCE_MS + 10);
    expect(peopleGroup()).toBeUndefined();
    seedHomeChatServer("s2", { summary: summary([conv({ with: SAM, badge: { kind: "dot" } })]), people: people() });
    await flush(ARRIVALS_DEBOUNCE_MS + 10);
    expect(peopleGroup()!.rows.map((r) => r.address)).toEqual([`${SAM}::${BOX2}`]);
  });

  it("a removed person stays removed on their next DM", () => {
    st().ensureSeeded();
    seedHomeChatServer("s2", { summary: summary([conv({ with: ALEX, unread: true })]), people: people() });
    landPeopleArrivalsNow();
    st().removeRow(PEOPLE_ID, `${ALEX}::${BOX2}`);
    seedHomeChatServer("s2", { summary: summary([conv({ with: ALEX, unread: true, lastMessageId: "9" })]) });
    expect(landPeopleArrivalsNow()).toEqual([]);
    expect(peopleGroup()!.rows).toEqual([]);
  });
});

describe("a Home server", () => {
  async function syncWith(features: string[]) {
    A = fakeHomesServer("home.k2.dev", { serverId: BOX1, groups: true, features });
    tauriFetch.mockImplementation((url: string, init?: { method?: string; body?: string }) => A.fetch(url, init));
    startHomesSync();
    st().ensureSeeded();
    await enableHomesSync("s1");
    await flush(PUSH_DEBOUNCE_MS + 10);
    A.calls.length = 0;
  }

  it("waits for a pull this session", () => {
    useHomesSyncStore.setState({ serverId: "s1", status: "synced", pulledAt: null });
    st().ensureSeeded();
    seedHomeChatServer("s2", { summary: summary([conv({ with: ALEX, unread: true })]), people: people() });
    expect(landPeopleArrivalsNow()).toEqual([]);
  });

  it("a DM on a non-Home server lands and goes up through the sync push (server without the feature: same-id People)", async () => {
    await syncWith(["homes-sync-v1"]);
    expect(useHomesSyncStore.getState().pulledAt).not.toBeNull();
    seedHomeChatServer("s2", { summary: summary([conv({ with: ALEX, unread: true })]), people: people() });
    expect(landPeopleArrivalsNow()).toEqual([`${ALEX}::${BOX2}`]);
    await flush(PUSH_DEBOUNCE_MS + 10);
    const sent = pushed();
    expect(sent.find((c) => c.kind === "home")).toMatchObject({ id: "people", name: "People", icon: "message-circle", updatedAt: 1 });
    expect(sent.find((c) => c.kind === "person")).toMatchObject({ homeId: "people", address: `${ALEX}::${BOX2}`, label: "Alex Kim" });
    for (const c of sent) expect(c).not.toHaveProperty("builtin");
    expect(A.items().filter((i) => i.kind === "home" && i.id === "people")).toHaveLength(1);
    expect(A.items().some((i) => i.kind === "person" && i.homeId === "people" && i.address === `${ALEX}::${BOX2}`)).toBe(true);
  });

  it("with homes-people-group-v1: never mints People; lands once the server's People is pulled", async () => {
    await syncWith(["homes-sync-v1", "homes-people-group-v1"]);
    expect(useHomesSyncStore.getState().peopleFeature).toBe(true);
    seedHomeChatServer("s2", { summary: summary([conv({ with: ALEX, unread: true })]), people: people() });
    expect(landPeopleArrivalsNow()).toEqual([]);
    expect(peopleGroup()).toBeUndefined();
    // The server seeds People (stamp 1); the next pull brings it.
    A.seed([{ kind: "home", id: "people", name: "People", icon: "message-circle", builtin: "people", order: "z", updatedAt: 1, deviceId: "k2-server" }]);
    await syncHomesNow();
    expect(peopleGroup()).toMatchObject({ name: "People", updatedAt: 1 });
    expect(landPeopleArrivalsNow()).toEqual([`${ALEX}::${BOX2}`]);
    await flush(PUSH_DEBOUNCE_MS + 10);
    expect(pushed().filter((c) => c.kind === "home")).toEqual([]);
    expect(pushed().find((c) => c.kind === "person")).toMatchObject({ homeId: "people", address: `${ALEX}::${BOX2}` });
  });

  it("a DM on the Home server the daemon already landed isn't added again", async () => {
    await syncWith(["homes-sync-v1", "homes-people-group-v1"]);
    A.seed([
      { kind: "home", id: "people", name: "People", icon: "message-circle", order: "z", updatedAt: 1, deviceId: "k2-server" },
      { kind: "person", homeId: "people", address: `${SAM}::${BOX1}`, label: "Sam Lee", workspaceId: null, order: "V", updatedAt: Date.now(), deviceId: "k2-server" },
    ]);
    await syncHomesNow();
    seedHomeChatServer("s1", { summary: summary([conv({ with: SAM, unread: true })]), people: people() });
    expect(landPeopleArrivalsNow()).toEqual([]);
    expect(peopleGroup()!.rows.map((r) => r.address)).toEqual([`${SAM}::${BOX1}`]);
  });

  it("a person another device removed (a pulled tombstone) isn't brought back", async () => {
    await syncWith(["homes-sync-v1", "homes-people-group-v1"]);
    const g1 = st().homes[0].id;
    A.seed([
      { kind: "home", id: "people", name: "People", icon: "message-circle", order: "z", updatedAt: 1, deviceId: "k2-server" },
      { kind: "person", homeId: g1, address: `${ALEX}::${BOX2}`, label: "", workspaceId: null, order: "", updatedAt: Date.now(), deviceId: "desk", deleted: true },
    ]);
    await syncHomesNow();
    seedHomeChatServer("s2", { summary: summary([conv({ with: ALEX, unread: true })]), people: people() });
    expect(landPeopleArrivalsNow()).toEqual([]);
  });
});
