// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock("../api/scopedFetch", () => ({ scopedFetch: fetchMock }));
const who = vi.hoisted(() => ({ identity: { username: "a", owner: false, role: "admin" } as { username: string; owner: boolean; role?: string | null } | null }));
vi.mock("../lib/useSessionIdentity", () => ({ useSessionIdentity: () => who.identity }));
const device = vi.hoisted(() => ({ check: vi.fn() }));
vi.mock("../lib/localAuth", async (orig) => ({
  ...(await orig<typeof import("../lib/localAuth")>()),
  confirmWithDevice: (...a: unknown[]) => device.check(...a),
}));

import type { ServerScope } from "../api/scope";
import { AgentDrawerSheet } from "./AgentDrawerSheet";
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

const ROW = {
  id: "p1",
  name: "Alpha",
  path: "/w/alpha",
  handle: "alpha",
  color: "#3b82f6",
  allowRemoteInstruct: 1,
  dnsManageEnabled: 0,
  agentsCanManageSkin: 1,
  agentsCanManageAppsFull: 1,
  agentsCanManageAppUsers: 1,
  appCores: '["db"]',
  agentsCanOperateCompute: 1,
  masterAllows: ["remote_instruct"],
  workspaces: [
    { id: "w0", type: "main", name: "main", worktreePath: "/w/alpha" },
    { id: "w1", type: "worktree", name: "agent/alpha/fix-login", branch: "fix-login", worktreePath: "/w/alpha-wt" },
  ],
};

const ok = (body: unknown) => ({ ok: true, status: 200, text: JSON.stringify(body) });
const refused = (status: number, body: unknown) => ({ ok: false, status, text: JSON.stringify(body) });

let row: Record<string, unknown> = ROW;
let setAnswer: () => unknown = () => ok({ ok: true });
let routes: Record<string, () => unknown> = {};

function scopeWith(features: string[]): ServerScope {
  return { id: "s1", supports: (f: string) => features.includes(f) } as unknown as ServerScope;
}
const WRITE = scopeWith(["agent-access-write-v1"]);
const OLD = scopeWith([]);

const calls = (path: string) => fetchMock.mock.calls.filter((c) => c[1] === path);
const posts = () => calls("/cli/agent-access/set");

beforeEach(() => {
  who.identity = { username: "a", owner: false, role: "admin" };
  row = ROW;
  setAnswer = () => ok({ ok: true });
  routes = {};
  device.check.mockReset();
  device.check.mockResolvedValue("ok");
  fetchMock.mockImplementation(async (_scope: unknown, path: string) => {
    if (path === "/cli/projects/list") return ok([row]);
    if (path === "/cli/agent-access/set") return setAnswer();
    const r = routes[path];
    return r ? r() : ok([]);
  });
});
afterEach(() => {
  cleanup();
  fetchMock.mockReset();
});

function open(scope: ServerScope, onChangeIcon: (() => void) | null = () => {}) {
  render(<AgentDrawerSheet scope={scope} agent={agent} target={target} onChangeIcon={onChangeIcon} onClose={() => {}} />);
}
const row$ = (id: string) => screen.getAllByTestId("agent-access-row").find((r) => r.dataset.switch === id)!;
const switchOf = (id: string) => within(row$(id)).getByRole("switch");

