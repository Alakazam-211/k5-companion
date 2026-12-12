// `thread-delivery-state-v1`: a Thread message that waits for its agent
// (`doc.delivery`). Reading it, every merge that must clear it, which rows
// draw a line, what VoiceOver says, and what Retry sends.
import { beforeEach, describe, expect, it } from "vitest";
import type { ThreadItem } from "../api/client";
import { createChatCache } from "./chatCache";
import { memoryBackend } from "./chatCacheBackend";
import { catchUpServer, resetCatchupMarksForTests } from "./chatCatchup";
import { applyThreadRead, type OkRead } from "./chatRevalidate";
import {
  deliveryLines,
  deliveryNews,
  deliverySnapshot,
  keepLiveDelivery,
  parseThreadDelivery,
  resendPlan,
  resendTaken,
  sameDelivery,
  TURN_WAIT_MS,
  turnWaits,
} from "./deliveryState";
import { rowLastFromMessage } from "./lastAtFetch";
import { outgoingBubble, sentAs, type OutgoingMessage } from "./outbox";
import { mergeDelta, mergeServerPage, sameMessage } from "./threadCacheMerge";
import { normaliseThreadItem, type ThreadMessage } from "./threadModel";
import { threadPostReply } from "./threadReply";
import { fakeScope } from "../test/fakeScope";

const SINCE = 1_797_100_000_000;
const T0 = 1_797_000_000;
const HELD = { state: "held_at_prompt", since: SINCE };
const wire = (seq: number, delivery?: unknown, extra: Record<string, unknown> = {}): ThreadItem =>
  ({
    id: `m${seq}`,
    seq,
    doc: { id: `m${seq}`, seq, from: "bob", body: `msg ${seq}`, created_at: T0 + seq, ...(delivery === undefined ? {} : { delivery }), ...extra },
  }) as unknown as ThreadItem;
const read = (...a: Parameters<typeof wire>): ThreadMessage => normaliseThreadItem(wire(...a), "bob")!;
const okRead = (over: Partial<OkRead>): OkRead => ({
  ok: true,
  mode: "page",
  steps: [],
  page: null,
  hasMore: false,
  conversationId: "c",
  counts: { items: 0, changed: 0, removed: 0, pages: 1 },
  bytes: null,
  ...over,
});

describe("doc.delivery, read defensively", () => {
  it("keeps the state and its time; created_at stays in seconds", () => {
    const m = read(1, HELD);
    expect(m.delivery).toEqual(HELD);
    expect(m.at).toBe(T0 + 1);
    expect("delivery" in read(1)).toBe(false);
  });

  it.each([[null], ["held_at_prompt"], [7], [true], [[]], [[HELD]]])("nothing for %j", (raw) => {
    expect(parseThreadDelivery(raw)).toBeNull();
    expect("delivery" in read(1, raw)).toBe(false);
  });

  it.each([
    [{}, { state: "", since: null }],
    [{ state: 4, since: "x" }, { state: "", since: null }],
    [{ state: "failed", since: Infinity }, { state: "failed", since: null }],
    [{ state: "failed", since: 1e300 }, { state: "failed", since: null }],
    [{ state: "failed", since: -5 }, { state: "failed", since: null }],
    [{ state: "failed", since: null }, { state: "failed", since: null }],
    [{ state: "somewhere_new", since: SINCE }, { state: "somewhere_new", since: SINCE }],
  ])("%j reads as %j", (raw, want) => {
    expect(parseThreadDelivery(raw)).toEqual(want);
  });

  it("a tombstone carries none, and the row's preview doesn't change", () => {
    expect(read(1, HELD, { deleted: true }).delivery).toBeUndefined();
    expect(rowLastFromMessage(read(1, HELD), "aspen", "bob")).toEqual(rowLastFromMessage(read(1), "aspen", "bob"));
  });
});

