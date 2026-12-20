// @vitest-environment jsdom
// K5 Admin Agents from the phone, for the server's owner: one agent's
// switch and the server's. OFF is one tap; ON asks the Owner to confirm
// it's them with their own sign-in password, which goes to that server in
// one request (`/cli/vault/confirm/finish`) and nowhere else. The real
// client and confirm sheet; only the HTTP plugin is a fake, and every
// request is kept as it went out.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const tauriFetch = vi.fn();
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: (...a: unknown[]) => tauriFetch(...a) }));

import { __resetScopesForTests, noteBootStatus, scopeFor } from "../api/scope";
import { ADMIN_AGENT_DRAWER_LABEL, ADMIN_NO_CHECK, adminConfirmOf, adminRefusalText } from "../api/adminAgent";
import { useServersStore } from "../stores/servers";
import { AdminAgentsGroup, AdminAgentSwitch, showAdminAgentsSwitch, showAdminAgentSwitch } from "./AdminAgentSwitch";
import { AgentSettingsBody } from "./AgentSettingsPage";

const URL_ = "https://studio.example";
const PASSWORD = "correct-horse-battery-staple";

const res = (status: number, body: unknown) => ({
  status,
  ok: status >= 200 && status < 300,
  text: async () => JSON.stringify(body),
  json: async () => body,
});
type Sent = { url: string; path: string; method: string; body: string; init: Record<string, unknown> };
let sent: Sent[];
/** The server: what each route answers, by path; a function gets the body. */
let routes: Record<string, (body: Record<string, unknown>) => ReturnType<typeof res>>;

const owner = { owner: false, role: "owner" };
const admin = { owner: false, role: "admin" };
const member = { owner: false, role: "member" };

beforeEach(() => {
  sent = [];
  __resetScopesForTests();
  localStorage.clear();
  sessionStorage.clear();
  tauriFetch.mockReset();
  tauriFetch.mockImplementation(async (u: string, init: Record<string, unknown> = {}) => {
    const path = new URL(u).pathname;
    const body = typeof init.body === "string" ? init.body : "";
    sent.push({ url: u, path, method: (init.method as string) ?? "GET", body, init });
    const r = routes[`${(init.method as string) ?? "GET"} ${path}`];
    if (r) return r(body ? JSON.parse(body) : {});
    return res(404, {});
  });
  routes = {
    "GET /cli/admin-agent/list": () => res(200, { ok: true, on: true, agents: [{ workspace: "p-beta", direct: [] }] }),
    "GET /cli/admin-agent/beta": () => res(200, { ok: true, on: false, available: true, ready: true, notReady: [] }),
    "POST /cli/vault/confirm/start": () => res(200, { methods: ["connect-password"], expiresIn: 60 }),
    "POST /cli/vault/confirm/finish": (b) => (b.password === PASSWORD ? res(200, { token: "ct_1", expiresIn: 60 }) : res(403, { ok: false, error: { code: "confirm_failed" } })),
  };
  useServersStore.setState({
    servers: [{ id: "s1", nickname: "Studio", url: URL_, username: "sam", rememberPassword: false }],
    activeServerId: "s1",
    tokens: { s1: "tok-sam" },
    recovery: { s1: "connected" },
  } as never);
  noteBootStatus("s1", { version: "0.47.7", productName: "K5", features: ["admin-agents-v1", "admin-agent-setup-v1"] } as never);
});
afterEach(() => cleanup());

const posts = (path: string) => sent.filter((s) => s.method === "POST" && s.path === path).map((s) => JSON.parse(s.body));
const askConfirm = (action: string, secretId: string) => () =>
  res(403, { ok: false, error: { code: "vault_presence_required", hint: "turning … needs … Run k5 admin-agent on|off <workspace> yourself" }, confirm: { action, secretId } });

function agentSwitch(projectId = "p-alpha", compact = true) {
  render(<AdminAgentSwitch scope={scopeFor("s1")} projectId={projectId} agentName="Alpha" compact={compact} />);
}
const theSwitch = () => screen.getByTestId("admin-agent-row-switch");
const lineOf = (row: string) => screen.queryByTestId(`${row}-error`)?.textContent ?? null;

