// Seen lines in Home chat DMs and group DMs (`home-chat-read-receipts-v1`;
// the shared thread rendering spec §11). Pure: the view draws what this
// says, in the Thread's receipt line (chatBubbles.css `.zen-receipt`).
//
//   - Each other member who has seen is placed on YOUR newest own message
//     with an id at or below their `seenId` (Sew ids, compared as ids,
//     never as numbers). Members on the same message share one line, so a
//     group can have several lines.
//   - A member is dropped from a line once they've posted after that
//     message: their reply already says they read it.
//   - Words: "Seen" in a 1:1 DM; in a group "Seen by Ann", "Seen by Ann and
//     Bob", "Seen by Ann, Bob and Cam", "Seen by Ann, Bob and 3 others", or
//     "Seen by everyone" when every other member is on that message (only
//     when the caller knows who every other member is).
//   - Never in a channel; an empty `seen` (or receipts off) shows nothing.

import { compareSewIds, isSewId, type HomeChatMessage, type HomeChatReadReceipts, type HomeChatSeen } from "../../api/homeChatPure";

/** Names past this many fold into "and N others" (two names kept). */
export const SEEN_NAMES_MAX = 3;

export interface SeenLine {
  /** The own message the line sits under. */
  messageId: string;
  /** Who is on it, in the `seen` list's order (by member id). */
  members: HomeChatSeen[];
  /** "Seen", "Seen by …". */
  text: string;
}

/** "Seen by …" for these names (display name, else username). */
export function seenByText(names: readonly string[], everyone = false): string {
  if (everyone) return "Seen by everyone";
  const n = names.length;
  if (n === 0) return "Seen";
  if (n === 1) return `Seen by ${names[0]}`;
  if (n === 2) return `Seen by ${names[0]} and ${names[1]}`;
  if (n <= SEEN_NAMES_MAX) return `Seen by ${names.slice(0, n - 1).join(", ")} and ${names[n - 1]}`;
  return `Seen by ${names[0]}, ${names[1]} and ${n - 2} others`;
}

/** A message that can carry a Seen line or count as someone's reply: the
 *  server's copy (not a send in flight), not deleted, not a call record. */
function counts(m: HomeChatMessage): boolean {
  return isSewId(m.id) && !m.deleted && !m.call;
}

/** Is this conversation a group DM? More than one other member known
 *  (from the positions and the authors held). */
export function isGroupDm(messages: readonly HomeChatMessage[], me: string | null, seen: readonly HomeChatSeen[]): boolean {
  const others = new Set<string>();
  for (const s of seen) if (s.memberId !== me) others.add(s.memberId);
  for (const m of messages) if (m.authorId && m.authorId !== me && !m.call) others.add(m.authorId);
  return others.size > 1;
}

/** Message id → its Seen line. Empty without your member id, without
 *  positions, or when receipts aren't active for you. */
export function seenLines(
  messages: readonly HomeChatMessage[],
  me: string | null,
  seen: readonly HomeChatSeen[] | null | undefined,
  opts: {
    group: boolean;
    /** Member id → display name, falling back to the username. */
    nameOf: (memberId: string) => string;
    /** Every other member of the group, when known: lets a line say
     *  "everyone". Null: never says it. */
    others?: readonly string[] | null;
  }
): Map<string, SeenLine> {
  const out = new Map<string, SeenLine>();
  if (!me || !seen || seen.length === 0) return out;
  const own = messages.filter((m) => m.authorId === me && counts(m)).sort((a, b) => compareSewIds(a.id, b.id));
  if (own.length === 0) return out;
  // Each member's newest post (a reply after their mark drops them).
  const lastPost = new Map<string, string>();
  for (const m of messages) {
    if (m.authorId === me || !counts(m)) continue;
    const had = lastPost.get(m.authorId);
    if (!had || compareSewIds(m.id, had) > 0) lastPost.set(m.authorId, m.id);
  }
  const byMsg = new Map<string, HomeChatSeen[]>();
  for (const s of seen) {
    if (s.memberId === me || !isSewId(s.seenId)) continue;
    let at: string | null = null;
    for (let i = own.length - 1; i >= 0; i--) {
      if (compareSewIds(own[i].id, s.seenId) <= 0) {
        at = own[i].id;
        break;
      }
    }
    if (!at) continue;
    const posted = lastPost.get(s.memberId);
    if (posted && compareSewIds(posted, at) > 0) continue;
    const list = byMsg.get(at) ?? [];
    list.push(s);
    byMsg.set(at, list);
  }
  // The line's order is the DM's member-list order (stable: it never
  // reshuffles as people read, and "and N others" always hides the same
  // people). Without the list, the `seen` order (by member id).
  const rank = new Map<string, number>();
  (opts.others ?? []).forEach((id, i) => rank.set(id, i));
  const byList = (a: HomeChatSeen, b: HomeChatSeen) =>
    (rank.get(a.memberId) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b.memberId) ?? Number.MAX_SAFE_INTEGER);
  for (const [messageId, unsorted] of byMsg) {
    const members = rank.size ? [...unsorted].sort(byList) : unsorted;
    let text = "Seen";
    if (opts.group) {
      const others = opts.others ?? null;
      const on = new Set(members.map((s) => s.memberId));
      const everyone = !!others && others.length > 0 && others.every((id) => id === me || on.has(id));
      text = seenByText(
        members.map((s) => opts.nameOf(s.memberId)),
        everyone
      );
    }
    out.set(messageId, { messageId, members, text });
  }
  return out;
}

/** Draw receipts? Not while the person's setting says they're off; while
 *  it isn't known, the server's `seen` decides (it fails closed). */
export function receiptsShown(settings: HomeChatReadReceipts | null | undefined): boolean {
  return !settings || settings.active;
}
