import { addPluginListener, invoke, isTauri } from "@tauri-apps/api/core";
import { onServerForget, onServerLeave, useServersStore } from "../stores/servers";
import { subdomainOfServerUrl } from "./avatarCache";
import { serversForPush } from "./hostedZones";
import { badgeKeyOf, normalizeBadgeKey, onBadgeKeyChange } from "./badgeKeys";
import { PUSH_PLUGIN, pushAvailability, type Availability } from "./pushAvailability";
import { chatCount, homeScopeWord, type HomeScopeWord } from "./chatCounts";

// App-icon badge totals — iOS (K2 0.46.1 contract; dormant until it lands).
//
// The badge is the sum of each server's `unreadTotal` (unmuted unread +
// all waiting), kept natively in the App Group (`K2BadgeStore.swift`,
// shared by the k2-push plugin and the Notification Service Extension):
//   <AppGroup>/badges/totals.json
//     {"version":1,"servers":{"<key>":{"unread","waiting","at"}}}
// Writers: the NSE (alert pushes carrying totals), the plugin (silent
// `{kind:"badge"}` pushes) and this module (live frames, list fetches,
// app open, server removed / signed out). Servers never send `aps.badge`:
// with several servers on one phone only the phone can sum.
//
// Key = the server's `badgeKey` (K2 0.46.1, `./badgeKeys`) when known, else
// its tunnel label (`<label>.k2.dev`, lowercased; the same rule as the
// avatar cache). The badgeKey is per person per server, so two logins on
// one host no longer share (and overwrite) one entry; the owner token and
// an owner-linked login share one key, so they share one entry. The NSE and
// the silent handler pick the same way: the push's `badgeKey`, else its
// `subdomain`. When a server's badgeKey becomes known (or changes), the
// entry under its old key (tunnel label or previous badgeKey) is cleared
// and the next update writes the new one. Servers on any other host never
// get a push with a subdomain, so they are skipped.
//
// Home only (the owner's rule: the badge counts what Home shows): a server
// may carry a Home `scope` (`zen/homeBadge`): its Home agents' handles and
// conversations, and the ones counted now. Native then counts that server's
// Home chats, one each, never its `unreadTotal` (every message in every
// Thread there, which reached the thousands). `scope: null` = count the
// server's total (no Home groups); absent = as stored.
//
// The server's own count (K5 0.47.7 `home-badge-chats-v1`, `./chatCounts`):
// a server that lists the key gets `chats: {homeChats, homeScope}` on each
// write (the server's number, moved by what changed here since), and native
// counts `homeChats` (+ Home chat's count, + tickets when on) for it, with
// one exception: `homeScope` "all" (the server doesn't keep the Home) and a
// Home scope from the phone, where the phone's Home narrows it as before
// (`zen/serverChats` explains). Pushes from that server update the number
// (the NSE and the silent handler, `K2BadgeStore.swift`). `chats: null` =
// the phone's own rule (no key); absent = as stored.
//
// Signed-in servers only (`pruneBadgeTotals`, on every return to the app):
// native keeps only the signed-in servers' keys and ignores pushes under
// any other (a signed-out server, an old badgeKey, a label left from before
// the badgeKey was learned), so a stale entry can't hold the badge up. A
// server that can't be reached keeps its last entry: one per key, never
// added again.
//
// Best-effort and quiet: updates are coalesced on a short timer (last
// value per server wins), everything is a no-op unless the push plugin is
// available on iOS, and nothing here throws into callers. Not wired to
// any unread UI yet — callers come with K2's unread contract.

export type ServerTotals = {
  unread: number;
  waiting: number;
  at: number;
  /** "home": the badge counts this server's Home chats (`counted`);
   *  "chats": the server's own count (`homeChats`). */
  mode?: "home" | "server" | "chats";
  /** What this server adds to the badge now. */
  counted?: number;
  home?: number;
  tickets?: number;
  /** The server's own count (`home-badge-chats-v1`), when it keeps one. */
  homeChats?: number;
  homeScope?: HomeScopeWord;
};

/** One server's Home chats for the badge (native `K2BadgeStore.HomeScope`). */
export type HomeBadgeScope = {
  /** The Home agents' overlay handles on that server (lowercased). */
  addrs: string[];
  /** Their conversation ids, as known. */
  convs: string[];
  /** The Home chats counted now (conversation ids). */
  unread: string[];
  /** Epoch ms of the last full unread summary. */
  asOf: number;
  /** Chats this app saw after `asOf`: conversation id → epoch ms. */
  fresh?: Record<string, number>;
};

