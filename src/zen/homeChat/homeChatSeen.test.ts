// Seen lines (thread rendering spec §11). The shared corpus has no Home
// cases yet, so these are its cases as unit tests: 1:1 seen, 1:1 not yet,
// a group with two members on different messages, a member who replied
// (dropped), "and 3 others", "everyone", a null update dropping a member,
// and a channel (never).
import { describe, expect, it } from "vitest";
import { applyHomeChatSeen, parseHomeChatSeenList, parseHomeChatSummary, type HomeChatMessage, type HomeChatSeen } from "../../api/homeChatPure";
import { isGroupDm, receiptsShown, seenByText, seenLines } from "./homeChatSeen";

const ME = "100";
const ALICE = "201";
const BOB = "202";
const CAROL = "203";
const DAN = "204";
const ERIN = "205";
const NAMES: Record<string, string> = { [ALICE]: "alice", [BOB]: "bob", [CAROL]: "carol", [DAN]: "dan", [ERIN]: "erin" };
const nameOf = (id: string) => NAMES[id] ?? "Someone";

function msg(id: string, authorId: string, over: Partial<HomeChatMessage> = {}): HomeChatMessage {
  return {
    id,
    conv: "11",
    authorId,
    body: `m${id}`,
    createdAtMs: 0,
    seq: 0,
    reactions: [],
    replyTo: null,
    edited: false,
    editedAtMs: null,
    deleted: false,
    nonce: null,
    call: null,
    ...over,
  };
}
const seen = (...items: Array<[string, string]>): HomeChatSeen[] =>
  parseHomeChatSeenList(items.map(([memberId, seenId]) => ({ memberId, seenId, seenAt: "2026-11-20T10:42:00Z" })));
const lines = (m: HomeChatMessage[], s: readonly HomeChatSeen[], group: boolean, others?: string[]) =>
  [...seenLines(m, ME, s, { group, nameOf, others }).values()].map((l) => [l.messageId, l.text]);

describe("1:1 DM", () => {
  const thread = [msg("5001", ME), msg("5002", ALICE), msg("5003", ME), msg("5004", ME)];

  it("seen: on your newest own message at or below their mark", () => {
    expect(lines(thread, seen([ALICE, "5003"]), false)).toEqual([["5003", "Seen"]]);
    expect(lines(thread, seen([ALICE, "5009"]), false)).toEqual([["5004", "Seen"]]);
  });

  it("not yet: their mark is before your messages after their reply", () => {
    expect(lines(thread, seen([ALICE, "5002"]), false)).toEqual([]);
  });

  it("an empty seen (or no member id) shows nothing", () => {
    expect(lines(thread, [], false)).toEqual([]);
    expect(seenLines(thread, null, seen([ALICE, "5004"]), { group: false, nameOf }).size).toBe(0);
  });

  it("only your own messages carry it; sends in flight, deleted messages and calls never", () => {
    const t = [
      msg("5001", ME),
      msg("5002", ME, { deleted: true }),
      msg("5003", ME, { call: { id: "c1" } as unknown as HomeChatMessage["call"] }),
      msg("~n1", ME, { nonce: "n1" }),
    ];
    expect(lines(t, seen([ALICE, "5003"]), false)).toEqual([["5001", "Seen"]]);
  });

  it("ids compare as ids: by length, and past 2^53", () => {
    const t = [msg("999", ME), msg("1000", ME)];
    expect(lines(t, seen([ALICE, "999"]), false)).toEqual([["999", "Seen"]]);
    expect(lines(t, seen([ALICE, "1000"]), false)).toEqual([["1000", "Seen"]]);
    const big = [msg("9007199254740993", ME), msg("9007199254740994", ME)];
    expect(lines(big, seen([ALICE, "9007199254740993"]), false)).toEqual([["9007199254740993", "Seen"]]);
  });

  it("a member who replied after that message is dropped", () => {
    const t = [msg("5001", ME), msg("5002", ALICE)];
    expect(lines(t, seen([ALICE, "5002"]), false)).toEqual([]);
  });
});

