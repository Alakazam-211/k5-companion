// @vitest-environment jsdom
// An agent's two card switches ("General cards", "Admin permission
// cards") in their own group, first on its Permissions: the drawer's
// Agent tab and the agent's settings page. Read from /cli/cards/agents
// while the server lists card-tiers-v1; one tap through
// /cli/agent-access/set like every other switch.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock("../api/scopedFetch", () => ({ scopedFetch: fetchMock }));
const who = vi.hoisted(() => ({
  identity: { username: "a", owner: false, role: "admin" } as { username: string; owner: boolean; role?: string | null; unverified?: true } | null,
}));
vi.mock("../lib/useSessionIdentity", () => ({ useSessionIdentity: () => who.identity }));
vi.mock("../lib/sessionAuthor", async (orig) => ({
  ...(await orig<typeof import("../lib/sessionAuthor")>()),
  ensureIdentity: vi.fn(async () => null),
}));

import type { ServerScope } from "../api/scope";
import { useServersStore } from "../stores/servers";
import { AgentDrawerSheet } from "./AgentDrawerSheet";
import { AgentSettingsPage } from "./AgentSettingsPage";
import { ADMIN_ONLY_NOTE, SAVING } from "./agentAccess";
import {
  ADMIN_CARDS_HINT,
  ADMIN_CARDS_LABEL,
  CARDS_GROUP_TITLE,
  cardSwitches,
  cardSwitchStateOf,
  GENERAL_CARDS_HINT,
  GENERAL_CARDS_LABEL,
  GENERAL_CARDS_SERVER_OFF,
} from "./cardSwitches";
import type { StubAgent } from "./stubData";

const agent: StubAgent = {
  id: "/w/alpha",
  name: "Alpha",
  initial: "A",
  path: "/w/alpha",
  addr: "alpha",
  joinMiss: null,
  kind: "agent",
  color: "#3b82f6",
  iconUrl: null,
};
const target = { projectId: "p1", path: "/w/alpha", name: "Alpha" };
const ROW = { id: "p1", name: "Alpha", path: "/w/alpha", handle: "alpha", allowRemoteInstruct: 1, dnsManageEnabled: 0 };
const CARDS_PATH = "/cli/cards/agents?workspace=p1";

const ok = (body: unknown) => ({ ok: true, status: 200, text: JSON.stringify(body) });
const refused = (status: number, body: unknown) => ({ ok: false, status, text: JSON.stringify(body) });
const cardsBody = (general: boolean, admin: boolean, extra: Record<string, unknown> = {}) => ({
  agents: [
    { workspace: "p0", handle: "zeta", name: "Zeta", general: !general, admin: !admin },
    { workspace: "p1", handle: "alpha", name: "Alpha", general, admin },
  ],
  cardTiers: true,
  generalCards: true,
  permissionCards: true,
  ...extra,
});

let cardsAnswer: () => unknown;
let setAnswer: () => unknown;

function scopeWith(features: string[]): ServerScope {
  return { id: "s1", supports: (f: string) => features.includes(f) } as unknown as ServerScope;
}
const TIERS = scopeWith(["agent-access-write-v1", "card-tiers-v1", "permission-cards-v1"]);

const calls = (path: string) => fetchMock.mock.calls.filter((c) => c[1] === path);
const setBodies = () => calls("/cli/agent-access/set").map((c) => JSON.parse((c[2] as { body: string }).body));

beforeEach(() => {
  who.identity = { username: "a", owner: false, role: "admin" };
  cardsAnswer = () => ok(cardsBody(true, false));
  setAnswer = () => ok({ ok: true });
  fetchMock.mockImplementation(async (_scope: unknown, path: string) => {
    if (path === "/cli/projects/list") return ok([ROW]);
    if (path === CARDS_PATH) return cardsAnswer();
    if (path === "/cli/agent-access/set") return setAnswer();
    return ok([]);
  });
});
afterEach(() => {
  cleanup();
  fetchMock.mockReset();
  useServersStore.setState({ servers: [], tokens: {} } as never);
});

function drawer(scope: ServerScope) {
  render(<AgentDrawerSheet scope={scope} agent={agent} target={target} onChangeIcon={() => {}} onClose={() => {}} />);
}
const cardRow = (id: string) => within(screen.getByTestId("agent-cards-group")).getAllByTestId("agent-access-row").find((r) => r.dataset.switch === id)!;
const cardSwitch = (id: string) => within(cardRow(id)).getByRole("switch");