describe("a newer copy without the field clears it", () => {
  it("is a change (or the frame would be dropped)", () => {
    expect(sameMessage(read(1, HELD), read(1))).toBe(false);
    expect(sameMessage(read(1, HELD), read(1, { ...HELD, state: "in_inbox" }))).toBe(false);
    expect(sameMessage(read(1, HELD), read(1, { ...HELD }))).toBe(true);
  });

  it("newest page", () => {
    const out = mergeServerPage([read(1), read(2, HELD)], [read(1), read(2)], { hasMore: false });
    expect(out.map((m) => "delivery" in m)).toEqual([false, false]);
  });

  it("delta: in `changed`, and in `items`", () => {
    expect("delivery" in mergeDelta([read(1, HELD)], [read(1)])[0]).toBe(false);
    const step = { removedIds: [], changed: [read(1)], items: [read(2, HELD)] };
    const out = applyThreadRead([read(1, HELD)], okRead({ mode: "delta", steps: [step] }));
    expect(out.map((m) => m.delivery?.state)).toEqual([undefined, "held_at_prompt"]);
  });

  it("replace and reset reads", () => {
    for (const mode of ["replace", "reset"] as const) {
      const out = applyThreadRead([read(1, HELD)], okRead({ mode, page: [read(1)] }));
      expect("delivery" in out[0]).toBe(false);
    }
  });

  it("a live frame that cleared it while a read ran is not undone by the older answer", () => {
    const live = new Set(["m2"]);
    const screen = [read(1), read(2)];
    const page = applyThreadRead(screen, okRead({ page: [read(1), read(2, HELD)] }), { arrivedLive: live });
    expect("delivery" in page[1]).toBe(false);
    const step = { removedIds: [], changed: [read(2, HELD)], items: [] };
    const delta = applyThreadRead(screen, okRead({ mode: "delta", steps: [step] }), { arrivedLive: live });
    expect("delivery" in delta[1]).toBe(false);
    // And one it brought stays, over an answer from before it.
    const brought = applyThreadRead([read(1), read(2, HELD)], okRead({ page: [read(1), read(2)] }), { arrivedLive: live });
    expect(brought[1].delivery).toEqual(HELD);
    // No frame: the same array, the answer as it is.
    const next = [read(1, HELD)];
    expect(keepLiveDelivery(screen, next, new Set())).toBe(next);
  });

  it("older than a newest-page read: Waiting isn't kept on trust, the final states are", () => {
    const held = [read(1, HELD), read(2, { state: "failed", since: SINCE }), read(3, { state: "in_inbox", since: SINCE }), read(9)];
    const out = mergeServerPage(held, [read(9), read(10)], { hasMore: true });
    expect(out.map((m) => m.delivery?.state)).toEqual([undefined, "failed", "in_inbox", undefined, undefined]);
  });

  it("the foreground catch-up writes the cleared copy to the cache and the device", async () => {
    resetCatchupMarksForTests();
    const backend = memoryBackend();
    const cache = createChatCache({ backend: () => backend });
    cache.remember({ key: "s1|t:aspen", serverId: "s1", messages: [read(1), read(2, HELD)], conversationId: "c", hasMore: false });
    await cache.flush();
    const scope = fakeScope({ id: "s1", username: "bob", features: ["inbox-catchup-v1", "thread-delta-v1", "thread-delivery-state-v1"] });
    const entry = {
      kind: "served",
      addr: "aspen",
      movedFrom: null,
      conversationId: "c",
      afterSeq: 2,
      items: [],
      changed: [wire(2)],
      removed: [],
      hasMore: false,
      resync: false,
    };
    const left = await catchUpServer(scope, [{ serverId: "s1", ref: { kind: "thread", addr: "aspen" } }], {
      cache: () => cache,
      post: (async () => ({ ok: true, data: { since: null, unchanged: false, hasMore: false, threads: [entry], groups: [] } })) as never,
      openKey: () => null,
      usable: () => true,
    });
    expect(left).toEqual([]);
    await cache.flush();
    const cold = await createChatCache({ backend: () => backend }).read("s1|t:aspen");
    expect(cold?.from).toBe("device");
    expect(cold?.entry.messages.map((m) => "delivery" in m)).toEqual([false, false]);
  });

  it("the optimistic bubble never has one", () => {
    expect("delivery" in outgoingBubble(entryOf({ status: "queued" }))).toBe(false);
  });
});