/** One queued write: totals, and how the Home scope changes. */
type PendingSet = {
  unread: number;
  waiting?: number;
  home?: number;
  /** undefined = keep; null = the server's total; else Home. */
  scope?: HomeBadgeScope | null;
  /** Tickets waiting on an answer there (`zen/badgeTickets`). */
  tickets?: number;
  /** Settings → Notifications: tickets count toward the badge. */
  ticketsOn?: boolean;
  /** undefined = keep; null = the phone's own rule; else the server's
   *  count (`home-badge-chats-v1`). */
  chats?: ServerChatsWrite | null;
};

/** A server's own count of the badge's chats, for native. */
export type ServerChatsWrite = { homeChats: number; homeScope: HomeScopeWord };

export type BadgeTotals = {
  available: boolean;
  sum: number;
  /** Tickets count toward the badge (Settings → Notifications). */
  ticketsOn?: boolean;
  version: number;
  servers: Record<string, ServerTotals>;
  reason?: string | null;
};

/** Received pushes for one server on one local day. */
export type BadgeDayCount = { silent: number; alert: number; lastAt?: number };

/** `<AppGroup>/badges/received.json`: `days["YYYY-MM-DD"][subdomain]`
 *  (diagnostics stay per tunnel label, whatever the totals key). */
export type BadgeDiagnostics = {
  available: boolean;
  version: number;
  days: Record<string, Record<string, BadgeDayCount>>;
  reason?: string | null;
};

/** The plugin's `badgeTotals` event, plus the saved server it belongs to. */
export type BadgeTotalsEvent = {
  /** The push's tunnel label ("" when it carried none). */
  subdomain: string;
  /** The push's `badgeKey` (K2 0.46.1), or null (an older daemon). */
  badgeKey: string | null;
  unread: number;
  waiting: number | null;
  sum: number;
  serverId: string | null;
};

type SumResult = { available: boolean; sum?: number; reason?: string | null };
type Listener = { unregister: () => Promise<void> | void };

/** How long a queued update waits for more before it is sent. */
export const BADGE_FLUSH_MS = 250;

type Deps = {
  /** Cheap synchronous gate; false = do nothing at all. */
  enabled: () => boolean;
  availability: () => Promise<Availability>;
  call: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  listen: (event: string, cb: (payload: unknown) => void) => Promise<Listener>;
  servers: () => { id: string; url: string }[];
  /** Is this saved server signed in here (a token)? Null = not known yet
   *  (the servers store hasn't hydrated): never prune then. */
  signedIn: () => ((serverId: string) => boolean) | null;
  /** A saved server's learned badgeKey (`./badgeKeys`). */
  badgeKeyOf: (serverId: string) => string | null;
  onBadgeKeyChange: (
    fn: (serverId: string, next: string | null, prev: string | null) => void
  ) => () => void;
  onForget: (fn: (serverId: string) => void) => () => void;
  onLeave: (fn: (server: { id: string; url: string }) => void) => () => void;
  flushMs: number;
};

const defaultDeps: Deps = {
  enabled: () => {
    try {
      return isTauri();
    } catch {
      return false;
    }
  },
  availability: pushAvailability,
  call: (cmd, args) => invoke(`plugin:${PUSH_PLUGIN}|${cmd}`, args),
  listen: (event, cb) => addPluginListener(PUSH_PLUGIN, event, cb),
  servers: () => useServersStore.getState().servers,
  signedIn: () => {
    const s = useServersStore.getState() as { hydrated?: boolean; tokens?: Record<string, string> };
    if (!s.hydrated) return null;
    const tokens = s.tokens ?? {};
    return (id) => (tokens[id] ?? "").length > 0;
  },
  badgeKeyOf: (serverId) => badgeKeyOf(serverId),
  onBadgeKeyChange: (fn) => onBadgeKeyChange(fn),
  onForget: (fn) => onServerForget((id) => fn(id)),
  onLeave: (fn) => onServerLeave((server) => fn(server)),
  flushMs: BADGE_FLUSH_MS,
};

let deps: Deps = defaultDeps;

