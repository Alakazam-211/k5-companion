// K2 thread-reply-to-v1: `replyTo {seq, cardId?}` read on every path (a
// read, a delta, a catch-up, a live frame, a post's answer, the chat
// cache), and what a reply posts with the feature and without.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./zenScope", async () => (await import("../test/zenScopeMock")).zenScopeModule);

import type { ThreadItem } from "../api/client";
import type { CatchupResult, CatchupThreadEntry } from "../api/threadCatchup";
import { sharedItem, sharedPostText } from "../api/shared";
import { fakeScope } from "../test/fakeScope";
import { createChatCache, type ChatCache } from "./chatCache";
import { memoryBackend } from "./chatCacheBackend";
import { catchUpServer, resetCatchupMarksForTests } from "./chatCatchup";
import { applyThreadRead, fetchThreadRead, type ChatRead, type ReadDeps } from "./chatRevalidate";
import { landedId, sentAs, type OutgoingMessage } from "./outbox";
import { mergeDelta, sameMessage, shareUnchanged } from "./threadCacheMerge";
import { normaliseThreadItem, parseReplyRef, type ThreadMessage } from "./threadModel";
import {
  dedentReplyWords,
  formatThreadReply,
  quotableWords,
  quoteInTarget,
  replyFields,
  squashQuote,
  stripReplyHeaderLines,
  threadPostReply,
  threadReplyWords,
} from "./threadReply";

const REPLY_BODY = "↩ #42 aspen:\n> Ship it?\n\n  Yes, ship it.\n  Today.";

function replyItem(seq: number, replyTo: unknown = { seq: 42 }, over: Record<string, unknown> = {}): ThreadItem {
  return { id: `m${seq}`, seq, doc: { id: `m${seq}`, seq, from: "bob", via: "compose", body: REPLY_BODY, created_at: seq, replyTo, ...over } } as ThreadItem;
}
function plainItem(seq: number): ThreadItem {
  return { id: `m${seq}`, seq, doc: { id: `m${seq}`, seq, from: "aspen", body: `m${seq}`, created_at: seq } } as ThreadItem;
}
function msg(seq: number, over: Partial<ThreadMessage> = {}): ThreadMessage {
  return { id: `m${seq}`, seq, text: `m${seq}`, from: "aspen", at: seq, mine: false, kind: "text", choice: null, ...over };
}

