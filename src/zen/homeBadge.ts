import { FEATURE_THREAD_LATEST, THREAD_LATEST_MAX_ADDRS, getThreadLatest, type ThreadLatestItem } from "../api/client";
import { scopeFor } from "../api/scope";
import type { HomeBadgeScope } from "../lib/badgeTotals";
import { onServerForget, useServersStore, type ServerEntry } from "../stores/servers";
import { onLoginEnd } from "../stores/serverLogin";
import { isAgentRow, parseHomeAddress, useHomesStore, type Home } from "./homes";
import { savedServerForHost } from "./homeView";
import { addrKey, unreadKey, type AddrMap, type ServerUnread } from "./unread";
import { chatIsNew } from "./serverChats";

// The app-icon badge counts what Home shows (the owner's rule, 12-19: "notifications
// should only come from Home now"). Before, each server's share was K2's
// `unreadTotal`: every unread message (up to 100 a chat) in every Thread on
// the server, the person's Home or not, which reached the thousands.
//
// The rule, per signed-in server that keeps read state (`thread-read-v1`):
//   - Home mode is on once any Home group holds an agent; without one the
//     server's total counts, as before (someone who never uses Home).
//   - A server's share is its Home chats: the main chat of each agent in
//     any Home group on that server, counted ONCE when it has an unread
//     message (not muted) or a card waiting on the person. Sidecars,
//     project chats and agents outside Home add nothing.
//   - Home chat (people and channels) adds K2's own count (`homeUnread`),
//     as before.
//   - What still makes the phone buzz outside Home counts too, so the badge
//     is never 0 after a buzz (the server counts the same, K5 0.47.7
//     `home-badge-chats-v1`): a project chat the person is in with
//     something new (`p:<group>`, one each), and every card waiting on the
//     person (permission, approval, a choice) from an agent outside Home,
//     one per card (`card:<conversation>|<n>`). A Home chat with a card
//     waiting counts once (its own key), a Home agent's sidecar card counts
//     as that Home chat. Tickets stay with the badge's own setting.
//   - A Voice & Chat only login keeps its own total (its shared agents).
// Native keeps the rule between app runs (K2BadgeStore `HomeScope`): the
// NSE adds a Home chat on its alert, a silent push's read hints take one
// off. Each app write replaces the set (`asOf` / `fresh`, see there).

/** Home's agent rows, by saved server id: the lowercased handles. Rows on
 *  a server not saved or not signed in here are left out. */
export function homeHandlesByServer(
  homes: readonly Home[],
  servers: ServerEntry[],
  tokens: Record<string, string>
): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const home of homes) {
    for (const row of home.rows) {
      if (!isAgentRow(row)) continue;
      const parsed = parseHomeAddress(row.address);
      if (!parsed) continue;
      const server = savedServerForHost(servers, parsed.host, tokens);
      if (!server || !(tokens[server.id] ?? "")) continue;
      let set = out.get(server.id);
      if (!set) out.set(server.id, (set = new Set()));
      set.add(addrKey(parsed.handle));
    }
  }
  return out;
}

/** Does the person use Home (an agent in any group)? */
export function homeModeOn(homes: readonly Home[]): boolean {
  return homes.some((h) => h.rows.some(isAgentRow));
}

/** Most cards one conversation adds (one per card). */
export const MAX_CARDS_PER_CHAT = 100;
/** Most `fresh` entries one write carries (the newest). */
export const MAX_FRESH = 2000;

/** A project chat's key in the Home scope's counted set. */
export const projectChatKey = (groupId: string) => `p:${groupId}`;
/** One waiting card's key (native keys an alert's card by its request). */
export const cardKey = (conv: string, n: number | string) => `card:${conv}|${n}`;

/** One server's Home scope: its Home handles, their known conversations,
 *  and the ones counted now (Home chats, project chats, and cards waiting
 *  outside Home). `unmapped`: handles whose conversation is not known yet
 *  (their alerts still count natively, by addr). `projectOf`: a Thread's
 *  workspace when the slice doesn't say. Pure. */
export function homeScopeOf(
  handles: ReadonlySet<string>,
  slice: ServerUnread | undefined,
  addrs: AddrMap | undefined,
  state: { asOf: number; fresh?: Record<string, number> },
  projectOf?: (conv: string) => string | null
): HomeBadgeScope & { unmapped: string[] } {
  const convs: string[] = [];
  const unread: string[] = [];
  const unmapped: string[] = [];
  for (const h of [...handles].sort()) {
    const conv = addrs?.[h];
    if (!conv) {
      unmapped.push(h);
      continue;
    }
    if (convs.includes(conv)) continue;
    convs.push(conv);
    const e = slice?.byKey[unreadKey("thread", conv)];
    if (e && chatIsNew(e)) unread.push(conv);
  }
  // Home agents by workspace: a sidecar's card counts as its Home chat.
  const homeByProject = new Map<string, string>();
  for (const c of convs) {
    const p = slice?.byKey[unreadKey("thread", c)]?.projectId ?? projectOf?.(c) ?? null;
    if (p && !homeByProject.has(p)) homeByProject.set(p, c);
  }
  const outside = Object.entries(slice?.byKey ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  for (const [, e] of outside) {
    if (e.kind === "project") {
      if (chatIsNew(e)) unread.push(projectChatKey(e.id));
      continue;
    }
    if (convs.includes(e.id) || e.waiting <= 0) continue;
    const p = e.projectId ?? projectOf?.(e.id) ?? null;
    const homeConv = p ? homeByProject.get(p) : undefined;
    if (homeConv) {
      if (!unread.includes(homeConv)) unread.push(homeConv);
      continue;
    }
    for (let n = 0; n < Math.min(e.waiting, MAX_CARDS_PER_CHAT); n++) unread.push(cardKey(e.id, n));
  }
  // What the app was told after the summary (any conversation: a card or
  // project chat counts too), so native drops its own alert-added keys.
  const fresh: Record<string, number> = {};
  const told = Object.entries(state.fresh ?? {})
    .filter(([, at]) => typeof at === "number" && at > state.asOf)
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_FRESH);
  for (const [c, at] of told) fresh[c] = at;
  return {
    addrs: [...handles].sort(),
    convs,
    unread,
    asOf: state.asOf,
    ...(Object.keys(fresh).length ? { fresh } : {}),
    unmapped,
  };
}