/** store key → totals to set, or null = clear (last one wins). */
const pending = new Map<string, PendingSet | null>();
/** Keep only these keys, after the queued writes (`pruneBadgeTotals`). */
let pendingKeep: string[] | null = null;
/** store key → the last write sent and when: the same write again within
 *  `BADGE_SAME_WRITE_MS` is skipped (the lists learn addrs row by row). */
const lastSent = new Map<string, { json: string; at: number }>();
/** A repeat of the same write is sent again after this long anyway. */
export const BADGE_SAME_WRITE_MS = 30_000;
/** server id → the store key it last wrote this session. */
const lastKey = new Map<string, string>();
let timer: ReturnType<typeof setTimeout> | null = null;
let flushing: Promise<void> | null = null;
/** Native said no (not iOS, no App Group): stop for the session. */
let disabled = false;
let hooksInstalled: (() => void) | null = null;

/** A non-negative integer, or null. */
function count(v: unknown): number | null {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0) return null;
  return Math.floor(n);
}

function subdomainOfServer(serverId: string): string | null {
  const url = deps.servers().find((s) => s.id === serverId)?.url;
  return subdomainOfServerUrl(url);
}

/** A saved server's App Group key: its badgeKey when known, else its
 *  tunnel label. Null for a server off the hosted zones (or an unknown id). */
export function badgeStoreKey(serverId: string): string | null {
  const sub = subdomainOfServer(serverId);
  if (!sub) return null;
  return deps.badgeKeyOf(serverId) ?? sub;
}

/** Does a saved server other than `serverId` write under `key`? */
function keyInUseByOther(key: string, serverId: string): boolean {
  return deps.servers().some((s) => s.id !== serverId && badgeStoreKey(s.id) === key);
}

/** Keys `serverId` may have written before that are not `key` now: its
 *  previous key this session and, once it has a badgeKey, its tunnel
 *  label. A key another saved server still writes is kept. */
function staleKeys(serverId: string, key: string, sub: string): string[] {
  const out = new Set<string>();
  const prev = lastKey.get(serverId);
  if (prev) out.add(prev);
  out.add(sub);
  out.delete(key);
  return [...out].filter((k) => !keyInUseByOther(k, serverId));
}

/** Clear everything `serverId` may have written (its key, its tunnel
 *  label, its previous key), except keys another saved server writes. */
function clearKeysOf(serverId: string, sub: string): void {
  const key = deps.badgeKeyOf(serverId) ?? sub;
  for (const k of [key, ...staleKeys(serverId, key, sub)]) {
    if (!keyInUseByOther(k, serverId)) enqueue(k, null);
  }
  lastKey.delete(serverId);
}

/** True when badge totals work here: Tauri, push available, iOS. */
export async function badgeTotalsSupported(): Promise<boolean> {
  try {
    if (disabled || !deps.enabled()) return false;
    const a = await deps.availability();
    return a.available && a.platform === "ios";
  } catch {
    return false;
  }
}

function enqueue(sub: string, value: PendingSet | null): void {
  pending.set(sub, value);
  arm();
}

function arm(): void {
  if (!timer) {
    timer = setTimeout(() => {
      timer = null;
      void flushBadgeTotals();
    }, deps.flushMs);
  }
}

/** One server's totals (a live frame, a list fetch, app open). Coalesced;
 *  `waiting` / `home` omitted keep the stored values. `scope`: that
 *  server's Home chats (the badge counts them, not `unread`); null = count
 *  `unread`; omitted = as stored. `chats`: the server's own count
 *  (`home-badge-chats-v1`); null = the phone's rule; omitted, or numbers
 *  out of bounds = as stored. Never throws. */
