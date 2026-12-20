// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock("../api/scopedFetch", () => ({ scopedFetch: fetchMock }));
const who = vi.hoisted(() => ({
  identity: { username: "a", owner: false, role: "admin" } as { username: string; owner: boolean; role?: string | null; unverified?: true } | null,
}));
vi.mock("../lib/useSessionIdentity", () => ({ useSessionIdentity: () => who.identity }));
const device = vi.hoisted(() => ({ check: vi.fn() }));
vi.mock("../lib/localAuth", async (orig) => ({
  ...(await orig<typeof import("../lib/localAuth")>()),
  confirmWithDevice: (...a: unknown[]) => device.check(...a),
}));
const native = vi.hoisted(() => ({ ios: false, open: vi.fn() }));
vi.mock("../lib/nativePicker", async (orig) => ({
  ...(await orig<typeof import("../lib/nativePicker")>()),
  isIosWebView: () => native.ios,
}));
const idRetry = vi.hoisted(() => vi.fn());
vi.mock("../lib/sessionAuthor", async (orig) => ({
  ...(await orig<typeof import("../lib/sessionAuthor")>()),
  ensureIdentity: (...a: unknown[]) => idRetry(...a),
}));
vi.mock("./approvals", async (orig) => ({
  ...(await orig<typeof import("./approvals")>()),
  openApproval: (...a: unknown[]) => native.open(...a),
}));

import type { ServerScope } from "../api/scope";
import { AgentDrawerSheet } from "./AgentDrawerSheet";
import {
  ONE_AT_A_TIME,
  OWNER_ONLY_NOTE,
  PHONE_SIGN_IN_ONLY,
  TURN_ON_FROM_DESKTOP,
  UNREACHABLE,
  WORKSPACE_UNKNOWN,
} from "./agentAccess";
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
  native.ios = false;
  native.open.mockReset();
  native.open.mockResolvedValue({ outcome: "approved" });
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
    expect(await screen.findByTestId("agent-access-error")).toHaveProperty("textContent", "Not changed: Face ID was canceled.");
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

