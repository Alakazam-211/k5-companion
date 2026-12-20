import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../api/threadRead", () => ({
  getThreadUnread: vi.fn(),
  postThreadRead: vi.fn(),
  postProjectRead: vi.fn(),
  postThreadMute: vi.fn(),
}));
vi.mock("../lib/deliveredClear", async (orig) => ({
  ...(await orig<typeof import("../lib/deliveredClear")>()),
  clearDelivered: vi.fn(async () => {}),
}));
vi.mock("../lib/badgeTotals", () => ({
  setServerTotals: vi.fn(),
  clearServerTotals: vi.fn(),
  onBadgeTotals: vi.fn(async () => () => {}),
}));

import * as api from "../api/threadRead";
import * as badge from "../lib/badgeTotals";
import * as delivered from "../lib/deliveredClear";
import { __resetScopesForTests, noteBootStatus } from "../api/scope";
import { useServersStore } from "../stores/servers";
import {
  __resetUnreadStoreForTests,
  noteHomeChatUnread,
  refreshBadgeTickets,
  republishBadge,
  unreadSupported,
  useUnreadStore,
} from "./unreadStore";
import { useHomesStore } from "./homes";
import { __setBadgeTicketsDepsForTests, useBadgeTicketsStore } from "./badgeTickets";
import { badgeKeyOf } from "../lib/badgeKeys";

const FEATURES = { features: ["thread-read-v1"] };

const summary = {
  ok: true,
  person: "owner",
  total: 6,
  waitingTotal: 1,
  byConversation: [
    { kind: "thread", id: "c1", projectId: "p1", seq: 2, lastReadSeq: 2, lastSeq: 7, unread: 5, waiting: 0, muted: false },
    { kind: "project", id: "g1", seq: 0, lastReadSeq: 0, lastSeq: 0, unread: 0, waiting: 1, muted: false },
  ],
  muted: [],
};

function flush() {
  return new Promise((r) => setTimeout(r, 0));
}

beforeEach(() => {
  vi.clearAllMocks();
  __resetScopesForTests();
  __resetUnreadStoreForTests();
  useServersStore.setState({
    hydrated: true,
    servers: [
      { id: "s1", nickname: "", url: "https://dune.k2.dev", username: "bob", rememberPassword: false },
      { id: "s2", nickname: "", url: "https://old.k2.dev", username: "bob", rememberPassword: false },
    ],
    activeServerId: "s1",
    tokens: { s1: "tok", s2: "tok2" },
  });
  noteBootStatus("s1", FEATURES);
  noteBootStatus("s2", { features: ["thread-latest"] });
  vi.mocked(api.getThreadUnread).mockResolvedValue({ ok: true, data: summary });
  useHomesStore.setState({ homes: [{ id: "g1", name: "Group 1", rows: [] }], selectedId: "g1" });
  useBadgeTicketsStore.setState({ include: false, onlyMine: false });
  __setBadgeTicketsDepsForTests({ supportsMine: () => true, fetch: vi.fn(async () => 0) });
});

describe("gating", () => {
  it("a server without thread-read-v1 is never asked and shows nothing", async () => {
    expect(unreadSupported("s1")).toBe(true);
    expect(unreadSupported("s2")).toBe(false);
    await useUnreadStore.getState().refresh("s2");
    expect(api.getThreadUnread).not.toHaveBeenCalled();
    expect(useUnreadStore.getState().servers.s2).toBeUndefined();
    useUnreadStore.getState().applyFrame("s2", { kind: "thread_read", id: "x", unread: 3, total: 3, waitingTotal: 0 });
    expect(useUnreadStore.getState().servers.s2).toBeUndefined();
    expect(badge.setServerTotals).not.toHaveBeenCalled();
  });

  it("no login: not supported", () => {
    useServersStore.setState({ tokens: { s1: "" } });
    expect(unreadSupported("s1")).toBe(false);
  });

  it("a server that lost the feature drops its slice and its badge share", async () => {
    await useUnreadStore.getState().refresh("s1");
    expect(useUnreadStore.getState().servers.s1).toBeDefined();
    noteBootStatus("s1", { features: [] });
    await useUnreadStore.getState().refresh("s1");
    expect(useUnreadStore.getState().servers.s1).toBeUndefined();
    expect(badge.clearServerTotals).toHaveBeenCalledWith("s1");
  });
});