export function setServerTotals(
  serverId: string,
  totals: {
    unread: unknown;
    waiting?: unknown;
    home?: unknown;
    scope?: HomeBadgeScope | null;
    chats?: { homeChats: unknown; homeScope: unknown } | null;
    tickets?: unknown;
    ticketsOn?: boolean;
  }
): void {
  try {
    if (disabled || !deps.enabled()) return;
    const sub = subdomainOfServer(serverId);
    if (!sub) return;
    const unread = count(totals.unread);
    if (unread === null) return;
    const waiting = count(totals.waiting);
    const home = count(totals.home);
    const key = deps.badgeKeyOf(serverId) ?? sub;
    // First write this session, or the key moved (badgeKey learned or
    // changed): drop what this server stored under its old key.
    if (lastKey.get(serverId) !== key) {
      for (const k of staleKeys(serverId, key, sub)) enqueue(k, null);
      lastKey.set(serverId, key);
    }
    const value: PendingSet = { unread };
    if (waiting !== null) value.waiting = waiting;
    if (home !== null) value.home = home;
    if (totals.scope !== undefined) value.scope = totals.scope;
    if (totals.chats === null) value.chats = null;
    else if (totals.chats) {
      const homeChats = chatCount(totals.chats.homeChats);
      const homeScope = homeScopeWord(totals.chats.homeScope);
      if (homeChats !== null && homeScope !== null) value.chats = { homeChats, homeScope };
    }
    const tickets = count(totals.tickets);
    if (tickets !== null) value.tickets = tickets;
    if (typeof totals.ticketsOn === "boolean") value.ticketsOn = totals.ticketsOn;
    enqueue(key, value);
  } catch (e) {
    console.warn("[badge] set skipped:", e);
  }
}

/** Native's args for one write. */
function setArgs(key: string, v: PendingSet): Record<string, unknown> {
  const args: Record<string, unknown> = { key, unread: v.unread };
  if (v.waiting !== undefined) args.waiting = v.waiting;
  if (v.home !== undefined) args.home = v.home;
  if (v.scope === null) args.mode = "server";
  else if (v.scope) {
    args.mode = "home";
    args.scope = v.scope;
  }
  if (v.chats === null) args.chatsMode = "phone";
  else if (v.chats) {
    args.chatsMode = "server";
    args.homeChats = v.chats.homeChats;
    args.homeScope = v.chats.homeScope;
  }
  if (v.tickets !== undefined) args.tickets = v.tickets;
  if (v.ticketsOn !== undefined) args.ticketsOn = v.ticketsOn;
  return args;
}

/** The store keys of the signed-in saved servers (null: not known yet). */
export function liveBadgeKeys(): string[] | null {
  const signedIn = deps.signedIn();
  if (!signedIn) return null;
  const keys = new Set<string>();
  for (const s of deps.servers()) {
    if (!signedIn(s.id)) continue;
    const k = badgeStoreKey(s.id);
    if (k) keys.add(k);
  }
  return [...keys];
}

/** Keep only the signed-in servers' entries (every return to the app):
 *  a signed-out or removed server, an old badgeKey, or a label left from
 *  before the badgeKey was learned no longer holds the badge up, and
 *  pushes under those keys stop counting. Skipped until the servers store
 *  has hydrated; with nobody signed in, every entry goes.
 *  Coalesced; runs after the queued writes. Never throws. */
export function pruneBadgeTotals(): void {
  try {
    if (disabled || !deps.enabled()) return;
    // Not loaded yet: nothing is known, so nothing is dropped. Loaded with
    // nobody signed in: every entry goes, and no push counts.
    const keep = liveBadgeKeys();
    if (!keep) return;
    pendingKeep = keep;
    arm();
  } catch (e) {
    console.warn("[badge] prune skipped:", e);
  }
}

/** Drop a server's totals (removed / signed out). Coalesced. Never throws. */
export function clearServerTotals(serverId: string): void {
  try {
    if (disabled || !deps.enabled()) return;
    const sub = subdomainOfServer(serverId);
    if (sub) clearKeysOf(serverId, sub);
  } catch (e) {
    console.warn("[badge] clear skipped:", e);
  }
}

/** Same, for a server signed out of or being removed (by its URL: the
 *  entry may already be gone from the store). */
export function clearServerTotalsForServer(server: { id: string; url: string }): void {
  try {
    if (disabled || !deps.enabled()) return;
    const sub = subdomainOfServerUrl(server.url);
    if (sub) clearKeysOf(server.id, sub);
  } catch (e) {
    console.warn("[badge] clear skipped:", e);
  }
}

/** Send what is queued now (the timer calls this). Concurrent calls share
 *  one run. Never throws. */
