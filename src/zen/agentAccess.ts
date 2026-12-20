// What the phone may do with an agent's switches (the agent drawer's
// Agent tab). Pure: no fetches here.
//
// On a server listing `agent-access-write-v1` (K2 0.46.20 and later):
//   - a switch this login's role may change takes ONE TAP, on and off:
//     `POST /cli/agent-access/set {workspace, toggle, value, core?}`. No
//     confirm, no Face ID, no approver key (K5 0.47.0: "a person's role
//     turns an agent's switches on, with no confirm"; a paired phone's
//     Owner or Admin login counts as that person). The server has the last
//     word and its refusals show under the switch;
//   - without the capability every switch is read-only, as before;
//   - Members, Voice & Chat logins and an identity whoami couldn't read:
//     read-only, with the reason.
// 0.46.20 (the one server that answers it) refuses ON from a phone through
// `/set` with 403 `phone_on_needs_signed_approval` before any write. Only
// then, and only with `agent-access-signed-on-v1` on iOS, the phone falls
// back to its signed approval (`POST /cli/agent-access/request-on`, the
// native approval screen). No capability tells 0.47 from 0.46.20, so the
// phone always calls `/set` first.

import type { AccessSwitch, AccessToggle, AppCore } from "./agentSettings";
import { canCreateWorkspace } from "./newWorkspace";
import { DEFAULT_CLI_NAME, parseCliName } from "../lib/serverBrand";
import { deviceKeepRequired, OWNER_KEEP_SHORT } from "../lib/ownerKeep";

/** Changes the server takes only from the desktop, never from a phone (it
 *  answers 403 `desktop_only`): the vault send allowlist, either way. The
 *  one list the gate below reads. `value` absent = either way. */
export const PHONE_DESKTOP_ONLY: readonly { toggle: string; value?: boolean }[] = [{ toggle: "vault_send_allowlist" }];

function desktopOnly(toggle: string, value: boolean): boolean {
  return PHONE_DESKTOP_ONLY.some((e) => e.toggle === toggle && (e.value === undefined || e.value === value));
}

/** Where ON may go. `writeOn`: the server lists `agent-access-write-v1`.
 *  `signedOn` + `ios`: the 0.46.20 fallback (request-on and the native
 *  approval screen) is there if `/set` asks for it. */
export type OnContext = { writeOn: boolean; signedOn?: boolean; ios?: boolean };

/** May the phone ask to turn this switch on at all (role and parent
 *  aside, which are the gate's): the write capability, and not
 *  desktop-only. No context → false. */
export function canTurnOn(toggle: string, on?: OnContext | null): boolean {
  if (!on || !on.writeOn) return false;
  return !desktopOnly(toggle, true);
}

/** The 0.46.20 fallback after `/set` answered
 *  `phone_on_needs_signed_approval`: both capabilities, on iOS (the
 *  approval screen is native there only). */
export function signedOnFallback(on?: OnContext | null): boolean {
  return !!on && on.writeOn && !!on.signedOn && !!on.ios;
}