describe("agent drawer: Agent tab, ON through a signed approval", () => {
  const SIGNED = {
    id: "s1",
    supports: (f: string) => f === "agent-access-write-v1" || f === "agent-access-signed-on-v1",
    httpBase: () => "https://s1.example",
    username: () => "alex",
  } as unknown as ServerScope;
  const requests = () => calls("/cli/agent-access/request-on");
  let onAnswer: () => unknown = () => ok({ ok: true, id: "ap_0123456789abcdef", kind: "k2.agent.access" });
  beforeEach(() => {
    native.ios = true;
    onAnswer = () => ok({ ok: true, id: "ap_0123456789abcdef", kind: "k2.agent.access" });
    routes["/cli/agent-access/request-on"] = () => onAnswer();
  });

  it("tap an OFF switch: POST request-on exactly, open the approval with its id, then re-read", async () => {
    open(SIGNED);
    await screen.findByTestId("agent-access-switches");
    expect(row$("dns_manage").dataset.tappable).toBe("1");
    expect(within(row$("dns_manage")).queryByTestId("agent-access-note")).toBeNull();
    fireEvent.click(switchOf("dns_manage"));
    await waitFor(() => expect(requests()).toHaveLength(1));
    const [, , opts] = requests()[0];
    expect(opts.method).toBe("POST");
    expect(JSON.parse(opts.body)).toEqual({ workspace: "/w/alpha", toggle: "dns_manage" });
    await waitFor(() => expect(native.open).toHaveBeenCalledWith("s1", "https://s1.example", "ap_0123456789abcdef"));
    // No extra confirm, no localAuth: the native screen is both.
    expect(screen.queryByTestId("agent-access-confirm")).toBeNull();
    expect(device.check).not.toHaveBeenCalled();
    await waitFor(() => expect(calls("/cli/projects/list")).toHaveLength(2));
    expect(screen.queryByTestId("agent-access-error")).toBeNull();
    expect(posts()).toHaveLength(0);
  });

  it("a core sub-switch asks with its core (the owner: raising a core is hers)", async () => {
    who.identity = { username: "o", owner: true, role: "owner" };
    open(SIGNED);
    await screen.findByTestId("agent-access-switches");
    fireEvent.click(switchOf("app_core:files"));
    await waitFor(() => expect(requests()).toHaveLength(1));
    expect(JSON.parse(requests()[0][2].body)).toEqual({ workspace: "/w/alpha", toggle: "app_core", core: "files" });
  });

  it("declined: 'Not changed.' and a re-read", async () => {
    native.open.mockResolvedValue({ outcome: "declined" });
    open(SIGNED);
    await screen.findByTestId("agent-access-switches");
    fireEvent.click(switchOf("dns_manage"));
    expect(await screen.findByTestId("agent-access-error")).toHaveProperty("textContent", "Not changed.");
    await waitFor(() => expect(calls("/cli/projects/list")).toHaveLength(2));
  });

  it("failed: 'Couldn't finish the approval.' and nothing raw", async () => {
    native.open.mockResolvedValue({ outcome: "failed", detail: "Error: plugin boom {\"x\":1}" });
    open(SIGNED);
    await screen.findByTestId("agent-access-switches");
    fireEvent.click(switchOf("dns_manage"));
    expect(await screen.findByTestId("agent-access-error")).toHaveProperty("textContent", "Couldn't finish the approval.");
  });

  it("a malformed id never opens the screen: 'Couldn't finish the approval.' and a re-read", async () => {
    onAnswer = () => ok({ ok: true, id: "ap_a/b" });
    open(SIGNED);
    await screen.findByTestId("agent-access-switches");
    fireEvent.click(switchOf("dns_manage"));
    expect(await screen.findByTestId("agent-access-error")).toHaveProperty("textContent", "Couldn't finish the approval.");
    expect(native.open).not.toHaveBeenCalled();
    await waitFor(() => expect(calls("/cli/projects/list")).toHaveLength(2));
  });

  it("no_enrolled_key: the two-step note; no approval screen; a re-read", async () => {
    onAnswer = () =>
      refused(403, { error: { code: "no_enrolled_key", hint: "At your computer, run k2 approve keys enrol --login <you> and follow it" } });
    open(SIGNED);
    await screen.findByTestId("agent-access-switches");
    fireEvent.click(switchOf("dns_manage"));
    expect(await screen.findByTestId("agent-access-error")).toHaveProperty(
      "textContent",
      "To turn permissions on from this phone, set up approver keys: 1) here, Settings → Approvals → Approver keys; 2) on your computer: k2 approve keys enrol --login alex."
    );
    expect(native.open).not.toHaveBeenCalled();
    await waitFor(() => expect(calls("/cli/projects/list")).toHaveLength(2));
  });

  it("an ON switch still turns off the OFF way (confirm, Face ID, /set)", async () => {
    open(SIGNED);
    await screen.findByTestId("agent-access-switches");
    fireEvent.click(switchOf("remote_instruct"));
    fireEvent.click(screen.getByTestId("agent-access-confirm-off"));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(JSON.parse(posts()[0][2].body)).toEqual({ workspace: "/w/alpha", toggle: "remote_instruct", value: false });
    expect(requests()).toHaveLength(0);
  });

  it("desktop-only for ON keeps the desktop line (vault_manage)", async () => {
    row = { ...ROW, agentsCanManageVault: 0 };
    open(SIGNED);
    await screen.findByTestId("agent-access-switches");
    expect(row$("vault_manage").dataset.tappable).toBe("0");
    expect(within(row$("vault_manage")).getByTestId("agent-access-note").textContent).toBe("Turn it on from the desktop.");
    fireEvent.click(switchOf("vault_manage"));
    expect(requests()).toHaveLength(0);
  });

  it("without agent-access-signed-on-v1 OFF switches stay non-tappable, as today", async () => {
    open(WRITE);
    await screen.findByTestId("agent-access-switches");
    expect(row$("dns_manage").dataset.tappable).toBe("0");
    expect(within(row$("dns_manage")).getByTestId("agent-access-note").textContent).toBe("Turn it on from the desktop.");
    fireEvent.click(switchOf("dns_manage"));
    fireEvent.click(switchOf("app_core:files"));
    expect(requests()).toHaveLength(0);
    expect(native.open).not.toHaveBeenCalled();
  });

  it("off iOS ON stays read-only", async () => {
    native.ios = false;
    open(SIGNED);
    await screen.findByTestId("agent-access-switches");
    expect(row$("dns_manage").dataset.tappable).toBe("0");
    fireEvent.click(switchOf("dns_manage"));
    expect(requests()).toHaveLength(0);
  });
});

