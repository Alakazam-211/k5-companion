// What an agent's profile shows of its settings and permissions: the
// desktop's Settings → Workspaces → Agent tab, read from that workspace's
// `/cli/projects/list` row. A field an older server doesn't send has no row.
//
// The agent drawer's Agent tab (zen/AgentDrawerSheet) shows the desktop's
// twelve switches from `agentAccessSwitches`; what the phone may do with
// them lives in zen/agentAccess.

import { productOr } from "../lib/serverBrand";

export type AgentInfoRow = { label: string; value: string };

type Row = Record<string, unknown>;

/** The `/cli/projects/list` row for this workspace, or null. */
export function projectRowOf(data: unknown, projectId: string): Row | null {
  if (!Array.isArray(data)) return null;
  const row = data.find((r) => r && typeof r === "object" && (r as Row).id === projectId);
  return (row as Row | undefined) ?? null;
}

const has = (v: unknown) => v !== undefined && v !== null;
const on = (v: unknown) => v === true || v === 1 || v === "1";
const onOff = (v: unknown) => (on(v) ? "On" : "Off");
const orElse = (v: unknown, fallback: string) => (typeof v === "string" && v.trim() ? v.trim() : fallback);

/** `ownSounds`: the server keeps each person's own sound choice (K5
 *  0.47.7), so the agent's shared switch is only the default. */
export function agentSettingRows(p: Row, ownSounds = false): AgentInfoRow[] {
  const rows: AgentInfoRow[] = [];
  if (typeof p.handle === "string" && p.handle) rows.push({ label: "Handle", value: p.handle });
  rows.push({ label: "Default agent", value: orElse(p.defaultAgent, "Server default") });
  rows.push({ label: "Default model", value: orElse(p.defaultModel, "Agent's default") });
  if (has(p.forceModelOnResume)) rows.push({ label: "Use this model on resume", value: onOff(p.forceModelOnResume) });
  if (has(p.completionSoundEnabled)) rows.push({ label: ownSounds ? "Default sound" : "Completion sound", value: onOff(p.completionSoundEnabled) });
  return rows;
}

/** The permissions the row carries beyond the twelve switches (no phone
 *  write for these), in the desktop's order, to read. */
export function agentPermissionRows(p: Row): AgentInfoRow[] {
  const more: [string, string][] = [
    ["Manage compute", "agentsCanManageCompute"],
    ["Upgrade Postgres", "agentsCanUpgradePostgres"],
    ["Manage Gardens and data sources", "agentsCanManageGardens"],
    ["Refresh its pinned chat", "agentsCanRefreshChat"],
  ];
  return more.flatMap(([label, key]) => (has(p[key]) ? [{ label, value: onOff(p[key]) }] : []));
}

// ── The twelve switches ───────────────────────────────────────────────

/** `toggle` names `POST /cli/agent-access/set` takes. */
export type AccessToggle =
  | "remote_instruct"
  | "dns_manage"
  | "mail_manage"
  | "db_agent_create"
  | "apps_build"
  | "apps_manage_full"
  | "app_users"
  | "app_core"
  | "agents_manage"
  | "agents_hire"
  | "vault_manage"
  | "compute"
  | "compute_operate"
  | "projects_manage"
  | "create_connections"
  // The two card switches (zen/cardSwitches), read from /cli/cards/agents.
  | "general_cards"
  | "permission_cards";

export type AppCore = "db" | "files" | "thread" | "mail" | "sew";

/** What its Apps may use, in the desktop's order. */
export const APP_CORES: readonly { core: AppCore; label: string }[] = [
  { core: "db", label: "Database" },
  { core: "files", label: "Files and rooms" },
  { core: "thread", label: "Thread" },
  { core: "mail", label: "Mail" },
  { core: "sew", label: "Chat and voice" },
];

export const APP_CORES_LABEL = "What its Apps may use";

export type AccessSwitch = {
  /** `toggle`, or `app_core:<core>` for one of 5d's sub-switches. */
  id: string;
  label: string;
  toggle: AccessToggle;
  /** 5d: the core this sub-switch is. */
  core?: AppCore;
  on: boolean;
  /** A master switch (1, 2, 12) the server's own setting allows for all
   *  agents (`masterAllows`). */
  masterAllowed: boolean;
  /** 5c: only the server's owner changes it, either way. */
  ownerOnly?: boolean;
  /** 5b: the switch it hangs under (5a's id); shown disabled while that
   *  one is off. */
  parent?: string;
  /** 5d's sub-switches: drawn under {@link APP_CORES_LABEL}. */
  group?: "app_cores";
  /** A line under the label saying what it does (the desktop's hint). */
  hint?: string;
  /** A muted line under the switch about its state (the card switches'
   *  "off for every agent"). */
  info?: string;
};