describe("which rows have a line", () => {
  const row = (state: string | null, mine = true, from = mine ? "bob" : "ana", hidden = false) => ({
    mine,
    from,
    ...(state ? { delivery: { state, since: null } } : {}),
    hidden,
  });
  const H = "held_at_prompt";

  it("several waiting in a row share one, under the last", () => {
    expect(deliveryLines([row(null), row(H), row(H), row(H)])).toEqual([null, null, null, H]);
  });
  it("breaks where the states differ", () => {
    expect(deliveryLines([row(H), row("in_inbox"), row("in_inbox"), row(H)])).toEqual([H, null, "in_inbox", H]);
  });
  it("a message from someone else in between splits them, whatever its state", () => {
    expect(deliveryLines([row(H), row(null, false), row(H)])).toEqual([H, null, H]);
    expect(deliveryLines([row(H), row(H, false), row(H)])).toEqual([H, H, H]);
    expect(deliveryLines([row(H, false, "ana"), row(H, false, "ana"), row(H, false, "cal")])).toEqual([null, H, H]);
  });
  it("a row that isn't drawn doesn't", () => {
    expect(deliveryLines([row(H), row(null, false, "aspen", true), row(H)])).toEqual([null, null, H]);
  });
  it("Not delivered is always under its own", () => {
    expect(deliveryLines([row("failed"), row("failed"), row(H)])).toEqual(["failed", "failed", H]);
  });
  it("an unknown state shows nothing", () => {
    expect(deliveryLines([row("somewhere_new"), row("")])).toEqual([null, null]);
  });
});

describe("why (`reason`)", () => {
  const why = (state: string, reason: unknown) => parseThreadDelivery({ state, since: SINCE, reason })?.reason;
  it("only with a final state, as one plain line of at most 200 characters", () => {
    expect(why("failed", " The agent's AI tool\n isn't signed in. ")).toBe("The agent's AI tool isn't signed in.");
    expect(why("in_inbox", "Closed.")).toBe("Closed.");
    expect(why("held_at_prompt", "x")).toBeUndefined();
    expect(why("failed", "a\u202eb\u0007c")).toBe("abc");
    for (const none of ["", "  ", 7, null, undefined, {}]) expect(why("failed", none)).toBeUndefined();
    const long = why("failed", "é".repeat(500))!;
    expect(Array.from(long)).toHaveLength(200);
    expect(long.endsWith("…")).toBe(true);
  });
  it("another reason is a change, and its own line", () => {
    const a = { state: "in_inbox", since: SINCE, reason: "A." };
    expect(sameDelivery(a, { ...a })).toBe(true);
    expect(sameDelivery(a, { ...a, reason: "B." })).toBe(false);
    const row = (reason: string) => ({ mine: true, from: "bob", delivery: { ...a, reason } });
    expect(deliveryLines([row("A."), row("A."), row("B.")])).toEqual([null, "in_inbox", "in_inbox"]);
  });
});

describe("held_in_turn's two seconds", () => {
  const turn = (seq: number, since: number | null) => read(seq, { state: "held_in_turn", since });
  const NOW = SINCE + 60_000;
  const due = (thread: ThreadMessage[], prev = new Map<string, number>()) => Array.from(turnWaits(prev, thread, NOW).values()).map((t) => t - NOW);

  it("from when the app has it, or at once when since is that old", () => {
    expect(due([turn(1, NOW)])).toEqual([TURN_WAIT_MS]);
    expect(due([turn(1, NOW - 500)])).toEqual([1500]);
    expect(due([turn(1, NOW - 9000)])[0]).toBeLessThanOrEqual(0);
  });
  it("a server's clock ahead, or no time at all, hides it no longer than that", () => {
    expect(due([turn(1, NOW + 3_600_000)])).toEqual([TURN_WAIT_MS]);
    expect(due([turn(1, null)])).toEqual([TURN_WAIT_MS]);
  });
  it("the same state again doesn't start it over, and other states have no wait", () => {
    const id = turn(1, null).id;
    expect(due([turn(1, null)], new Map([[id, NOW + 300]]))).toEqual([300]);
    expect(due([read(1, HELD), read(2, { state: "in_inbox", since: NOW }), read(3)])).toEqual([]);
  });
  it("isn't kept on trust either", () => {
    const out = mergeServerPage([turn(1, SINCE), read(9)], [read(9), read(10)], { hasMore: true });
    expect(out.map((m) => m.delivery?.state)).toEqual([undefined, undefined, undefined]);
  });
});

