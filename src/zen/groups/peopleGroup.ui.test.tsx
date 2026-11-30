// @vitest-environment jsdom
// The People group can't be deleted from the phone's group editing: the
// Groups sheet's Delete group is off with K2's hint, and so is the Home
// menu's Delete; another group still deletes.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useHomesStore } from "../homes";
import { HomeMenu } from "../HomeMenu";
import { GroupsSheet } from "./GroupsSheet";
import { PEOPLE_ID } from "./peopleGroup";

const BOX = "0123456789abcdef";
const st = () => useHomesStore.getState();

beforeEach(() => {
  localStorage.clear();
  st().reload();
  st().ensureSeeded();
  st().createGroup();
  st().landPeople([{ kind: "person", address: `k2:owner::${BOX}`, workspaceId: null, label: "Riley" }], { mayCreate: true });
});

afterEach(() => cleanup());

describe("the People group in group editing", () => {
  it("the Groups sheet's Delete group is off on People, with the hint", () => {
    render(<GroupsSheet at={{ view: "group", groupId: PEOPLE_ID }} />);
    const del = screen.getByTestId("group-delete") as HTMLButtonElement;
    expect(del.disabled).toBe(true);
    expect(screen.getByTestId("group-delete-why").textContent).toBe("The People group can’t be deleted.");
    fireEvent.click(del);
    expect(screen.queryByTestId("group-delete-confirm")).toBeNull();
    expect(st().homes.some((h) => h.id === PEOPLE_ID)).toBe(true);
  });

  it("another group still deletes", () => {
    const other = st().homes[1].id;
    render(<GroupsSheet at={{ view: "group", groupId: other }} />);
    expect((screen.getByTestId("group-delete") as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByTestId("group-delete-why")).toBeNull();
  });

  it("the Home menu's Delete is off on People, with the hint", () => {
    const homes = st().homes;
    const base = { homes, onSelect: () => {}, onCreate: () => {}, onRename: () => {}, onDelete: () => {}, onClose: () => {} };
    const { rerender } = render(<HomeMenu {...base} currentId={PEOPLE_ID} />);
    const del = screen.getByTestId("home-menu-delete") as HTMLButtonElement;
    expect(del.disabled).toBe(true);
    expect(del.title).toBe("The People group can’t be deleted.");
    rerender(<HomeMenu {...base} currentId={homes[0].id} />);
    expect((screen.getByTestId("home-menu-delete") as HTMLButtonElement).disabled).toBe(false);
  });
});