describe("agent drawer: every tap says something, under its own switch", () => {
  const SIGNED = {
    id: "s1",
    supports: (f: string) => f === "agent-access-write-v1" || f === "agent-access-signed-on-v1",
    httpBase: () => "https://s1.example",
    username: () => "alex",
    cliName: () => "k5",
  } as unknown as ServerScope;
  const requests = () => calls("/cli/agent-access/request-on");
  const SIDECARS_OFF = { ...ROW, agentsCanManageAgents: 0, agentsCanHireAgents: 1, agentsCanManageVault: 0, agentsCanUseCompute: 1 };
  let onAnswer: () => unknown = () => ok({ ok: true, id: "ap_0123456789abcdef" });
  beforeEach(() => {
    native.ios = true;
    row = SIDECARS_OFF;
    onAnswer = () => ok({ ok: true, id: "ap_0123456789abcdef" });
    routes["/cli/agent-access/request-on"] = () => onAnswer();
    idRetry.mockReset();
    idRetry.mockResolvedValue(null);
  });
  const lineIn = (id: string) => within(row$(id)).queryByTestId("agent-access-error")?.textContent ?? null;
  const whyIn = (id: string) => within(row$(id)).queryByTestId("agent-access-why")?.textContent ?? null;

  it("sidecars OFF → request-on refused (no approver key): the steps show under that switch, not off-screen", async () => {
    onAnswer = () =>
      refused(403, { ok: false, error: { code: "no_enrolled_key", hint: "this phone has no Face ID approver key on this server yet. run k5 approve keys enrol --login <you>" } });
    open(SIGNED);
    await screen.findByTestId("agent-access-switches");
    fireEvent.click(switchOf("agents_manage"));
    await waitFor(() => expect(lineIn("agents_manage")).toContain("set up approver keys"));
    expect(lineIn("agents_manage")).toContain("k5 approve keys enrol --login alex.");
    expect(native.open).not.toHaveBeenCalled();
    expect(switchOf("agents_manage").getAttribute("aria-checked")).toBe("false");
  });

  it("request-on from a sign-in that isn't this phone's (phone_only): the phone's words, not the server's route", async () => {
    onAnswer = () =>
      refused(403, { ok: false, error: { code: "phone_only", hint: "request-on is for a paired phone's sign-in; at the desktop, turn a permission on with POST /cli/agent-access/set" } });
    open(SIGNED);
    await screen.findByTestId("agent-access-switches");
    fireEvent.click(switchOf("agents_manage"));
    await waitFor(() => expect(lineIn("agents_manage")).toBe(PHONE_SIGN_IN_ONLY));
    expect(lineIn("agents_manage")).not.toContain("/cli/");
  });

  it("while it asks: 'Asking the server…' under it; another tap says to wait; one request only", async () => {
    let answer!: (v: unknown) => void;
    onAnswer = () => new Promise((r) => (answer = r));
    open(SIGNED);
    await screen.findByTestId("agent-access-switches");
    fireEvent.click(switchOf("agents_manage"));
    await waitFor(() => expect(whyIn("agents_manage")).toBe("Asking the server…"));
    fireEvent.click(switchOf("agents_manage"));
    fireEvent.click(switchOf("agents_hire"));
    expect(whyIn("agents_hire")).toBe(ONE_AT_A_TIME);
    expect(screen.queryByTestId("agent-access-confirm")).toBeNull();
    expect(requests()).toHaveLength(1);
    answer(ok({ ok: true, id: "ap_0123456789abcdef" }));
    await waitFor(() => expect(native.open).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(whyIn("agents_manage")).toBeNull());
  });

  it("no answer from the server: a line, and the next tap asks again (never stuck)", async () => {
    onAnswer = () => {
      throw new Error("offline");
    };
    open(SIGNED);
    await screen.findByTestId("agent-access-switches");
    fireEvent.click(switchOf("agents_manage"));
    await waitFor(() => expect(lineIn("agents_manage")).toBe(UNREACHABLE));
    onAnswer = () => ok({ ok: true, id: "ap_0123456789abcdef" });
    fireEvent.click(switchOf("agents_manage"));
    await waitFor(() => expect(requests()).toHaveLength(2));
    await waitFor(() => expect(native.open).toHaveBeenCalledTimes(1));
  });

  it("the approval screen ends without a result: a line, and the switch stays off", async () => {
    native.open.mockResolvedValue({ outcome: "failed" });
    open(SIGNED);
    await screen.findByTestId("agent-access-switches");
    fireEvent.click(switchOf("agents_manage"));
    await waitFor(() => expect(lineIn("agents_manage")).toBe("Couldn't finish the approval."));
    expect(switchOf("agents_manage").getAttribute("aria-checked")).toBe("false");
  });

  it("a re-read that fails afterwards doesn't lock the switches", async () => {
    native.open.mockResolvedValue({ outcome: "declined" });
    open(SIGNED);
    await screen.findByTestId("agent-access-switches");
    const base = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (sc: unknown, path: string, o: unknown) => {
      if (path === "/cli/projects/list") throw new Error("gone");
      return base(sc, path, o);
    });
    fireEvent.click(switchOf("agents_manage"));
    await waitFor(() => expect(lineIn("agents_manage")).toBe("Not changed."));
    fireEvent.click(switchOf("agents_manage"));
    await waitFor(() => expect(requests()).toHaveLength(2));
  });

  it("a row with no workspace path: says so, sends nothing", async () => {
    row = { ...SIDECARS_OFF, path: undefined };
    open(SIGNED);
    await screen.findByTestId("agent-access-switches");
    fireEvent.click(switchOf("agents_manage"));
    await waitFor(() => expect(lineIn("agents_manage")).toBe(WORKSPACE_UNKNOWN));
    expect(requests()).toHaveLength(0);
  });

  it("ON → OFF: Face ID canceled and a refusal both show under the switch, which stays on", async () => {
    open(SIGNED);
    await screen.findByTestId("agent-access-switches");
    device.check.mockResolvedValueOnce("cancelled");
    fireEvent.click(switchOf("agents_hire"));
    fireEvent.click(screen.getByTestId("agent-access-confirm-off"));
    await waitFor(() => expect(lineIn("agents_hire")).toBe("Not changed: Face ID was canceled."));
    setAnswer = () => refused(403, { ok: false, error: { code: "role_required", hint: "" } });
    fireEvent.click(switchOf("agents_hire"));
    fireEvent.click(screen.getByTestId("agent-access-confirm-off"));
    await waitFor(() => expect(lineIn("agents_hire")).toBe("Your account can't change this agent's switches."));
    expect(switchOf("agents_hire").getAttribute("aria-checked")).toBe("true");
  });

  it("read-only switches: a tap says why under it, sends nothing, and doesn't look tappable", async () => {
    row = { ...SIDECARS_OFF, agentsCanManageSkin: 0, agentsCanManageAppsFull: 0 };
    who.identity = { username: "a", owner: false, role: "admin" };
    open(SIGNED);
    await screen.findByTestId("agent-access-switches");
    // Desktop-only for ON.
    fireEvent.click(switchOf("vault_manage"));
    expect(whyIn("vault_manage")).toBe(TURN_ON_FROM_DESKTOP);
    // A child under an OFF parent (disabled, yet the tap arrives).
    expect(switchOf("apps_manage_full").hasAttribute("disabled")).toBe(false);
    expect(switchOf("apps_manage_full").getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(switchOf("apps_manage_full"));
    expect(whyIn("apps_manage_full")).toBe("Turn on \u201cBuild and run Apps (Beta)\u201d first.");
    // Owner-only for an Admin, both ways.
    fireEvent.click(switchOf("app_users"));
    expect(whyIn("app_users")).toBe(OWNER_ONLY_NOTE);
    fireEvent.click(switchOf("apps_build"));
    expect(whyIn("apps_build")).toBe("Only the server's owner can turn this on.");
    for (const id of ["vault_manage", "apps_manage_full", "app_users", "apps_build"]) {
      expect(row$(id).dataset.tappable).toBe("0");
      expect(switchOf(id).getAttribute("aria-readonly")).toBe("true");
    }
    expect(requests()).toHaveLength(0);
    expect(posts()).toHaveLength(0);
    expect(screen.queryByTestId("agent-access-confirm")).toBeNull();
  });

  it("a Member: every tap says only an owner or an admin can change it", async () => {
    who.identity = { username: "m", owner: false, role: "member" };
    open(SIGNED);
    await screen.findByTestId("agent-access-switches");
    for (const id of ["agents_manage", "agents_hire", "remote_instruct"]) {
      fireEvent.click(switchOf(id));
      expect(whyIn(id)).toBe("Only the server's owner or an admin can change this.");
    }
    expect(requests()).toHaveLength(0);
  });

  it("who you are couldn't be read: a tap says so and asks the server again", async () => {
    who.identity = { username: "a", owner: false, unverified: true } as typeof who.identity;
    open(SIGNED);
    await screen.findByTestId("agent-access-switches");
    fireEvent.click(switchOf("agents_manage"));
    expect(whyIn("agents_manage")).toBe("Couldn't check who you are on this server. Try again.");
    expect(idRetry).toHaveBeenCalledWith(SIGNED, { fresh: true });
    expect(requests()).toHaveLength(0);
    // Said over the switches too, without a tap, with a way to ask again.
    expect(screen.getByTestId("agent-access-identity").textContent).toContain("Couldn't check who you are on this server");
    idRetry.mockClear();
    fireEvent.click(screen.getByTestId("agent-access-identity-retry"));
    expect(idRetry).toHaveBeenCalledWith(SIGNED, { fresh: true });
  });

  it("an older server without the write capability: a tap says to use the desktop", async () => {
    open(OLD);
    await screen.findByTestId("agent-access-switches");
    fireEvent.click(switchOf("agents_manage"));
    expect(whyIn("agents_manage")).toBe(TURN_ON_FROM_DESKTOP);
    fireEvent.click(switchOf("agents_hire"));
    expect(whyIn("agents_hire")).toBe("Turn it off from the desktop.");
    expect(posts()).toHaveLength(0);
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
