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
import { OWNER_KEEP_SHORT } from "../lib/ownerKeep";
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

  it("an Admin can't change Apps' users (owner only)", async () => {
    open(WRITE);
    await screen.findByTestId("agent-access-switches");
    expect(row$("app_users").dataset.tappable).toBe("0");
    expect(row$("compute_operate").dataset.tappable).toBe("1");
  });

  it("without agent-access-write-v1 every switch is read-only, as before", async () => {
    open(OLD);
    await screen.findByTestId("agent-access-switches");
    for (const r of screen.getAllByTestId("agent-access-row")) {
      expect(r.dataset.tappable).toBe("0");
      fireEvent.click(within(r).getByRole("switch"));
    }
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
    for (const r of screen.getAllByTestId("agent-access-row")) fireEvent.click(within(r).getByRole("switch"));
    expect(posts()).toHaveLength(0);
  });
});

describe("agent drawer: one tap, on and off (K5 0.47.0)", () => {
  const requests = () => calls("/cli/agent-access/request-on");
  const lineIn = (id: string) => within(row$(id)).queryByTestId("agent-access-error")?.textContent ?? null;
  const whyIn = (id: string) => within(row$(id)).queryByTestId("agent-access-why")?.textContent ?? null;
  const noConfirmEver = () => {
    expect(screen.queryByTestId("agent-access-confirm")).toBeNull();
    expect(device.check).not.toHaveBeenCalled();
    expect(native.open).not.toHaveBeenCalled();
    expect(requests()).toHaveLength(0);
  };

  it("ON: one tap POSTs exactly {workspace, toggle, value:true}, with no confirm, Face ID or approval; then a re-read", async () => {
    setAnswer = () => {
      row = { ...row, dnsManageEnabled: 1 };
      return ok({ ok: true });
    };
    open(WRITE);
    await screen.findByTestId("agent-access-switches");
    expect(row$("dns_manage").dataset.tappable).toBe("1");
    expect(within(row$("dns_manage")).queryByTestId("agent-access-note")).toBeNull();
    expect(calls("/cli/projects/list")).toHaveLength(1);
    fireEvent.click(switchOf("dns_manage"));
    await waitFor(() => expect(posts()).toHaveLength(1));
    const [, , opts] = posts()[0];
    expect(opts.method).toBe("POST");
    expect(JSON.parse(opts.body)).toEqual({ workspace: "/w/alpha", toggle: "dns_manage", value: true });
    await waitFor(() => expect(calls("/cli/projects/list")).toHaveLength(2));
    await waitFor(() => expect(switchOf("dns_manage").getAttribute("aria-checked")).toBe("true"));
    expect(lineIn("dns_manage")).toBeNull();
    noConfirmEver();
  });

  it("OFF: one tap POSTs exactly {workspace, toggle, value:false}, with no confirm or Face ID", async () => {
    setAnswer = () => {
      row = { ...row, allowRemoteInstruct: 0 };
      return ok({ ok: true });
    };
    open(WRITE);
    await screen.findByTestId("agent-access-switches");
    fireEvent.click(switchOf("remote_instruct"));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(JSON.parse(posts()[0][2].body)).toEqual({ workspace: "/w/alpha", toggle: "remote_instruct", value: false });
    await waitFor(() => expect(switchOf("remote_instruct").getAttribute("aria-checked")).toBe("false"));
    await waitFor(() => expect(calls("/cli/projects/list")).toHaveLength(2));
    noConfirmEver();
  });

  it("a core sub-switch sends its core, both ways (the owner raises a core)", async () => {
    who.identity = { username: "o", owner: true, role: "owner" };
    open(WRITE);
    await screen.findByTestId("agent-access-switches");
    fireEvent.click(switchOf("app_core:db"));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(JSON.parse(posts()[0][2].body)).toEqual({ workspace: "/w/alpha", toggle: "app_core", value: false, core: "db" });
    await waitFor(() => expect(calls("/cli/projects/list")).toHaveLength(2));
    fireEvent.click(switchOf("app_core:files"));
    await waitFor(() => expect(posts()).toHaveLength(2));
    expect(JSON.parse(posts()[1][2].body)).toEqual({ workspace: "/w/alpha", toggle: "app_core", value: true, core: "files" });
  });

  it("the switches the phone used to keep for the desktop take one tap now (vault, operate compute)", async () => {
    row = { ...ROW, agentsCanManageVault: 0, agentsCanOperateCompute: 0 };
    open(WRITE);
    await screen.findByTestId("agent-access-switches");
    expect(row$("vault_manage").dataset.tappable).toBe("1");
    expect(row$("compute_operate").dataset.tappable).toBe("1");
    fireEvent.click(switchOf("vault_manage"));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(JSON.parse(posts()[0][2].body)).toEqual({ workspace: "/w/alpha", toggle: "vault_manage", value: true });
    await waitFor(() => expect(calls("/cli/projects/list")).toHaveLength(2));
    fireEvent.click(switchOf("compute_operate"));
    await waitFor(() => expect(posts()).toHaveLength(2));
    expect(JSON.parse(posts()[1][2].body)).toEqual({ workspace: "/w/alpha", toggle: "compute_operate", value: true });
    noConfirmEver();
  });

  it("while it's sent: the switch shows the asked-for state, dimmed, 'Saving…'; another tap waits; one request only", async () => {
    let answer!: (v: unknown) => void;
    setAnswer = () => new Promise((r) => (answer = r));
    open(WRITE);
    await screen.findByTestId("agent-access-switches");
    fireEvent.click(switchOf("dns_manage"));
    await waitFor(() => expect(whyIn("dns_manage")).toBe("Saving…"));
    expect(switchOf("dns_manage").getAttribute("aria-checked")).toBe("true");
    expect(switchOf("dns_manage").getAttribute("aria-busy")).toBe("true");
    expect(row$("dns_manage").dataset.busy).toBe("1");
    fireEvent.click(switchOf("dns_manage"));
    fireEvent.click(switchOf("remote_instruct"));
    expect(whyIn("remote_instruct")).toBe(ONE_AT_A_TIME);
    expect(posts()).toHaveLength(1);
    answer(ok({ ok: true }));
    await waitFor(() => expect(whyIn("dns_manage")).toBeNull());
    expect(switchOf("dns_manage").getAttribute("aria-busy")).toBeNull();
  });

  it("the server took it: the switch shows that even when the re-read afterwards fails", async () => {
    open(WRITE);
    await screen.findByTestId("agent-access-switches");
    const base = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (sc: unknown, path: string, o: unknown) => {
      if (path === "/cli/projects/list") throw new Error("gone");
      return base(sc, path, o);
    });
    fireEvent.click(switchOf("dns_manage"));
    await waitFor(() => expect(posts()).toHaveLength(1));
    await waitFor(() => expect(switchOf("dns_manage").getAttribute("aria-checked")).toBe("true"));
    expect(switchOf("dns_manage").getAttribute("aria-busy")).toBeNull();
    // And it isn't stuck: the next tap turns it off again.
    fireEvent.click(switchOf("dns_manage"));
    await waitFor(() => expect(posts()).toHaveLength(2));
    expect(JSON.parse(posts()[1][2].body).value).toBe(false);
  });

  const refusals: [string, () => unknown, string][] = [
    ["owner_only (an Admin, 403)", () => refused(403, { ok: false, error: { code: "owner_only", hint: "only the server's owner may turn \"x\" on or off (Settings → Workspaces / Agents → <agent> → Permissions, or k5 compute manage on|off)" } }), "Only the server's owner can change this."],
    ["open_switch_retired (410)", () => refused(410, { ok: false, error: { code: "open_switch_retired", hint: "\"…and publish open Apps\" is retired: k5 app approvals" } }), "This switch is retired and can't be turned on."],
    ["device_session_ended, owner_keep_required", () => refused(403, { ok: false, code: "device_session_ended", reason: "owner_keep_required", error: { code: "device_session_ended", hint: "This phone needs one step", details: { reason: "owner_keep_required" } } }), OWNER_KEEP_SHORT],
    ["device_session_ended, a session that ended", () => refused(403, { ok: false, error: { code: "device_session_ended", hint: "this phone's pairing ended: pair it again with a new code" } }), "This phone was signed out of this server. Pair it again."],
    ["desktop_only (0.46.20)", () => refused(403, { ok: false, error: { code: "desktop_only", hint: "made at the desktop only" } }), TURN_ON_FROM_DESKTOP],
    ["phone_on_needs_signed_approval with no fallback here", () => refused(403, { ok: false, error: { code: "phone_on_needs_signed_approval", hint: "use request-on" } }), TURN_ON_FROM_DESKTOP],
    ["role_required", () => refused(403, { ok: false, error: { code: "role_required", hint: "" } }), "Your account can't change this agent's switches."],
    ["no answer", () => { throw new Error("offline"); }, UNREACHABLE],
  ];
  for (const [name, answer, words] of refusals) {
    it(`refused, ${name}: the switch goes back, and a plain line says why under it`, async () => {
      setAnswer = answer;
      open(WRITE);
      await screen.findByTestId("agent-access-switches");
      fireEvent.click(switchOf("dns_manage"));
      await waitFor(() => expect(lineIn("dns_manage")).toBe(words));
      expect(lineIn("dns_manage")).not.toMatch(/[{}]|\/cli\//);
      expect(switchOf("dns_manage").getAttribute("aria-checked")).toBe("false");
      expect(switchOf("dns_manage").getAttribute("aria-busy")).toBeNull();
      expect(posts()).toHaveLength(1);
      noConfirmEver();
      // Never stuck: the next tap asks again.
      setAnswer = () => ok({ ok: true });
      fireEvent.click(switchOf("dns_manage"));
      await waitFor(() => expect(posts()).toHaveLength(2));
    });
  }

  it("OFF refused: the switch goes back on", async () => {
    setAnswer = () => refused(403, { ok: false, error: { code: "owner_only", hint: "" } });
    open(WRITE);
    await screen.findByTestId("agent-access-switches");
    fireEvent.click(switchOf("remote_instruct"));
    await waitFor(() => expect(lineIn("remote_instruct")).toBe(OWNER_ONLY_NOTE));
    expect(switchOf("remote_instruct").getAttribute("aria-checked")).toBe("true");
  });

  it("a row with no workspace path: says so, sends nothing", async () => {
    row = { ...ROW, path: undefined };
    open(WRITE);
    await screen.findByTestId("agent-access-switches");
    fireEvent.click(switchOf("dns_manage"));
    await waitFor(() => expect(lineIn("dns_manage")).toBe(WORKSPACE_UNKNOWN));
    expect(posts()).toHaveLength(0);
  });
});

