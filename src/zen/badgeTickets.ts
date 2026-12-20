import { create } from "zustand";
import { FEATURE_TICKETS_BADGE_ME, fetchTicketWaitingCount } from "../api/feedback";
import { scopeFor } from "../api/scope";
import { loginOf, onLoginEnd, stillLogin } from "../stores/serverLogin";

// Tickets on the app icon's count (the owner, 12-19: "I don't know if we
// should count tickets towards the total number of notifications at all.
// Let's switch that off in settings, and let people turn it back on").
//
// Settings → Notifications, this phone only:
//   - "Include tickets in the app icon's count", off by default;
//   - under it, while that is on, "Only tickets assigned to me".
// A ticket here is a Tickets-screen ticket waiting on an answer (waiting or
// needs discussion: the server's `waiting-count`, the Tickets header's
// statuses). A card waiting in a chat (a question, a secret, a permission)
// is not a ticket: it counts with its Home chat, as the chat shows it.
//
// Each signed-in server's count is read from the server (`waiting-count`,
// `?me=1` for only mine) and rides every badge write with the switch
// (`ticketsOn`), which native keeps in the App Group, so the notification
// extension follows it too. Only mine on a server without
// `tickets-badge-me` counts nothing there (it could only count them all).

export const BADGE_TICKETS_KEY = "k2.badge.tickets.v1";

export type BadgeTicketsMode = "off" | "all" | "mine";

type Saved = { include: boolean; onlyMine: boolean };

export function loadBadgeTickets(): Saved {
  try {
    const raw = localStorage.getItem(BADGE_TICKETS_KEY);
    const o = raw ? (JSON.parse(raw) as Partial<Saved>) : null;
    return { include: o?.include === true, onlyMine: o?.onlyMine === true };
  } catch {
    return { include: false, onlyMine: false };
  }
}

function save(v: Saved): void {
  try {
    localStorage.setItem(BADGE_TICKETS_KEY, JSON.stringify(v));
  } catch {
    /* the choice lasts this session */
  }
}

export function modeOf(v: Saved): BadgeTicketsMode {
  return !v.include ? "off" : v.onlyMine ? "mine" : "all";
}

type Store = Saved & {
  setInclude: (on: boolean) => void;
  setOnlyMine: (on: boolean) => void;
};

export const useBadgeTicketsStore = create<Store>((set, get) => ({
  ...loadBadgeTickets(),
  setInclude: (include) => {
    const next = { include, onlyMine: get().onlyMine };
    save(next);
    set({ include });
  },
  setOnlyMine: (onlyMine) => {
    const next = { include: get().include, onlyMine };
    save(next);
    set({ onlyMine });
  },
}));

export function badgeTicketsMode(): BadgeTicketsMode {
  return modeOf(useBadgeTicketsStore.getState());
}

// ─── Each server's count ───

/** serverId → the counts read so far, and whose login they are (a count
 *  is that person's: another login on the same server never sees it). */
const counts = new Map<string, { user: string; all?: number; mine?: number }>();

/** What `serverId` adds under `mode` now (0 when off, not read yet, or
 *  read for another login). */
export function ticketCountFor(serverId: string, mode: BadgeTicketsMode = badgeTicketsMode()): number {
  if (mode === "off") return 0;
  const c = counts.get(serverId);
  const now = loginOf(serverId);
  if (!c || !now.token || c.user !== now.user) return 0;
  return c[mode] ?? 0;
}

type Deps = {
  supportsMine: (serverId: string) => boolean;
  fetch: (serverId: string, mine: boolean) => Promise<number>;
};

const defaultDeps: Deps = {
  supportsMine: (serverId) => {
    try {
      return scopeFor(serverId).supports(FEATURE_TICKETS_BADGE_ME);
    } catch {
      return false;
    }
  },
  fetch: (serverId, mine) => fetchTicketWaitingCount(scopeFor(serverId), mine),
};
let deps: Deps = defaultDeps;

/** Read `serverId`'s count for `mode` (nothing when off). True when it
 *  changed. A failed read keeps the last count. Never throws. */
export async function refreshTicketCount(
  serverId: string,
  mode: BadgeTicketsMode = badgeTicketsMode()
): Promise<boolean> {
  if (mode === "off") return false;
  // Signed in now, and the same login when the answer lands: a late answer
  // for a login that ended or changed is dropped.
  const login = loginOf(serverId);
  if (!login.token) return false;
  try {
    const mine = mode === "mine";
    const n = mine && !deps.supportsMine(serverId) ? 0 : await deps.fetch(serverId, mine);
    if (!stillLogin(serverId, login)) return false;
    const held = counts.get(serverId);
    const cur = held && held.user === login.user ? held : { user: login.user };
    if (cur === held && cur[mode] === n) return false;
    counts.set(serverId, { ...cur, [mode]: n });
    return true;
  } catch {
    return false;
  }
}

export function forgetTicketCount(serverId: string): void {
  counts.delete(serverId);
}

// Signing out, or another login on the same server: its counts go at once.
onLoginEnd(forgetTicketCount);

/** Tests only. */
export function __setBadgeTicketsDepsForTests(next: Partial<Deps> | null): void {
  counts.clear();
  deps = next ? { ...defaultDeps, ...next } : defaultDeps;
}