describe("replyTo on the wire", () => {
  it("parseReplyRef: a seq above 0, a card's id, nothing else", () => {
    expect(parseReplyRef({ seq: 42 })).toEqual({ seq: 42 });
    expect(parseReplyRef({ seq: 13664, cardId: " c-1 " })).toEqual({ seq: 13664, cardId: "c-1" });
    expect(parseReplyRef({ seq: "#7" })).toEqual({ seq: 7 });
    expect(parseReplyRef({ seq: "7" })).toEqual({ seq: 7 });
    expect(parseReplyRef({ seq: 7, cardId: "" })).toEqual({ seq: 7 });
    for (const bad of [null, undefined, 42, "42", [], {}, { seq: 0 }, { seq: -3 }, { seq: 1.5 }, { seq: "x" }, { seq: Number.NaN }]) {
      expect(parseReplyRef(bad)).toBeNull();
    }
  });

  it("a read's item: doc.replyTo", () => {
    const m = normaliseThreadItem(replyItem(43), "bob");
    expect(m?.replyTo).toEqual({ seq: 42 });
    expect(m?.text).toBe(REPLY_BODY);
  });

  it("a reply to a card carries its cardId", () => {
    expect(normaliseThreadItem(replyItem(44, { seq: 13664, cardId: "card-9" }), "bob")?.replyTo).toEqual({ seq: 13664, cardId: "card-9" });
  });

  it("a live frame (a flat doc) and a post's answer (replyTo beside the doc)", () => {
    const frame = { id: "m45", seq: 45, from: "aspen", body: "see #42", created_at: 45, replyTo: { seq: 42 } } as ThreadItem;
    expect(normaliseThreadItem(frame, "bob")?.replyTo).toEqual({ seq: 42 });
    const answer = { id: "m46", seq: 46, replyTo: { seq: 42 }, doc: { id: "m46", from: "bob", body: REPLY_BODY, created_at: 46 } } as ThreadItem;
    expect(normaliseThreadItem(answer, "bob")?.replyTo).toEqual({ seq: 42 });
  });

  it("no replyTo: none on the message; a tombstone keeps none", () => {
    expect(normaliseThreadItem(plainItem(5), "bob")).not.toHaveProperty("replyTo");
    expect(normaliseThreadItem(replyItem(47, { seq: 0 }), "bob")).not.toHaveProperty("replyTo");
    const gone = normaliseThreadItem(replyItem(48, { seq: 42 }, { deleted: true, body: "" }), "bob");
    expect(gone?.deleted).toBe(true);
    expect(gone).not.toHaveProperty("replyTo");
  });

  it("a Voice & Chat only login's item keeps it", () => {
    const shared = sharedItem(replyItem(49, { seq: 42, cardId: "c-1" }));
    expect(normaliseThreadItem(shared, "bob")?.replyTo).toEqual({ seq: 42, cardId: "c-1" });
  });

  it("a replyTo that changes is a change (cache merges replace the message)", () => {
    const a = msg(43, { replyTo: { seq: 42 } });
    expect(sameMessage(a, { ...a })).toBe(true);
    expect(sameMessage(a, { ...a, replyTo: { seq: 41 } })).toBe(false);
    expect(sameMessage(a, { ...a, replyTo: { seq: 42, cardId: "c" } })).toBe(false);
    expect(sameMessage(a, msg(43))).toBe(false);
    const prev = [msg(42), msg(43)];
    const next = shareUnchanged(prev, [msg(42), a]);
    expect(next[0]).toBe(prev[0]);
    expect(next[1]).toBe(a);
    expect(mergeDelta(prev, [a])[1].replyTo).toEqual({ seq: 42 });
  });
});