export function flushBadgeTotals(): Promise<void> {
  if (flushing) return flushing;
  flushing = (async () => {
    try {
      if (!pending.size && !pendingKeep) return;
      if (!(await badgeTotalsSupported())) {
        disabled = true;
        pending.clear();
        pendingKeep = null;
        return;
      }
      while ((pending.size || pendingKeep) && !disabled) {
        let res: SumResult;
        if (!pending.size && pendingKeep) {
          const keep = pendingKeep;
          pendingKeep = null;
          for (const k of [...lastSent.keys()]) if (!keep.includes(k)) lastSent.delete(k);
          try {
            res = await deps.call<SumResult>("clear_server_totals", { keep });
          } catch (e) {
            console.warn("[badge] prune failed:", e);
            continue;
          }
          if (res && res.available === false) disabled = true;
          continue;
        }
        const [key, value] = pending.entries().next().value as [string, PendingSet | null];
        pending.delete(key);
        const args = value ? setArgs(key, value) : null;
        const json = args ? JSON.stringify(args) : "";
        const prev = lastSent.get(key);
        if (args && prev && prev.json === json && Date.now() - prev.at < BADGE_SAME_WRITE_MS) continue;
        lastSent.delete(key);
        try {
          res = args
            ? await deps.call<SumResult>("set_server_totals", args)
            : await deps.call<SumResult>("clear_server_totals", { key });
        } catch (e) {
          // Plugin error: drop it; the next frame / list load sends again
          // (not held back as "the same write").
          console.warn("[badge] totals call failed:", e);
          continue;
        }
        // Only a write native took counts as sent.
        if (args && res?.available !== false) lastSent.set(key, { json, at: Date.now() });
        if (res && res.available === false) {
          disabled = true;
          pending.clear();
          pendingKeep = null;
          if (res.reason) console.info("[badge] badge totals off:", res.reason);
        }
      }
    } catch (e) {
      console.warn("[badge] flush skipped:", e);
    } finally {
      flushing = null;
    }
  })();
  return flushing;
}

/** The native store and its sum; null when unsupported or on error. */
export async function getBadgeTotals(): Promise<BadgeTotals | null> {
  try {
    if (!(await badgeTotalsSupported())) return null;
    const t = await deps.call<BadgeTotals>("get_badge_totals");
    return t?.available ? t : null;
  } catch {
    return null;
  }
}

/** Received-push counters (delivery diagnostics); null when unsupported. */
export async function getBadgeDiagnostics(): Promise<BadgeDiagnostics | null> {
  try {
    if (!(await badgeTotalsSupported())) return null;
    const d = await deps.call<BadgeDiagnostics>("get_badge_diagnostics");
    return d?.available ? d : null;
  } catch {
    return null;
  }
}

/** Local `YYYY-MM-DD` (the native side keys days the same way). */
export function localDayKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export type BadgeDiagnosticsSummary = {
  today: { silent: number; alert: number };
  week: { silent: number; alert: number };
  /** Epoch ms of the newest received push within the kept days, or null. */
  lastAt: number | null;
};

/** One server's counts: today, the last 7 local days (today included),
 *  and the last-received time. Pure. */
export function summarizeBadgeDiagnostics(
  diag: Pick<BadgeDiagnostics, "days"> | null | undefined,
  subdomain: string,
  now: Date = new Date()
): BadgeDiagnosticsSummary {
  const out: BadgeDiagnosticsSummary = {
    today: { silent: 0, alert: 0 },
    week: { silent: 0, alert: 0 },
    lastAt: null,
  };
  const days = diag?.days ?? {};
  const sub = subdomain.toLowerCase();
  const todayKey = localDayKey(now);
  const week = new Set<string>();
  for (let i = 0; i < 7; i++) {
    week.add(localDayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - i)));
  }
  for (const [day, servers] of Object.entries(days)) {
    const c = servers?.[sub];
    if (!c) continue;
    const silent = count(c.silent) ?? 0;
    const alert = count(c.alert) ?? 0;
    if (day === todayKey) out.today = { silent, alert };
    if (week.has(day)) {
      out.week.silent += silent;
      out.week.alert += alert;
    }
    const at = count(c.lastAt);
    if (at !== null && (out.lastAt === null || at > out.lastAt)) out.lastAt = at;
  }
  return out;
}

/** Which saved server a `badgeTotals` event is about: the server on the
 *  push's host whose learned badgeKey equals the push's; else (no key, or
 *  not learned yet) by tunnel label, preferring a login whose key is not
 *  known yet. The host: its `subdomain` in any hosted zone, or exactly its
 *  `fqdn` when that is the subdomain's own label in a hosted zone
 *  (`lib/hostedZones` `serversForPush`). No subdomain: by badgeKey alone
 *  (only a refresh hint). Pure. */