describe("agent drawer: the 0.46.20 fallback, only after phone_on_needs_signed_approval", () => {
  const SIGNED = {
    id: "s1",
    supports: (f: string) => f === "agent-access-write-v1" || f === "agent-access-signed-on-v1",
    httpBase: () => "https://s1.example",
    username: () => "alex",
    cliName: () => "k5",
  } as unknown as ServerScope;
  const requests = () => calls("/cli/agent-access/request-on");
  const phoneOn = () => refused(403, { ok: false, error: { code: "phone_on_needs_signed_approval", hint: "turning this on from a phone takes a signed approval: POST /cli/agent-access/request-on" } });
  const lineIn = (id: string) => within(row$(id)).queryByTestId("agent-access-error")?.textContent ?? null;
  let onAnswer: () => unknown = () => ok({ ok: true, id: "ap_0123456789abcdef", kind: "k2.agent.access" });
  beforeEach(() => {
    native.ios = true;
    onAnswer = () => ok({ ok: true, id: "ap_0123456789abcdef", kind: "k2.agent.access" });
    routes["/cli/agent-access/request-on"] = () => onAnswer();
  });

  it("a 0.47 server takes /set: no request-on, no approval screen, even with the capability on iOS", async () => {
    open(SIGNED);
    await screen.findByTestId("agent-access-switches");
    fireEvent.click(switchOf("dns_manage"));
    await waitFor(() => expect(posts()).toHaveLength(1));
    await waitFor(() => expect(calls("/cli/projects/list")).toHaveLength(2));
    expect(requests()).toHaveLength(0);
    expect(native.open).not.toHaveBeenCalled();
  });

  it("/set answers phone_on_needs_signed_approval: request-on exactly, the approval with its id, then a re-read", async () => {
    setAnswer = phoneOn;
    open(SIGNED);
    await screen.findByTestId("agent-access-switches");
    fireEvent.click(switchOf("dns_manage"));
    await waitFor(() => expect(requests()).toHaveLength(1));
    expect(JSON.parse(posts()[0][2].body)).toEqual({ workspace: "/w/alpha", toggle: "dns_manage", value: true });
    expect(JSON.parse(requests()[0][2].body)).toEqual({ workspace: "/w/alpha", toggle: "dns_manage" });
    await waitFor(() => expect(native.open).toHaveBeenCalledWith("s1", "https://s1.example", "ap_0123456789abcdef"));
    expect(device.check).not.toHaveBeenCalled();
    await waitFor(() => expect(calls("/cli/projects/list")).toHaveLength(2));
    expect(lineIn("dns_manage")).toBeNull();
  });

  it("a core asks request-on with its core", async () => {
    who.identity = { username: "o", owner: true, role: "owner" };
    setAnswer = phoneOn;
    open(SIGNED);
    await screen.findByTestId("agent-access-switches");
    fireEvent.click(switchOf("app_core:files"));
    await waitFor(() => expect(requests()).toHaveLength(1));
    expect(JSON.parse(requests()[0][2].body)).toEqual({ workspace: "/w/alpha", toggle: "app_core", core: "files" });
  });

  it("any other refusal never starts the fallback", async () => {
    for (const code of ["owner_only", "desktop_only", "role_required"]) {
      setAnswer = () => refused(403, { ok: false, error: { code, hint: "" } });
      cleanup();
      fetchMock.mockClear();
      open(SIGNED);
      await screen.findByTestId("agent-access-switches");
      fireEvent.click(switchOf("dns_manage"));
      await waitFor(() => expect(lineIn("dns_manage")).not.toBeNull());
      expect(requests(), code).toHaveLength(0);
    }
    expect(native.open).not.toHaveBeenCalled();
  });

  it("OFF never goes to request-on, whatever /set answers", async () => {
    setAnswer = phoneOn;
    open(SIGNED);
    await screen.findByTestId("agent-access-switches");
    fireEvent.click(switchOf("remote_instruct"));
    await waitFor(() => expect(lineIn("remote_instruct")).toBe(TURN_ON_FROM_DESKTOP));
    expect(requests()).toHaveLength(0);
  });

  it("off iOS, or without the capability: the desktop line, no request-on", async () => {
    setAnswer = phoneOn;
    native.ios = false;
    open(SIGNED);
    await screen.findByTestId("agent-access-switches");
    fireEvent.click(switchOf("dns_manage"));
    await waitFor(() => expect(lineIn("dns_manage")).toBe(TURN_ON_FROM_DESKTOP));
    expect(requests()).toHaveLength(0);
    cleanup();
    native.ios = true;
    open(WRITE);
    await screen.findByTestId("agent-access-switches");
    fireEvent.click(switchOf("dns_manage"));
    await waitFor(() => expect(lineIn("dns_manage")).toBe(TURN_ON_FROM_DESKTOP));
    expect(requests()).toHaveLength(0);
  });

  it("declined: 'Not changed.'; failed: 'Couldn't finish the approval.'", async () => {
    setAnswer = phoneOn;
    native.open.mockResolvedValue({ outcome: "declined" });
    open(SIGNED);
    await screen.findByTestId("agent-access-switches");
    fireEvent.click(switchOf("dns_manage"));
    await waitFor(() => expect(lineIn("dns_manage")).toBe("Not changed."));
    native.open.mockResolvedValue({ outcome: "failed", detail: "Error: plugin boom {\"x\":1}" });
    fireEvent.click(switchOf("dns_manage"));
    await waitFor(() => expect(lineIn("dns_manage")).toBe("Couldn't finish the approval."));
  });

  it("a malformed id never opens the screen", async () => {
    setAnswer = phoneOn;
    onAnswer = () => ok({ ok: true, id: "ap_a/b" });
    open(SIGNED);
    await screen.findByTestId("agent-access-switches");
    fireEvent.click(switchOf("dns_manage"));
    await waitFor(() => expect(lineIn("dns_manage")).toBe("Couldn't finish the approval."));
    expect(native.open).not.toHaveBeenCalled();
  });

  it("no_enrolled_key: the two-step note under the switch, with the server's command name", async () => {
    setAnswer = phoneOn;
    onAnswer = () =>
      refused(403, { ok: false, error: { code: "no_enrolled_key", hint: "this phone has no Face ID approver key on this server yet. run k5 approve keys enrol --login <you>" } });
    open(SIGNED);
    await screen.findByTestId("agent-access-switches");
    fireEvent.click(switchOf("dns_manage"));
    await waitFor(() => expect(lineIn("dns_manage")).toContain("set up approver keys"));
    expect(lineIn("dns_manage")).toContain("k5 approve keys enrol --login alex.");
    expect(native.open).not.toHaveBeenCalled();
  });

  it("phone_only: the phone's words, not the server's route", async () => {
    setAnswer = phoneOn;
    onAnswer = () =>
      refused(403, { ok: false, error: { code: "phone_only", hint: "request-on is for a paired phone's sign-in; at the desktop, turn a permission on with POST /cli/agent-access/set" } });
    open(SIGNED);
    await screen.findByTestId("agent-access-switches");
    fireEvent.click(switchOf("dns_manage"));
    await waitFor(() => expect(lineIn("dns_manage")).toBe(PHONE_SIGN_IN_ONLY));
  });
});

