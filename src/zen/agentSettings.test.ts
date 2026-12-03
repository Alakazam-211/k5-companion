import { describe, expect, it } from "vitest";
import { ABOUT } from "../lib/about";
import { agentAccessSwitches, agentPermissionRows, agentSettingRows, appCoresOf, masterAllowsOf, projectRowOf } from "./agentSettings";

const value = (rows: { label: string; value: string }[], label: string) => rows.find((r) => r.label === label)?.value;

/** A row with all twelve switches on (5d: every core ticked). */
const ALL_ON = {
  id: "p1",
  path: "/w/alpha",
  allowRemoteInstruct: 1,
  dnsManageEnabled: 1,
  mailManageEnabled: 1,
  dbAgentAccess: "write",
  agentsCanManageSkin: 1,
  agentsCanManageAppsFull: 1,
  agentsCanManageAppUsers: 1,
  appCores: '["db","files","thread","mail","sew"]',
  agentsCanManageAgents: 1,
  agentsCanHireAgents: 1,
  agentsCanManageVault: 1,
  agentsCanUseCompute: 1,
  agentsCanOperateCompute: 1,
  agentsCanManageProjects: 1,
  agentsCanCreateConnections: 1,
};

describe("agent settings rows", () => {
  it("finds the workspace's row", () => {
    expect(projectRowOf([{ id: "a" }, { id: "b", name: "B" }], "b")).toEqual({ id: "b", name: "B" });
    expect(projectRowOf([{ id: "a" }], "z")).toBeNull();
    expect(projectRowOf({ nope: 1 }, "a")).toBeNull();
  });

  it("settings fall back to what inheriting means", () => {
    const rows = agentSettingRows({ handle: "sew", defaultAgent: "", defaultModel: null, forceModelOnResume: 1, completionSoundEnabled: 0 });
    expect(value(rows, "Handle")).toBe("sew");
    expect(value(rows, "Default agent")).toBe("Server default");
    expect(value(rows, "Default model")).toBe("Agent's default");
    expect(value(rows, "Use this model on resume")).toBe("On");
    expect(value(rows, "Completion sound")).toBe("Off");
  });

  it("the permissions beyond the twelve read 0/1; a field an older server doesn't send has no row", () => {
    const rows = agentPermissionRows({ agentsCanManageCompute: 1, agentsCanRefreshChat: 0 });
    expect(value(rows, "Manage compute")).toBe("On");
    expect(value(rows, "Refresh its pinned chat")).toBe("Off");
    expect(value(rows, "Upgrade Postgres")).toBeUndefined();
  });
});