describe("fetch", () => {
  it("reads the summary on that server and feeds the badge", async () => {
    await useUnreadStore.getState().refresh("s1");
    const s = useUnreadStore.getState().servers.s1;
    expect(s.total).toBe(6);
    expect(s.byKey["thread:c1"].unread).toBe(5);
    expect(vi.mocked(api.getThreadUnread).mock.calls[0][0].id).toBe("s1");
    expect(badge.setServerTotals).toHaveBeenCalledWith("s1", { unread: 6, waiting: 1, scope: null, chats: null, tickets: 0, ticketsOn: false });
  });

  it("learns the summary's badgeKey before feeding the badge (K2 0.46.1)", async () => {
    vi.mocked(api.getThreadUnread).mockResolvedValue({ ok: true, data: { ...summary, badgeKey: "bkS1" } });
    let keyAtTotals: string | null = null;
    vi.mocked(badge.setServerTotals).mockImplementation(() => {
      keyAtTotals = badgeKeyOf("s1");
    });
    await useUnreadStore.getState().refresh("s1");
    expect(badgeKeyOf("s1")).toBe("bkS1");
    expect(keyAtTotals).toBe("bkS1");
  });

  it("minGapMs skips a read that started recently", async () => {
    await useUnreadStore.getState().refresh("s1");
    await useUnreadStore.getState().refresh("s1", { minGapMs: 30_000 });
    expect(api.getThreadUnread).toHaveBeenCalledTimes(1);
  });

  it("a failed read keeps what is shown", async () => {
    await useUnreadStore.getState().refresh("s1");
    vi.mocked(api.getThreadUnread).mockResolvedValueOnce({ ok: false, error: "boom" });
    await useUnreadStore.getState().refresh("s1");
    expect(useUnreadStore.getState().servers.s1.total).toBe(6);
  });
});

describe("frames", () => {
  it("replace one conversation and the totals, and feed the badge", async () => {
    await useUnreadStore.getState().refresh("s1");
    vi.mocked(badge.setServerTotals).mockClear();
    useUnreadStore.getState().applyFrame("s1", {
      kind: "thread_read",
      id: "c1",
      projectId: "p1",
      seq: 7,
      lastReadSeq: 7,
      lastSeq: 7,
      unread: 0,
      waiting: 0,
      muted: false,
      total: 1,
      waitingTotal: 1,
    });
    const s = useUnreadStore.getState().servers.s1;
    expect(s.byKey["thread:c1"]).toBeUndefined();
    expect(s.total).toBe(1);
    expect(badge.setServerTotals).toHaveBeenCalledWith("s1", { unread: 1, waiting: 1, scope: null, chats: null, tickets: 0, ticketsOn: false });
  });

  it("a project frame with a new message adds the row", async () => {
    await useUnreadStore.getState().refresh("s1");
    useUnreadStore.getState().applyFrame("s1", {
      kind: "project_read",
      id: "g2",
      unread: 2,
      waiting: 0,
      muted: false,
      total: 8,
      waitingTotal: 1,
    });
    expect(useUnreadStore.getState().servers.s1.byKey["project:g2"].unread).toBe(2);
  });
});

describe("markRead", () => {
  beforeEach(async () => {
    await useUnreadStore.getState().refresh("s1");
    useUnreadStore.getState().noteAddr("s1", "aspen", "c1");
  });

  it("is optimistic, then takes the server's answer", async () => {
    let answer!: (v: unknown) => void;
    vi.mocked(api.postThreadRead).mockReturnValue(
      new Promise((r) => {
        answer = r as (v: unknown) => void;
      }) as ReturnType<typeof api.postThreadRead>
    );
    const p = useUnreadStore.getState().markRead("s1", { kind: "thread", addr: "aspen" }, 7);
    // Optimistic: zero at once, total down by 5.
    expect(useUnreadStore.getState().servers.s1.byKey["thread:c1"]).toBeUndefined();
    expect(useUnreadStore.getState().servers.s1.total).toBe(1);
    expect(api.postThreadRead).toHaveBeenCalledWith(
      expect.objectContaining({ id: "s1" }),
      { conversationId: "c1", addr: "aspen" },
      7
    );
    // The server counted one more post meanwhile.
    answer({
      ok: true,
      data: { ok: true, changed: true, kind: "thread", id: "c1", seq: 7, lastReadSeq: 7, lastSeq: 8, unread: 1, waiting: 0, muted: false, total: 2, waitingTotal: 1 },
    });
    await p;
    const s = useUnreadStore.getState().servers.s1;
    expect(s.byKey["thread:c1"].unread).toBe(1);
    expect(s.total).toBe(2);
    // No home-badge-chats-v1 here: the write says the phone's own rule stays.
    expect(badge.setServerTotals).toHaveBeenLastCalledWith("s1", { unread: 2, waiting: 1, scope: null, chats: null, tickets: 0, ticketsOn: false });
  });

  it("nothing unread there: no POST; waiting is not cleared by reading", async () => {
    await useUnreadStore.getState().markRead("s1", { kind: "project", groupId: "g1" });
    expect(api.postProjectRead).not.toHaveBeenCalled();
    expect(useUnreadStore.getState().servers.s1.byKey["project:g1"].waiting).toBe(1);
  });

  it("a seq at or under the cursor sends nothing", async () => {
    await useUnreadStore.getState().markRead("s1", { kind: "thread", addr: "aspen" }, 2);
    expect(api.postThreadRead).not.toHaveBeenCalled();
  });

  it("an unknown addr sends nothing", async () => {
    await useUnreadStore.getState().markRead("s1", { kind: "thread", addr: "momo" }, 9);
    expect(api.postThreadRead).not.toHaveBeenCalled();
  });

  it("one in flight per conversation; the newest asked meanwhile follows", async () => {
    let answer!: (v: unknown) => void;
    vi.mocked(api.postThreadRead)
      .mockReturnValueOnce(
        new Promise((r) => {
          answer = r as (v: unknown) => void;
        }) as ReturnType<typeof api.postThreadRead>
      )
      .mockResolvedValue({
        ok: true,
        data: { kind: "thread", id: "c1", lastReadSeq: 7, lastSeq: 7, unread: 0, waiting: 0, muted: false, total: 1, waitingTotal: 1 },
      });
    const p = useUnreadStore.getState().markRead("s1", { kind: "thread", addr: "aspen" }, 5);
    // Optimistic state now says read to 5 with unread 2 left; a later seq queues.
    await useUnreadStore.getState().markRead("s1", { kind: "thread", addr: "aspen" }, 7);
    expect(api.postThreadRead).toHaveBeenCalledTimes(1);
    answer({
      ok: true,
      data: { kind: "thread", id: "c1", lastReadSeq: 5, lastSeq: 7, unread: 2, waiting: 0, muted: false, total: 3, waitingTotal: 1 },
    });
    await p;
    await flush();
    expect(api.postThreadRead).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.postThreadRead).mock.calls[1][2]).toBe(7);
    expect(useUnreadStore.getState().servers.s1.total).toBe(1);
  });

  it("a failed POST re-reads the truth", async () => {
    vi.mocked(api.postThreadRead).mockResolvedValue({ ok: false, error: "nope", status: 500 });
    await useUnreadStore.getState().markRead("s1", { kind: "thread", addr: "aspen" });
    await flush();
    expect(api.getThreadUnread).toHaveBeenCalledTimes(2);
    expect(useUnreadStore.getState().servers.s1.byKey["thread:c1"].unread).toBe(5);
  });

  it("project chats post project-group/read", async () => {
    useUnreadStore.getState().applyFrame("s1", { kind: "project_read", id: "g2", lastReadSeq: 1, lastSeq: 4, unread: 3, total: 9, waitingTotal: 1 });
    vi.mocked(api.postProjectRead).mockResolvedValue({
      ok: true,
      data: { kind: "project", id: "g2", lastReadSeq: 4, lastSeq: 4, unread: 0, waiting: 0, muted: false, total: 6, waitingTotal: 1 },
    });
    await useUnreadStore.getState().markRead("s1", { kind: "project", groupId: "g2" }, 4);
    expect(api.postProjectRead).toHaveBeenCalledWith(expect.objectContaining({ id: "s1" }), "g2", 4);
    expect(useUnreadStore.getState().servers.s1.total).toBe(6);
  });
});