/** May the phone send this toggle with this value at all? */
export function phoneMayWrite(toggle: string, value: boolean): boolean {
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

/** What only the server's owner changes, as K5 0.47.x's `/set` refuses
 *  an Admin with 403 `owner_only`: both ways, turning on, turning off. The
 *  phone shows these up front for an Admin; the server checks them again. */
const OWNER_ONLY_BOTH: readonly string[] = ["app_users", "compute_manage"];
const OWNER_ONLY_ON: readonly string[] = [
  "apps_build",
  "apps_manage",
  "apps_manage_full",
  "app_core",
  "db_upgrade",
  "voice_transcripts",
  "org_chart_manage",
];
const OWNER_ONLY_OFF: readonly string[] = ["fence"];

/** Is turning `toggle` to `value` the server owner's alone? */
export function ownerOnlyChange(toggle: string, value: boolean): boolean {
  if (OWNER_ONLY_BOTH.includes(toggle)) return true;
  return value ? OWNER_ONLY_ON.includes(toggle) : OWNER_ONLY_OFF.includes(toggle);
}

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
export const OWNER_ONLY_OFF_NOTE = "Only the server's owner can turn this off.";
export const ADMIN_ONLY_NOTE = "Only the server's owner or an admin can change this.";
export const IDENTITY_CHECKING = "Still checking who you are on this server. Try again in a moment.";
export const IDENTITY_FAILED = "Couldn't check who you are on this server. Try again.";
/** Over the switches while whoami hasn't read (a "Try again" follows). */
export const IDENTITY_UNREAD = "Couldn't check who you are on this server, so these can't be changed yet.";
export const WORKSPACE_UNKNOWN = "Couldn't tell which workspace this agent is in. Try again.";
export const ASKING_SERVER = "Asking the server…";
/** Under a switch while its one-tap change is on its way. */
export const SAVING = "Saving…";
export const ONE_AT_A_TIME = "Wait for the change in progress to finish.";
export const UNREACHABLE = "Couldn't reach the server. Try again.";

/** A switch under an OFF parent: what a tap says. */
export function parentOffText(parentLabel: string): string {
  return `Turn on \u201c${parentLabel}\u201d first.`;
}
export const MASTER_ALLOWED_NOTE = "Allowed for all agents by the server setting";

export type SwitchGate = {
  /** One tap changes it (on or off), through `/set`. */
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
  const value = !sw.on;
  if (!ctx.writeOn) return readOnly(fromDesktop);
  const id = ctx.identity;
  // Who this login is: not read yet, or whoami failed (no role known).
  if (!id) return readOnly(IDENTITY_CHECKING);
  if (id.unverified || (id.owner !== true && !roleOf(id))) return readOnly(IDENTITY_FAILED);
  // The owner's alone, both ways (Apps' users): said before the role floor.
  if ((sw.ownerOnly || OWNER_ONLY_BOTH.includes(sw.toggle)) && !isServerOwner(id)) {
    return readOnly(OWNER_ONLY_NOTE, knownRoleAtLeast(id, "admin") ? OWNER_ONLY_NOTE : null);
  }
  if (!knownRoleAtLeast(id, "admin")) return readOnly(ADMIN_ONLY_NOTE);
  if (disabled && parent) return readOnly(parentOffText(parent.label));
  // The server's owner-only rules for this direction (an Admin may still
  // make the other one).
  if (ownerOnlyChange(sw.toggle, value) && !isServerOwner(id)) {
    const note = value ? OWNER_ONLY_ON_NOTE : OWNER_ONLY_OFF_NOTE;
    return readOnly(note, note);
  }
  if (!phoneMayWrite(sw.toggle, value)) return readOnly(fromDesktop, fromDesktop);
  return { tappable: true, disabled: false, note: null, why: null };
}

export type AccessOnRequestBody = {
  workspace: string;
  toggle: AccessToggle;
  core?: AppCore;
};

/** The 0.46.20 fallback's `POST /cli/agent-access/request-on` body:
 *  {workspace, toggle, core?}. No `value` (the server signs `value: true`
 *  itself). Null when the phone may not ask (no fallback here, an ON
 *  switch, desktop-only). */
export function accessOnRequestBody(workspace: string, sw: AccessSwitch, on: OnContext): AccessOnRequestBody | null {
  if (!workspace || sw.on || !signedOnFallback(on) || !canTurnOn(sw.toggle, on)) return null;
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
  value: boolean;
  core?: AppCore;
};

/** The one-tap write's body: `{workspace, toggle, value, core?}`, `value`
 *  the switch's new state. Null when the phone may not send it (no
 *  workspace, desktop-only). */
export function accessSetBody(workspace: string, sw: AccessSwitch, value: boolean): AccessSetBody | null {
  if (!workspace || !phoneMayWrite(sw.toggle, value)) return null;
  return { workspace, toggle: sw.toggle, value, ...(sw.core ? { core: sw.core } : {}) };
}

/** The 403 only 0.46.20 sends, before any write, for ON from a phone
 *  through `/set`. The one answer that starts the request-on fallback. */
export const PHONE_ON_CODE = "phone_on_needs_signed_approval";

/** This phone was signed out of the server (403 `device_session_ended`
 *  with no reason): the way back is the password, or pairing again. */
export const SIGNED_OUT_SIGN_IN = "This phone was signed out of this server. Sign in again.";
export const SIGNED_OUT_PAIR = "This phone was signed out of this server. Pair it again.";

const REFUSALS: Record<string, string> = {
  role_required: "Your account can't change this agent's switches.",
  forbidden: "Your account can't change this agent's switches.",
  person_required: "Your account can't change this agent's switches.",
  owner_only: OWNER_ONLY_NOTE,
  bad_request: "The server didn't accept that change.",
  bad_switch_value: "The server didn't accept that change.",
  workspace_not_found: "This agent's workspace isn't on the server any more.",
  parent_switch_off: "The switch this one hangs under is off.",
  open_switch_retired: "This switch is retired and can't be turned on.",
  fence_unavailable: "The server couldn't check this change right now. Try again.",
  store_unavailable: "The server couldn't save that right now. Try again.",
};

/** Codes whose plain line beats the server's hint: the hint is written for
 *  the desktop (Settings paths, terminal commands a person here can't
 *  use). */
const CODE_FIRST = new Set(Object.keys(REFUSALS));

export const REFUSAL_FALLBACK = "Couldn't change this switch.";

/** A refused write's code and hint. Never the raw body. */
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

/** The refusal's code ("" when there is none). */
export function refusalCodeOf(text: string | null | undefined): string {
  return refusalOf(text).code;
}

export type RefusalContext = {
  /** The value that was asked for (the desktop line's direction). */
  value?: boolean;
  /** An ended session's way back is the password (not pairing). */
  signIn?: boolean;
};

/** A refused `/set` as one plain line: the phone's words for a code it
 *  knows, else the server's hint, else a fallback. Never the raw body. */
export function accessRefusalText(text: string | null | undefined, status?: number, ctx: RefusalContext = {}): string {
  const { code, hint } = refusalOf(text);
  if (code === "device_session_ended") {
    // A phone paired before 0.46.20 the owner never kept: its sign-in is
    // alive, the owner keeps it (or the person pairs again).
    if (deviceKeepRequired(403, text)) return OWNER_KEEP_SHORT;
    return ctx.signIn ? SIGNED_OUT_SIGN_IN : SIGNED_OUT_PAIR;
  }
  // 0.46.20: the desktop-only set, and ON from a phone without the
  // fallback here (Android, or no signed-on capability).
  if (code === "desktop_only") return ctx.value === false ? TURN_OFF_FROM_DESKTOP : TURN_ON_FROM_DESKTOP;
  if (code === PHONE_ON_CODE) return TURN_ON_FROM_DESKTOP;
  if (CODE_FIRST.has(code)) return REFUSALS[code];
  if (hint) return hint;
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
