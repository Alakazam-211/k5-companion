// @vitest-environment jsdom
// The People group (K2 0.46.16 `homes-people-group-v1`): the arrival rule
// (pure), the group's defaults, and the Homes store's `landPeople` /
// removal tombstones / the delete refusal.
import { beforeEach, describe, expect, it } from "vitest";
import { onHomesLocalChange, useHomesStore, type Home, type HomeRow } from "../homes";
import type { ChangeItem, Tombstone } from "../homesMerge";
import {
  PEOPLE_DELETE_TEXT,
  PEOPLE_ICON,
  PEOPLE_ID,
  PEOPLE_NAME,
  PEOPLE_SEED_UPDATED_AT,
  hasPersonRow,
  isPeopleGroup,
  newPeopleGroup,
  peopleSeedStamp,
  withPeopleArrivals,
} from "./peopleGroup";

const BOX = "0123456789abcdef";
const ALEX = `k2:connect:aaaa-1111::${BOX}`;
const SAM = `k2:connect:bbbb-2222::${BOX}`;

const person = (address: string, label = "Person"): HomeRow => ({ kind: "person", address, workspaceId: null, label });
const group = (id: string, order: string, rows: HomeRow[] = []): Home => ({ id, name: id, order, rows });

describe("the People group's defaults", () => {
  it("matches the daemon's constants", () => {
    expect([PEOPLE_ID, PEOPLE_NAME, PEOPLE_ICON, PEOPLE_SEED_UPDATED_AT]).toEqual(["people", "People", "message-circle", 1]);
    expect(PEOPLE_DELETE_TEXT).toBe("The People group can’t be deleted.");
  });

  it("is made after every other group, with no rows and no builtin field", () => {
    const g = newPeopleGroup([group("a", "V"), group("b", "k")]);
    expect(g).toMatchObject({ id: "people", name: "People", icon: "message-circle", rows: [] });
    expect(g.order! > "k").toBe(true);
    expect(g).not.toHaveProperty("builtin");
  });

  it("seed stamp: 1, or one above a tombstone this phone holds for it", () => {
    expect(peopleSeedStamp([])).toBe(1);
    expect(peopleSeedStamp([{ kind: "home", id: "people", updatedAt: 500 }])).toBe(501);
  });

  it("is known by id, whatever its name", () => {
    expect(isPeopleGroup({ id: "people" })).toBe(true);
    expect(isPeopleGroup({ id: "g1" })).toBe(false);
  });
});

describe("arrivals (pure)", () => {
  const homes = [group("g1", "V")];

  it("a new DM peer lands at the end of People", () => {
    const people = { ...group(PEOPLE_ID, "k", [person(SAM, "Sam")]), name: "Folks" };
    const res = withPeopleArrivals([...homes, people], [], [person(ALEX, "Alex")], { mayCreate: true })!;
    expect(res.created).toBe(false);
    expect(res.landed).toEqual([ALEX]);
    const p = res.homes.find(isPeopleGroup)!;
    expect(p.name).toBe("Folks");
    expect(p.rows.map((r) => r.address)).toEqual([SAM, ALEX]);
    expect(p.rows[1]).toMatchObject({ kind: "person", label: "Alex", workspaceId: null });
    expect(p.rows[1].order! > (p.rows[0].order ?? "")).toBe(true);
  });

  it("orders after the group's last live row, even when the array is out of order", () => {
    const people = group(PEOPLE_ID, "k", [{ ...person(SAM), order: "x" }, { ...person(`k2:owner::${BOX}`), order: "c" }]);
    const res = withPeopleArrivals([people], [], [person(ALEX)], { mayCreate: true })!;
    expect(res.homes[0].rows[2].order! > "x").toBe(true);
  });

  it("a peer with a live row in any group is left alone (no move)", () => {
    const res = withPeopleArrivals([group("g1", "V", [person(ALEX)])], [], [person(ALEX)], { mayCreate: true });
    expect(res).toBeNull();
  });

  it("a peer with a tombstone is left alone", () => {
    const tomb: Tombstone = { kind: "row", rowKind: "person", homeId: "g9", address: ALEX, updatedAt: 5 };
    expect(withPeopleArrivals(homes, [tomb], [person(ALEX)], { mayCreate: true })).toBeNull();
  });

  it("an agent row or an agent tombstone at that address doesn't count (identity is kind + address)", () => {
    const agent: HomeRow = { address: ALEX, workspaceId: null, label: "x" };
    const tomb: Tombstone = { kind: "row", homeId: "g1", address: ALEX, updatedAt: 5 };
    expect(hasPersonRow([group("g1", "V", [agent])], [tomb], ALEX)).toBe(false);
  });

  it("compares addresses in canonical form (host key vs box id)", () => {
    const canon = (a: string) => a.replace("::home.k2.dev", `::${BOX}`);
    const old = person("k2:connect:aaaa-1111::home.k2.dev");
    expect(withPeopleArrivals([group("g1", "V", [old])], [], [person(ALEX)], { mayCreate: true, canon })).toBeNull();
  });

  it("makes the group with the exact defaults when it's missing", () => {
    const res = withPeopleArrivals([group("g1", "V"), group("g2", "k")], [], [person(ALEX, "Alex")], { mayCreate: true })!;
    expect(res.created).toBe(true);
    expect(res.homes.map((h) => h.id)).toEqual(["g1", "g2", "people"]);
    const p = res.homes[2];
    expect(p).toMatchObject({ id: "people", name: "People", icon: "message-circle" });
    expect(p.order! > "k").toBe(true);
    expect(p.rows.map((r) => r.address)).toEqual([ALEX]);
  });

  it("never makes a second People group, and none at all without mayCreate", () => {
    expect(withPeopleArrivals(homes, [], [person(ALEX)], { mayCreate: false })).toBeNull();
    const res = withPeopleArrivals([...homes, group(PEOPLE_ID, "k")], [], [person(ALEX)], { mayCreate: true })!;
    expect(res.homes.filter(isPeopleGroup)).toHaveLength(1);
  });

  it("a repeat in one batch lands once; a second run doesn't duplicate", () => {
    const first = withPeopleArrivals(homes, [], [person(ALEX), person(ALEX.toUpperCase())], { mayCreate: true })!;
    expect(first.landed).toEqual([ALEX]);
    expect(withPeopleArrivals(first.homes, [], [person(ALEX)], { mayCreate: true })).toBeNull();
  });
});

