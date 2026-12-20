import { MAX_CHAT_COUNT, type HomeScopeWord } from "../lib/chatCounts";
import type { ServerUnread, UnreadEntry } from "./unread";

// The badge's share for a server that counts it itself (K5 0.47.7
// `home-badge-chats-v1`, `src/lib/chatCounts.ts`): `homeChats` + Home
// chat's own count (+ tickets when switched on). Pure helpers; the state
// lives in `unreadStore` beside the login it belongs to.
//
// Between two answers the phone moves the server's number by what it saw
// change (`guessHomeChats`): the chats with something new when the number
// came (`base`), against the chats with something new now. So reading a
// chat here lowers the badge at once, before the server answers, and a
// read frame from another device lowers it too; the next answer's numbers
// replace the guess. A chat is one agent (a Thread with its workspace
// known: all of that workspace's Threads together) or one project chat,
// as the server counts them.
//
// What `homeChats` counts (the server's security review, 0.47.7 rc.2): the
// Home agents with something new, plus what still makes the phone buzz
// outside Home, so the badge is never 0 after a buzz: project chats the
// person is in with something new (one each) and cards waiting on the
// person from any other agent (one per card). A Home chat with a card
// counts once. The phone's own rule counts the same (`homeScopeOf`).
//
// `homeScope`:
//   - "home": the server keeps the person's Home, so its `homeChats` is the
//     badge's share (whatever the phone's Home says). The guess moves for
//     the phone's own Home agents there, project chats, and cards.
//   - "all": the server doesn't keep the person's Home (they live on
//     another server, or were never made), so `homeChats` is every chat.
//     When the phone knows the Home (Homes sync, some Home agent anywhere),
//     the phone's own Home narrows it, as before this key: the badge counts
//     what Home shows, and alerts outside Home already arrive quietly, so
//     they must not add. Native makes that choice (`K2BadgeStore.counted`:
//     a server's Home scope wins over an "all" count). With no Home on the
//     phone, the server's `homeChats` (every chat, one each) replaces the
//     message total, which reached the thousands.
//   Later (K5 0.47.8, `home-agents-v1`): `POST /cli/me/home-agents` tells
//   a server the phone's Home agents, so it can answer "home" there too.
//   It plugs in where `unreadStore` writes a server's share (`chatsWrite`):
//   send the phone's Home handles for that server when the key is listed
//   and the server said "all", then take its next answer.

/** Something new there: unread not muted, or a card waiting on the person
 *  (the server's rule, and `homeScopeOf`'s). */
export function chatIsNew(e: UnreadEntry): boolean {
  return (!e.muted && e.unread > 0) || e.waiting > 0;
}

/** A conversation with something new: its key (`thread:<conversation>`,
 *  `project:<group>`) and the cards waiting there. */
export type NewChat = { key: string; waiting: number };

/** The conversations with something new in a slice. */
export function newChats(slice: ServerUnread | undefined): NewChat[] {
  if (!slice) return [];
  return Object.entries(slice.byKey)
    .filter(([, e]) => chatIsNew(e))
    .map(([key, e]) => ({ key, waiting: e.waiting }));
}

/** Most cards one conversation adds to the guess. */
const MAX_CARDS = 100;

/** A Thread conversation's chat: its agent when its workspace is known. */
export function chatGroupOfConv(conv: string, projectOf: (conv: string) => string | null): string {
  const p = projectOf(conv);
  return p ? `agent:${p}` : `thread:${conv}`;
}

/** A conversation key's chat. */
export function chatGroupOfKey(key: string, projectOf: (conv: string) => string | null): string {
  if (key.startsWith("thread:")) return chatGroupOfConv(key.slice("thread:".length), projectOf);
  return key;
}

/** What `homeChats` counts among `chats`, one unit each: every chat for
 *  "all"; for "home", the phone's Home agents there (`homeGroups`, none
 *  when the phone knows no Home), every project chat, and each card waiting
 *  in a chat outside Home. */
export function countedChats(
  chats: Iterable<NewChat>,
  word: HomeScopeWord,
  homeGroups: ReadonlySet<string> | null,
  projectOf: (conv: string) => string | null
): Set<string> {
  const out = new Set<string>();
  for (const c of chats) {
    const g = chatGroupOfKey(c.key, projectOf);
    if (word === "all" || !c.key.startsWith("thread:") || homeGroups?.has(g)) {
      out.add(g);
      continue;
    }
    for (let n = 0; n < Math.min(c.waiting, MAX_CARDS); n++) out.add(`card:${c.key}|${n}`);
  }
  return out;
}

/** The phone's Home agents on a server, as chats (from their main
 *  conversations). */
export function homeChatGroups(convs: readonly string[], projectOf: (conv: string) => string | null): Set<string> {
  return new Set(convs.map((c) => chatGroupOfConv(c, projectOf)));
}

/** The server's `homeChats`, moved by the chats that stopped or started
 *  having something new since it came. Never below 0. */
export function guessHomeChats(server: number, before: ReadonlySet<string>, now: ReadonlySet<string>): number {
  let n = server;
  for (const g of now) if (!before.has(g)) n += 1;
  for (const g of before) if (!now.has(g)) n -= 1;
  return Math.min(MAX_CHAT_COUNT - 1, Math.max(0, n));
}
