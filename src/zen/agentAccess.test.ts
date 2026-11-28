import { describe, expect, it } from "vitest";
import {
  accessOffBody,
  accessRefusalText,
  canTurnOn,
  confirmOffTitle,
  knownRoleAtLeast,
  OWNER_ONLY_NOTE,
  PHONE_DESKTOP_ONLY,
  phoneMayWrite,
  REFUSAL_FALLBACK,
  switchGate,
  TURN_ON_FROM_DESKTOP,
} from "./agentAccess";
import { agentAccessSwitches, type AccessSwitch } from "./agentSettings";

const ROW = {
  id: "p1",
  path: "/w/alpha",
  allowRemoteInstruct: 1,
  dnsManageEnabled: 0,
  agentsCanManageSkin: 0,
  agentsCanManageAppsFull: 1,
  agentsCanManageAppUsers: 1,
  appCores: '["db"]',
  agentsCanManageVault: 1,
  agentsCanOperateCompute: 1,
};

const owner = { owner: true, role: "owner" };
const admin = { owner: false, role: "admin" };
const member = { owner: false, role: "member" };

const all = agentAccessSwitches(ROW, false);
const sw = (id: string) => all.find((s) => s.id === id) as AccessSwitch;
const gate = (id: string, ctx: Parameters<typeof switchGate>[2]) => switchGate(sw(id), all, ctx);

describe("agent switch gate (OFF only, capability-gated)", () => {
  it("without agent-access-write-v1 every switch is read-only, whoever asks", () => {
    for (const s of all) {
      for (const identity of [owner, admin, member, null]) {
        const g = switchGate(s, all, { writeOn: false, identity });
        expect(g.tappable).toBe(false);
        expect(g.note).toBeNull();
      }
    }
  });

  it("a Member sees everything read-only, even with the capability", () => {
    for (const s of agentAccessSwitches(ROW, true)) {
      expect(switchGate(s, all, { writeOn: true, identity: member }).tappable).toBe(false);
    }
  });

  it("an unknown role is read-only for writes", () => {
    expect(gate("remote_instruct", { writeOn: true, identity: null }).tappable).toBe(false);
    expect(gate("remote_instruct", { writeOn: true, identity: { owner: false, role: null } }).tappable).toBe(false);
  });

  it("an Admin may turn an ON switch off", () => {
    expect(gate("remote_instruct", { writeOn: true, identity: admin })).toEqual({ tappable: true, disabled: false, note: null });
    expect(gate("app_core:db", { writeOn: true, identity: admin }).tappable).toBe(true);
  });

  it("an OFF switch is never tappable: turn it on from the desktop", () => {
    for (const identity of [owner, admin]) {
      expect(gate("dns_manage", { writeOn: true, identity })).toEqual({ tappable: false, disabled: false, note: TURN_ON_FROM_DESKTOP });
      expect(gate("app_core:files", { writeOn: true, identity }).tappable).toBe(false);
    }
    expect(canTurnOn("dns_manage")).toBe(false);
  });

  it("Apps' users: the owner only, both ways", () => {
    expect(gate("app_users", { writeOn: true, identity: admin })).toEqual({ tappable: false, disabled: false, note: OWNER_ONLY_NOTE });
    expect(gate("app_users", { writeOn: true, identity: owner }).tappable).toBe(true);
    expect(gate("app_users", { writeOn: true, identity: { owner: true } }).tappable).toBe(true);
  });

  it("5b under an OFF 5a shows disabled and takes no tap", () => {
    const g = gate("apps_manage_full", { writeOn: true, identity: owner });
    expect(g.disabled).toBe(true);
    expect(g.tappable).toBe(false);
    expect(gate("apps_manage_full", { writeOn: false, identity: owner }).disabled).toBe(true);
  });

  it("vault_manage ON stays desktop-only to turn on, but may be turned off", () => {
    expect(gate("vault_manage", { writeOn: true, identity: admin }).tappable).toBe(true);
    expect(phoneMayWrite("vault_manage", true)).toBe(false);
  });

  it("PHONE_DESKTOP_ONLY is the one list the gate reads", () => {
    expect(PHONE_DESKTOP_ONLY.map((e) => e.toggle)).toEqual(["fence", "vault_send_allowlist", "compute_manage", "vault_manage"]);
    expect(phoneMayWrite("fence", false)).toBe(false);
    expect(phoneMayWrite("vault_send_allowlist", false)).toBe(false);
    expect(phoneMayWrite("compute_manage", true)).toBe(false);
    // Nothing turns on from a phone in v1.
    for (const s of all) expect(phoneMayWrite(s.toggle, true)).toBe(false);
  });

  it("role rank: owner > admin > member", () => {
    expect(knownRoleAtLeast(owner, "admin")).toBe(true);
    expect(knownRoleAtLeast(admin, "admin")).toBe(true);
    expect(knownRoleAtLeast(member, "admin")).toBe(false);
    expect(knownRoleAtLeast({ role: "OWNER" }, "owner")).toBe(true);
  });
});

describe("the write", () => {
  it("the body is exactly {workspace, toggle, value:false}; 5d adds core", () => {
    expect(accessOffBody("/w/alpha", sw("remote_instruct"))).toEqual({ workspace: "/w/alpha", toggle: "remote_instruct", value: false });
    expect(accessOffBody("/w/alpha", sw("app_core:db"))).toEqual({ workspace: "/w/alpha", toggle: "app_core", value: false, core: "db" });
    expect(accessOffBody("", sw("remote_instruct"))).toBeNull();
    for (const s of all) expect(accessOffBody("/w/alpha", s)?.value ?? false).toBe(false);
  });

  it("the confirm names the switch and the agent", () => {
    expect(confirmOffTitle("Let this agent manage DNS", "Alpha")).toBe("Turn off Let this agent manage DNS for Alpha?");
  });

  it("a refusal shows the server's hint, else a plain line per code, never raw JSON", () => {
    expect(accessRefusalText(JSON.stringify({ error: { code: "owner_only", hint: "Only the owner, from Settings." } }))).toBe("Only the owner, from Settings.");
    const codes = [
      "role_required",
      "owner_only",
      "bad_request",
      "workspace_not_found",
      "parent_switch_off",
      "open_switch_retired",
      "fence_unavailable",
      "store_unavailable",
      "phone_on_needs_signed_approval",
    ];
    for (const code of codes) {
      const line = accessRefusalText(JSON.stringify({ error: { code, hint: "" } }));
      expect(line, code).not.toBe(REFUSAL_FALLBACK);
      expect(line).not.toMatch(/[{}"]/);
      expect(line).not.toContain(code);
    }
    expect(accessRefusalText(JSON.stringify({ error: { code: "something_new" } }))).toBe(REFUSAL_FALLBACK);
    expect(accessRefusalText("<html>bad gateway</html>", 502)).toBe(REFUSAL_FALLBACK);
    expect(accessRefusalText("", 403)).toBe(accessRefusalText(JSON.stringify({ error: { code: "role_required" } })));
    expect(accessRefusalText(JSON.stringify({ error: "owner_only" }))).toBe(OWNER_ONLY_NOTE);
  });
});