describe("the Homes store", () => {
  const st = () => useHomesStore.getState();
  let changes: ChangeItem[] = [];

  beforeEach(() => {
    localStorage.clear();
    st().reload();
    st().ensureSeeded();
    changes = [];
  });

  it("landPeople makes People (seed stamp 1) and the row, as one synced edit", () => {
    const off = onHomesLocalChange((c) => changes.push(...c));
    try {
      expect(st().landPeople([person(ALEX, "Alex")], { mayCreate: true })).toEqual([ALEX]);
    } finally {
      off();
    }
    const p = st().homes.find(isPeopleGroup)!;
    expect(p).toMatchObject({ name: "People", icon: "message-circle", updatedAt: 1 });
    expect(p.rows).toEqual([expect.objectContaining({ kind: "person", address: ALEX, label: "Alex" })]);
    const home = changes.find((c) => c.kind === "home")!;
    expect(home).toMatchObject({ id: "people", name: "People", icon: "message-circle", updatedAt: 1 });
    expect(home).not.toHaveProperty("builtin");
    const row = changes.find((c) => c.kind === "person")!;
    expect(row).toMatchObject({ homeId: "people", address: ALEX });
    expect(row).not.toHaveProperty("builtin");
    expect(row.updatedAt).toBeGreaterThan(1);
    // The selection stays where it was.
    expect(st().selectedId).not.toBe(PEOPLE_ID);
    // Again: nothing.
    expect(st().landPeople([person(ALEX, "Alex")], { mayCreate: true })).toEqual([]);
    expect(st().homes.filter(isPeopleGroup)).toHaveLength(1);
  });

  it("a rename of People is a normal edit that beats the seed", () => {
    st().landPeople([person(ALEX)], { mayCreate: true });
    expect(st().renameGroup(PEOPLE_ID, "Friends")).toBe("saved");
    expect(st().homes.find(isPeopleGroup)!.updatedAt!).toBeGreaterThan(1);
  });

  it("removing a person writes a tombstone, and a later DM doesn't bring them back", () => {
    st().landPeople([person(ALEX)], { mayCreate: true });
    st().removeRow(PEOPLE_ID, ALEX);
    expect(st().homes.find(isPeopleGroup)!.rows).toEqual([]);
    expect(st().tombstones).toContainEqual(expect.objectContaining({ kind: "row", rowKind: "person", homeId: "people", address: ALEX }));
    expect(st().landPeople([person(ALEX)], { mayCreate: true })).toEqual([]);
    expect(st().homes.find(isPeopleGroup)!.rows).toEqual([]);
  });

  it("a person moved to another group stays there", () => {
    st().landPeople([person(ALEX)], { mayCreate: true });
    const g1 = st().homes[0].id;
    expect(st().moveRowToHome(PEOPLE_ID, g1, ALEX)).toBe(true);
    expect(st().landPeople([person(ALEX)], { mayCreate: true })).toEqual([]);
    expect(st().homes.find((h) => h.id === g1)!.rows.map((r) => r.address)).toEqual([ALEX]);
  });

  it("the People group can't be deleted", () => {
    st().landPeople([person(ALEX)], { mayCreate: true });
    expect(st().homes).toHaveLength(2);
    expect(st().deleteHome(PEOPLE_ID)).toBe(false);
    expect(st().homes.some(isPeopleGroup)).toBe(true);
  });
});