describe("group DM", () => {
  const thread = [msg("5001", ME), msg("5002", ME), msg("5003", ME)];

  it("two members on different messages: a line each", () => {
    expect(lines(thread, seen([ALICE, "5003"], [BOB, "5001"]), true)).toEqual([
      ["5003", "Seen by alice"],
      ["5001", "Seen by bob"],
    ]);
  });

  it("a line names people in the DM's member-list order (stable), not by member id", () => {
    const s = seen([ALICE, "5003"], [BOB, "5003"], [CAROL, "5003"]);
    // Without the member list: the seen list's own order.
    expect(lines(thread, s, true)).toEqual([["5003", "Seen by alice, bob and carol"]]);
    // With it: its order, whatever order the positions arrive in.
    expect(lines(thread, s, true, [CAROL, ALICE, BOB, DAN])).toEqual([["5003", "Seen by carol, alice and bob"]]);
  });

  it("members on the same message share one line", () => {
    expect(lines(thread, seen([ALICE, "5003"], [BOB, "5004"]), true)).toEqual([["5003", "Seen by alice and bob"]]);
    expect(lines(thread, seen([ALICE, "5003"], [BOB, "5003"], [CAROL, "5003"]), true)).toEqual([["5003", "Seen by alice, bob and carol"]]);
  });

  it("a member who replied is dropped; the others stay", () => {
    const t = [...thread, msg("5004", BOB)];
    expect(lines(t, seen([ALICE, "5004"], [BOB, "5004"]), true)).toEqual([["5003", "Seen by alice"]]);
  });

  it("past three names: two and N others", () => {
    expect(lines(thread, seen([ALICE, "5003"], [BOB, "5003"], [CAROL, "5003"], [DAN, "5003"], [ERIN, "5003"]), true)).toEqual([
      ["5003", "Seen by alice, bob and 3 others"],
    ]);
  });

  it("everyone: every other member on that message (only when the members are known)", () => {
    const all = seen([ALICE, "5003"], [BOB, "5003"], [CAROL, "5003"]);
    expect(lines(thread, all, true, [ALICE, BOB, CAROL])).toEqual([["5003", "Seen by everyone"]]);
    expect(lines(thread, seen([ALICE, "5003"], [BOB, "5003"]), true, [ALICE, BOB, CAROL])).toEqual([["5003", "Seen by alice and bob"]]);
    expect(lines(thread, all, true)).toEqual([["5003", "Seen by alice, bob and carol"]]);
  });

  it("a null update drops that member from their line", () => {
    const before = seen([ALICE, "5003"], [BOB, "5003"]);
    const after = applyHomeChatSeen(before, BOB, { seenId: null, seenAt: null });
    expect(lines(thread, after, true)).toEqual([["5003", "Seen by alice"]]);
    expect(lines(thread, applyHomeChatSeen(after, ALICE, { seenId: null, seenAt: null }), true)).toEqual([]);
  });

  it("names fall back to the people list's username (the map already does), else Someone", () => {
    expect(lines(thread, seen(["299", "5003"]), true)).toEqual([["5003", "Seen by Someone"]]);
  });

  it("group or 1:1: more than one other member known", () => {
    expect(isGroupDm(thread, ME, seen([ALICE, "5003"]))).toBe(false);
    expect(isGroupDm(thread, ME, seen([ALICE, "5003"], [BOB, "5001"]))).toBe(true);
    expect(isGroupDm([...thread, msg("5004", BOB)], ME, seen([ALICE, "5003"]))).toBe(true);
  });
});

describe("words", () => {
  it("seenByText", () => {
    expect(seenByText(["alice"])).toBe("Seen by alice");
    expect(seenByText(["alice", "bob"])).toBe("Seen by alice and bob");
    expect(seenByText(["alice", "bob", "carol"])).toBe("Seen by alice, bob and carol");
    expect(seenByText(["alice", "bob", "carol", "dan"])).toBe("Seen by alice, bob and 2 others");
    expect(seenByText(["alice"], true)).toBe("Seen by everyone");
  });
});

describe("never shown", () => {
  it("a channel: the summary never keeps a channel's seen", () => {
    const s = parseHomeChatSummary({ chat: "live", convs: [{ conv: "12", kind: "channel", seen: [{ memberId: ALICE, seenId: "5003" }] }] });
    expect(s.convs[0].seen).toBeUndefined();
  });

  it("receipts off for you (active false): nothing; unknown: the server's seen decides", () => {
    expect(receiptsShown({ share: false, installEnabled: true, active: false })).toBe(false);
    expect(receiptsShown({ share: true, installEnabled: false, active: false })).toBe(false);
    expect(receiptsShown({ share: true, installEnabled: true, active: true })).toBe(true);
    expect(receiptsShown(null)).toBe(true);
    expect(receiptsShown(undefined)).toBe(true);
  });
});