type Spec = {
  /** A function when it names the server's product. */
  label: string | ((product: string) => string);
  toggle: Exclude<AccessToggle, "app_core" | "general_cards" | "permission_cards">;
  key: string;
  master?: boolean;
  ownerOnly?: boolean;
  parent?: AccessToggle;
  /** Read `on` from the row; null = the server doesn't send it (no row). */
  read?: (v: unknown) => boolean | null;
  hiddenFromMembers?: boolean;
};

const flag = (v: unknown): boolean | null => (has(v) ? on(v) : null);

const BEFORE_CORES: Spec[] = [
  { label: "Let agents on other servers message this agent", toggle: "remote_instruct", key: "allowRemoteInstruct", master: true },
  { label: "Let this agent manage DNS", toggle: "dns_manage", key: "dnsManageEnabled", master: true },
  { label: "Let this agent manage hosted mail", toggle: "mail_manage", key: "mailManageEnabled" },
  {
    label: "Let this agent create databases",
    toggle: "db_agent_create",
    key: "dbAgentAccess",
    // 'write' is on; 'read' and 'off' are off.
    read: (v) => (typeof v === "string" ? v.trim().toLowerCase() === "write" : null),
  },
  { label: "Build and run Apps (Beta)", toggle: "apps_build", key: "agentsCanManageSkin" },
  { label: "Manage its Apps end to end", toggle: "apps_manage_full", key: "agentsCanManageAppsFull", parent: "apps_build" },
  { label: "Let this agent manage its Apps' users", toggle: "app_users", key: "agentsCanManageAppUsers", ownerOnly: true },
];

const AFTER_CORES: Spec[] = [
  { label: "Let this agent manage its sidecars", toggle: "agents_manage", key: "agentsCanManageAgents" },
  { label: "Let this agent hire agents", toggle: "agents_hire", key: "agentsCanHireAgents" },
  { label: "Let this agent manage server-wide secrets", toggle: "vault_manage", key: "agentsCanManageVault" },
  { label: "Let this agent use compute nodes", toggle: "compute", key: "agentsCanUseCompute" },
  { label: "Let this agent operate compute nodes (Beta)", toggle: "compute_operate", key: "agentsCanOperateCompute", hiddenFromMembers: true },
  {
    // The SERVER's product (its `/boot-status` productName), not this
    // app's name.
    label: (product) => `Let this agent manage ${product} projects`,
    toggle: "projects_manage",
    key: "agentsCanManageProjects",
    // An older row without the field: on (the desktop's default).
    read: (v) => (has(v) ? on(v) : true),
  },
  { label: "Let this agent add connections", toggle: "create_connections", key: "agentsCanCreateConnections", master: true },
];

/** `masterAllows`: toggle names the server's own setting allows for all
 *  agents. Anything else → none. */
export function masterAllowsOf(p: Row): Set<string> {
  const v = p.masterAllows;
  if (!Array.isArray(v)) return new Set();
  return new Set(v.filter((x): x is string => typeof x === "string"));
}

/** `appCores`: a JSON array string of the ticked cores. Unreadable → null
 *  (no 5d rows); unknown names are dropped. */
export function appCoresOf(v: unknown): Set<AppCore> | null {
  let list: unknown = v;
  if (typeof v === "string") {
    try {
      list = JSON.parse(v);
    } catch {
      return null;
    }
  }
  if (!Array.isArray(list)) return null;
  const known = new Set<string>(APP_CORES.map((c) => c.core));
  return new Set(list.filter((x): x is AppCore => typeof x === "string" && known.has(x)));
}

/** The desktop's twelve switches (5d as one sub-switch per core), in its
 *  order. `member`: a Member doesn't see Operate compute nodes, as on the
 *  desktop. A switch the row doesn't carry (an older server) has no row,
 *  except projects_manage (missing = on). `product`: the server's product
 *  name (K2 when not given). */
export function agentAccessSwitches(p: Row, member: boolean, product?: string | null): AccessSwitch[] {
  const masters = masterAllowsOf(p);
  const name = productOr(product);
  const one = (s: Spec): AccessSwitch[] => {
    if (s.hiddenFromMembers && member) return [];
    const state = (s.read ?? flag)(p[s.key]);
    if (state === null) return [];
    return [
      {
        id: s.toggle,
        label: typeof s.label === "function" ? s.label(name) : s.label,
        toggle: s.toggle,
        on: state,
        masterAllowed: !!s.master && masters.has(s.toggle),
        ...(s.ownerOnly ? { ownerOnly: true } : {}),
        ...(s.parent ? { parent: s.parent } : {}),
      },
    ];
  };
  const ticked = appCoresOf(p.appCores);
  const cores: AccessSwitch[] = ticked
    ? APP_CORES.map(({ core, label }) => ({
        id: `app_core:${core}`,
        label,
        toggle: "app_core" as const,
        core,
        on: ticked.has(core),
        masterAllowed: false,
        group: "app_cores" as const,
      }))
    : [];
  return [...BEFORE_CORES.flatMap(one), ...cores, ...AFTER_CORES.flatMap(one)];
}
