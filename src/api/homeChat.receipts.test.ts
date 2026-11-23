// Read receipts on the wire (`home-chat-read-receipts-v1`, daemon
// `home_chat/read_receipts.rs` and `state.rs`): the summary's and messages'
// `seen`, the summary's `readReceipts`, the hello field, the `dm_seen` and
// `read_receipts` frames, the setting's routes, and the gate.
import { beforeEach, describe, expect, it, vi } from "vitest";

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));
vi.mock("./scopedFetch", () => ({ NOT_CONNECTED: "Not connected", scopedFetch: fetchMock }));

import { fakeScope } from "../test/fakeScope";
import { fetchHomeChatReadReceipts, readReceiptsSetBody, setHomeChatReadReceipts } from "./homeChat";
import { parseHomeChatFrame } from "./homeChatEvents";
import {
  applyHomeChatSeen,
  homeChatReadReceiptsOn,
  parseHomeChatPage,
  parseHomeChatReadReceipts,
  parseHomeChatSeenList,
  parseHomeChatSummary,
} from "./homeChatPure";

const answer = (status: number, body: unknown) => ({ status, ok: status >= 200 && status < 300, text: JSON.stringify(body) });
type Opts = { method?: string; query?: Record<string, string>; body?: string };
const sent = () =>
  fetchMock.mock.calls.map(([, path, o]) => {
    const opts = (o ?? {}) as Opts;
    return { path: path as string, method: opts.method ?? "GET", body: opts.body ? JSON.parse(opts.body) : undefined };
  });

const ON = fakeScope({ features: ["home-chat-v1", "home-chat-read-receipts-v1"] });
const OFF = fakeScope({ features: ["home-chat-v1"] });
const SETTINGS = { ok: true, share: true, installEnabled: true, active: true };

beforeEach(() => fetchMock.mockReset());

describe("parsers", () => {
  it("summary: DM rows get seen, a channel never; readReceipts kept, null kept, absent absent", () => {
    const s = parseHomeChatSummary({
      ok: true,
      chat: "live",
      convs: [
        { conv: "11", kind: "dm", seen: [{ memberId: "202", seenId: "5003", seenAt: "2026-11-20T10:42:00Z" }] },
        { conv: "12", kind: "channel", seen: [{ memberId: "202", seenId: "5003" }] },
        { conv: "13", kind: "dm" },
      ],
      readReceipts: { share: true, installEnabled: true, active: true },
    });
    expect(s.convs[0].seen).toEqual([{ memberId: "202", seenId: "5003", seenAt: "2026-11-20T10:42:00Z", seenAtMs: Date.parse("2026-11-20T10:42:00Z") }]);
    expect(s.convs[1].seen).toBeUndefined();
    expect(s.convs[2].seen).toBeUndefined();
    expect(s.readReceipts).toEqual({ share: true, installEnabled: true, active: true });
    expect(parseHomeChatSummary({ chat: "live", convs: [], readReceipts: null }).readReceipts).toBeNull();
    expect("readReceipts" in parseHomeChatSummary({ chat: "live", convs: [] })).toBe(false);
  });

  it("seen list: junk dropped, one item per member, by member id (as ids)", () => {
    const list = parseHomeChatSeenList([
      { memberId: "1000", seenId: "9" },
      { memberId: "999", seenId: "8" },
      { memberId: "999", seenId: "10" },
      { memberId: "5", seenId: "1.5" },
      { seenId: "3" },
      { memberId: "6" },
      "junk",
    ]);
    expect(list.map((s) => [s.memberId, s.seenId])).toEqual([
      ["999", "10"],
      ["1000", "9"],
    ]);
    expect(list[0].seenAt).toBeNull();
    expect(parseHomeChatSeenList(null)).toEqual([]);
  });

  it("messages: seen when the answer carries it ([] kept), absent otherwise", () => {
    const page = parseHomeChatPage({ ok: true, conv: "11", page: { items: [], has_more: false }, seen: [{ memberId: "202", seenId: "5003" }] });
    expect(page.seen?.map((s) => s.seenId)).toEqual(["5003"]);
    expect(parseHomeChatPage({ conv: "11", page: [], seen: [] }).seen).toEqual([]);
    expect(parseHomeChatPage({ conv: "11", page: [] }).seen).toBeUndefined();
  });

  it("memberIds: DM rows and messages keep Sew's order; null kept; a channel never; absent absent", () => {
    const s = parseHomeChatSummary({
      convs: [
        { conv: "11", kind: "dm", memberIds: ["303", "100", 202, "", {}] },
        { conv: "12", kind: "dm", memberIds: null },
        { conv: "13", kind: "dm" },
        { conv: "14", kind: "channel", memberIds: ["1", "2"] },
      ],
    });
    expect(s.convs.map((c) => c.memberIds)).toEqual([["303", "100", "202"], null, undefined, undefined]);
    expect(parseHomeChatPage({ conv: "11", page: { items: [] }, memberIds: ["2", "1"] }).memberIds).toEqual(["2", "1"]);
    expect(parseHomeChatPage({ conv: "11", page: { items: [] }, memberIds: null }).memberIds).toBeNull();
    expect("memberIds" in parseHomeChatPage({ conv: "11", page: { items: [] } })).toBe(false);
  });

  it("settings: active is never true unless both halves are", () => {
    expect(parseHomeChatReadReceipts({ share: false, installEnabled: true, active: false })).toEqual({ share: false, installEnabled: true, active: false });
    expect(parseHomeChatReadReceipts({ share: true, installEnabled: false, active: true })?.active).toBe(false);
    expect(parseHomeChatReadReceipts({ share: true, installEnabled: true })?.active).toBe(true);
    expect(parseHomeChatReadReceipts({ share: "yes", installEnabled: true })).toBeNull();
    expect(parseHomeChatReadReceipts(null)).toBeNull();
  });
});