describe("card switches: what the server's answer says", () => {
  it("reads this agent's row only, both values true or false", () => {
    expect(cardSwitchStateOf(JSON.stringify(cardsBody(true, false)), "p1")).toEqual({
      general: true,
      admin: false,
      generalServer: true,
      permissionServer: true,
    });
    expect(cardSwitchStateOf(JSON.stringify(cardsBody(true, false)), "p9")).toBeNull();
    expect(cardSwitchStateOf(JSON.stringify({ agents: [{ workspace: "p1", general: 1, admin: false }] }), "p1")).toBeNull();
    expect(cardSwitchStateOf("not json", "p1")).toBeNull();
    expect(cardSwitchStateOf(JSON.stringify({ error: "cards_people_only" }), "p1")).toBeNull();
  });

  it("General above Admin; Admin only while permission cards are on; nothing without the tiers or a read", () => {
    const state = cardSwitchStateOf(JSON.stringify(cardsBody(true, false)), "p1");
    expect(cardSwitches(state, { tiers: true, permissionCards: true }).map((s) => s.toggle)).toEqual(["general_cards", "permission_cards"]);
    expect(cardSwitches(state, { tiers: true, permissionCards: false }).map((s) => s.toggle)).toEqual(["general_cards"]);
    expect(cardSwitches({ ...state!, permissionServer: false }, { tiers: true, permissionCards: true }).map((s) => s.toggle)).toEqual(["general_cards"]);
    expect(cardSwitches(state, { tiers: false, permissionCards: true })).toEqual([]);
    expect(cardSwitches(null, { tiers: true, permissionCards: true })).toEqual([]);
  });
});

