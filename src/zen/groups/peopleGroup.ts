// The People group (K2 0.46.16 `homes-people-group-v1`; spec
// `k2-design/.k2/prds/home-people-group-spec.md`; the daemon's rules in
// `k2-core/src/homes_sync.rs` `ensure_people_group` / `seed_people` /
// `land_arrival`). Pure: no storage, no clock.
//
//   - One built-in group with the fixed id `people`, named "People", the
//     chat icon `message-circle`, after every other group, stamped
//     `updatedAt: 1` so any device's rename, icon or move wins. The wire
//     marks it `builtin: "people"`, but the server derives that from the
//     id: this phone never sends `builtin`. A phone that makes it itself
//     (no Home sync, or a Home server without the feature) uses the SAME id,
//     so a later sync is last-writer-wins on one group, never a second one.
//   - It can't be deleted ("The People group can’t be deleted.").
//   - Arrivals: a person who has ANY row for that address (kind `person`)
//     in ANY group, live or a tombstone, is left alone, and existing rows
//     never move. Otherwise a person row goes on the END of People.

import type { Home, HomeRow } from "../homes";
import type { Tombstone } from "../homesMerge";
import { compareOrder, isValidOrder, orderBetween } from "../fracIndex";

/** `/boot-status` feature key: the server seeds People and lands arrivals. */
export const PEOPLE_FEATURE = "homes-people-group-v1";
/** The People group's fixed id (the same on every device and server). */
export const PEOPLE_ID = "people";
/** Its seeded name. */
export const PEOPLE_NAME = "People";
/** Its default icon (the group icon picker's chat bubble). */
export const PEOPLE_ICON = "message-circle";
/** Its seed stamp: lower than any device's, so any edit wins. */
export const PEOPLE_SEED_UPDATED_AT = 1;
/** Beside its disabled Delete (spec copy, curly apostrophe). */
export const PEOPLE_DELETE_TEXT = "The People group can’t be deleted.";

/** Is this the built-in People group (by id: a rename keeps it)? */
export function isPeopleGroup(h: { id: string } | null | undefined): boolean {
  return !!h && h.id === PEOPLE_ID;
}

/** The seed stamp for a People group this phone makes: 1, or one above a
 *  tombstone it holds for that id (an older build's), like the server. */
export function peopleSeedStamp(tombstones: readonly Tombstone[]): number {
  const t = tombstones.find((x) => x.kind === "home" && x.id === PEOPLE_ID);
  return t ? Math.max(PEOPLE_SEED_UPDATED_AT, t.updatedAt + 1) : PEOPLE_SEED_UPDATED_AT;
}

type Canon = (address: string) => string;
const same: Canon = (a) => a.trim().toLowerCase();

/** Does any group hold a person row for `address` (live), or a person-row
 *  tombstone for it (removed)? Both sides compared in canonical form (host
 *  key or box id). */
export function hasPersonRow(
  homes: readonly Home[],
  tombstones: readonly Tombstone[],
  address: string,
  canon: Canon = same
): boolean {
  const want = canon(address);
  for (const h of homes) {
    for (const r of h.rows) if (r.kind === "person" && canon(r.address) === want) return true;
  }
  for (const t of tombstones) {
    if (t.kind === "row" && t.rowKind === "person" && canon(t.address) === want) return true;
  }
  return false;
}

/** The last valid order key in a list, or null. */
function lastOrder(items: readonly { order?: string }[]): string | null {
  let last: string | null = null;
  for (const it of items) {
    if (typeof it.order === "string" && isValidOrder(it.order) && (last === null || compareOrder(it.order, last) > 0)) last = it.order;
  }
  return last;
}

function after(items: readonly { order?: string }[]): string | undefined {
  try {
    return orderBetween(lastOrder(items), null);
  } catch {
    return undefined; // the commit's order pass gives it one
  }
}

/** A new People group (the server's defaults), after `homes`. */
export function newPeopleGroup(homes: readonly Home[]): Home {
  const g: Home = { id: PEOPLE_ID, name: PEOPLE_NAME, icon: PEOPLE_ICON, rows: [] };
  const order = after(homes);
  if (order) g.order = order;
  return g;
}

export interface PeopleLanding {
  homes: Home[];
  /** The People group was made here (stamp it `peopleSeedStamp`). */
  created: boolean;
  /** The addresses that landed, in order. */
  landed: string[];
}

/**
 * Land `arrivals` (person rows) in People. Each one whose address already
 * has a person row (live or tombstone, any group) is skipped, as is a
 * repeat within `arrivals`. People is made with the server's defaults when
 * it's missing and something lands, only when `mayCreate` (a Home server
 * with the feature seeds it itself: never a second one). Null when nothing
 * lands.
 */
export function withPeopleArrivals(
  homes: readonly Home[],
  tombstones: readonly Tombstone[],
  arrivals: readonly HomeRow[],
  opts: { mayCreate: boolean; canon?: Canon }
): PeopleLanding | null {
  const canon = opts.canon ?? same;
  const fresh: HomeRow[] = [];
  const seen = new Set<string>();
  for (const a of arrivals) {
    if (a.kind !== "person") continue;
    const address = a.address.trim().toLowerCase();
    const key = canon(address);
    if (!address || seen.has(key) || hasPersonRow(homes, tombstones, address, canon)) continue;
    seen.add(key);
    fresh.push({ kind: "person", address, workspaceId: null, label: a.label });
  }
  if (fresh.length === 0) return null;
  let created = false;
  let list = [...homes];
  let people = list.find(isPeopleGroup);
  if (!people) {
    if (!opts.mayCreate) return null;
    people = newPeopleGroup(list);
    list = [...list, people];
    created = true;
  }
  const rows = [...people.rows];
  for (const r of fresh) {
    const order = after(rows);
    rows.push(order ? { ...r, order } : r);
  }
  const next = { ...people, rows };
  return { homes: list.map((h) => (h.id === PEOPLE_ID ? next : h)), created, landed: fresh.map((r) => r.address) };
}