describe("agent drawer: Agent tab", () => {
  it("shows the picture, colour, name and handle; the picture opens Change icon", async () => {
    const onChangeIcon = vi.fn();
    open(WRITE, onChangeIcon);
    expect(screen.getByTestId("agent-drawer-name").textContent).toBe("Alpha");
    expect(await screen.findByTestId("agent-drawer-handle")).toHaveProperty("textContent", "@alpha");
    expect(screen.getByTestId("agent-drawer-color").textContent).toContain("#3b82f6");
    fireEvent.click(screen.getByRole("button", { name: "Change icon for Alpha" }));
    expect(onChangeIcon).toHaveBeenCalledTimes(1);
  });

  it("a master switch the server allows for all says so", async () => {
    open(WRITE);
    await screen.findByTestId("agent-access-switches");
    expect(within(row$("remote_instruct")).getByTestId("agent-access-master").textContent).toBe("Allowed for all agents by the server setting");
    expect(within(row$("dns_manage")).queryByTestId("agent-access-master")).toBeNull();
  });

  it("confirm, then Face ID, then POST exactly {workspace, toggle, value:false}, then a re-read", async () => {
    open(WRITE);
    await screen.findByTestId("agent-access-switches");
    expect(calls("/cli/projects/list")).toHaveLength(1);
    fireEvent.click(switchOf("remote_instruct"));
    expect(screen.getByTestId("agent-access-confirm-title").textContent).toBe(
      "Turn off Let agents on other servers message this agent for Alpha?"
    );
    expect(device.check).not.toHaveBeenCalled();
    expect(posts()).toHaveLength(0);
    fireEvent.click(screen.getByTestId("agent-access-confirm-off"));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(device.check).toHaveBeenCalledWith("Turn off Let agents on other servers message this agent for Alpha");
    const [, , opts] = posts()[0];
    expect(opts.method).toBe("POST");
    expect(JSON.parse(opts.body)).toEqual({ workspace: "/w/alpha", toggle: "remote_instruct", value: false });
    await waitFor(() => expect(calls("/cli/projects/list")).toHaveLength(2));
    await waitFor(() => expect(screen.queryByTestId("agent-access-confirm")).toBeNull());
  });

  it("a core sub-switch sends its core", async () => {
    open(WRITE);
    await screen.findByTestId("agent-access-switches");
    fireEvent.click(switchOf("app_core:db"));
    fireEvent.click(screen.getByTestId("agent-access-confirm-off"));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(JSON.parse(posts()[0][2].body)).toEqual({ workspace: "/w/alpha", toggle: "app_core", value: false, core: "db" });
  });

  it("Face ID cancelled: nothing is sent, the switch stays on, a plain line says so", async () => {
    device.check.mockResolvedValue("cancelled");
    open(WRITE);
    await screen.findByTestId("agent-access-switches");
    fireEvent.click(switchOf("remote_instruct"));
    fireEvent.click(screen.getByTestId("agent-access-confirm-off"));
    expect(await screen.findByTestId("agent-access-error")).toHaveProperty("textContent", "Not changed: Face ID was cancelled.");
    expect(posts()).toHaveLength(0);
    expect(switchOf("remote_instruct").getAttribute("aria-checked")).toBe("true");
  });

  it("no Face ID or passcode on this phone: nothing is sent", async () => {
    device.check.mockResolvedValue("unavailable");
    open(WRITE);
    await screen.findByTestId("agent-access-switches");
    fireEvent.click(switchOf("remote_instruct"));
    fireEvent.click(screen.getByTestId("agent-access-confirm-off"));
    expect(await screen.findByTestId("agent-access-error")).toHaveProperty(
      "textContent",
      "This phone needs Face ID or a passcode to change permissions."
    );
    expect(posts()).toHaveLength(0);
  });

  it("Cancel on the confirm sends nothing and asks no Face ID", async () => {
    open(WRITE);
    await screen.findByTestId("agent-access-switches");
    fireEvent.click(switchOf("remote_instruct"));
    fireEvent.click(screen.getByTestId("agent-access-confirm-cancel"));
    expect(screen.queryByTestId("agent-access-confirm")).toBeNull();
    expect(device.check).not.toHaveBeenCalled();
    expect(posts()).toHaveLength(0);
  });

  it("a refusal shows a plain line (never raw JSON) and re-reads", async () => {
    setAnswer = () => refused(403, { error: { code: "owner_only", hint: "" } });
    open(WRITE);
    await screen.findByTestId("agent-access-switches");
    fireEvent.click(switchOf("remote_instruct"));
    fireEvent.click(screen.getByTestId("agent-access-confirm-off"));
    const line = await screen.findByTestId("agent-access-error");
    expect(line.textContent).toBe("Only the server's owner can change this.");
    expect(line.textContent).not.toContain("{");
    await waitFor(() => expect(calls("/cli/projects/list")).toHaveLength(2));
  });

  it("an OFF switch never turns on: no confirm, no POST, 'Turn it on from the desktop.'", async () => {
    open(WRITE);
    await screen.findByTestId("agent-access-switches");
    expect(row$("dns_manage").dataset.tappable).toBe("0");
    expect(within(row$("dns_manage")).getByTestId("agent-access-note").textContent).toBe("Turn it on from the desktop.");
    fireEvent.click(switchOf("dns_manage"));
    fireEvent.click(switchOf("app_core:files"));
    expect(screen.queryByTestId("agent-access-confirm")).toBeNull();
    expect(posts()).toHaveLength(0);
  });

  it("never sends value:true, whatever is tapped", async () => {
    who.identity = { username: "o", owner: true, role: "owner" };
    open(WRITE);
    await screen.findByTestId("agent-access-switches");
    for (const r of screen.getAllByTestId("agent-access-row")) {
      fireEvent.click(within(r).getByRole("switch"));
      const confirm = screen.queryByTestId("agent-access-confirm-off");
      if (confirm) {
        fireEvent.click(confirm);
        await waitFor(() => expect(screen.queryByTestId("agent-access-confirm")).toBeNull());
      }
    }
    expect(posts().length).toBeGreaterThan(0);
    for (const c of posts()) expect(JSON.parse(c[2].body).value).toBe(false);
  });

  it("without agent-access-write-v1 every switch is read-only, as before", async () => {
    open(OLD);
    await screen.findByTestId("agent-access-switches");
    for (const r of screen.getAllByTestId("agent-access-row")) {
      expect(r.dataset.tappable).toBe("0");
      fireEvent.click(within(r).getByRole("switch"));
    }
    expect(screen.queryByTestId("agent-access-confirm")).toBeNull();
    expect(screen.getByTestId("agent-access-desktop-line")).toBeTruthy();
    expect(screen.queryByTestId("agent-access-note")).toBeNull();
    expect(posts()).toHaveLength(0);
  });

  it("a Member: read-only, and no Operate compute nodes", async () => {
    who.identity = { username: "m", owner: false, role: "member" };
    open(WRITE);
    await screen.findByTestId("agent-access-switches");
    expect(screen.getAllByTestId("agent-access-row").every((r) => r.dataset.tappable === "0")).toBe(true);
    expect(screen.getAllByTestId("agent-access-row").some((r) => r.dataset.switch === "compute_operate")).toBe(false);
  });

  it("an Admin can't change Apps' users (owner only)", async () => {
    open(WRITE);
    await screen.findByTestId("agent-access-switches");
    expect(row$("app_users").dataset.tappable).toBe("0");
    expect(row$("compute_operate").dataset.tappable).toBe("1");
  });
});

