// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  BADGE_TICKETS_KEY,
  __setBadgeTicketsDepsForTests,
  badgeTicketsMode,
  loadBadgeTickets,
  refreshTicketCount,
  ticketCountFor,
  useBadgeTicketsStore,
} from "./badgeTickets";
import { useServersStore } from "../stores/servers";

const SERVER = { id: "s1", nickname: "", url: "https://dune.k2.dev", username: "bob", rememberPassword: false };

beforeEach(() => {
  localStorage.clear();
  useBadgeTicketsStore.setState({ include: false, onlyMine: false });
  __setBadgeTicketsDepsForTests(null);
  useServersStore.setState({ hydrated: true, servers: [SERVER], activeServerId: "s1", tokens: { s1: "tok" } });
});

describe("the switches", () => {
  it("are off when never set (the owner: tickets don't count unless you turn them on)", () => {
    expect(loadBadgeTickets()).toEqual({ include: false, onlyMine: false });
    expect(badgeTicketsMode()).toBe("off");
  });

  it("keep the choice on this phone; only mine matters only while tickets count", () => {
    useBadgeTicketsStore.getState().setOnlyMine(true);
    expect(badgeTicketsMode()).toBe("off");
    useBadgeTicketsStore.getState().setInclude(true);
    expect(badgeTicketsMode()).toBe("mine");
    useBadgeTicketsStore.getState().setOnlyMine(false);
    expect(badgeTicketsMode()).toBe("all");
    expect(JSON.parse(localStorage.getItem(BADGE_TICKETS_KEY)!)).toEqual({ include: true, onlyMine: false });
    expect(loadBadgeTickets()).toEqual({ include: true, onlyMine: false });
  });

  it("a stored value that isn't ours reads as off", () => {
    localStorage.setItem(BADGE_TICKETS_KEY, "{nope");
    expect(loadBadgeTickets()).toEqual({ include: false, onlyMine: false });
  });
});

describe("each server's count", () => {
  it("reads the server's waiting count, all or only mine, and nothing while off", async () => {
    const fetch = vi.fn(async (_id: string, mine: boolean) => (mine ? 2 : 7));
    __setBadgeTicketsDepsForTests({ supportsMine: () => true, fetch });
    expect(await refreshTicketCount("s1", "off")).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
    expect(await refreshTicketCount("s1", "all")).toBe(true);
    expect(await refreshTicketCount("s1", "mine")).toBe(true);
    expect(fetch.mock.calls).toEqual([["s1", false], ["s1", true]]);
    expect(ticketCountFor("s1", "all")).toBe(7);
    expect(ticketCountFor("s1", "mine")).toBe(2);
    expect(ticketCountFor("s1", "off")).toBe(0);
    // The same count again: nothing changed.
    expect(await refreshTicketCount("s1", "all")).toBe(false);
  });

  it("only mine on a server that can't say whose: none counted (never everyone's)", async () => {
    const fetch = vi.fn(async () => 9);
    __setBadgeTicketsDepsForTests({ supportsMine: () => false, fetch });
    await refreshTicketCount("s1", "mine");
    expect(fetch).not.toHaveBeenCalled();
    expect(ticketCountFor("s1", "mine")).toBe(0);
  });

  it("a failed read keeps the last count; not read yet counts 0", async () => {
    let fail = false;
    __setBadgeTicketsDepsForTests({
      supportsMine: () => true,
      fetch: async () => {
        if (fail) throw new Error("HTTP 403");
        return 4;
      },
    });
    expect(ticketCountFor("s1", "all")).toBe(0);
    await refreshTicketCount("s1", "all");
    fail = true;
    expect(await refreshTicketCount("s1", "all")).toBe(false);
    expect(ticketCountFor("s1", "all")).toBe(4);
  });
});

describe("a count is that login's", () => {
  beforeEach(() => {
    __setBadgeTicketsDepsForTests({ supportsMine: () => true, fetch: async () => 4 });
  });

  it("signed out: the count goes at once and none is asked for", async () => {
    const fetch = vi.fn(async () => 4);
    __setBadgeTicketsDepsForTests({ supportsMine: () => true, fetch });
    await refreshTicketCount("s1", "all");
    expect(ticketCountFor("s1", "all")).toBe(4);
    useServersStore.setState({ tokens: {} });
    expect(ticketCountFor("s1", "all")).toBe(0);
    expect(await refreshTicketCount("s1", "all")).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(1);
    // Signed in again as the same person: nothing carried over.
    useServersStore.setState({ tokens: { s1: "tok2" } });
    expect(ticketCountFor("s1", "all")).toBe(0);
  });

  it("someone else signs in on the same server: the last login's count never shows", async () => {
    await refreshTicketCount("s1", "all");
    useServersStore.setState({ servers: [{ ...SERVER, username: "eve" }], tokens: { s1: "tokEve" } });
    expect(ticketCountFor("s1", "all")).toBe(0);
  });

  it("an answer that lands after the login changed is dropped", async () => {
    let answer!: (n: number) => void;
    __setBadgeTicketsDepsForTests({
      supportsMine: () => true,
      fetch: () => new Promise<number>((r) => (answer = r)),
    });
    const p = refreshTicketCount("s1", "all");
    useServersStore.setState({ servers: [{ ...SERVER, username: "eve" }], tokens: { s1: "tokEve" } });
    answer(9);
    expect(await p).toBe(false);
    expect(ticketCountFor("s1", "all")).toBe(0);
  });
});
