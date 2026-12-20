import { describe, expect, it } from "vitest";
import { MAX_CHAT_COUNT, chatCount, homeScopeWord, parseChatCounts } from "./chatCounts";

describe("the server's chat counts (home-badge-chats-v1)", () => {
  it("reads numbers (route replies) and decimal strings (pushes)", () => {
    expect(chatCount(0)).toBe(0);
    expect(chatCount(3)).toBe(3);
    expect(chatCount("3")).toBe(3);
    expect(chatCount(" 12 ")).toBe(12);
    expect(chatCount(MAX_CHAT_COUNT - 1)).toBe(MAX_CHAT_COUNT - 1);
  });

  it("ignores missing, negative, non-numeric, fractional and huge values (K2BadgeStore's bound)", () => {
    for (const bad of [undefined, null, -1, "-1", "abc", "", "1.5", 1.5, NaN, Infinity, true, {}, [], MAX_CHAT_COUNT, "2147483647", "99999999999", 1e12]) {
      expect(chatCount(bad)).toBeNull();
    }
  });

  it("homeScope is home or all", () => {
    expect(homeScopeWord("home")).toBe("home");
    expect(homeScopeWord("all")).toBe("all");
    for (const bad of [undefined, "", "Home", "everything", 1]) expect(homeScopeWord(bad)).toBeNull();
  });

  it("an answer's counts need homeChats and homeScope", () => {
    expect(parseChatCounts({ total: 4529, chats: 45, homeChats: 2, homeScope: "home" })).toEqual({ chats: 45, homeChats: 2, homeScope: "home" });
    expect(parseChatCounts({ chats: "7", homeChats: "7", homeScope: "all" })).toEqual({ chats: 7, homeChats: 7, homeScope: "all" });
    expect(parseChatCounts({ homeChats: 2, homeScope: "home" })).toEqual({ chats: null, homeChats: 2, homeScope: "home" });
    // An older server: only the message totals.
    expect(parseChatCounts({ total: 4529, waitingTotal: 1 })).toBeNull();
    expect(parseChatCounts({ homeChats: -1, homeScope: "home" })).toBeNull();
    expect(parseChatCounts({ homeChats: 2 })).toBeNull();
    expect(parseChatCounts({ homeChats: 2, homeScope: "mine" })).toBeNull();
    expect(parseChatCounts(null)).toBeNull();
    expect(parseChatCounts([2])).toBeNull();
  });
});
