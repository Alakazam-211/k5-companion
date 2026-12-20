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
//   - a switch that is OFF is not tappable ("Turn it on from the
//     desktop.") unless `canTurnOn` says so. Nothing here ever builds
//     `value: true`.
// ON (K2 0.46.20, `agent-access-signed-on-v1` as well, iOS only): an OFF
// switch this login may change, that isn't desktop-only for ON, asks the
// server for a signed approval (`POST /cli/agent-access/request-on`
// {workspace, toggle, core?}); the native approval screen shows the signed
// words, runs Face ID and answers. The server verifies the signature and
// turns the switch on itself. `canTurnOn` is the one seam.

import type { AccessSwitch, AccessToggle, AppCore } from "./agentSettings";
import { canCreateWorkspace } from "./newWorkspace";
import { DEFAULT_CLI_NAME, parseCliName } from "../lib/serverBrand";

/** Switches this app leaves to the desktop: the fence OFF, the vault
 *  send allowlist (either way), compute_manage ON, compute_operate ON
 *  and vault_manage ON. The one list the gate below reads. `value`
 *  absent = either way. */
export const PHONE_DESKTOP_ONLY: readonly { toggle: string; value?: boolean }[] = [
  { toggle: "fence", value: false },
  { toggle: "vault_send_allowlist" },
  { toggle: "compute_manage", value: true },
  { toggle: "compute_operate", value: true },
  { toggle: "vault_manage", value: true },
];

function desktopOnly(toggle: string, value: boolean): boolean {
  return PHONE_DESKTOP_ONLY.some((e) => e.toggle === toggle && (e.value === undefined || e.value === value));
}

/** What ON needs besides the role: the server lists both
 *  `agent-access-write-v1` and `agent-access-signed-on-v1`, and this is
 *  iOS (the approval screen is native there only). */
export type OnContext = { writeOn: boolean; signedOn?: boolean; ios?: boolean };

/** The seam for turning a switch ON from the phone (a signed approval):
 *  both capabilities, iOS, and not desktop-only for ON. The role and the
 *  parent switch are the gate's (switchGate). No context → false. */
export function canTurnOn(toggle: string, on?: OnContext | null): boolean {
  if (!on || !on.writeOn || !on.signedOn || !on.ios) return false;
  return !desktopOnly(toggle, true);
}

/** May the phone send this toggle with this value at all? */
export function phoneMayWrite(toggle: string, value: boolean, on?: OnContext | null): boolean {
  if (value && !canTurnOn(toggle, on)) return false;
  return !desktopOnly(toggle, value);
}

/** The `workspace` both `/set` and `/request-on` take: the projects/list
 *  row's path (K2: both resolve it with the same server function). The
 *  one place it is chosen. */
export function accessWorkspaceOf(row: Record<string, unknown>): string {
  return typeof row.path === "string" ? row.path : "";
}

/** `unverified`: whoami couldn't be read (lib/sessionAuthor's fallback);
 *  the role is not known. */
type Identity = { owner?: boolean; role?: string | null; unverified?: boolean } | null;

const roleOf = (identity: Identity) => (identity?.role || "").trim().toLowerCase();

/** The server's owner: the owner token or an Owner login. */
export function isServerOwner(identity: Identity): boolean {
  return !!identity && !identity.unverified && (identity.owner === true || roleOf(identity) === "owner");
}

/** Raises only the server's owner makes (K2's `owner_only_on`: the Apps
 *  switches and the App cores); an Admin may still turn them off. */
const OWNER_ONLY_ON: readonly string[] = ["apps_build", "apps_manage_full", "app_core", "app_users"];

/** A known role at or above `required`. Unlike the read gates (unknown is
 *  allowed there, the daemon has the last word), a write needs the role
 *  known: a server with the write capability always says it. An identity
 *  whoami didn't confirm knows nothing. */