describe("setMuted", () => {
  beforeEach(async () => {
    await useUnreadStore.getState().refresh("s1");
    useUnreadStore.getState().noteAddr("s1", "aspen", "c1");
  });

  it("mutes for a while: optimistic, the route, then the reply", async () => {
    vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
    vi.mocked(api.postThreadMute).mockResolvedValue({
      ok: true,
      data: { kind: "thread", id: "c1", lastReadSeq: 2, lastSeq: 7, unread: 5, waiting: 0, muted: true, mutedUntil: 1_800_003_600, total: 1, waitingTotal: 1 },
    });
    const p = useUnreadStore.getState().setMuted("s1", { kind: "thread", addr: "aspen" }, true, 3600);
    expect(useUnreadStore.getState().servers.s1.byKey["thread:c1"].muted).toBe(true);
    expect(useUnreadStore.getState().servers.s1.total).toBe(1);
    expect(await p).toBe(true);
    expect(api.postThreadMute).toHaveBeenCalledWith(
      expect.objectContaining({ id: "s1" }),
      { kind: "thread", conversationId: "c1", addr: "aspen" },
      true,
      1_800_003_600
    );
    expect(useUnreadStore.getState().servers.s1.byKey["thread:c1"].mutedUntil).toBe(1_800_003_600);
    vi.restoreAllMocks();
  });

  it("unmuting a project chat", async () => {
    vi.mocked(api.postThreadMute).mockResolvedValue({
      ok: true,
      data: { kind: "project", id: "g1", unread: 0, waiting: 1, muted: false, total: 6, waitingTotal: 1 },
    });
    await useUnreadStore.getState().setMuted("s1", { kind: "project", groupId: "g1" }, false);
    expect(api.postThreadMute).toHaveBeenCalledWith(
      expect.objectContaining({ id: "s1" }),
      { kind: "project", group: "g1" },
      false,
      undefined
    );
  });

  it("a refused mute re-reads the truth", async () => {
    vi.mocked(api.postThreadMute).mockResolvedValue({ ok: false, error: "403", status: 403 });
    expect(await useUnreadStore.getState().setMuted("s1", { kind: "thread", addr: "aspen" }, true)).toBe(false);
    await flush();
    expect(useUnreadStore.getState().servers.s1.byKey["thread:c1"].muted).toBe(false);
  });
});

