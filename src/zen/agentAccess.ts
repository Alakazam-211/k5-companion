// What the phone may do with an agent's switches (the agent drawer's
// Agent tab). Pure: no fetches here.
//
// v1 is OFF only, on a server listing `agent-access-write-v1`:
//   - without the capability every switch is read-only, as before;
//   - with it, a switch that is ON and that this login's role may change
//     (Admin floor; Apps' users: the owner only) can be turned OFF, after a
//     confirm and then Face ID or the passcode (lib/localAuth; owner's
//     call), through `POST /cli/agent-access/set {workspace, toggle,
//     value:false}`;
//   - a switch that is OFF is never tappable: "Turn it on from the
//     desktop." Nothing here ever builds `value: true`.
// Turning a switch ON from a phone comes later (a signed approval,
// capability `agent-access-signed-on-v1`): `canTurnOn` is the one seam.

import type { AccessSwitch, AccessToggle, AppCore } from "./agentSettings";
import { canCreateWorkspace } from "./newWorkspace";

/** Switches this app leaves to the desktop: the fence OFF, the vault
 *  send allowlist (either way), compute_manage ON and vault_manage ON.
 *  The one list the gate below reads. `value` absent = either way. */
export const PHONE_DESKTOP_ONLY: readonly { toggle: string; value?: boolean }[] = [
  { toggle: "fence", value: false },
  { toggle: "vault_send_allowlist" },
  { toggle: "compute_manage", value: true },
  { toggle: "vault_manage", value: true },
];

/** The seam for turning a switch ON from the phone (later: a signed
 *  approval). Always false in v1. */
export function canTurnOn(_toggle: string): boolean {
  return false;
}

/** May the phone send this toggle with this value at all? */
export function phoneMayWrite(toggle: string, value: boolean): boolean {
  if (value && !canTurnOn(toggle)) return false;
  return !PHONE_DESKTOP_ONLY.some((e) => e.toggle === toggle && (e.value === undefined || e.value === value));
}

type Identity = { owner?: boolean; role?: string | null } | null;

const roleOf = (identity: Identity) => (identity?.role || "").trim().toLowerCase();

/** The server's owner: the owner token or an Owner login. */
export function isServerOwner(identity: Identity): boolean {
  return !!identity && (identity.owner === true || roleOf(identity) === "owner");
}

/** A known role at or above `required`. Unlike the read gates (unknown is
 *  allowed there, the daemon has the last word), a write needs the role
 *  known: a server with the write capability always says it. */
export function knownRoleAtLeast(identity: Identity, required: "member" | "admin" | "owner"): boolean {
  if (!identity) return false;
  if (identity.owner === true) return true;
  if (!roleOf(identity)) return false;
  return canCreateWorkspace(identity, required);
}

/** A Member (below Admin): sees every switch read-only, and not Operate
 *  compute nodes. The way AgentSettingsPage always read it. */
export function isMemberRole(identity: Identity): boolean {
  return roleOf(identity) === "member";
}

export const TURN_ON_FROM_DESKTOP = "Turn it on from the desktop.";
export const OWNER_ONLY_NOTE = "Only the server's owner can change this.";
export const MASTER_ALLOWED_NOTE = "Allowed for all agents by the server setting";

export type SwitchGate = {
  /** Tapping it asks to turn it off. */
  tappable: boolean;
  /** Greyed: its parent switch is off (5b under 5a). */
  disabled: boolean;
  /** A muted line under the switch, or null. */
  note: string | null;
};

export type GateContext = {
  /** The server lists `agent-access-write-v1`. */
  writeOn: boolean;
  identity: Identity;
};

/** May this login change `sw` from the phone, and what to say. `all` is
 *  the whole list (for the parent's state). */
export function switchGate(sw: AccessSwitch, all: readonly AccessSwitch[], ctx: GateContext): SwitchGate {
  const parent = sw.parent ? all.find((s) => s.id === sw.parent) : undefined;
  const disabled = !!parent && !parent.on;
  const readOnly = (note: string | null = null): SwitchGate => ({ tappable: false, disabled, note });
  if (!ctx.writeOn) return readOnly();
  const roleMay = sw.ownerOnly ? isServerOwner(ctx.identity) : knownRoleAtLeast(ctx.identity, "admin");
  if (!roleMay) return readOnly(sw.ownerOnly && knownRoleAtLeast(ctx.identity, "admin") ? OWNER_ONLY_NOTE : null);
  if (disabled) return readOnly();
  if (!sw.on) return readOnly(canTurnOn(sw.toggle) ? null : TURN_ON_FROM_DESKTOP);
  if (!phoneMayWrite(sw.toggle, false)) return readOnly();
  return { tappable: true, disabled: false, note: null };
}

export type AccessSetBody = {
  workspace: string;
  toggle: AccessToggle;
  value: false;
  core?: AppCore;
};

/** The one write's body. Always `value: false`; null when the phone may
 *  not send it. */
export function accessOffBody(workspace: string, sw: AccessSwitch): AccessSetBody | null {
  if (!workspace || !phoneMayWrite(sw.toggle, false)) return null;
  return { workspace, toggle: sw.toggle, value: false, ...(sw.core ? { core: sw.core } : {}) };
}

/** The confirm's title. */
export function confirmOffTitle(label: string, agent: string): string {
  return `Turn off ${label} for ${agent}?`;
}

/** What the Face ID / passcode prompt says (after the confirm). */
export function deviceReason(label: string, agent: string): string {
  return `Turn off ${label} for ${agent}`;
}

const REFUSALS: Record<string, string> = {
  role_required: "Your account can't change this agent's switches.",
  owner_only: OWNER_ONLY_NOTE,
  bad_request: "The server didn't accept that change.",
  workspace_not_found: "This agent's workspace isn't on the server any more.",
  parent_switch_off: "The switch this one hangs under is off.",
  open_switch_retired: "This server no longer uses that switch.",
  fence_unavailable: "The server couldn't check this change right now. Try again.",
  store_unavailable: "The server couldn't save that right now. Try again.",
  phone_on_needs_signed_approval: TURN_ON_FROM_DESKTOP,
};

export const REFUSAL_FALLBACK = "Couldn't turn it off.";

/** A refused write as one plain line: the server's hint, else a line for
 *  its code, else a fallback. Never the raw body. */
export function accessRefusalText(text: string | null | undefined, status?: number): string {
  let code = "";
  let hint = "";
  try {
    const body = JSON.parse(text || "");
    const e = body && typeof body === "object" ? (body as { error?: unknown }).error : undefined;
    if (typeof e === "string") code = e;
    else if (e && typeof e === "object") {
      const o = e as { code?: unknown; hint?: unknown };
      if (typeof o.code === "string") code = o.code;
      if (typeof o.hint === "string") hint = o.hint.trim();
    }
  } catch {
    /* not JSON: the fallback */
  }
  if (hint) return hint;
  if (REFUSALS[code]) return REFUSALS[code];
  if (status === 403) return REFUSALS.role_required;
  return REFUSAL_FALLBACK;
}