export function serverForBadgeEvent(
  ev: { subdomain: string; badgeKey: string | null; fqdn?: string | null },
  servers: { id: string; url: string }[],
  keyOf: (serverId: string) => string | null
): string | null {
  const sub = ev.subdomain.toLowerCase();
  const named = !!sub;
  const onHost = named ? serversForPush(servers, { subdomain: sub, fqdn: ev.fqdn }) : servers;
  if (ev.badgeKey) {
    const hit = onHost.find((s) => keyOf(s.id) === ev.badgeKey);
    if (hit) return hit.id;
  }
  if (!named) return null;
  const unlearned = ev.badgeKey ? onHost.find((s) => !keyOf(s.id)) : undefined;
  return (unlearned ?? onHost[0])?.id ?? null;
}

/** Subscribe to the plugin's `badgeTotals` event (a silent badge push, or
 *  an alert push while the app is open). Resolves to the remover; a no-op
 *  remover when unsupported. Never throws. */
export async function onBadgeTotals(cb: (e: BadgeTotalsEvent) => void): Promise<() => void> {
  try {
    if (!(await badgeTotalsSupported())) return () => {};
    const l = await deps.listen("badgeTotals", (raw) => {
      const p = (raw ?? {}) as Record<string, unknown>;
      const subdomain = typeof p.subdomain === "string" ? p.subdomain.trim().toLowerCase() : "";
      const fqdn = typeof p.fqdn === "string" ? p.fqdn : null;
      const badgeKey = normalizeBadgeKey(p.badgeKey);
      const unread = count(p.unread);
      if ((!subdomain && !badgeKey) || unread === null) return;
      const serverId = serverForBadgeEvent({ subdomain, badgeKey, fqdn }, deps.servers(), deps.badgeKeyOf);
      try {
        cb({
          subdomain,
          badgeKey,
          unread,
          waiting: count(p.waiting),
          sum: count(p.sum) ?? 0,
          serverId,
        });
      } catch (e) {
        console.warn("[badge] listener failed:", e);
      }
    });
    return () => void Promise.resolve(l.unregister()).catch(() => {});
  } catch {
    return () => {};
  }
}

/** After a server is forgotten (removed, or its address now points at a
 *  different host): clear every stored key no saved server writes now. */
async function clearForgotten(): Promise<void> {
  const t = await getBadgeTotals();
  if (!t) return;
  const live = new Set(deps.servers().map((s) => badgeStoreKey(s.id)));
  for (const key of Object.keys(t.servers ?? {})) {
    if (!live.has(key)) enqueue(key, null);
  }
}

/** Clear totals when a server is signed out of or removed. Idempotent;
 *  returns the remover. Mounted once by <PushBridge/>. */
export function installBadgeServerHooks(): () => void {
  if (hooksInstalled) return hooksInstalled;
  const offLeave = deps.onLeave((server) => clearServerTotalsForServer(server));
  const offForget = deps.onForget((serverId) => {
    lastKey.delete(serverId);
    if (disabled || !deps.enabled()) return;
    void clearForgotten().catch(() => {});
  });
  // A badgeKey replaced or forgotten: drop the entry under the old one
  // (unless another saved server writes it). A first-learned key moves
  // off the tunnel label on the next `setServerTotals`.
  const offKey = deps.onBadgeKeyChange((serverId, next, prev) => {
    try {
      if (!prev || prev === next || disabled || !deps.enabled()) return;
      if (!keyInUseByOther(prev, serverId)) enqueue(prev, null);
      if (lastKey.get(serverId) === prev) lastKey.delete(serverId);
    } catch (e) {
      console.warn("[badge] key change skipped:", e);
    }
  });
  const off = () => {
    offLeave();
    offForget();
    offKey();
    if (hooksInstalled === off) hooksInstalled = null;
  };
  hooksInstalled = off;
  return off;
}

/** Tests only: swap the platform edges and forget all state. */
export function __setBadgeTotalsDepsForTests(next: Partial<Deps> | null): void {
  if (timer) clearTimeout(timer);
  timer = null;
  flushing = null;
  disabled = false;
  pending.clear();
  pendingKeep = null;
  lastSent.clear();
  lastKey.clear();
  hooksInstalled?.();
  hooksInstalled = null;
  deps = next ? { ...defaultDeps, ...next } : defaultDeps;
}

/** Tests only: what is waiting for the next flush. */
export function __pendingBadgeTotalsForTests(): Record<string, PendingSet | null> {
  return Object.fromEntries(pending);
}
