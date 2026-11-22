// Mention tokens in Home chat text (drawing only; thread rendering spec §4,
// the server's own mention syntax).
//
// The server works out who a message mentions, for every sender, and says
// so in `mentions` / `mentions_me`; the bubble's mention ring comes only
// from that (`homeChatMentionsMe` in ./homeChatPure). This module only finds
// the tokens in the words so they can be drawn:
//   - `<@ID>`: a member, drawn as @ + their display name, else their
//     username; an unknown ID stays as the raw token, plain;
//   - `<@&ID>`: a group, drawn as @ + its handle; the Space's own ID is
//     everyone, drawn as @everyone; an unknown ID stays raw and plain;
//   - `@handle`: 2 to 64 of [A-Za-z0-9_-], matched lowercased against
//     usernames and group handles, drawn as written; unknown is plain;
//   - `@here`, `@channel`, `@everyone`, `@all`, drawn as written.
// Never inside code or a link (the caller skips those), never after a
// backslash (`\@alice` is literal), never inside an e-mail address or a
// URL, and a display name is never matched. A token "mentions me" when it
// names the viewer, a group they're in, or everyone; never in their own
// message. (The desktop's `lib/home-chat/mentions.ts`.)

import type { HomeChatPeople } from "./homeChatPure";

export interface MentionMember {
  username: string;
  displayName: string;
}

export interface MentionGroup {
  handle: string;
  members: readonly string[];
}

/** Who a conversation's tokens can name. */
export interface MentionDirectory {
  /** By member ID. */
  members: ReadonlyMap<string, MentionMember>;
  /** By group ID. */
  groups: ReadonlyMap<string, MentionGroup>;
  /** The Space's ID: `<@&SPACE_ID>` is everyone. */
  spaceId: string | null;
  /** The viewer's member ID. */
  me: string | null;
}

/** The directory for one server's Home chat: its people by member ID. The
 *  server doesn't list groups or the Space's ID yet, so `<@&ID>` stays the
 *  raw token here until it does. */
export function mentionDirectory(people: HomeChatPeople | null | undefined): MentionDirectory {
  const members = new Map<string, MentionMember>();
  for (const p of people?.people ?? []) {
    // The parser fills a missing display name with the username.
    if (p.memberId) members.set(p.memberId, { username: p.username, displayName: p.displayName });
  }
  return { members, groups: new Map(), spaceId: null, me: people?.me.memberId ?? null };
}

export interface MentionToken {
  start: number;
  end: number;
  /** What it draws as, with its @. */
  label: string;
  /** It names the viewer, a group they're in, or everyone. */
  me: boolean;
}

const GROUP_WORDS = new Set(["here", "channel", "everyone", "all"]);
const TOKEN = /<@(&?)([A-Za-z0-9_-]+)>|@([A-Za-z0-9_-]{2,64})/g;
/** A character an e-mail's local part, a URL or a word can end in. */
const GLUED_BEFORE = /[A-Za-z0-9_.+%\-/:<=&\\]/;
const HANDLE_CHAR = /[A-Za-z0-9_-]/;

type HandleHit = { kind: "member"; id: string } | { kind: "group"; g: MentionGroup };

function byHandle(dir: MentionDirectory, name: string): HandleHit | null {
  for (const [id, m] of dir.members) if (m.username.toLowerCase() === name) return { kind: "member", id };
  for (const g of dir.groups.values()) if (g.handle.toLowerCase() === name) return { kind: "group", g };
  return null;
}

function inGroup(dir: MentionDirectory, g: MentionGroup): boolean {
  return dir.me !== null && g.members.includes(dir.me);
}

/** The mention tokens in `text`. `escaped`: offsets of characters that were
 *  backslash-escaped in the source (an escaped @ starts no token). `mine`:
 *  the viewer sent it (no token mentions them). */
export function findMentions(
  text: string,
  dir: MentionDirectory,
  opts: { escaped?: ReadonlySet<number>; mine?: boolean } = {}
): MentionToken[] {
  const out: MentionToken[] = [];
  const mine = !!opts.mine;
  for (const m of text.matchAll(TOKEN)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    const at = m[0].startsWith("<") ? start + 1 : start;
    if (opts.escaped?.has(at)) continue;
    if (m[0].startsWith("<")) {
      const id = m[2];
      if (m[1] === "&") {
        if (dir.spaceId !== null && id === dir.spaceId) {
          out.push({ start, end, label: "@everyone", me: !mine });
          continue;
        }
        const g = dir.groups.get(id);
        if (g) out.push({ start, end, label: `@${g.handle}`, me: !mine && inGroup(dir, g) });
        continue;
      }
      const member = dir.members.get(id);
      if (member) out.push({ start, end, label: `@${member.displayName || member.username}`, me: !mine && id === dir.me });
      continue;
    }
    // `@handle`: not glued to a word, an e-mail or a URL on either side.
    const before = text[start - 1];
    if (before !== undefined && GLUED_BEFORE.test(before)) continue;
    const after = text[end];
    if (after !== undefined && (HANDLE_CHAR.test(after) || ((after === "." || after === "@") && HANDLE_CHAR.test(text[end + 1] ?? "")))) continue;
    const name = m[3].toLowerCase();
    if (GROUP_WORDS.has(name)) {
      out.push({ start, end, label: m[0], me: !mine });
      continue;
    }
    const hit = byHandle(dir, name);
    if (!hit) continue;
    out.push({ start, end, label: m[0], me: !mine && (hit.kind === "member" ? hit.id === dir.me : inGroup(dir, hit.g)) });
  }
  return out;
}

/** Offsets in `value` (a parsed text node) whose character was escaped with
 *  a backslash in `source` (the markdown it was parsed from). Walks both,
 *  skipping what parsing took out: escapes' backslashes, character
 *  references, and anything else the value doesn't hold. */
export function escapedOffsets(value: string, source: string): Set<number> {
  const out = new Set<number>();
  let i = 0;
  let j = 0;
  while (i < value.length && j < source.length) {
    const s = source[j];
    if (s === "\\" && j + 1 < source.length && source[j + 1] === value[i] && /[!-/:-@[-`{-~]/.test(value[i])) {
      out.add(i);
      i++;
      j += 2;
    } else if (s === value[i]) {
      i++;
      j++;
    } else if (s === "&") {
      const semi = source.indexOf(";", j);
      if (semi < 0 || semi - j > 32) {
        j++;
        continue;
      }
      j = semi + 1;
      i += value.codePointAt(i)! > 0xffff ? 2 : 1;
    } else {
      j++;
    }
  }
  return out;
}