/** What one server's badge write carries: its Home scope, or null (count
 *  the server's total: no Home agents anywhere). Reads the Homes and
 *  servers stores. */
export function homeBadgeScopeFor(
  serverId: string,
  slice: ServerUnread | undefined,
  addrs: AddrMap | undefined,
  state: { asOf: number; fresh?: Record<string, number> },
  projectOf?: (conv: string) => string | null
): (HomeBadgeScope & { unmapped: string[] }) | null {
  const homes = useHomesStore.getState().homes;
  if (!homeModeOn(homes)) return null;
  const { servers, tokens } = useServersStore.getState();
  const handles = homeHandlesByServer(homes, servers, tokens).get(serverId) ?? new Set<string>();
  return homeScopeOf(handles, slice, addrs, state, projectOf);
}

/** The Home conversations on a server when every Home handle there is
 *  mapped (null otherwise, or outside Home mode): the summary's sweep may
 *  then clear notifications of chats outside Home. */
export function homeConvsForSweep(
  serverId: string,
  addrs: AddrMap | undefined
): Set<string> | null {
  const homes = useHomesStore.getState().homes;
  if (!homeModeOn(homes)) return null;
  const { servers, tokens } = useServersStore.getState();
  const handles = homeHandlesByServer(homes, servers, tokens).get(serverId) ?? new Set<string>();
  const out = new Set<string>();
  for (const h of handles) {
    const conv = addrs?.[h];
    if (!conv) return null;
    out.add(conv);
  }
  return out;
}

// ─── Mapping Home handles to conversations ───

type EnsureDeps = {
  /** Does that server answer `thread/latest`? */
  batched: (serverId: string) => boolean;
  latest: (serverId: string, addrs: string[]) => Promise<ThreadLatestItem[] | null>;
  note: (serverId: string, addr: string, conversationId: string) => void;
  now: () => number;
};

/** Handles asked already: `${serverId}|${handle}` → when. */
const asked = new Map<string, number>();
/** Forget what was asked on `serverId` (removed, signed out, another
 *  login): the next login asks for itself. */
export function forgetHomeAddrs(serverId: string): void {
  for (const k of [...asked.keys()]) if (k.startsWith(`${serverId}|`)) asked.delete(k);
}
onServerForget((id) => forgetHomeAddrs(id));
onLoginEnd(forgetHomeAddrs);

/** A handle K2 had no Thread for is asked again after this long. */
export const HOME_ADDR_RETRY_MS = 10 * 60_000;

const defaultEnsure: EnsureDeps = {
  batched: (serverId) => {
    try {
      return scopeFor(serverId).supports(FEATURE_THREAD_LATEST);
    } catch {
      return false;
    }
  },
  latest: async (serverId, addrs) => {
    const r = await getThreadLatest(scopeFor(serverId), addrs);
    const items = r.ok ? (r.data as { items?: unknown } | undefined)?.items : null;
    return Array.isArray(items) ? (items as ThreadLatestItem[]) : null;
  },
  note: () => {},
  now: () => Date.now(),
};
let ensureDeps: EnsureDeps = defaultEnsure;

/** Learn the conversation of Home handles the app hasn't mapped (one
 *  `thread/latest` read per 50; each handle at most every 10 minutes), so
 *  their unread counts. `note` stores each answer. Never throws. */
export async function ensureHomeAddrs(
  serverId: string,
  handles: readonly string[],
  note: (serverId: string, addr: string, conversationId: string) => void
): Promise<void> {
  try {
    if (!handles.length || !ensureDeps.batched(serverId)) return;
    const now = ensureDeps.now();
    const due = handles.filter((h) => {
      const at = asked.get(`${serverId}|${h}`);
      return at === undefined || now - at >= HOME_ADDR_RETRY_MS;
    });
    if (!due.length) return;
    for (const h of due) asked.set(`${serverId}|${h}`, now);
    for (let i = 0; i < due.length; i += THREAD_LATEST_MAX_ADDRS) {
      const chunk = due.slice(i, i + THREAD_LATEST_MAX_ADDRS);
      const items = await ensureDeps.latest(serverId, chunk).catch(() => null);
      if (!items) {
        // Not answered: ask again next time.
        for (const h of chunk) asked.delete(`${serverId}|${h}`);
        continue;
      }
      for (const it of items) {
        if (!it || typeof it.addr !== "string" || it.error) continue;
        const conv = typeof it.conversationId === "string" ? it.conversationId.trim() : "";
        if (conv) note(serverId, it.addr, conv);
      }
    }
  } catch {
    /* the next write asks again */
  }
}

/** Tests only. */
export function __setHomeBadgeDepsForTests(next: Partial<EnsureDeps> | null): void {
  asked.clear();
  ensureDeps = next ? { ...defaultEnsure, ...next } : defaultEnsure;
}