describe("agent drawer: a switch that can't change says why, under it", () => {
  const whyIn = (id: string) => within(row$(id)).queryByTestId("agent-access-why")?.textContent ?? null;
  beforeEach(() => {
    idRetry.mockReset();
    idRetry.mockResolvedValue(null);
  });

  it("read-only switches: a tap says why under it, sends nothing, and doesn't look tappable", async () => {
    row = { ...ROW, agentsCanManageSkin: 0, agentsCanManageAppsFull: 0 };
    open(WRITE);
    await screen.findByTestId("agent-access-switches");
    // A child under an OFF parent (disabled, yet the tap arrives).
    expect(switchOf("apps_manage_full").hasAttribute("disabled")).toBe(false);
    expect(switchOf("apps_manage_full").getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(switchOf("apps_manage_full"));
    expect(whyIn("apps_manage_full")).toBe("Turn on \u201cBuild and run Apps (Beta)\u201d first.");
    // Owner-only for an Admin, both ways; raising the Apps switch.
    fireEvent.click(switchOf("app_users"));
    expect(whyIn("app_users")).toBe(OWNER_ONLY_NOTE);
    fireEvent.click(switchOf("apps_build"));
    expect(whyIn("apps_build")).toBe("Only the server's owner can turn this on.");
    for (const id of ["apps_manage_full", "app_users", "apps_build"]) {
      expect(row$(id).dataset.tappable).toBe("0");
      expect(switchOf(id).getAttribute("aria-readonly")).toBe("true");
    }
    expect(posts()).toHaveLength(0);
  });

  it("a Member: every tap says only an owner or an admin can change it", async () => {
    who.identity = { username: "m", owner: false, role: "member" };
    open(WRITE);
    await screen.findByTestId("agent-access-switches");
    for (const id of ["app_core:db", "remote_instruct", "dns_manage"]) {
      fireEvent.click(switchOf(id));
      expect(whyIn(id)).toBe("Only the server's owner or an admin can change this.");
    }
    expect(posts()).toHaveLength(0);
  });

  it("who you are couldn't be read: a tap says so and asks the server again", async () => {
    who.identity = { username: "a", owner: false, unverified: true } as typeof who.identity;
    open(WRITE);
    await screen.findByTestId("agent-access-switches");
    fireEvent.click(switchOf("dns_manage"));
    expect(whyIn("dns_manage")).toBe("Couldn't check who you are on this server. Try again.");
    expect(idRetry).toHaveBeenCalledWith(WRITE, { fresh: true });
    expect(posts()).toHaveLength(0);
    expect(screen.getByTestId("agent-access-identity").textContent).toContain("Couldn't check who you are on this server");
    idRetry.mockClear();
    fireEvent.click(screen.getByTestId("agent-access-identity-retry"));
    expect(idRetry).toHaveBeenCalledWith(WRITE, { fresh: true });
  });

  it("an older server without the write capability: a tap says to use the desktop", async () => {
    open(OLD);
    await screen.findByTestId("agent-access-switches");
    fireEvent.click(switchOf("dns_manage"));
    expect(whyIn("dns_manage")).toBe(TURN_ON_FROM_DESKTOP);
    fireEvent.click(switchOf("remote_instruct"));
    expect(whyIn("remote_instruct")).toBe("Turn it off from the desktop.");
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
