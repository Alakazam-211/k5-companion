// The read-receipt store: the gate (nothing asked or kept without
// `home-chat-read-receipts-v1`), live frames (a null mark drops the member,
// receipts off drops every mark), the summary's and pages' `seen`, and the
// Settings switch (optimistic, rolled back on a refusal, body exactly
// {share}).
import { beforeEach, describe, expect, it, vi } from "vitest";

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));
vi.mock("../../api/scopedFetch", () => ({ NOT_CONNECTED: "Not connected", scopedFetch: fetchMock }));

import { fakeScope } from "../../test/fakeScope";
import { parseHomeChatSeenList } from "../../api/homeChatPure";
import {
  __resetHomeChatReceiptsForTests,
  applyHomeChatReceiptFrame,
  noteHomeChatPageSeen,
  noteHomeChatSummaryReceipts,
  refreshHomeChatReceiptSettings,
  refreshHomeChatSeen,
  seenOf,
  setHomeChatShareReceipts,
  useHomeChatReceipts,
} from "./homeChatReceipts";

const answer = (status: number, body: unknown) => ({ status, ok: status >= 200 && status < 300, text: JSON.stringify(body) });
type Opts = { method?: string; query?: Record<string, string>; body?: string };
const sent = () =>
  fetchMock.mock.calls.map(([, path, o]) => {
    const opts = (o ?? {}) as Opts;
    return { path: path as string, method: opts.method ?? "GET", query: opts.query, body: opts.body ? JSON.parse(opts.body) : undefined };
  });

const ON = fakeScope({ id: "s1", features: ["home-chat-v1", "home-chat-read-receipts-v1"] });
const OFF = fakeScope({ id: "s2", features: ["home-chat-v1"] });
const ACTIVE = { share: true, installEnabled: true, active: true };
const marks = (serverId: string, conv: string) => seenOf(useHomeChatReceipts.getState(), serverId, conv).map((s) => [s.memberId, s.seenId]);

beforeEach(() => {
  fetchMock.mockReset();
  __resetHomeChatReceiptsForTests();
});

describe("the gate", () => {
  it("without the feature: no calls, nothing kept", async () => {
    await refreshHomeChatSeen(OFF, "11");
    expect(await refreshHomeChatReceiptSettings(OFF)).toBeNull();
    expect(await setHomeChatShareReceipts(OFF, false)).toBeNull();
    expect(applyHomeChatReceiptFrame(OFF, { type: "dm_seen", conv: "11", memberId: "201", seenId: "5003", seenAt: null })).toBe(false);
    expect(applyHomeChatReceiptFrame(OFF, { type: "read_receipts", ...ACTIVE })).toBe(false);
    noteHomeChatPageSeen(OFF, "11", parseHomeChatSeenList([{ memberId: "201", seenId: "5003" }]));
    noteHomeChatSummaryReceipts(OFF, { convs: [], readReceipts: ACTIVE });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(useHomeChatReceipts.getState()).toMatchObject({ seen: {}, settings: {} });
  });

  it("with it: one DM's positions are read through the summary for that conversation alone", async () => {
    fetchMock.mockResolvedValueOnce(
      answer(200, { ok: true, chat: "live", convs: [{ conv: "11", kind: "dm", seen: [{ memberId: "201", seenId: "5003" }] }], readReceipts: ACTIVE })
    );
    await refreshHomeChatSeen(ON, "11");
    expect(sent()).toEqual([{ path: "/cli/home-chat/summary", method: "GET", query: { convs: "11" }, body: undefined }]);
    expect(marks("s1", "11")).toEqual([["201", "5003"]]);
    expect(useHomeChatReceipts.getState().settings.s1).toEqual(ACTIVE);
  });
});