describe("replyTo through the read paths", () => {
  const withDelta = () => fakeScope({ id: "s1", username: "bob", features: ["thread-delta-v1"] });
  const ok = (r: ChatRead) => {
    if (!r.ok) throw new Error(`read failed: ${r.error}`);
    return r;
  };
  function deps(over: Partial<ReadDeps> = {}): ReadDeps {
    return {
      getThread: vi.fn(async () => ({ ok: true, data: { conversation_id: "c1", items: [plainItem(42), replyItem(43)], has_more: false } })) as never,
      fetchThreadDelta: vi.fn(async () => ({
        ok: true,
        data: { items: [replyItem(44)], changed: [replyItem(43, { seq: 42, cardId: "k" })], removed: [], hasMore: false, conversationId: "c1", bytes: 2 },
      })) as never,
      fetchProjectGroupMessages: vi.fn() as never,
      fetchProjectGroupDelta: vi.fn() as never,
      ...over,
    };
  }

  it("a page read", async () => {
    const r = ok(await fetchThreadRead(fakeScope({ id: "s1", username: "bob" }), "aspen", null, deps()));
    expect(r.page?.find((m) => m.seq === 43)?.replyTo).toEqual({ seq: 42 });
  });

  it("a delta read: items and changed", async () => {
    const cached = [msg(42), msg(43, { text: REPLY_BODY, replyTo: { seq: 42 } })];
    const r = ok(await fetchThreadRead(withDelta(), "aspen", { messages: cached, conversationId: "c1" }, deps()));
    expect(r.mode).toBe("delta");
    const out = applyThreadRead(cached, r);
    expect(out.find((m) => m.seq === 43)?.replyTo).toEqual({ seq: 42, cardId: "k" });
    expect(out.find((m) => m.seq === 44)?.replyTo).toEqual({ seq: 42 });
  });

  describe("a catch-up, into the chat cache", () => {
    let cache: ChatCache;
    beforeEach(() => {
      cache = createChatCache({ backend: () => memoryBackend() });
      resetCatchupMarksForTests();
    });

    it("lands with replyTo, and the cache gives it back", async () => {
      cache.remember({ key: "s1|t:aspen", serverId: "s1", messages: [msg(42)], conversationId: "c-1", hasMore: false });
      const entry = {
        kind: "served",
        addr: "aspen",
        movedFrom: null,
        conversationId: "c-1",
        afterSeq: 42,
        items: [replyItem(43)],
        changed: [],
        removed: [],
        hasMore: false,
        resync: false,
      } as CatchupThreadEntry;
      const result: CatchupResult = { ok: true, data: { since: null, unchanged: false, hasMore: false, threads: [entry], groups: [] } };
      const post = vi.fn(async () => result);
      const scope = fakeScope({ id: "s1", username: "bob", features: ["inbox-catchup-v1", "thread-delta-v1"] });
      await catchUpServer(scope, [{ serverId: "s1", ref: { kind: "thread", addr: "aspen" } }], {
        cache: () => cache,
        post: post as never,
        openKey: () => null,
        usable: () => true,
      });
      const got = (await cache.read("s1|t:aspen"))?.entry.messages.find((m) => m.seq === 43);
      expect(got?.replyTo).toEqual({ seq: 42 });
    });

    it("the device copy keeps it across a cold read", async () => {
      const backend = memoryBackend();
      const a = createChatCache({ backend: () => backend, debounceMs: 0 });
      a.remember({ key: "s1|t:aspen", serverId: "s1", messages: [msg(43, { replyTo: { seq: 42, cardId: "k" } })], conversationId: "c-1", hasMore: false });
      await a.flush();
      const b = createChatCache({ backend: () => backend });
      expect((await b.read("s1|t:aspen"))?.entry.messages[0].replyTo).toEqual({ seq: 42, cardId: "k" });
    });
  });
});

describe("what a reply posts", () => {
  const target = { id: "m42", seq: 42, from: "aspen", text: "Ship it?", part: false };
  const typed = formatThreadReply(target, "Yes, ship it.");

  it("with the feature: the words alone and replyTo, no header", () => {
    expect(threadPostReply(typed, 42, true)).toEqual({ text: "Yes, ship it.", replyTo: 42 });
  });

  it("without the feature: the reply's text, header and quote", () => {
    expect(threadPostReply(typed, 42, false)).toEqual({ text: typed });
  });

  it("a reply to part of a message stays text, even with the feature", () => {
    const part = formatThreadReply({ ...target, text: "Ship", part: true }, "Yes.");
    expect(threadPostReply(part, 42, true)).toEqual({ text: part });
    // No seq recorded for the send (a part reply is queued without one).
    expect(threadPostReply(part, undefined, true)).toEqual({ text: part });
  });

  it("no reply, or a seq the text doesn't name: as typed", () => {
    expect(threadPostReply("  just words ", undefined, true)).toEqual({ text: "just words" });
    expect(threadPostReply(typed, 41, true)).toEqual({ text: typed });
  });

  it("never sends words that start with ↩ beside replyTo", () => {
    const sneaky = formatThreadReply(target, "↩ #9 someone:\nmy words");
    expect(threadPostReply(sneaky, 42, true)).toEqual({ text: "my words", replyTo: 42 });
    expect(stripReplyHeaderLines("↩ a:\n↩ b:\n\n  words")).toBe("words");
    // Nothing left but a header: the text format instead.
    const empty = formatThreadReply(target, "↩ #9 someone:");
    expect(threadPostReply(empty, 42, true)).toEqual({ text: empty });
  });

  it("files' paths in the text ride with the words", () => {
    const body = `${typed}\n\n/work/.k2/downloads/a.png`;
    expect(threadPostReply(body, 42, true)).toEqual({ text: "Yes, ship it.\n\n/work/.k2/downloads/a.png", replyTo: 42 });
  });

  it("the words of a server-written reply: dedented, header and quote off", () => {
    expect(dedentReplyWords("  Yes, ship it.\n\n  Today.")).toBe("Yes, ship it.\n\nToday.");
    expect(dedentReplyWords("Yes.\n  indented")).toBe("Yes.\n  indented");
    expect(threadReplyWords(typed)).toBe("Yes, ship it.");
    expect(threadReplyWords("plain")).toBe("plain");
  });
});