describe("the twelve switches", () => {
  it("all twelve in the desktop's order, labels exact, 5d one per core", () => {
    const sw = agentAccessSwitches(ALL_ON, false);
    expect(sw.map((s) => s.id)).toEqual([
      "remote_instruct",
      "dns_manage",
      "mail_manage",
      "db_agent_create",
      "apps_build",
      "apps_manage_full",
      "app_users",
      "app_core:db",
      "app_core:files",
      "app_core:thread",
      "app_core:mail",
      "app_core:sew",
      "agents_manage",
      "agents_hire",
      "vault_manage",
      "compute",
      "compute_operate",
      "projects_manage",
      "create_connections",
    ]);
    expect(sw.map((s) => s.label)).toEqual([
      "Let agents on other servers message this agent",
      "Let this agent manage DNS",
      "Let this agent manage hosted mail",
      "Let this agent create databases",
      "Build and run Apps (Beta)",
      "Manage its Apps end to end",
      "Let this agent manage its Apps' users",
      "Database",
      "Files and rooms",
      "Thread",
      "Mail",
      "Chat and voice",
      "Let this agent manage its sidecars",
      "Let this agent hire agents",
      "Let this agent manage server-wide secrets",
      "Let this agent use compute nodes",
      "Let this agent operate compute nodes (Beta)",
      // The server's product (the brand when it doesn't say), not this
      // app's name: the same word today, read from different places.
      "Let this agent manage K5 projects",
      "Let this agent add connections",
    ]);
    expect(sw.every((s) => s.on)).toBe(true);
    expect(sw.find((s) => s.id === "apps_manage_full")?.parent).toBe("apps_build");
    expect(sw.find((s) => s.id === "app_users")?.ownerOnly).toBe(true);
    expect(sw.find((s) => s.id === "app_core:sew")).toMatchObject({ toggle: "app_core", core: "sew", group: "app_cores" });
  });

  it("each reads its own field, 0/1/true/false", () => {
    for (const s of agentAccessSwitches(ALL_ON, false)) {
      if (s.toggle === "app_core") continue;
      const key = Object.keys(ALL_ON).find((k) => {
        const row = { ...ALL_ON, [k]: k === "dbAgentAccess" ? "off" : k === "appCores" ? "[]" : 0 };
        return agentAccessSwitches(row, false).find((x) => x.id === s.id)?.on === false;
      });
      expect(key, s.id).toBeTruthy();
    }
    expect(agentAccessSwitches({ allowRemoteInstruct: true }, false)[0].on).toBe(true);
    expect(agentAccessSwitches({ allowRemoteInstruct: false }, false)[0].on).toBe(false);
  });

  it("the projects switch names the server's product; the app's own name stays", () => {
    const k5 = agentAccessSwitches(ALL_ON, false, "K5").find((s) => s.id === "projects_manage");
    expect(k5?.label).toBe("Let this agent manage K5 projects");
    expect(agentAccessSwitches(ALL_ON, false, "K2").find((s) => s.id === "projects_manage")?.label).toBe("Let this agent manage K2 projects");
    expect(ABOUT.app).toBe("K5");
  });

  it("projects_manage missing = on; another missing field has no row", () => {
    const sw = agentAccessSwitches({ id: "p1" }, false);
    expect(sw.map((s) => s.id)).toEqual(["projects_manage"]);
    expect(sw[0].on).toBe(true);
    expect(agentAccessSwitches({ agentsCanManageProjects: 0 }, false)[0].on).toBe(false);
  });

  it("dbAgentAccess: 'write' is on, 'read' and 'off' are off", () => {
    const db = (v: unknown) => agentAccessSwitches({ dbAgentAccess: v }, false).find((s) => s.id === "db_agent_create");
    expect(db("write")?.on).toBe(true);
    expect(db("read")?.on).toBe(false);
    expect(db("off")?.on).toBe(false);
    expect(db(undefined)).toBeUndefined();
  });

  it("appCores is a JSON array string; unreadable → no 5d rows, unknown names dropped", () => {
    expect([...(appCoresOf('["db","thread","nope"]') ?? [])]).toEqual(["db", "thread"]);
    expect(appCoresOf("not json")).toBeNull();
    expect(appCoresOf('{"db":true}')).toBeNull();
    expect(appCoresOf(undefined)).toBeNull();
    const sw = agentAccessSwitches({ appCores: '["files"]' }, false).filter((s) => s.toggle === "app_core");
    expect(sw.map((s) => [s.core, s.on])).toEqual([
      ["db", false],
      ["files", true],
      ["thread", false],
      ["mail", false],
      ["sew", false],
    ]);
    expect(agentAccessSwitches({ appCores: "garbage" }, false).some((s) => s.toggle === "app_core")).toBe(false);
  });

  it("masterAllows marks only the master switches (1, 2, 12) it names", () => {
    const sw = agentAccessSwitches({ ...ALL_ON, masterAllows: ["remote_instruct", "create_connections", "mail_manage", 7] }, false);
    const allowed = sw.filter((s) => s.masterAllowed).map((s) => s.id);
    expect(allowed).toEqual(["remote_instruct", "create_connections"]);
    expect(masterAllowsOf({ masterAllows: "remote_instruct" }).size).toBe(0);
    expect(agentAccessSwitches(ALL_ON, false).some((s) => s.masterAllowed)).toBe(false);
  });

  it("a Member doesn't see Operate compute nodes", () => {
    expect(agentAccessSwitches(ALL_ON, false).some((s) => s.id === "compute_operate")).toBe(true);
    expect(agentAccessSwitches(ALL_ON, true).some((s) => s.id === "compute_operate")).toBe(false);
  });
});