describe("live", () => {
  it("dm_seen moves a mark; a null seenId drops that member", () => {
    noteHomeChatPageSeen(ON, "11", parseHomeChatSeenList([{ memberId: "201", seenId: "5001" }, { memberId: "202", seenId: "5001" }]));
    applyHomeChatReceiptFrame(ON, { type: "dm_seen", conv: "11", memberId: "201", seenId: "5003", seenAt: "2026-11-20T10:42:00Z" });
    expect(marks("s1", "11")).toEqual([
      ["201", "5003"],
      ["202", "5001"],
    ]);
    applyHomeChatReceiptFrame(ON, { type: "dm_seen", conv: "11", memberId: "202", seenId: null, seenAt: null });
    expect(marks("s1", "11")).toEqual([["201", "5003"]]);
  });

  it("hello and read_receipts keep the setting; off drops every mark on that server only", () => {
    noteHomeChatPageSeen(ON, "11", parseHomeChatSeenList([{ memberId: "201", seenId: "5001" }]));
    useHomeChatReceipts.setState((s) => ({ seen: { ...s.seen, "s9|11": parseHomeChatSeenList([{ memberId: "201", seenId: "5001" }]) } }));
    applyHomeChatReceiptFrame(ON, { type: "hello", chat: "live", flags: {} as never, rings: [], calls: [], readReceipts: null });
    expect(useHomeChatReceipts.getState().settings.s1).toBeNull();
    applyHomeChatReceiptFrame(ON, { type: "read_receipts", share: false, installEnabled: true, active: false });
    expect(useHomeChatReceipts.getState().settings.s1).toEqual({ share: false, installEnabled: true, active: false });
    expect(marks("s1", "11")).toEqual([]);
    expect(marks("s9", "11")).toEqual([["201", "5001"]]);
  });

  it("the summary: DM rows only", () => {
    noteHomeChatSummaryReceipts(ON, {
      convs: [
        { conv: "11", kind: "dm", unread: false, badge: { kind: "none" }, lastAt: null, lastAtMs: null, lastMessageId: null, with: null, inviteOnly: null, seen: parseHomeChatSeenList([{ memberId: "201", seenId: "5003" }]) },
        { conv: "12", kind: "channel", unread: false, badge: { kind: "none" }, lastAt: null, lastAtMs: null, lastMessageId: null, with: null, inviteOnly: false, seen: parseHomeChatSeenList([{ memberId: "201", seenId: "5003" }]) },
      ],
    });
    expect(marks("s1", "11")).toEqual([["201", "5003"]]);
    expect(marks("s1", "12")).toEqual([]);
  });
});

describe("the Settings switch", () => {
  it("optimistic, then the server's answer; the POST body is exactly {share}", async () => {
    useHomeChatReceipts.setState({ settings: { s1: ACTIVE } });
    let release!: (v: unknown) => void;
    fetchMock.mockReturnValueOnce(new Promise((r) => (release = r)));
    const p = setHomeChatShareReceipts(ON, false);
    expect(useHomeChatReceipts.getState().settings.s1).toEqual({ share: false, installEnabled: true, active: false });
    release(answer(200, { ok: true, share: false, installEnabled: true, active: false }));
    expect(await p).toBeNull();
    expect(sent()).toEqual([{ path: "/cli/home-chat/read-receipts/set", method: "POST", query: undefined, body: { share: false } }]);
  });

  it("a refusal puts it back and says why", async () => {
    useHomeChatReceipts.setState({ settings: { s1: ACTIVE } });
    fetchMock.mockResolvedValueOnce(answer(409, { ok: false, code: "sew_feature_missing", hint: "no read receipts yet" }));
    const e = await setHomeChatShareReceipts(ON, false);
    expect(e).toBeTruthy();
    expect(useHomeChatReceipts.getState().settings.s1).toEqual(ACTIVE);
  });

  it("the server's policy off: locked, nothing sent", async () => {
    useHomeChatReceipts.setState({ settings: { s1: { share: true, installEnabled: false, active: false } } });
    expect(await setHomeChatShareReceipts(ON, false)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reads the setting from GET read-receipts", async () => {
    fetchMock.mockResolvedValueOnce(answer(200, { ok: true, ...ACTIVE }));
    expect(await refreshHomeChatReceiptSettings(ON)).toBeNull();
    expect(sent()[0]).toMatchObject({ path: "/cli/home-chat/read-receipts", method: "GET" });
    expect(useHomeChatReceipts.getState().settings.s1).toEqual(ACTIVE);
  });
});