describe("rev 2: replies to part of a message", () => {
  it("parses part and quote on replyTo (part only when true)", () => {
    expect(parseReplyRef({ seq: 42, part: true, quote: " the words " })).toEqual({ seq: 42, part: true, quote: "the words" });
    expect(parseReplyRef({ seq: 42, cardId: "c", part: true, quote: "q" })).toEqual({ seq: 42, cardId: "c", part: true, quote: "q" });
    expect(parseReplyRef({ seq: 42, part: true })).toEqual({ seq: 42, part: true });
    expect(parseReplyRef({ seq: 42, part: "yes", quote: "q" })).toEqual({ seq: 42 });
    expect(parseReplyRef({ seq: 42, quote: "q" })).toEqual({ seq: 42 });
    const m = normaliseThreadItem(replyItem(43, { seq: 42, part: true, quote: "Ship it?" }), "bob");
    expect(m?.replyTo).toEqual({ seq: 42, part: true, quote: "Ship it?" });
    const a = msg(43, { replyTo: { seq: 42, part: true, quote: "a" } });
    expect(sameMessage(a, { ...a, replyTo: { seq: 42, part: true, quote: "b" } })).toBe(false);
    expect(sameMessage(a, { ...a, replyTo: { seq: 42 } })).toBe(false);
  });

  it("squash: runs of spaces and line breaks one space, trimmed", () => {
    expect(squashQuote("  Ship\n\n it?\t now ")).toBe("Ship it? now");
    expect(squashQuote(" \n ")).toBe("");
  });

  it("the selection must be in the target's quotable words, as stored (raw markdown)", () => {
    const m = { text: "Ship **it** now?\nAll\n\ngreen.", kind: "text" };
    expect(quoteInTarget("now?  All green.", m)).toBe(true);
    expect(quoteInTarget("now?\nAll\ngreen.", m)).toBe(true);
    expect(quoteInTarget("**it** now", m)).toBe(true);
    // Drawn as "Ship it now?": not the stored words.
    expect(quoteInTarget("Ship it now", m)).toBe(false);
    expect(quoteInTarget("  ", m)).toBe(false);
    expect(quoteInTarget("red", m)).toBe(false);
  });

  it("quotable words: a reply's own words, a choice's question, a secret's prompt or name", () => {
    expect(quotableWords({ text: "↩ #3 sales:\n> ship?\n\n  yes\n  today" })).toBe("  yes\n  today");
    expect(quoteInTarget("yes today", { text: "↩ #3 sales:\n> ship?\n\n  yes\n  today" })).toBe(true);
    expect(quoteInTarget("ship?", { text: "↩ #3 sales:\n> ship?\n\n  yes" })).toBe(false);
    expect(quotableWords({ text: "body", kind: "choice", choice: { prompt: "Ship 4.2.3?" } })).toBe("Ship 4.2.3?");
    expect(quotableWords({ text: "body", kind: "choice", choice: { prompt: " " } })).toBe("body");
    expect(quotableWords({ text: "", kind: "secret", secret: { name: "STRIPE", prompt: "Paste the key" } })).toBe("Paste the key");
    expect(quotableWords({ text: "", kind: "secret", secret: { name: "STRIPE", prompt: null } })).toBe("Secret STRIPE");
  });

  it("which fields a reply is queued with", () => {
    const thread = [msg(42, { text: "Ship **it** now? All green." })];
    expect(replyFields({ id: "m42", seq: 42, from: "aspen", text: "anything", part: false }, thread)).toEqual({ replyTo: 42 });
    expect(replyFields({ id: "m42", seq: 42, from: "aspen", text: "All green.", part: true }, thread)).toEqual({ replyTo: 42, replyQuote: "All green." });
    // A selection across rendered markdown: the text format.
    expect(replyFields({ id: "m42", seq: 42, from: "aspen", text: "Ship it now", part: true }, thread)).toEqual({});
    // The target isn't loaded: the text format.
    expect(replyFields({ id: "m9", seq: 9, from: "aspen", text: "x", part: true }, thread)).toEqual({});
    expect(replyFields({ id: "m42", seq: 0, from: "aspen", text: "x", part: false }, thread)).toEqual({});
    expect(replyFields(null, thread)).toEqual({});
  });

  it("the post: words, replyTo and replyQuote, no header; no quote → text", () => {
    const part = formatThreadReply({ id: "m42", seq: 42, from: "aspen", text: "All green.", part: true }, "Good.");
    expect(threadPostReply(part, 42, true, "All green.")).toEqual({ text: "Good.", replyTo: 42, replyQuote: "All green." });
    expect(threadPostReply(part, 42, true, " ")).toEqual({ text: part });
    expect(threadPostReply(part, 42, false, "All green.")).toEqual({ text: part });
    // A whole reply never carries a quote.
    const whole = formatThreadReply({ id: "m42", seq: 42, from: "aspen", text: "All green.", part: false }, "Good.");
    expect(threadPostReply(whole, 42, true, "All green.")).toEqual({ text: "Good.", replyTo: 42 });
  });

  it("the Voice & Chat route's fallback: a part reply's text goes as a whole reply", () => {
    const part = formatThreadReply({ id: "m42", seq: 42, from: "aspen", text: "All green.", part: true }, "Good.");
    expect(sharedPostText(part)).toEqual({ text: "Good.", replyTo: 42 });
  });
});