describe("read notifications leave Notification Center", () => {
  it("the summary keeps only what's still unread, as of when it was asked", async () => {
    const t0 = Date.now();
    await useUnreadStore.getState().refresh("s1");
    expect(delivered.clearDelivered).toHaveBeenCalledWith(
      "s1",
      { mode: "keepOnly", chats: [{ kind: "thread", id: "c1", seq: 2 }, { kind: "project", id: "g1" }] },
      expect.any(Number)
    );
    const before = vi.mocked(delivered.clearDelivered).mock.calls[0][2] as number;
    expect(before).toBeGreaterThanOrEqual(t0);
  });

  it("a read frame elsewhere clears that chat up to its cursor", async () => {
    await useUnreadStore.getState().refresh("s1");
    vi.mocked(delivered.clearDelivered).mockClear();
    useUnreadStore.getState().applyFrame("s1", {
      kind: "thread_read", id: "c1", projectId: "p1", seq: 7, lastReadSeq: 7, lastSeq: 7,
      unread: 0, waiting: 0, muted: false, total: 1, waitingTotal: 1,
    });
    expect(delivered.clearDelivered).toHaveBeenCalledWith("s1", { mode: "read", chats: [{ kind: "thread", id: "c1", seq: 7 }] });
  });
});

describe("an unchanged summary", () => {
  it("leaves the store alone (no re-render), still pushes the totals", async () => {
    await useUnreadStore.getState().refresh("s1");
    const before = useUnreadStore.getState().servers;
    const writes = vi.fn();
    const off = useUnreadStore.subscribe(writes);
    await useUnreadStore.getState().refresh("s1");
    off();
    expect(writes).not.toHaveBeenCalled();
    expect(useUnreadStore.getState().servers).toBe(before);
    expect(badge.setServerTotals).toHaveBeenLastCalledWith("s1", { unread: 6, waiting: 1, scope: null, chats: null, tickets: 0, ticketsOn: false });
  });

  it("a changed one is written", async () => {
    await useUnreadStore.getState().refresh("s1");
    vi.mocked(api.getThreadUnread).mockResolvedValue({
      ok: true,
      data: { ...summary, total: 7, byConversation: [{ ...summary.byConversation[0], unread: 6, lastSeq: 8 }, summary.byConversation[1]] },
    });
    await useUnreadStore.getState().refresh("s1");
    expect(useUnreadStore.getState().servers.s1?.total).toBe(7);
    expect(useUnreadStore.getState().servers.s1?.byKey["thread:c1"]?.unread).toBe(6);
  });
});

describe("the badge counts Home (the owner's rule)", () => {
  // Thousands unread across the server; Home holds one agent.
  const big = {
    ...summary,
    total: 4529,
    byConversation: [
      ...summary.byConversation,
      { kind: "thread", id: "c9", projectId: "p9", seq: 0, lastReadSeq: 0, lastSeq: 100, unread: 100, waiting: 0, muted: false },
    ],
  };
  beforeEach(() => {
    vi.mocked(api.getThreadUnread).mockResolvedValue({ ok: true, data: big });
    useHomesStore.setState({
      homes: [{ id: "g1", name: "Group 1", rows: [{ address: "aspen::dune.k2.dev", workspaceId: null, label: "Aspen" }] }],
      selectedId: "g1",
    });
    useUnreadStore.getState().noteAddr("s1", "aspen", "c1");
  });

  const lastWrite = () => {
    const calls = vi.mocked(badge.setServerTotals).mock.calls;
    return calls[calls.length - 1];
  };

  it("each write carries the server's Home chats, not its 4529", async () => {
    const t0 = Date.now();
    await useUnreadStore.getState().refresh("s1");
    const [id, w] = lastWrite();
    expect(id).toBe("s1");
    expect(w.unread).toBe(4529);
    // The Home chat, and the project chat with a card waiting (it buzzes).
    expect(w.scope).toMatchObject({ addrs: ["aspen"], convs: ["c1"], unread: ["c1", "p:g1"] });
    expect(w.scope!.asOf).toBeGreaterThanOrEqual(t0);
  });

  it("no agent in any Home group: the server's total, as before", async () => {
    useHomesStore.setState({ homes: [{ id: "g1", name: "Group 1", rows: [] }] });
    await useUnreadStore.getState().refresh("s1");
    expect(lastWrite()[1].scope).toBeNull();
  });

  it("reading a Home chat here: the badge drops and its notifications go at once, before K2 answers", async () => {
    await useUnreadStore.getState().refresh("s1");
    vi.mocked(delivered.clearDelivered).mockClear();
    vi.mocked(api.postThreadRead).mockReturnValue(new Promise(() => {}) as ReturnType<typeof api.postThreadRead>);
    void useUnreadStore.getState().markRead("s1", { kind: "thread", addr: "aspen" }, 7);
    expect(delivered.clearDelivered).toHaveBeenCalledWith("s1", { mode: "read", chats: [{ kind: "thread", id: "c1", seq: 7 }] });
    const w = lastWrite()[1];
    expect(w.scope!.unread).toEqual(["p:g1"]);
    // Read after the summary: native drops an alert for it from before now.
    expect(Object.keys(w.scope!.fresh ?? {})).toEqual(["c1"]);
  });

  it("the summary sweeps notifications of agents outside Home", async () => {
    await useUnreadStore.getState().refresh("s1");
    const plan = vi.mocked(delivered.clearDelivered).mock.calls.find((c) => c[1]?.mode === "keepOnly")![1]!;
    expect(plan.chats).toEqual([
      { kind: "thread", id: "c1", seq: 2 },
      { kind: "project", id: "g1" },
    ]);
  });

  it("a Home agent whose conversation isn't known yet: no sweep", async () => {
    useHomesStore.setState({
      homes: [{ id: "g1", name: "Group 1", rows: [
        { address: "aspen::dune.k2.dev", workspaceId: null, label: "Aspen" },
        { address: "ghost::dune.k2.dev", workspaceId: null, label: "Ghost" },
      ] }],
    });
    await useUnreadStore.getState().refresh("s1");
    const plan = vi.mocked(delivered.clearDelivered).mock.calls.find((c) => c[1]?.mode === "keepOnly")![1]!;
    expect(plan.chats.map((c) => c.id)).toContain("c9");
  });

  it("Home chat's count rides the writes, and a change writes again", async () => {
    await useUnreadStore.getState().refresh("s1");
    noteHomeChatUnread("s1", 2);
    expect(lastWrite()[1].home).toBe(2);
    vi.mocked(badge.setServerTotals).mockClear();
    noteHomeChatUnread("s1", 2);
    expect(badge.setServerTotals).not.toHaveBeenCalled();
    noteHomeChatUnread("s1", 0);
    expect(lastWrite()[1].home).toBe(0);
  });

  it("a Homes change writes every loaded server again", async () => {
    await useUnreadStore.getState().refresh("s1");
    vi.mocked(badge.setServerTotals).mockClear();
    useHomesStore.setState({ homes: [{ id: "g1", name: "Group 1", rows: [] }] });
    republishBadge();
    expect(lastWrite()).toEqual(["s1", expect.objectContaining({ unread: 4529, scope: null, tickets: 0, ticketsOn: false })]);
  });
});

