import { describe, expect, it } from "vitest";
import { chatIsNew, countedChats, guessHomeChats, homeChatGroups, newChats } from "./serverChats";
import { blankEntry, type ServerUnread, type UnreadEntry } from "./unread";

const entry = (over: Partial<UnreadEntry> & Pick<UnreadEntry, "kind" | "id">): UnreadEntry => ({
  ...blankEntry(over.kind, over.id),
  ...over,
});

const slice = (entries: UnreadEntry[]): ServerUnread => ({
  byKey: Object.fromEntries(entries.map((e) => [`${e.kind}:${e.id}`, e])),
  total: 0,
  waitingTotal: 0,
  loaded: true,
});

const projects: Record<string, string> = { c1: "p1", c1side: "p1", c2: "p2" };
const projectOf = (c: string) => projects[c] ?? null;

describe("what the server counts as a chat", () => {
  it("something new: unread not muted, or a card waiting", () => {
    expect(chatIsNew(entry({ kind: "thread", id: "a", unread: 2 }))).toBe(true);
    expect(chatIsNew(entry({ kind: "thread", id: "a", unread: 2, muted: true }))).toBe(false);
    expect(chatIsNew(entry({ kind: "thread", id: "a", waiting: 1, muted: true }))).toBe(true);
    expect(chatIsNew(entry({ kind: "thread", id: "a" }))).toBe(false);
  });

  it("one agent's Threads are one chat; a project chat is one", () => {
    const s = slice([
      entry({ kind: "thread", id: "c1", projectId: "p1", unread: 3 }),
      entry({ kind: "thread", id: "c1side", projectId: "p1", unread: 1 }),
      entry({ kind: "thread", id: "c2", projectId: "p2", unread: 1, muted: true }),
      entry({ kind: "project", id: "g1", unread: 4 }),
    ]);
    expect(newChats(s).map((c) => c.key).sort()).toEqual(["project:g1", "thread:c1", "thread:c1side"]);
    expect([...countedChats(newChats(s), "all", null, projectOf)].sort()).toEqual(["agent:p1", "project:g1"]);
  });

  it("home: the phone's Home agents, every project chat, and each card waiting outside Home", () => {
    const chats = [
      { key: "thread:c1", waiting: 1 },
      { key: "thread:c1side", waiting: 1 },
      { key: "thread:c2", waiting: 2 },
      { key: "thread:c9", waiting: 0 },
      { key: "project:g1", waiting: 0 },
    ];
    const home = homeChatGroups(["c1"], projectOf);
    // The Home agent once (its sidecar's card with it), the project chat,
    // two cards from c2; c9 (outside Home, no card) adds nothing.
    expect([...countedChats(chats, "home", home, projectOf)].sort()).toEqual([
      "agent:p1", "card:thread:c2|0", "card:thread:c2|1", "project:g1",
    ]);
    // No Home on the phone: the project chat and every card.
    expect([...countedChats(chats, "home", null, projectOf)].sort()).toEqual([
      "card:thread:c1side|0", "card:thread:c1|0", "card:thread:c2|0", "card:thread:c2|1", "project:g1",
    ]);
  });

  it("a Thread whose workspace isn't known is its own chat", () => {
    expect([...countedChats([{ key: "thread:zz", waiting: 0 }], "all", null, projectOf)]).toEqual(["thread:zz"]);
  });
});

describe("the guess between two answers", () => {
  it("a card answered elsewhere lowers it; a new one raises it", () => {
    const home = homeChatGroups(["c1"], projectOf);
    const before = countedChats([{ key: "thread:c2", waiting: 2 }], "home", home, projectOf);
    expect(guessHomeChats(3, before, countedChats([{ key: "thread:c2", waiting: 1 }], "home", home, projectOf))).toBe(2);
    expect(guessHomeChats(3, before, countedChats([{ key: "thread:c2", waiting: 3 }], "home", home, projectOf))).toBe(4);
  });

  it("moves the server's number by the chats that changed here, never below 0", () => {
    const before = new Set(["agent:p1", "project:g1"]);
    expect(guessHomeChats(5, before, before)).toBe(5);
    expect(guessHomeChats(5, before, new Set(["project:g1"]))).toBe(4);
    expect(guessHomeChats(5, before, new Set(["project:g1", "agent:p1", "agent:p9"]))).toBe(6);
    expect(guessHomeChats(0, before, new Set())).toBe(0);
  });
});