describe("the send's bubble finds the server's copy", () => {
  const typed = "↩ #42 aspen:\n> Ship it?\n\nYes, ship it.\nToday.";
  const out = (over: Partial<OutgoingMessage> = {}): OutgoingMessage => ({
    localId: "local-1",
    roomKey: "s1|t:aspen",
    text: typed,
    files: [],
    paths: [],
    attachWorkspace: null,
    attachDir: null,
    status: "sending",
    error: null,
    at: 1,
    beforeIds: ["m42"],
    body: typed,
    serverId: null,
    replyTo: 42,
    ...over,
  });

  it("a reply the server wrote (its own header, the words indented) is this send", () => {
    const echo = msg(43, { mine: true, from: "bob", text: REPLY_BODY, replyTo: { seq: 42 } });
    expect(sentAs(echo, typed, 42)).toBe(true);
    expect(landedId(out(), [msg(42), echo])).toBe("m43");
  });

  it("not another seq's reply, nor words that differ, nor without the send's replyTo", () => {
    const other = msg(43, { mine: true, text: REPLY_BODY, replyTo: { seq: 41 } });
    expect(sentAs(other, typed, 42)).toBe(false);
    const differs = msg(43, { mine: true, text: "↩ #42 aspen:\n> Ship it?\n\n  No.", replyTo: { seq: 42 } });
    expect(sentAs(differs, typed, 42)).toBe(false);
    const echo = msg(43, { mine: true, text: REPLY_BODY, replyTo: { seq: 42 } });
    expect(sentAs(echo, typed, undefined)).toBe(false);
    expect(landedId(out({ replyTo: undefined }), [echo])).toBeNull();
  });

  it("the same text still matches as before", () => {
    expect(sentAs(msg(43, { text: typed }), typed)).toBe(true);
  });
});