describe("agent drawer: Workspace tab", () => {
  it("API shows key names only; worktrees come from the row", async () => {
    who.identity = { username: "o", owner: true, role: "owner" };
    routes["/cli/api-keys/list"] = () =>
      ok({
        keys: [
          { id: "key-1", label: "ci-bot", allowedWorkspaces: '["Alpha"]', keySet: true, provider: "anthropic", baseUrl: "https://api.invalid" },
          { id: "key-2", label: null, allowedWorkspaces: "*", keySet: true },
          { id: "key-3", label: "other", allowedWorkspaces: '["Beta"]' },
          { id: "key-4", label: "gone", allowedWorkspaces: "*", revokedAt: 5 },
        ],
      });
    open(WRITE);
    fireEvent.click(screen.getByTestId("agent-drawer-tab-workspace"));
    const api = await screen.findByTestId("ws-section-api");
    await waitFor(() => expect(within(api).getAllByTestId("ws-item")).toHaveLength(2));
    expect(within(api).getAllByTestId("ws-item").map((i) => i.textContent)).toEqual(["ci-bot", "(no label)"]);
    expect(api.textContent).not.toMatch(/key-1|anthropic|api\.invalid|true/);
    const wt = screen.getByTestId("ws-section-worktrees");
    expect(within(wt).getAllByTestId("ws-item").map((i) => i.textContent)).toEqual(["fix-login"]);
  });

  it("a section refused with 403 is hidden; another failure is a quiet line", async () => {
    who.identity = { username: "o", owner: true, role: "owner" };
    routes["/cli/api-keys/list"] = () => refused(403, { error: "role_required" });
    routes["/cli/connections"] = () => ({ ok: false, status: 500, text: "boom" });
    routes["/cli/inbox/list"] = () => ok([{ id: "a" }, { id: "b" }]);
    open(WRITE);
    fireEvent.click(screen.getByTestId("agent-drawer-tab-workspace"));
    await waitFor(() => expect(within(screen.getByTestId("ws-section-inbox")).getByTestId("ws-inbox-count").textContent).toContain("2"));
    await waitFor(() => expect(screen.queryByTestId("ws-section-api")).toBeNull());
    expect(within(screen.getByTestId("ws-section-connections")).getByTestId("ws-error").textContent).toBe("Couldn't load this.");
    expect(screen.getByTestId("ws-section-connections").textContent).not.toContain("boom");
  });

  it("an Admin isn't asked for API keys (owner floor)", async () => {
    open(WRITE);
    fireEvent.click(screen.getByTestId("agent-drawer-tab-workspace"));
    await screen.findByTestId("ws-section-heartbeats");
    expect(screen.queryByTestId("ws-section-api")).toBeNull();
    expect(calls("/cli/api-keys/list")).toHaveLength(0);
    const hb = calls("/cli/heartbeat/list")[0];
    expect(hb[2].query).toEqual({ project: "/w/alpha" });
    expect(calls("/cli/connections")[0][2].query).toEqual({ action: "list", project: "/w/alpha" });
  });
});