describe("tickets on the badge (Settings → Notifications)", () => {
  const lastWrite = () => {
    const calls = vi.mocked(badge.setServerTotals).mock.calls;
    return calls[calls.length - 1][1];
  };

  it("off (the default): no server's tickets are asked for or counted", async () => {
    const fetch = vi.fn(async () => 5);
    __setBadgeTicketsDepsForTests({ supportsMine: () => true, fetch });
    await useUnreadStore.getState().refresh("s1");
    await flush();
    expect(fetch).not.toHaveBeenCalled();
    expect(lastWrite()).toMatchObject({ tickets: 0, ticketsOn: false });
  });

  it("on: each summary reads that server's count and the badge carries it", async () => {
    const fetch = vi.fn(async (_id: string, mine: boolean) => (mine ? 1 : 5));
    __setBadgeTicketsDepsForTests({ supportsMine: () => true, fetch });
    useBadgeTicketsStore.setState({ include: true, onlyMine: false });
    await useUnreadStore.getState().refresh("s1");
    await flush();
    expect(fetch).toHaveBeenCalledWith("s1", false);
    expect(lastWrite()).toMatchObject({ tickets: 5, ticketsOn: true });
  });

  it("only mine: the server's count of tickets assigned to this login", async () => {
    const fetch = vi.fn(async (_id: string, mine: boolean) => (mine ? 1 : 5));
    __setBadgeTicketsDepsForTests({ supportsMine: () => true, fetch });
    useBadgeTicketsStore.setState({ include: true, onlyMine: true });
    await useUnreadStore.getState().refresh("s1");
    await flush();
    expect(fetch).toHaveBeenCalledWith("s1", true);
    expect(lastWrite()).toMatchObject({ tickets: 1, ticketsOn: true });
  });

  it("switching off writes the badge again without them, at once", async () => {
    __setBadgeTicketsDepsForTests({ supportsMine: () => true, fetch: vi.fn(async () => 5) });
    useBadgeTicketsStore.setState({ include: true, onlyMine: false });
    await useUnreadStore.getState().refresh("s1");
    await flush();
    useBadgeTicketsStore.setState({ include: false });
    republishBadge();
    expect(lastWrite()).toMatchObject({ tickets: 0, ticketsOn: false });
  });
});

describe("a signed-out or changed login never comes back onto the badge", () => {
  beforeEach(async () => {
    await useUnreadStore.getState().refresh("s1");
    vi.mocked(badge.setServerTotals).mockClear();
    vi.mocked(badge.clearServerTotals).mockClear();
  });

  afterEach(() => {
    // The next test starts signed in as before (no login change in its setup).
    useServersStore.setState((s) => ({
      servers: s.servers.map((x) => (x.id === "s1" ? { ...x, username: "bob" } : x)),
      tokens: { s1: "tok", s2: "tok2" },
    }));
  });

  const wroteFor = (id: string) => vi.mocked(badge.setServerTotals).mock.calls.some((c) => c[0] === id);

  it("sign-out: its slice goes at once, its share is cleared, and nothing later writes it again", async () => {
    useServersStore.setState({ tokens: { s2: "tok2" } });
    expect(useUnreadStore.getState().servers.s1).toBeUndefined();
    expect(badge.clearServerTotals).toHaveBeenCalledWith("s1");
    republishBadge();
    noteHomeChatUnread("s1", 3);
    await refreshBadgeTickets("s1");
    expect(wroteFor("s1")).toBe(false);
  });

  it("someone else signs in on the same server: the last login's slice goes", () => {
    useServersStore.setState((s) => ({
      servers: s.servers.map((x) => (x.id === "s1" ? { ...x, username: "eve" } : x)),
      tokens: { ...s.tokens, s1: "tokEve" },
    }));
    expect(useUnreadStore.getState().servers.s1).toBeUndefined();
    expect(badge.clearServerTotals).toHaveBeenCalledWith("s1");
  });

  it("a refreshed token for the same person keeps it", () => {
    useServersStore.setState((s) => ({ tokens: { ...s.tokens, s1: "tok-new" } }));
    expect(useUnreadStore.getState().servers.s1).toBeDefined();
  });

  it("a summary that lands after the login changed is dropped", async () => {
    let answer!: (v: unknown) => void;
    vi.mocked(api.getThreadUnread).mockReturnValueOnce(
      new Promise((r) => (answer = r as (v: unknown) => void)) as ReturnType<typeof api.getThreadUnread>
    );
    __resetUnreadStoreForTests();
    const p = useUnreadStore.getState().refresh("s1");
    useServersStore.setState((s) => ({
      servers: s.servers.map((x) => (x.id === "s1" ? { ...x, username: "eve" } : x)),
      tokens: { ...s.tokens, s1: "tokEve" },
    }));
    answer({ ok: true, data: summary });
    await p;
    expect(useUnreadStore.getState().servers.s1).toBeUndefined();
    expect(wroteFor("s1")).toBe(false);
  });
});