async function typePasswordAndConfirm(): Promise<void> {
  const pw = (await screen.findByTestId("permission-confirm-password")) as HTMLInputElement;
  fireEvent.change(pw, { target: { value: PASSWORD } });
  await act(async () => {
    fireEvent.click(screen.getByTestId("permission-confirm-allow"));
  });
}

describe("one agent's Admin Agent switch", () => {
  it("shows its state from the list; the drawer's label says what it does", async () => {
    agentSwitch("p-beta");
    await waitFor(() => expect(theSwitch().getAttribute("aria-checked")).toBe("true"));
    expect(screen.getByText(ADMIN_AGENT_DRAWER_LABEL)).toBeTruthy();
  });

  it("OFF is one tap: POST {workspace, mode:off}, nothing to confirm", async () => {
    routes["POST /cli/admin-agent/switch"] = () => res(200, { ok: true, workspace: "p-beta", on: false, changed: true });
    agentSwitch("p-beta");
    await waitFor(() => expect(theSwitch().getAttribute("aria-checked")).toBe("true"));
    fireEvent.click(theSwitch());
    await waitFor(() => expect(theSwitch().getAttribute("aria-checked")).toBe("false"));
    expect(posts("/cli/admin-agent/switch")).toEqual([{ workspace: "p-beta", mode: "off" }]);
    expect(sent.some((s) => s.path.startsWith("/cli/vault/confirm"))).toBe(false);
    expect(screen.queryByTestId("permission-confirm")).toBeNull();
  });

  it("ON: confirm it's you with the sign-in password, then the same request with the one-use token", async () => {
    let n = 0;
    routes["POST /cli/admin-agent/switch"] = (b) => (++n === 1 ? askConfirm("admin-agent", "p-alpha:on")() : b.confirmToken === "ct_1" ? res(200, { ok: true, on: true }) : res(403, {}));
    agentSwitch();
    await waitFor(() => expect(theSwitch().getAttribute("aria-readonly")).toBeNull());
    fireEvent.click(theSwitch());
    const sheet = await screen.findByTestId("permission-confirm");
    await within(sheet).findByTestId("permission-confirm-password");
    expect(within(sheet).getByText("Confirm it's you")).toBeTruthy();
    expect(within(sheet).getByTestId("permission-confirm-allow").textContent).toBe("Turn on");
    // The password manager can offer this login's password for this server.
    const username = sheet.querySelector('input[autocomplete="username"]') as HTMLInputElement;
    expect(username.value).toBe("sam");
    expect((within(sheet).getByTestId("permission-confirm-password") as HTMLInputElement).type).toBe("password");
    await typePasswordAndConfirm();
    await waitFor(() => expect(theSwitch().getAttribute("aria-checked")).toBe("true"));
    expect(screen.queryByTestId("permission-confirm")).toBeNull();
    expect(posts("/cli/vault/confirm/start")).toEqual([{ action: "admin-agent", secretId: "p-alpha:on" }]);
    expect(posts("/cli/vault/confirm/finish")).toEqual([{ action: "admin-agent", secretId: "p-alpha:on", method: "connect-password", password: PASSWORD }]);
    expect(posts("/cli/admin-agent/switch")).toEqual([
      { workspace: "p-alpha", mode: "on" },
      { workspace: "p-alpha", mode: "on", confirmToken: "ct_1" },
    ]);
    expect(lineOf("admin-agent-row")).toBeNull();
  });

  it("the password goes to that server once, in the finish body, and nowhere else", async () => {
    const logs = (["log", "info", "warn", "error", "debug"] as const).map((k) => vi.spyOn(console, k).mockImplementation(() => {}));
    let n = 0;
    routes["POST /cli/admin-agent/switch"] = () => (++n === 1 ? askConfirm("admin-agent", "p-alpha:on")() : res(200, { ok: true, on: true }));
    agentSwitch();
    await waitFor(() => expect(theSwitch().getAttribute("aria-readonly")).toBeNull());
    fireEvent.click(theSwitch());
    const pw = (await screen.findByTestId("permission-confirm-password")) as HTMLInputElement;
    fireEvent.change(pw, { target: { value: PASSWORD } });
    await act(async () => {
      fireEvent.click(screen.getByTestId("permission-confirm-allow"));
    });
    // Cleared from the field the moment it is sent.
    expect(pw.value).toBe("");
    await waitFor(() => expect(theSwitch().getAttribute("aria-checked")).toBe("true"));
    const carrying = sent.filter((s) => JSON.stringify(s).includes(PASSWORD));
    expect(carrying).toHaveLength(1);
    expect(carrying[0].path).toBe("/cli/vault/confirm/finish");
    expect(new URL(carrying[0].url).origin).toBe(URL_);
    // Never in a URL, and no redirect may carry it elsewhere.
    expect(carrying[0].url).not.toContain(PASSWORD);
    expect(carrying[0].init.maxRedirections).toBe(0);
    for (const s of sent.filter((x) => x !== carrying[0])) expect(s.url + s.body).not.toContain(PASSWORD);
    // Not kept on the phone, not logged.
    for (const store of [localStorage, sessionStorage]) {
      for (let i = 0; i < store.length; i++) expect(store.getItem(store.key(i)!) ?? "").not.toContain(PASSWORD);
    }
    for (const spy of logs) for (const call of spy.mock.calls) expect(JSON.stringify(call)).not.toContain(PASSWORD);
    expect(document.body.innerHTML).not.toContain(PASSWORD);
    logs.forEach((s) => s.mockRestore());
  });

  it("Cancel changes nothing and says nothing", async () => {
    routes["POST /cli/admin-agent/switch"] = askConfirm("admin-agent", "p-alpha:on");
    agentSwitch();
    await waitFor(() => expect(theSwitch().getAttribute("aria-readonly")).toBeNull());
    fireEvent.click(theSwitch());
    await screen.findByTestId("permission-confirm-password");
    fireEvent.click(screen.getByTestId("permission-confirm-cancel"));
    await waitFor(() => expect(screen.queryByTestId("permission-confirm")).toBeNull());
    expect(theSwitch().getAttribute("aria-checked")).toBe("false");
    expect(theSwitch().getAttribute("aria-busy")).toBeNull();
    expect(lineOf("admin-agent-row")).toBeNull();
    expect(posts("/cli/admin-agent/switch")).toHaveLength(1);
    expect(posts("/cli/vault/confirm/finish")).toHaveLength(0);
  });

  it("a wrong password says so in the sheet and sends nothing more", async () => {
    routes["POST /cli/admin-agent/switch"] = askConfirm("admin-agent", "p-alpha:on");
    agentSwitch();
    await waitFor(() => expect(theSwitch().getAttribute("aria-readonly")).toBeNull());
    fireEvent.click(theSwitch());
    const pw = (await screen.findByTestId("permission-confirm-password")) as HTMLInputElement;
    fireEvent.change(pw, { target: { value: "nope" } });
    await act(async () => {
      fireEvent.click(screen.getByTestId("permission-confirm-allow"));
    });
    await waitFor(() => expect(screen.getByTestId("permission-confirm-error").textContent).toContain("didn't match"));
    expect(posts("/cli/admin-agent/switch")).toHaveLength(1);
  });

  const refusals: [string, () => ReturnType<typeof res>, string][] = [
    ["409 with no confirm: no way to check here, how to set one up", () => res(409, { ok: false, error: { code: "vault_presence_required", hint: "Turning on an Admin Agent needs you to confirm it's you" }, confirm: null }), ADMIN_NO_CHECK],
    ["403 owner_only", () => res(403, { ok: false, error: { code: "owner_only", hint: "only the server's owner turns K5 Admin Agents on or off. Agents: don't run it" } }), "Only the server's owner can change this."],
    ["409 admin_agents_not_available", () => res(409, { ok: false, error: { code: "admin_agents_not_available", hint: "Not available on this server yet." } }), "Not available on this server yet."],
    ["409 admin_agents_off", () => res(409, { ok: false, error: { code: "admin_agents_off", hint: "K5 Admin Agents are off on this server." } }), "Admin Agents are off on this server. Turn them on in the server's settings first."],
  ];
  for (const [name, answer, words] of refusals) {
    it(`ON refused, ${name}: no sheet, the switch stays off, a plain line`, async () => {
      routes["POST /cli/admin-agent/switch"] = answer;
      agentSwitch();
      await waitFor(() => expect(theSwitch().getAttribute("aria-readonly")).toBeNull());
      fireEvent.click(theSwitch());
      await waitFor(() => expect(lineOf("admin-agent-row")).toBe(words));
      expect(screen.queryByTestId("permission-confirm")).toBeNull();
      expect(theSwitch().getAttribute("aria-checked")).toBe("false");
      expect(lineOf("admin-agent-row")).not.toMatch(/k5 |\{|Agents: don't/);
    });
  }

  it("Settings: its own group, named, with the hint", async () => {
    agentSwitch("p-alpha", false);
    const group = await screen.findByTestId("admin-agent-group");
    expect(within(group).getAllByText("K5 Admin Agent").length).toBeGreaterThan(0);
    expect(within(group).getByTestId("admin-agent-row-hint").textContent).toContain("manage your other agents' permissions");
  });
});

describe("who sees the Admin Agent switches", () => {
  it("the agent's: the Owner, while the server's Admin Agents are on; never an Admin or a Member", () => {
    const scope = scopeFor("s1");
    expect(showAdminAgentSwitch(scope, owner)).toBe(true);
    expect(showAdminAgentSwitch(scope, { owner: true })).toBe(true);
    expect(showAdminAgentSwitch(scope, admin)).toBe(false);
    expect(showAdminAgentSwitch(scope, member)).toBe(false);
    expect(showAdminAgentSwitch(scope, null)).toBe(false);
    expect(showAdminAgentSwitch(scope, { owner: true, role: "owner", unverified: true })).toBe(false);
    noteBootStatus("s1", { version: "0.47.7", features: ["admin-agent-setup-v1"] } as never);
    expect(showAdminAgentSwitch(scope, owner)).toBe(false);
  });

  it("the server's: the Owner, on a server that can have them; an older server never", () => {
    const scope = scopeFor("s1");
    expect(showAdminAgentsSwitch(scope, owner)).toBe(true);
    expect(showAdminAgentsSwitch(scope, admin)).toBe(false);
    noteBootStatus("s1", { version: "0.47.7", features: ["admin-agent-setup-v1"] } as never);
    expect(showAdminAgentsSwitch(scope, owner)).toBe(true);
    noteBootStatus("s1", { version: "0.46.20", features: [] } as never);
    expect(showAdminAgentsSwitch(scope, owner)).toBe(false);
  });

  it("in the drawer it is the Permissions' top row for the Owner; an Admin's drawer has none and asks nothing", async () => {
    const row = { id: "p-alpha", path: "/w/alpha", allowRemoteInstruct: 1 };
    render(<AgentSettingsBody scope={scopeFor("s1")} row={row} name="Alpha" identity={owner} onChanged={() => {}} compact />);
    const tile = await screen.findByTestId("agent-access-switches");
    expect(tile.firstElementChild?.getAttribute("data-testid")).toBe("admin-agent-row");
    cleanup();
    sent = [];
    render(<AgentSettingsBody scope={scopeFor("s1")} row={row} name="Alpha" identity={admin} onChanged={() => {}} compact />);
    await screen.findByTestId("agent-access-switches");
    expect(screen.queryByTestId("admin-agent-row")).toBeNull();
    expect(sent.some((s) => s.path.startsWith("/cli/admin-agent"))).toBe(false);
  });
});

describe("the server's Admin Agents switch", () => {
  const serverSwitch = () => screen.getByTestId("admin-agents-row-switch");

  it("ON asks the Owner to confirm, then sends {mode:on, confirmToken}", async () => {
    let n = 0;
    routes["POST /cli/admin-agent/beta"] = (b) => (++n === 1 ? askConfirm("admin-agents", "beta-on")() : b.confirmToken === "ct_1" ? res(200, { ok: true, on: true, changed: true }) : res(403, {}));
    render(<AdminAgentsGroup scope={scopeFor("s1")} />);
    await waitFor(() => expect(serverSwitch().getAttribute("aria-readonly")).toBeNull());
    expect(screen.getByText("K5 Admin Agents")).toBeTruthy();
    fireEvent.click(serverSwitch());
    await typePasswordAndConfirm();
    await waitFor(() => expect(serverSwitch().getAttribute("aria-checked")).toBe("true"));
    expect(posts("/cli/admin-agent/beta")).toEqual([{ mode: "on" }, { mode: "on", confirmToken: "ct_1" }]);
    expect(posts("/cli/vault/confirm/finish")).toEqual([{ action: "admin-agents", secretId: "beta-on", method: "connect-password", password: PASSWORD }]);
  });

  it("OFF is one tap", async () => {
    routes["GET /cli/admin-agent/beta"] = () => res(200, { ok: true, on: true, available: true, ready: true, notReady: [] });
    routes["POST /cli/admin-agent/beta"] = () => res(200, { ok: true, on: false, changed: true });
    render(<AdminAgentsGroup scope={scopeFor("s1")} />);
    await waitFor(() => expect(serverSwitch().getAttribute("aria-checked")).toBe("true"));
    fireEvent.click(serverSwitch());
    await waitFor(() => expect(serverSwitch().getAttribute("aria-checked")).toBe("false"));
    expect(posts("/cli/admin-agent/beta")).toEqual([{ mode: "off" }]);
    expect(sent.some((s) => s.path.startsWith("/cli/vault/confirm"))).toBe(false);
  });

  it("only the vault password offered: no password box (it never confirms this step)", async () => {
    routes["POST /cli/admin-agent/beta"] = askConfirm("admin-agents", "beta-on");
    routes["POST /cli/vault/confirm/start"] = () => res(200, { methods: ["vault-password"], expiresIn: 60 });
    render(<AdminAgentsGroup scope={scopeFor("s1")} />);
    await waitFor(() => expect(serverSwitch().getAttribute("aria-readonly")).toBeNull());
    fireEvent.click(serverSwitch());
    expect((await screen.findByTestId("permission-confirm-unavailable")).textContent).toBe(ADMIN_NO_CHECK);
    expect(screen.queryByTestId("permission-confirm-password")).toBeNull();
  });
});

describe("reading the server's answers", () => {
  it("a confirm only for the two admin actions, on a 403, with a binding", () => {
    const body = (confirm: unknown, code = "vault_presence_required") => JSON.stringify({ ok: false, error: { code, hint: "" }, confirm });
    expect(adminConfirmOf(403, body({ action: "admin-agent", secretId: "p1:on" }))).toEqual({ action: "admin-agent", secretId: "p1:on" });
    expect(adminConfirmOf(403, body({ action: "admin-agents", secretId: "beta-on" }))).toEqual({ action: "admin-agents", secretId: "beta-on" });
    expect(adminConfirmOf(409, body(null))).toBeNull();
    expect(adminConfirmOf(403, body({ action: "agent-access-on", secretId: "x" }))).toBeNull();
    expect(adminConfirmOf(403, body({ action: "admin-agent", secretId: "" }))).toBeNull();
    expect(adminConfirmOf(403, body({ action: "admin-agent", secretId: "p1:on" }, "owner_only"))).toBeNull();
    expect(adminRefusalText(409, body(null))).toBe(ADMIN_NO_CHECK);
    expect(adminRefusalText(500, "<html>")).toBe("Couldn't change this. Try again.");
  });
});