export function knownRoleAtLeast(identity: Identity, required: "member" | "admin" | "owner"): boolean {
  if (!identity || identity.unverified) return false;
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
export const TURN_OFF_FROM_DESKTOP = "Turn it off from the desktop.";
export const OWNER_ONLY_NOTE = "Only the server's owner can change this.";
export const OWNER_ONLY_ON_NOTE = "Only the server's owner can turn this on.";
export const ADMIN_ONLY_NOTE = "Only the server's owner or an admin can change this.";
export const IDENTITY_CHECKING = "Still checking who you are on this server. Try again in a moment.";
export const IDENTITY_FAILED = "Couldn't check who you are on this server. Try again.";
/** Over the switches while whoami hasn't read (a "Try again" follows). */
export const IDENTITY_UNREAD = "Couldn't check who you are on this server, so these can't be changed yet.";
export const WORKSPACE_UNKNOWN = "Couldn't tell which workspace this agent is in. Try again.";
export const ASKING_SERVER = "Asking the server…";
export const ONE_AT_A_TIME = "Wait for the change in progress to finish.";
export const UNREACHABLE = "Couldn't reach the server. Try again.";

/** A switch under an OFF parent: what a tap says. */
export function parentOffText(parentLabel: string): string {
  return `Turn on \u201c${parentLabel}\u201d first.`;
}
export const MASTER_ALLOWED_NOTE = "Allowed for all agents by the server setting";

export type SwitchGate = {
  /** Tapping it asks to turn it off (an ON switch) or on (an OFF one,
   *  through a signed approval). */
  tappable: boolean;
  /** Greyed: its parent switch is off (5b under 5a). */
  disabled: boolean;
  /** A muted line under the switch, or null. */
  note: string | null;
};

export type GateContext = OnContext & {
  /** The server lists `agent-access-write-v1`. */
  writeOn: boolean;
  identity: Identity;
};

/** May this login change `sw` from the phone, and what to say. `all` is
 *  the whole list (for the parent's state). */
export function switchGate(sw: AccessSwitch, all: readonly AccessSwitch[], ctx: GateContext): SwitchGate {
  const g = decide(sw, all, ctx);
  return { tappable: g.tappable, disabled: g.disabled, note: g.note };
}

/** What a tap on a switch that can't be changed says (under it, in the
 *  note style); null when the switch takes the tap. Never null for a
 *  switch `switchGate` calls not tappable: a tap is never ignored without
 *  a word. */
export function switchTapReason(sw: AccessSwitch, all: readonly AccessSwitch[], ctx: GateContext): string | null {
  return decide(sw, all, ctx).why;
}

function decide(sw: AccessSwitch, all: readonly AccessSwitch[], ctx: GateContext): SwitchGate & { why: string | null } {
  const parent = sw.parent ? all.find((s) => s.id === sw.parent) : undefined;
  const disabled = !!parent && !parent.on;
  const readOnly = (why: string, note: string | null = null) => ({ tappable: false, disabled, note, why });
  const fromDesktop = sw.on ? TURN_OFF_FROM_DESKTOP : TURN_ON_FROM_DESKTOP;
  if (!ctx.writeOn) return readOnly(fromDesktop);
  const id = ctx.identity;
  // Who this login is: not read yet, or whoami failed (no role known).
  if (!id) return readOnly(IDENTITY_CHECKING);
  if (id.unverified || (id.owner !== true && !roleOf(id))) return readOnly(IDENTITY_FAILED);
  if (sw.ownerOnly && !isServerOwner(id)) {
    return readOnly(OWNER_ONLY_NOTE, knownRoleAtLeast(id, "admin") ? OWNER_ONLY_NOTE : null);
  }
  if (!knownRoleAtLeast(id, "admin")) return readOnly(ADMIN_ONLY_NOTE);
  if (disabled && parent) return readOnly(parentOffText(parent.label));
  if (!sw.on) {
    // Stricter than the server never looser: an Admin can't raise these.
    if (OWNER_ONLY_ON.includes(sw.toggle) && !isServerOwner(id)) return readOnly(OWNER_ONLY_ON_NOTE, OWNER_ONLY_ON_NOTE);
    if (canTurnOn(sw.toggle, ctx)) return { tappable: true, disabled: false, note: null, why: null };
    return readOnly(TURN_ON_FROM_DESKTOP, TURN_ON_FROM_DESKTOP);
  }
  if (!phoneMayWrite(sw.toggle, false)) return readOnly(TURN_OFF_FROM_DESKTOP);
  return { tappable: true, disabled: false, note: null, why: null };
}

export type AccessOnRequestBody = {
  workspace: string;
  toggle: AccessToggle;
  core?: AppCore;
};

/** `POST /cli/agent-access/request-on`'s body: {workspace, toggle, core?}.
 *  No `value` (the server signs `value: true` itself). Null when the
 *  phone may not ask. */
export function accessOnRequestBody(workspace: string, sw: AccessSwitch, on: OnContext): AccessOnRequestBody | null {
  if (!workspace || sw.on || !canTurnOn(sw.toggle, on)) return null;
  return { workspace, toggle: sw.toggle, ...(sw.core ? { core: sw.core } : {}) };
}

/** K2 promises only "ap_…". At most 64 characters in all: the native
 *  approval screen (K2Approvals.swift open) refuses a longer id. */
const APPROVAL_ID = /^ap_[A-Za-z0-9_-]{1,61}$/;

/** The approval id from request-on's `{ok:true, id}`, or null. */
export function requestOnIdOf(text: string | null | undefined): string | null {
  try {
    const b = JSON.parse(text || "");
    if (b && typeof b === "object" && b.ok === true && typeof b.id === "string" && APPROVAL_ID.test(b.id)) return b.id;
  } catch {
    /* not JSON */
  }
  return null;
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
function refusalOf(text: string | null | undefined): { code: string; hint: string } {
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
  return { code, hint };
}

export function accessRefusalText(text: string | null | undefined, status?: number): string {
  const { code, hint } = refusalOf(text);
  if (hint) return hint;
  if (REFUSALS[code]) return REFUSALS[code];
  if (status === 403) return REFUSALS.role_required;
  return REFUSAL_FALLBACK;
}

// ── ON (request-on, then the native approval screen) ────────────────────

/** The approval screen closed: what to say. Approved says nothing (the
 *  re-read shows the switch on). */
export const NOT_CHANGED = "Not changed.";
export const APPROVAL_FAILED = "Couldn't finish the approval.";
export const REQUEST_ON_FALLBACK = "Couldn't ask to turn it on.";

export function approvalOutcomeText(outcome: "approved" | "declined" | "closed" | "failed"): string | null {
  if (outcome === "approved") return null;
  if (outcome === "failed") return APPROVAL_FAILED;
  return NOT_CHANGED;
}

// The enrol command a person copies into a terminal: only a plain command
// name and a plain login ever go in, so a server's hint can't plant shell
// text (`;`, `$(…)`, quotes, spaces) in what they run.
const ENROL_COMMAND = /(?:^|[^\w-])([a-z][a-z0-9_-]{0,15}) approve keys enrol\b/;
const SAFE_LOGIN = /^[A-Za-z0-9._@-]{1,64}$/;

/** No approver key on this server for this phone: the two steps. The
 *  server's hint's command when it carries one (its `<you>` filled with
 *  this login when known, else "<your login>"). Without one, the command
 *  the phone writes uses the server's own command name (`cli`, from its
 *  `/boot-status` `cliName`: `k2` | `k5`). */
export function noEnrolledKeyText(hint: string, login?: string, cli?: string | null): string {
  // The command name from the server's hint when it carries one, else the
  // server's cliName; either way a plain word. The login is always this
  // phone's own (never copied from the hint), and only a plain login.
  const fromHint = hint.match(ENROL_COMMAND)?.[1] ?? "";
  const bin = fromHint || parseCliName(cli) || DEFAULT_CLI_NAME;
  const mine = (login || "").trim();
  const who = SAFE_LOGIN.test(mine) ? mine : "<your login>";
  const cmd = `${bin} approve keys enrol --login ${who}`;
  return (
    "To turn permissions on from this phone, set up approver keys: " +
    "1) here, Settings → Approvals → Approver keys; " +
    `2) on your computer: ${cmd}.`
  );
}

/** request-on from a sign-in that isn't this phone's own (a session made
 *  before the server named phones at sign-in, or the server's token). */
export const PHONE_SIGN_IN_ONLY =
  "This sign-in can't approve changes from this phone. Sign out of this server and sign in again, or turn it on from the desktop.";

const ON_REFUSALS: Record<string, string> = {
  desktop_only: TURN_ON_FROM_DESKTOP,
  not_a_phone_switch: TURN_ON_FROM_DESKTOP,
  owner_only: REFUSALS.owner_only,
  role_required: REFUSALS.role_required,
  workspace_not_found: REFUSALS.workspace_not_found,
  approval_too_many_waiting: "Finish or decline the approval already waiting first.",
  approval_rate_limited: "Too many requests. Try again shortly.",
  phone_only: PHONE_SIGN_IN_ONLY,
};

/** Codes whose own line beats the server's hint (the hint is written for a
 *  desktop client: routes and commands a person here can't use). */
const ON_CODE_FIRST = new Set(["phone_only", "desktop_only", "not_a_phone_switch"]);

/** A refused request-on as one plain line: the two-step note for
 *  no_enrolled_key, else the server's hint, else a line for its code,
 *  else a fallback. Never the raw body. */
export function requestOnRefusalText(
  text: string | null | undefined,
  status?: number,
  login?: string,
  /** The server's command name (`cliName`). */
  cli?: string | null
): string {
  const { code, hint } = refusalOf(text);
  if (code === "no_enrolled_key") return noEnrolledKeyText(hint, login, cli);
  if (ON_CODE_FIRST.has(code)) return ON_REFUSALS[code];
  if (hint) return hint;
  if (ON_REFUSALS[code]) return ON_REFUSALS[code];
  if (status === 403) return REFUSALS.role_required;
  return REQUEST_ON_FALLBACK;
}
