// People arrivals on the phone (K2 0.46.16 `homes-people-group-v1`; brief
// "new people who message you land in Home's People group"). The daemon
// lands a DM in People only on the server where it happened, and only for
// a person who syncs Homes there. This covers the rest from what the phone
// already reads: every signed-in server's Home chat summary.
//
//   - An arrival: a DM in a server's summary whose other person (`with`, a
//     person's ext, never this login's own) has sent something we can see:
//     the DM is unread or badged. The summary doesn't say who wrote what,
//     so "they sent at least one message" stands in for the daemon's
//     `dm_sent` from the other side; a DM the owner opened and nobody
//     answered never lands.
//   - Its row: the Add to Home picker's own builder (`personRow`, address
//     `<ext>::<box id>`), so the rows match the daemon's and every
//     device's. A server whose box id isn't known yet waits (a host-key
//     address would be a second identity).
//   - Landing (`useHomesStore.landPeople`): skipped when any group holds a
//     person row for it, live or removed (a tombstone); else on the end of
//     People. A normal Home edit: with a Home server it goes up through the
//     sync outbox, like Add to Home.
//   - No Home server: always, into the local Homes; People is made here
//     when missing (same id as the daemon's).
//   - A Home server: only once a pull has finished this session (so the
//     other devices' removals and the daemon's own landings are here), and
//     never while a run is going. A Home server with the feature seeds
//     People itself: this phone never makes one then (it waits for the
//     pull); one without it gets ours, same id.
//
// Channels are not landed here: the summary can't tell a channel you were
// added to from one you joined or made (follow-up).

import { isPersonExt, personRow } from "./homeChatRows";
import { useHomeChatRowsStore, type HomeChatServerState } from "./homeChatRowsStore";
import { useHomesStore, type HomeRow } from "../homes";
import { boxIdForSaved, useHomeServerIds } from "../homeServerIds";
import { useHomesSyncStore, type HomesSyncStatus } from "../homesSync";
import { useServersStore } from "../../stores/servers";

/** Did the other person send something in this DM (that we can see)? */
export function peerHasSent(c: { unread: boolean; badge: { kind: string } }): boolean {
  return c.unread || c.badge.kind !== "none";
}

/** One server's arrivals: person rows (`<ext>::<host>`) for the DMs the
 *  other person wrote in. Empty until its summary and people are read. */
export function dmArrivals(chat: Pick<HomeChatServerState, "summary" | "people"> | null | undefined, host: string | null): HomeRow[] {
  if (!chat?.summary || !chat.people || !host) return [];
  const me = chat.people.me.ext.trim().toLowerCase();
  const out: HomeRow[] = [];
  for (const c of chat.summary.convs) {
    if (c.kind !== "dm" || !c.with || !peerHasSent(c)) continue;
    const ext = c.with.trim().toLowerCase();
    if (!isPersonExt(ext) || ext === me) continue;
    const p = chat.people.people.find((x) => x.ext.trim().toLowerCase() === ext);
    const row = personRow({ ext, displayName: p?.displayName || p?.username || "" }, host);
    if (row) out.push(row);
  }
  return out;
}

export interface ArrivalSyncLook {
  serverId: string | null;
  status: HomesSyncStatus;
  pulledAt: number | null;
  peopleFeature: boolean | null;
}

/** May arrivals land now, and may this phone make People? */
export function arrivalGate(sync: ArrivalSyncLook): { go: boolean; mayCreate: boolean } {
  if (!sync.serverId) return { go: true, mayCreate: true };
  const go = sync.pulledAt !== null && sync.status !== "syncing";
  return { go, mayCreate: sync.peopleFeature !== true };
}

/** Every signed-in server's arrivals, by `byServer` (saved id → its Home
 *  chat state) and `hostOf` (saved id → box id, or null). */
export function allArrivals(
  byServer: Readonly<Record<string, HomeChatServerState | undefined>>,
  hostOf: (serverId: string) => string | null
): HomeRow[] {
  const out: HomeRow[] = [];
  for (const [id, chat] of Object.entries(byServer)) out.push(...dmArrivals(chat, hostOf(id)));
  return out;
}

/** One pass over what the phone knows now. The addresses that landed. */
export function landPeopleArrivalsNow(): string[] {
  const gate = arrivalGate(useHomesSyncStore.getState());
  if (!gate.go) return [];
  const saved = new Set(useServersStore.getState().servers.map((s) => s.id));
  const byServer = useHomeChatRowsStore.getState().byServer;
  const rows = allArrivals(byServer, (id) => (saved.has(id) ? boxIdForSaved(id) : null));
  if (rows.length === 0) return [];
  return useHomesStore.getState().landPeople(rows, { mayCreate: gate.mayCreate });
}

export const ARRIVALS_DEBOUNCE_MS = 400;

let stops: Array<() => void> = [];

/** Install once (App): land arrivals whenever a summary, the sync state or
 *  a box id changes. Returns the remover. */
export function startPeopleArrivals(): () => void {
  if (stops.length > 0) return stopPeopleArrivals;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const soon = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      try {
        landPeopleArrivalsNow();
      } catch {
        /* never breaks Home */
      }
    }, ARRIVALS_DEBOUNCE_MS);
  };
  stops = [
    useHomeChatRowsStore.subscribe((s, p) => (s.byServer !== p.byServer ? soon() : undefined)),
    useHomesSyncStore.subscribe((s, p) =>
      s.pulledAt !== p.pulledAt || s.status !== p.status || s.serverId !== p.serverId || s.peopleFeature !== p.peopleFeature ? soon() : undefined
    ),
    useHomeServerIds.subscribe((s, p) => (s.bySaved !== p.bySaved ? soon() : undefined)),
    () => {
      if (timer) clearTimeout(timer);
      timer = null;
    },
  ];
  soon();
  return stopPeopleArrivals;
}

export function stopPeopleArrivals(): void {
  for (const s of stops.splice(0)) s();
}