describe("what VoiceOver says", () => {
  const news = (a: ThreadMessage[], b: ThreadMessage[]) => deliveryNews(deliverySnapshot(a), b);
  it("a state an own message came into, once, and nothing after", () => {
    expect(news([read(1)], [read(1, HELD)])).toBe("Waiting: the agent has a question open");
    expect(news([read(1), read(2)], [read(1, HELD), read(2, HELD)])).toBe("Waiting: the agent has a question open");
    expect(news([read(1, HELD)], [read(1, HELD)])).toBe("");
    expect(news([read(1, HELD)], [read(1, { state: "failed", since: 1 })])).toBe("Not delivered");
  });
  it("nothing when it goes, for someone else's, or for an older page", () => {
    expect(news([read(1, HELD)], [read(1)])).toBe("");
    expect(news([read(1, undefined, { from: "ana" })], [read(1, HELD, { from: "ana" })])).toBe("");
    expect(news([read(5)], [read(1, { state: "failed", since: 1 }), read(5)])).toBe("");
    expect(news([read(5)], [read(5), read(6, HELD)])).toBe("Waiting: the agent has a question open");
  });
});

function entryOf(over: Partial<OutgoingMessage> = {}): OutgoingMessage {
  return {
    localId: "local-1",
    roomKey: "s1|t:aspen",
    text: "hi",
    files: [],
    paths: [],
    attachWorkspace: null,
    attachDir: null,
    status: "sending",
    error: null,
    at: T0,
    beforeIds: [],
    body: null,
    serverId: null,
    ...over,
  };
}

describe("Retry", () => {
  const FAILED = { state: "failed", since: SINCE };
  const on = { filesOn: true, linkPreviewOn: true };
  const file = (over: Record<string, unknown> = {}) => ({ kind: "file", state: "ok", path: ".k2/downloads/a.png", name: "a.png", size: 3, mime: "image/png", ...over });

  it("the words, on an own failed message only", () => {
    expect(resendPlan(read(1, FAILED), on)).toEqual({ text: "msg 1" });
    expect(resendPlan(read(1, HELD), on)).toBeNull();
    expect(resendPlan(read(1, { state: "in_inbox", since: 1 }), on)).toBeNull();
    expect(resendPlan(read(1), on)).toBeNull();
    expect(resendPlan(read(1, FAILED, { from: "ana" }), on)).toBeNull();
    expect(resendPlan(read(1, FAILED, { kind: "something_new" }), on)).toBeNull();
  });

  it("files: all of them by path, or no Retry", () => {
    const plan = resendPlan(read(1, FAILED, { attachments: [file()] }), on);
    expect(plan?.sentFiles?.map((f) => f.path)).toEqual([".k2/downloads/a.png"]);
    expect(resendPlan(read(1, FAILED, { body: "", attachments: [file()] }), on)?.text).toBe("");
    expect(resendPlan(read(1, FAILED, { attachments: [file()] }), { ...on, filesOn: false })).toBeNull();
    for (const bad of [{ state: "gone" }, { state: "changed" }, { state: "hidden" }, { state: undefined }, { path: "" }, { line: 4 }]) {
      expect(resendPlan(read(1, FAILED, { attachments: [file(), file(bad)] }), on)).toBeNull();
    }
  });

  it("keeps what it replied to: the same words and target, posted as the first time", () => {
    const body = "↩ #4 aspen:\n> Which accent?\n\n  Gold.\n  And ship it.";
    const plan = resendPlan(read(9, FAILED, { body, replyTo: { seq: 4 } }), on)!;
    expect(plan.replyTo).toBe(4);
    expect(threadPostReply(plan.text, plan.replyTo, true)).toEqual({ text: "Gold.\nAnd ship it.", replyTo: 4 });
    // The server's copy of the new one is found as this send's.
    expect(sentAs(read(10, undefined, { body, replyTo: { seq: 4 } }), plan.text, 4)).toBe(true);
    const part = resendPlan(
      read(9, FAILED, { body: "↩ part of #4 aspen:\n> accent\n\n  Gold.", replyTo: { seq: 4, part: true, quote: "accent" } }),
      on
    )!;
    expect(threadPostReply(part.text, part.replyTo, true, part.replyQuote)).toEqual({ text: "Gold.", replyTo: 4, replyQuote: "accent" });
  });

  it("is taken while one is going, and once one was accepted", () => {
    expect(resendTaken("s1", "m1", [], [])).toBe(false);
    expect(resendTaken("s1", "m1", [entryOf({ resendOf: "m1" })], [])).toBe(true);
    expect(resendTaken("s1", "m1", [], ["s1|m1"])).toBe(true);
    expect(resendTaken("s2", "m1", [], ["s1|m1"])).toBe(false);
  });
});

beforeEach(() => resetCatchupMarksForTests());