describe("card switches in the drawer's Agent tab", () => {
  it("their own group, first, with the desktop's heading, labels and hints, General above Admin", async () => {
    drawer(TIERS);
    const group = await screen.findByTestId("agent-cards-group");
    expect(within(group).getByRole("heading").textContent).toBe(CARDS_GROUP_TITLE);
    const rows = within(group).getAllByTestId("agent-access-row");
    expect(rows.map((r) => r.dataset.switch)).toEqual(["general_cards", "permission_cards"]);
    expect(within(group).getByRole("switch", { name: GENERAL_CARDS_LABEL }).getAttribute("aria-checked")).toBe("true");
    expect(within(group).getByRole("switch", { name: ADMIN_CARDS_LABEL }).getAttribute("aria-checked")).toBe("false");
    expect(within(rows[0]).getByTestId("agent-access-hint").textContent).toBe(GENERAL_CARDS_HINT);
    expect(within(rows[1]).getByTestId("agent-access-hint").textContent).toBe(ADMIN_CARDS_HINT);
    expect(GENERAL_CARDS_HINT).toBe("It can ask you choices, secrets and similar questions about your own things.");
    expect(ADMIN_CARDS_HINT).toBe(
      "It can post a card in its Thread when it needs a setting changed, saying what and why. Nothing changes until the owner or an admin allows it."
    );
    // First: before the Permissions group, which keeps the rest as it was.
    const perms = screen.getByTestId("agent-permissions-group");
    expect(group.compareDocumentPosition(perms) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(perms).queryByText(GENERAL_CARDS_LABEL)).toBeNull();
    expect(within(perms).getByRole("switch", { name: "Let this agent manage DNS" })).toBeTruthy();
    expect(calls(CARDS_PATH)).toHaveLength(1);
  });

  it("not shown, and not asked, while the server doesn't list card-tiers-v1", async () => {
    drawer(scopeWith(["agent-access-write-v1", "permission-cards-v1"]));
    await screen.findByTestId("agent-permissions-group");
    expect(screen.queryByTestId("agent-cards-group")).toBeNull();
    expect(fetchMock.mock.calls.some((c) => String(c[1]).startsWith("/cli/cards/"))).toBe(false);
  });

  it("Admin permission cards only while the server's permission cards are on", async () => {
    drawer(scopeWith(["agent-access-write-v1", "card-tiers-v1"]));
    const group = await screen.findByTestId("agent-cards-group");
    expect(within(group).getAllByTestId("agent-access-row").map((r) => r.dataset.switch)).toEqual(["general_cards"]);
  });

  it("says so under General cards while the server's own General cards are off", async () => {
    cardsAnswer = () => ok(cardsBody(true, false, { generalCards: false }));
    drawer(TIERS);
    await screen.findByTestId("agent-cards-group");
    expect(within(cardRow("general_cards")).getByTestId("agent-access-info").textContent).toBe(GENERAL_CARDS_SERVER_OFF);
  });

  it("one tap sends the right toggle and value: Saving…, then the new state", async () => {
    let release: (v: unknown) => void = () => {};
    setAnswer = () => new Promise((r) => (release = r));
    drawer(TIERS);
    await screen.findByTestId("agent-cards-group");
    fireEvent.click(cardSwitch("general_cards"));
    await waitFor(() => expect(setBodies()).toHaveLength(1));
    expect(setBodies()[0]).toEqual({ workspace: "/w/alpha", toggle: "general_cards", value: false });
    expect(within(cardRow("general_cards")).getByTestId("agent-access-why").textContent).toBe(SAVING);
    // The next read says what the server now holds.
    cardsAnswer = () => ok(cardsBody(false, false));
    await act(async () => release(ok({ ok: true, toggle: "general_cards", agentsCanAskPerson: false })));
    await waitFor(() => expect(cardSwitch("general_cards").getAttribute("aria-checked")).toBe("false"));
    expect(calls(CARDS_PATH).length).toBeGreaterThanOrEqual(2);

    setAnswer = () => ok({ ok: true, toggle: "permission_cards", agentsCanRequestPermissions: true });
    cardsAnswer = () => ok(cardsBody(false, true));
    fireEvent.click(cardSwitch("permission_cards"));
    await waitFor(() => expect(setBodies()).toHaveLength(2));
    expect(setBodies()[1]).toEqual({ workspace: "/w/alpha", toggle: "permission_cards", value: true });
    await waitFor(() => expect(cardSwitch("permission_cards").getAttribute("aria-checked")).toBe("true"));
    expect(calls("/cli/agent-access/request-on")).toHaveLength(0);
  });

  it("a refusal puts it back, with the line under it", async () => {
    setAnswer = () => refused(403, { ok: false, error: { code: "role_required", hint: "only the owner or an Admin turns an agent's permissions on" } });
    drawer(TIERS);
    await screen.findByTestId("agent-cards-group");
    fireEvent.click(cardSwitch("permission_cards"));
    await waitFor(() => expect(within(cardRow("permission_cards")).getByTestId("agent-access-error").textContent).toBe("Your account can't change this agent's switches."));
    expect(cardSwitch("permission_cards").getAttribute("aria-checked")).toBe("false");
  });

  it("a Member the server answers sees them read-only, with the reason, and nothing is sent", async () => {
    who.identity = { username: "m", owner: false, role: "member" };
    drawer(TIERS);
    await screen.findByTestId("agent-cards-group");
    const sw = cardSwitch("general_cards");
    expect(sw.getAttribute("aria-readonly")).toBe("true");
    fireEvent.click(sw);
    await waitFor(() => expect(within(cardRow("general_cards")).getByTestId("agent-access-why").textContent).toBe(ADMIN_ONLY_NOTE));
    expect(setBodies()).toHaveLength(0);
  });

  it("a read the server refuses (a Member: cards_people_only) shows nothing, never off", async () => {
    who.identity = { username: "m", owner: false, role: "member" };
    cardsAnswer = () => refused(403, { ok: false, error: { code: "cards_people_only", hint: "" } });
    drawer(TIERS);
    await screen.findByTestId("agent-permissions-group");
    await waitFor(() => expect(calls(CARDS_PATH)).toHaveLength(1));
    await act(async () => {});
    expect(screen.queryByTestId("agent-cards-group")).toBeNull();
    expect(screen.queryByText(GENERAL_CARDS_LABEL)).toBeNull();
  });

  it("a read that fails shows nothing; the rest of Permissions is as before", async () => {
    cardsAnswer = () => {
      throw new Error("network");
    };
    drawer(TIERS);
    await screen.findByTestId("agent-permissions-group");
    await waitFor(() => expect(calls(CARDS_PATH)).toHaveLength(1));
    await act(async () => {});
    expect(screen.queryByTestId("agent-cards-group")).toBeNull();
    expect(screen.getByRole("switch", { name: "Let this agent manage DNS" })).toBeTruthy();
  });

  it("an answer that comes back after the login changed is dropped", async () => {
    useServersStore.setState({ servers: [{ id: "s1", nickname: "S", url: "https://s.example", username: "ann" }], tokens: { s1: "tok-1" } } as never);
    let release: (v: unknown) => void = () => {};
    let first = true;
    cardsAnswer = () => {
      if (!first) return refused(403, { ok: false, error: { code: "cards_people_only" } });
      first = false;
      return new Promise((r) => (release = r));
    };
    drawer(TIERS);
    await waitFor(() => expect(calls(CARDS_PATH)).toHaveLength(1));
    act(() => {
      useServersStore.setState({ tokens: { s1: "tok-2" } } as never);
    });
    await act(async () => release(ok(cardsBody(true, true))));
    await act(async () => {});
    expect(screen.queryByTestId("agent-cards-group")).toBeNull();
  });
});

describe("card switches on the agent's settings page", () => {
  it("their own group, first, before Permissions", async () => {
    render(<AgentSettingsPage scope={TIERS} projectId="p1" name="Alpha" onBack={() => {}} />);
    const group = await screen.findByTestId("agent-cards-group");
    expect(within(group).getByRole("heading").textContent).toBe(CARDS_GROUP_TITLE);
    expect(within(group).getAllByTestId("agent-access-row").map((r) => r.dataset.switch)).toEqual(["general_cards", "permission_cards"]);
    const perms = screen.getByTestId("agent-permissions-group");
    expect(group.compareDocumentPosition(perms) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(within(group).getByRole("switch", { name: ADMIN_CARDS_LABEL }));
    await waitFor(() => expect(setBodies()).toEqual([{ workspace: "/w/alpha", toggle: "permission_cards", value: true }]));
  });
});
