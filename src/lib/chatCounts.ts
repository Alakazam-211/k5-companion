// The server's own count of the badge's chats (K5 0.47.7
// `home-badge-chats-v1`). Pure parsing, shared by the unread store and the
// badge writer.
//
// Where `/boot-status` lists the key, every unread answer (`GET
// /cli/thread/unread`, the thread read, project-group read, mute and
// read-all replies) carries, beside the message totals:
//   - `chats`: every chat on that server with something new (one agent with
//     all its Threads, or one project chat; unread not muted, or a card
//     waiting on the person);
//   - `homeChats`: the Home agents among them;
//   - `homeScope`: "home" (the server keeps the person's Home) or "all" (it
//     doesn't, and `homeChats` = `chats`).
// Pushes carry the same three as strings (`K2BadgeStore.swift` reads them
// there). The badge's share for such a server is `homeChats` + Home chat's
// own count (+ tickets when switched on); `src/zen/serverChats.ts` has how
// the phone uses it, and the `homeScope: "all"` choice.
//
// Values that are missing, negative, not whole numbers, not numbers at all
// or huge are ignored (the same bound as K2BadgeStore: below Int32.max).

export const FEATURE_HOME_BADGE_CHATS = "home-badge-chats-v1" as const;

export type HomeScopeWord = "home" | "all";

export interface ChatCounts {
  /** Every chat with something new there (null when not sent). */
  chats: number | null;
  /** The Home agents among them (every chat when `homeScope` is "all"). */
  homeChats: number;
  homeScope: HomeScopeWord;
}

/** Counts at or above this are not counts (K2BadgeStore: `Int32.max`). */
export const MAX_CHAT_COUNT = 2_147_483_647;

/** A whole number 0 ≤ n < `MAX_CHAT_COUNT` (a number, or a decimal string
 *  as pushes send it); null otherwise. */
export function chatCount(v: unknown): number | null {
  let n: number;
  if (typeof v === "number") n = v;
  else if (typeof v === "string" && /^\s*\d{1,10}\s*$/.test(v)) n = Number(v.trim());
  else return null;
  if (!Number.isInteger(n) || n < 0 || n >= MAX_CHAT_COUNT) return null;
  return n;
}

/** "home" or "all"; null otherwise. */
export function homeScopeWord(v: unknown): HomeScopeWord | null {
  return v === "home" || v === "all" ? v : null;
}

/** `{chats, homeChats, homeScope}` from an unread answer (or push data).
 *  Null unless `homeChats` and `homeScope` are both usable. */
export function parseChatCounts(raw: unknown): ChatCounts | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const homeChats = chatCount(r.homeChats);
  const homeScope = homeScopeWord(r.homeScope);
  if (homeChats === null || homeScope === null) return null;
  return { chats: chatCount(r.chats), homeChats, homeScope };
}