describe("the server counts the badge's chats (home-badge-chats-v1)", () => {
  // Home holds aspen (c1) and birch (c3); c9 is an agent outside Home, g1
  // and g2 project chats. The server counts c1, c3, g1 and g2 (4 of 5).
  const counted = {
    ...summary,
    total: 4529,
    chats: 5,
    homeChats: 4,
    homeScope: "home",
    byConversation: [
      ...summary.byConversation,
      { kind: "thread", id: "c3", projectId: "p3", seq: 0, lastReadSeq: 0, lastSeq: 2, unread: 2, waiting: 0, muted: false },
      { kind: "thread", id: "c9", projectId: "p9", seq: 0, lastReadSeq: 0, lastSeq: 100, unread: 100, waiting: 0, muted: false },
      { kind: "project", id: "g2", seq: 0, lastReadSeq: 0, lastSeq: 3, unread: 3, waiting: 0, muted: false },
    ],
  };
  const readReply = (id: string, projectId: string, n: { homeChats: unknown; homeScope?: unknown; chats?: unknown }) => ({
    ok: true,
    data: {
      ok: true, changed: true, kind: "thread", id, projectId, seq: 7, lastReadSeq: 7, lastSeq: 7,
      unread: 0, waiting: 0, muted: false, total: 100, waitingTotal: 1, homeScope: "home", ...n,
    },
  });
  type Reply = Awaited<ReturnType<typeof api.postThreadRead>>;
  function deferred<T>() {
    let resolve!: (v: T) => void;
    const promise = new Promise<T>((r) => (resolve = r));
    return { promise, resolve };
  }
  const writes = () => vi.mocked(badge.setServerTotals).mock.calls.filter((c) => c[0] === "s1").map((c) => c[1]);
  const lastWrite = () => writes()[writes().length - 1];

  beforeEach(() => {
    noteBootStatus("s1", { features: ["thread-read-v1", "home-badge-chats-v1"] });
    vi.mocked(api.getThreadUnread).mockResolvedValue({ ok: true, data: counted });
    useHomesStore.setState({
      homes: [{ id: "g1", name: "Group 1", rows: [
        { address: "aspen::dune.k2.dev", workspaceId: null, label: "Aspen" },
        { address: "birch::dune.k2.dev", workspaceId: null, label: "Birch" },
      ] }],
      selectedId: "g1",
    });
    useUnreadStore.getState().noteAddr("s1", "aspen", "c1");
    useUnreadStore.getState().noteAddr("s1", "birch", "c3");
  });

  afterEach(() => {
    useServersStore.setState((s) => ({
      servers: s.servers.map((x) => (x.id === "s1" ? { ...x, username: "bob" } : x)),
      tokens: { s1: "tok", s2: "tok2" },
    }));
  });

  it("without the key: the phone's own rule, exactly as before (the write says so)", async () => {
    noteBootStatus("s1", FEATURES);
    await useUnreadStore.getState().refresh("s1");
    const w = lastWrite();
    expect(w.chats).toBeNull();
    expect(w.unread).toBe(4529);
    expect(w.scope).toMatchObject({ addrs: ["aspen", "birch"], convs: ["c1", "c3"], unread: ["c1", "c3", "p:g1", "p:g2"] });
  });

  it("with the key: the summary's homeChats is the server's share, beside the Home scope", async () => {
    await useUnreadStore.getState().refresh("s1");
    const w = lastWrite();
    expect(w.chats).toEqual({ homeChats: 4, homeScope: "home" });
    // The scope still rides (quiet outside Home, and native's choice).
    expect(w.scope).toMatchObject({ unread: ["c1", "c3", "p:g1", "p:g2"] });
  });

  it("missing, negative, non-numeric, fractional or huge numbers are ignored: native keeps what it has", async () => {
    for (const bad of [
      { homeChats: undefined },
      { homeChats: -1 },
      { homeChats: "abc" },
      { homeChats: 1.5 },
      { homeChats: 2 ** 31 },
      { homeChats: 2, homeScope: "mine" },
    ]) {
      __resetUnreadStoreForTests();
      vi.mocked(badge.setServerTotals).mockClear();
      vi.mocked(api.getThreadUnread).mockResolvedValueOnce({ ok: true, data: { ...counted, ...bad } });
      await useUnreadStore.getState().refresh("s1");
      expect("chats" in lastWrite()).toBe(false);
    }
  });

  it("a read here lowers it at once, before the server answers; the reply's numbers then replace the guess", async () => {
    await useUnreadStore.getState().refresh("s1");
    const d = deferred<Reply>();
    vi.mocked(api.postThreadRead).mockReturnValue(d.promise as ReturnType<typeof api.postThreadRead>);
    const p = useUnreadStore.getState().markRead("s1", { kind: "thread", addr: "aspen" }, 7);
    expect(lastWrite().chats).toEqual({ homeChats: 3, homeScope: "home" });
    // Meanwhile two more chats got something new on the server.
    d.resolve(readReply("c1", "p1", { homeChats: 5 }) as Reply);
    await p;
    expect(lastWrite().chats).toEqual({ homeChats: 5, homeScope: "home" });
  });

  it("two reads at once: the first reply keeps the second read's drop until its own reply", async () => {
    await useUnreadStore.getState().refresh("s1");
    const d1 = deferred<Reply>();
    const d3 = deferred<Reply>();
    vi.mocked(api.postThreadRead).mockReturnValueOnce(d1.promise as ReturnType<typeof api.postThreadRead>);
    vi.mocked(api.postThreadRead).mockReturnValueOnce(d3.promise as ReturnType<typeof api.postThreadRead>);
    const p1 = useUnreadStore.getState().markRead("s1", { kind: "thread", addr: "aspen" }, 7);
    const p3 = useUnreadStore.getState().markRead("s1", { kind: "thread", addr: "birch" }, 2);
    expect(lastWrite().chats?.homeChats).toBe(2);
    // The server read c1 only so far: it still counts c3.
    d1.resolve(readReply("c1", "p1", { homeChats: 3 }) as Reply);
    await p1;
    expect(lastWrite().chats?.homeChats).toBe(2);
    d3.resolve(readReply("c3", "p3", { homeChats: 2 }) as Reply);
    await p3;
    expect(lastWrite().chats?.homeChats).toBe(2);
  });

  it("a mute reply's numbers replace the guess", async () => {
    await useUnreadStore.getState().refresh("s1");
    const d = deferred<Reply>();
    vi.mocked(api.postThreadMute).mockReturnValue(d.promise as ReturnType<typeof api.postThreadMute>);
    const p = useUnreadStore.getState().setMuted("s1", { kind: "thread", addr: "aspen" }, true);
    // Muted: no longer something new, at once.
    expect(lastWrite().chats?.homeChats).toBe(3);
    d.resolve({ ok: true, data: { ...readReply("c1", "p1", { homeChats: 6 }).data, unread: 5, lastReadSeq: 2, muted: true } } as Reply);
    await p;
    expect(lastWrite().chats?.homeChats).toBe(6);
  });

  it("homeScope all, no Home on the phone: every chat, one each; a project read lowers it, its reply replaces it", async () => {
    useHomesStore.setState({ homes: [{ id: "g1", name: "Group 1", rows: [] }] });
    vi.mocked(api.getThreadUnread).mockResolvedValue({ ok: true, data: { ...counted, homeChats: 5, chats: 5, homeScope: "all" } });
    await useUnreadStore.getState().refresh("s1");
    expect(lastWrite().scope).toBeNull();
    expect(lastWrite().chats).toEqual({ homeChats: 5, homeScope: "all" });
    const d = deferred<Reply>();
    vi.mocked(api.postProjectRead).mockReturnValue(d.promise as ReturnType<typeof api.postProjectRead>);
    const p = useUnreadStore.getState().markRead("s1", { kind: "project", groupId: "g2" });
    expect(lastWrite().chats).toEqual({ homeChats: 4, homeScope: "all" });
    d.resolve({
      ok: true,
      data: { ok: true, kind: "project", id: "g2", seq: 3, lastReadSeq: 3, lastSeq: 3, unread: 0, waiting: 0, muted: false, total: 100, waitingTotal: 1, chats: 6, homeChats: 6, homeScope: "all" },
    } as Reply);
    await p;
    expect(lastWrite().chats).toEqual({ homeChats: 6, homeScope: "all" });
  });

  it("homeScope all with a Home on the phone: the write carries both, and native lets the phone's Home narrow it", async () => {
    vi.mocked(api.getThreadUnread).mockResolvedValue({ ok: true, data: { ...counted, homeChats: 4, chats: 4, homeScope: "all" } });
    await useUnreadStore.getState().refresh("s1");
    const w = lastWrite();
    expect(w.scope).toMatchObject({ convs: ["c1", "c3"], unread: ["c1", "c3", "p:g1", "p:g2"] });
    expect(w.chats).toEqual({ homeChats: 4, homeScope: "all" });
  });

  it("a read frame from another device lowers it until the next answer", async () => {
    await useUnreadStore.getState().refresh("s1");
    useUnreadStore.getState().applyFrame("s1", {
      kind: "thread_read", id: "c3", projectId: "p3", seq: 2, lastReadSeq: 2, lastSeq: 2, unread: 0, waiting: 0, muted: false, total: 105, waitingTotal: 1,
    });
    expect(lastWrite().chats).toEqual({ homeChats: 3, homeScope: "home" });
  });

  it("a summary a reply overtook never puts its older number on the badge", async () => {
    await useUnreadStore.getState().refresh("s1");
    const stale = deferred<Awaited<ReturnType<typeof api.getThreadUnread>>>();
    vi.mocked(api.getThreadUnread).mockReturnValueOnce(stale.promise as ReturnType<typeof api.getThreadUnread>);
    const r = useUnreadStore.getState().refresh("s1");
    vi.mocked(api.postThreadRead).mockResolvedValue(readReply("c1", "p1", { homeChats: 1 }) as Reply);
    await useUnreadStore.getState().markRead("s1", { kind: "thread", addr: "aspen" }, 7);
    expect(lastWrite().chats?.homeChats).toBe(1);
    // The overtaken summary still says 7: not taken (it is read again).
    vi.mocked(api.getThreadUnread).mockResolvedValue({
      ok: true,
      data: { ...counted, homeChats: 1, byConversation: counted.byConversation.filter((c) => c.id !== "c1") },
    });
    stale.resolve({ ok: true, data: { ...counted, homeChats: 7 } });
    await r;
    await flush();
    await flush();
    expect(writes().some((w) => w.chats?.homeChats === 7)).toBe(false);
    expect(lastWrite().chats).toEqual({ homeChats: 1, homeScope: "home" });
  });

  it("a reply that lands after the login changed is dropped", async () => {
    await useUnreadStore.getState().refresh("s1");
    const d = deferred<Reply>();
    vi.mocked(api.postThreadRead).mockReturnValue(d.promise as ReturnType<typeof api.postThreadRead>);
    const p = useUnreadStore.getState().markRead("s1", { kind: "thread", addr: "aspen" }, 7);
    useServersStore.setState((s) => ({
      servers: s.servers.map((x) => (x.id === "s1" ? { ...x, username: "eve" } : x)),
      tokens: { ...s.tokens, s1: "tokEve" },
    }));
    vi.mocked(badge.setServerTotals).mockClear();
    d.resolve(readReply("c1", "p1", { homeChats: 9 }) as Reply);
    await p;
    expect(writes()).toEqual([]);
  });

  it("another login on the same server never gets the last one's number", async () => {
    await useUnreadStore.getState().refresh("s1");
    expect(lastWrite().chats?.homeChats).toBe(4);
    useServersStore.setState((s) => ({
      servers: s.servers.map((x) => (x.id === "s1" ? { ...x, username: "eve" } : x)),
      tokens: { ...s.tokens, s1: "tokEve" },
    }));
    expect(badge.clearServerTotals).toHaveBeenCalledWith("s1");
    vi.mocked(badge.setServerTotals).mockClear();
    // Eve's summary has no usable numbers: nothing of Bob's is written.
    vi.mocked(api.getThreadUnread).mockResolvedValueOnce({ ok: true, data: { ...counted, homeChats: undefined } });
    await useUnreadStore.getState().refresh("s1");
    expect(writes().length).toBeGreaterThan(0);
    expect(writes().every((w) => !("chats" in w))).toBe(true);
  });

  it("a card from an agent outside Home: one per card under both rules; answering it lowers the guess at once", async () => {
    const withCards = {
      ...counted,
      homeChats: 6,
      byConversation: [
        ...counted.byConversation,
        { kind: "thread", id: "c8", projectId: "p8", seq: 0, lastReadSeq: 0, lastSeq: 4, unread: 0, waiting: 2, muted: false },
      ],
    };
    vi.mocked(api.getThreadUnread).mockResolvedValue({ ok: true, data: withCards });
    noteBootStatus("s1", FEATURES);
    await useUnreadStore.getState().refresh("s1");
    expect(lastWrite().scope!.unread).toEqual(["c1", "c3", "p:g1", "p:g2", "card:c8|0", "card:c8|1"]);
    // Tickets stay with their own setting (off here): cards are not tickets.
    expect(lastWrite()).toMatchObject({ tickets: 0, ticketsOn: false });
    noteBootStatus("s1", { features: ["thread-read-v1", "home-badge-chats-v1"] });
    await useUnreadStore.getState().refresh("s1");
    expect(lastWrite().chats?.homeChats).toBe(6);
    // One card answered on another device (a frame): 5 at once.
    useUnreadStore.getState().applyFrame("s1", {
      kind: "thread_read", id: "c8", projectId: "p8", seq: 0, lastReadSeq: 0, lastSeq: 4, unread: 0, waiting: 1, muted: false, total: 4529, waitingTotal: 1,
    });
    expect(lastWrite().chats?.homeChats).toBe(5);
  });

  it("the server losing the key: the next write goes back to the phone's rule", async () => {
    await useUnreadStore.getState().refresh("s1");
    expect(lastWrite().chats?.homeChats).toBe(4);
    noteBootStatus("s1", FEATURES);
    await useUnreadStore.getState().refresh("s1");
    expect(lastWrite().chats).toBeNull();
  });
});