describe("frames", () => {
  it("hello carries readReceipts (null until known; absent without the feature)", () => {
    const h = parseHomeChatFrame({ type: "hello", chat: "live", flags: {}, calls: [], readReceipts: { share: true, installEnabled: true, active: true } });
    expect(h?.type === "hello" && h.readReceipts).toEqual({ share: true, installEnabled: true, active: true });
    const unknown = parseHomeChatFrame({ type: "hello", chat: "live", flags: {}, calls: [], readReceipts: null });
    expect(unknown?.type === "hello" && unknown.readReceipts).toBeNull();
    const without = parseHomeChatFrame({ type: "hello", chat: "live", flags: {}, calls: [] });
    expect(without?.type === "hello" && "readReceipts" in without).toBe(false);
  });

  it("dm_seen: a position, or null (that member stopped sharing); junk dropped", () => {
    expect(parseHomeChatFrame({ type: "dm_seen", conv: "11", memberId: "202", seenId: "5003", seenAt: "2026-11-20T10:42:00Z" })).toEqual({
      type: "dm_seen",
      conv: "11",
      memberId: "202",
      seenId: "5003",
      seenAt: "2026-11-20T10:42:00Z",
    });
    expect(parseHomeChatFrame(JSON.stringify({ type: "dm_seen", conv: "11", memberId: "202", seenId: null, seenAt: null }))).toEqual({
      type: "dm_seen",
      conv: "11",
      memberId: "202",
      seenId: null,
      seenAt: null,
    });
    expect(parseHomeChatFrame({ type: "dm_seen", conv: "11", seenId: "5003" })).toBeNull();
    expect(parseHomeChatFrame({ type: "dm_seen", memberId: "202", seenId: "5003" })).toBeNull();
    expect(parseHomeChatFrame({ type: "dm_seen", conv: "11", memberId: "202", seenId: "x1" })).toBeNull();
  });

  it("read_receipts: the setting", () => {
    expect(parseHomeChatFrame({ type: "read_receipts", share: false, installEnabled: true, active: false })).toEqual({
      type: "read_receipts",
      share: false,
      installEnabled: true,
      active: false,
    });
    expect(parseHomeChatFrame({ type: "read_receipts", share: 1 })).toBeNull();
  });
});

describe("applyHomeChatSeen", () => {
  const list = parseHomeChatSeenList([
    { memberId: "202", seenId: "5003", seenAt: "2026-11-20T10:42:00Z" },
    { memberId: "203", seenId: "5001" },
  ]);

  it("a null seenId drops that member; an unknown member's null changes nothing", () => {
    const next = applyHomeChatSeen(list, "202", { seenId: null, seenAt: null });
    expect(next.map((s) => s.memberId)).toEqual(["203"]);
    expect(applyHomeChatSeen(list, "999", { seenId: null, seenAt: null })).toBe(list);
  });

  it("moves forward only, comparing as ids (never as JS numbers)", () => {
    // Past 2^53 these two are the same JS number.
    const big = parseHomeChatSeenList([{ memberId: "202", seenId: "9007199254740993" }]);
    const fwd = applyHomeChatSeen(big, "202", { seenId: "9007199254740994", seenAt: null });
    expect(fwd[0].seenId).toBe("9007199254740994");
    expect(applyHomeChatSeen(fwd, "202", { seenId: "9007199254740993", seenAt: null })).toBe(fwd);
    // A shorter id is an older one.
    expect(applyHomeChatSeen(list, "202", { seenId: "999", seenAt: null })).toBe(list);
    expect(applyHomeChatSeen(list, "202", { seenId: "5003", seenAt: null })).toBe(list);
    const added = applyHomeChatSeen(list, "201", { seenId: "5002", seenAt: null });
    expect(added.map((s) => s.memberId)).toEqual(["201", "202", "203"]);
  });
});

describe("the setting's routes", () => {
  it("GET read-receipts; POST read-receipts/set with exactly {share}", async () => {
    fetchMock.mockResolvedValueOnce(answer(200, SETTINGS)).mockResolvedValueOnce(answer(200, { ...SETTINGS, share: false, active: false }));
    const g = await fetchHomeChatReadReceipts(ON);
    expect(g.ok && g.receipts).toEqual({ share: true, installEnabled: true, active: true });
    const s = await setHomeChatReadReceipts(ON, false);
    expect(s.ok && s.receipts).toEqual({ share: false, installEnabled: true, active: false });
    expect(sent()).toEqual([
      { path: "/cli/home-chat/read-receipts", method: "GET", body: undefined },
      { path: "/cli/home-chat/read-receipts/set", method: "POST", body: { share: false } },
    ]);
    expect(Object.keys(sent()[1].body)).toEqual(["share"]);
    expect(readReceiptsSetBody(true)).toEqual({ share: true });
  });

  it("409 sew_feature_missing is a refusal, not settings", async () => {
    fetchMock.mockResolvedValueOnce(answer(409, { ok: false, code: "sew_feature_missing", hint: "no read receipts yet" }));
    const r = await fetchHomeChatReadReceipts(ON);
    expect(r.ok).toBe(false);
  });

  it("without the feature nothing goes out", async () => {
    expect(homeChatReadReceiptsOn(OFF)).toBe(false);
    expect(homeChatReadReceiptsOn(ON)).toBe(true);
    const g = await fetchHomeChatReadReceipts(OFF);
    const s = await setHomeChatReadReceipts(OFF, true);
    expect(g.ok || s.ok).toBe(false);
    expect(!g.ok && g.kind).toBe("not_supported");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
