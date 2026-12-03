// What a row from a saved server says (multi-server S2: MS17 as amended by
// MA10, MS18 by MA12, MS35's copy table). A port of desktop K2's
// `lib/home-status.ts` `resolveRowStatus` ("other server" branch), in
// desktop's exact order:
//
//   1. not saved                → offline
//   2. no login held            → sign-in (or signing-in while the user's
//                                 own sign-in sheet is up; NG5: the phone
//                                 never signs in on its own)
//   3. no entry / unknown       → (phone) assumed live until checked:
//                                 the row shows as fine, never "Checking…"
//   4. offline
//   5. starting
//   6. (phone) known version below the floor → too-old (Q9: 0.41.6);
//      the box's protocol range (K2 0.46.3) leaves this phone out →
//      too-old with `appTooOld` (the phone needs the update)
//   7. auth not ok              → sign-in, with the rotate / kicked detail
//                                 (phone: only once a server answer set it)
//   8. role not allowed         → no-access (a null role is ALLOWED)
//   9. the open room's activity, else the summary's by `workspaceId`,
//      else live
//
// "Removed" is a room-only state (MS36, S3). The summary carries no counts,
// so a row whose activity comes from it shows the dot and the word only.

import { protocolOutOfRange, versionAtLeast } from "../../api/scope";
import type { ActivityDisplay, RowActivity } from "../agentActivity";
import { roleListsAgents, type PoolEntry, type PresenceActivity } from "./pool";
import { VOICE_CHAT_ROLE } from "../../api/serverRole";
import { sharedNeedsUpdateCopy } from "../sharedChat";
import { APP_NAME } from "../../lib/brand";
import { productForVersion } from "../../lib/serverBrand";

/** Below this the phone's Thread room cannot work (owner compose). */
export const PHONE_FLOOR = "0.41.6";

export type RowStatusKind =
  | "working"
  | "permission"
  | "monitoring"
  | "unverifiable"
  | "review"
  | "idle"
  | "live"
  | "starting"
  | "offline"
  | "signing-in"
  | "sign-in"
  | "no-access"
  | "checking"
  | "too-old";

export interface RowStatus {
  kind: RowStatusKind;
  label: string;
  /** Why, for the row's second line / a11y ("Removed from B. Sign in again."). */
  detail?: string | null;
  /** `sign-in` because the login this phone holds stopped working (the
   *  server answered and said so): "Sign in again". */
  expired?: boolean;
  /** `sign-in` on a paired server (K2 0.46.4 `companion-pairing-v1`): the
   *  way back is a new pairing code, never a password ("Pair again"). */
  paired?: boolean;
  /** `too-old` because the PHONE is too old for the box (protocol range,
   *  K2 0.46.3 `protocolMin`), not the box for the phone. */
  appTooOld?: boolean;
}

/** The server's protocol range leaves this phone out. Names THIS app. */
export function appTooOldCopy(server: string): string {
  return `${server} needs a newer ${APP_NAME} app. Update ${APP_NAME} to use it.`;
}

/** "Bravo runs K2 0.40.0. The phone needs 0.41.6 or later." — the
 *  server's own product name (`/boot-status` `productName`); if none, K2
 *  for a release below 0.47.0, else the brand (`productForVersion`). */
export function serverTooOldCopy(server: string, version: string, product?: string | null): string {
  return `${server} runs ${productForVersion(version, product)} ${version}. The phone needs ${PHONE_FLOOR} or later.`;
}

/** The row label when THIS app is too old for the server. */
export const UPDATE_APP_LABEL = `Update the ${APP_NAME} app`;

const LABELS: Record<RowStatusKind, string> = {
  working: "Working",
  permission: "Needs you",
  monitoring: "Monitoring",
  unverifiable: "No update",
  review: "Done",
  idle: "Idle",
  live: "Live",
  starting: "Starting",
  offline: "Offline",
  "signing-in": "Signing in…",
  "sign-in": "Sign in",
  "no-access": "No access",
  checking: "Checking…",
  "too-old": "Needs an update",
};

function status(kind: RowStatusKind, detail?: string | null): RowStatus {
  const out: RowStatus = { kind, label: LABELS[kind] };
  if (detail) out.detail = detail;
  return out;
}

/** What a row's agent is doing, in Home words (`waiting` → `permission`). */
export type RoomRowActivity = "working" | "permission" | "monitoring" | "unverifiable" | "idle";

export function homeActivityWord(display: ActivityDisplay): RoomRowActivity {
  return display === "waiting" ? "permission" : display;
}

/** The summary's activity for a row's workspace, by its id ON THAT SERVER
 *  (MA12). Null workspace id → no dots. */
export function activityForWorkspace(
  activity: PresenceActivity[] | null | undefined,
  workspaceId: string | null | undefined
): RoomRowActivity | null {
  if (!activity || !workspaceId) return null;
  const hit = activity.find((a) => a.workspaceId === workspaceId);
  if (!hit) return null;
  return hit.display ? homeActivityWord(hit.display) : hit.status;
}

export interface RowStatusInput {
  /** False when the row's server is no longer saved. */
  saved: boolean;
  /** A token is held for that server. */
  hasLogin: boolean;
  entry: PoolEntry | undefined;
  /** The server's label, for copy. */
  serverLabel?: string;
  /** The user's own sign-in sheet for this server is open. */
  signingIn?: boolean;
  /** Set when the row's room (or a 5 s snapshot of its server) is live:
   *  it wins over the summary, both ways. */
  roomActivity?: RoomRowActivity | null;
  /** The row's workspace id on its server (`projects/list` id). */
  workspaceId?: string | null;
  /** The phone is paired with this server (no password): "Pair again". */
  paired?: boolean;
}

/** Pure: fold everything known into what the row shows. A paired server's
 *  sign-in reads "Pair again". */
export function resolveRowStatus(input: RowStatusInput): RowStatus {
  const s = foldRowStatus(input);
  if (s.kind === "sign-in" && input.paired) {
    s.paired = true;
    s.label = PAIR_AGAIN;
    if (s.detail) s.detail = s.detail.replace(/Sign in again\.$/, "Pair again.");
  }
  return s;
}

export const PAIR_AGAIN = "Pair again";

function foldRowStatus(input: RowStatusInput): RowStatus {
  const server = input.serverLabel || "this server";
  if (!input.saved) return status("offline");
  const e = input.entry;
  if (!input.hasLogin) {
    if (input.signingIn) return status("signing-in");
    return status("sign-in", e?.authNote ?? null);
  }
  // Optimistic (owner): a server with a login is assumed up until a check
  // says otherwise; rows look normal from the first frame.
  if (!e || e.reach === "unknown") return liveOrBusy(input, e?.activity ?? null);
  if (e.reach === "offline") return status("offline");
  if (e.reach === "starting") return status("starting");
  const version = e.boot?.version ?? null;
  if (version && !versionAtLeast(version, PHONE_FLOOR)) {
    return status("too-old", serverTooOldCopy(server, version, e.boot?.productName));
  }
  if (protocolOutOfRange(e.boot ?? null)) {
    const out = status("too-old", appTooOldCopy(server));
    out.appTooOld = true;
    return out;
  }
  if (input.signingIn && e.auth !== "ok") return status("signing-in");
  if (e.auth !== "ok" && e.authKnown !== false) {
    const detail =
      e.authNote ??
      (e.auth === "rotate-required"
        ? `${server} needs a new password.`
        : e.auth === "kicked"
          ? `Removed from ${server}. Sign in again.`
          : null);
    const out = status("sign-in", detail);
    if (e.auth === "signin-required") out.expired = true;
    return out;
  }
  if (!roleListsAgents(e.role, e.boot)) {
    // Voice & Chat only: its rows are the agents shared with it, once the
    // server has the routes for them.
    if (e.role === VOICE_CHAT_ROLE) return status("no-access", sharedNeedsUpdateCopy(server, e.boot?.productName));
    return status(
      "no-access",
      `Your login on ${server} is ${e.role || "unknown"}. Ask its owner for Member access.`
    );
  }
  return liveOrBusy(input, e.activity);
}

/** Step 9: the open room's activity, else the summary's, else live. */
function liveOrBusy(input: RowStatusInput, activity: PresenceActivity[] | null): RowStatus {
  const busy =
    input.roomActivity != null ? input.roomActivity : activityForWorkspace(activity, input.workspaceId ?? null);
  if (busy !== null && busy !== "idle") return status(busy);
  return status("live");
}

/** A row's activity as the list's `RowActivity` (dot + word). Summary
 *  activity has no counts (MA12/MA13): zeros, so no count text shows. */
export function rowActivityOf(s: RowStatus): RowActivity | null {
  const display: ActivityDisplay | null =
    s.kind === "working"
      ? "working"
      : s.kind === "permission"
        ? "waiting"
        : s.kind === "monitoring"
          ? "monitoring"
          : null;
  return display ? { display, counts: { subagents: 0, tools: 0, commands: 0 } } : null;
}

// ─── Failure rows (MS35 copy table, MA10 additions) ───

export type FailureState =
  | "checking"
  | "offline"
  | "restarting"
  | "signing-in"
  | "signin-required"
  | "kicked"
  | "rotate-required"
  | "too-old"
  | "no-access";

/** The ONE action a failure row offers, always scoped to its server. */
export type FailureAction = "retry" | "sign-in" | "switch";

export interface RowFailure {
  state: FailureState;
  /** The trailing state word, e.g. "Offline · retrying in 12 s". */
  copy: string;
  action: FailureAction | null;
  /** The action button's text. */
  actionLabel: string | null;
  detail?: string | null;
}

/** A row's failure, or null when the server is healthy. `now` is for the
 *  offline countdown. */
export function rowFailure(
  s: RowStatus,
  entry: PoolEntry | undefined,
  serverLabel: string,
  now: number
): RowFailure | null {
  const f = (
    state: FailureState,
    copy: string,
    action: FailureAction | null
  ): RowFailure => ({
    state,
    copy,
    action,
    actionLabel:
      action === "retry"
        ? "Retry now"
        : action === "sign-in"
          ? s.paired
            ? PAIR_AGAIN
            : s.expired
            ? "Sign in again"
            : "Sign in"
          : action === "switch"
            ? "Open"
            : null,
    detail: s.detail ?? null,
  });
  switch (s.kind) {
    case "checking":
      return f("checking", "Checking…", null);
    case "offline":
      // Auto reconnect keeps trying on its own (5 s / 15 s / 30 s): the row
      // says so instead of looking dead. `now` is kept for callers.
      void now;
      return f("offline", "Reconnecting…", "retry");
    case "starting":
      return f("restarting", "Restarting…", "retry");
    case "signing-in":
      return f("signing-in", "Signing in…", null);
    case "sign-in":
      if (entry?.auth === "kicked") return f("kicked", `Removed from ${serverLabel}`, "sign-in");
      if (entry?.auth === "rotate-required") {
        // The same sign-in sheet, opened on "Set your new password".
        return { ...f("rotate-required", `Change password on ${serverLabel}`, "sign-in"), actionLabel: "Change password" };
      }
      return f(
        "signin-required",
        s.paired
          ? `Pair again with ${serverLabel}`
          : s.expired
            ? `Sign in again to ${serverLabel}`
            : `Sign in to ${serverLabel}`,
        "sign-in"
      );
    case "too-old":
      if (s.appTooOld) return f("too-old", UPDATE_APP_LABEL, null);
      return f("too-old", `${serverLabel} needs an update`, "switch");
    case "no-access":
      return f("no-access", `No access on ${serverLabel}`, null);
    default:
      return null;
  }
}

/** A Home row whose server is not saved on this phone (Homes sync brought
 *  it from another device): the same "Sign in" row as a saved server with
 *  no login (desktop 1ab4f14a9c: a row that says Sign in opens the sign-in
 *  for that row's server). `host` is the server's address when known; with
 *  only its box id the row can't name it. */
export function unsavedServerFailure(host: string | null, what: "agent" | "chat"): RowFailure {
  return {
    state: "signin-required",
    copy: host ? `Sign in to ${host}` : unsavedServerNotice(what),
    action: "sign-in",
    actionLabel: "Sign in",
    detail: null,
  };
}

/** The line when only the row's box id is known (no address to fill in). */
export function unsavedServerNotice(what: "agent" | "chat"): string {
  return `Sign in on the server where this ${what} lives`;
}

// ─── A server's own dot + word (filter menu, Servers sheet: MS35, MS38) ───

export interface ServerBadge {
  color: string;
  word: string;
}

const GREEN = "var(--color-status-ok)";
const AMBER = "var(--color-status-warn)";
const RED = "var(--color-status-error)";
const GREY = "var(--color-neutral)";

/** The pool's view of a whole server: the row fold with no workspace. */
export function serverBadge(input: Omit<RowStatusInput, "workspaceId" | "roomActivity">): ServerBadge {
  const s = resolveRowStatus({ ...input, workspaceId: null, roomActivity: null });
  switch (s.kind) {
    case "checking":
      return { color: GREY, word: "Checking…" };
    case "offline":
      return { color: RED, word: "Offline" };
    case "starting":
      return { color: AMBER, word: "Restarting…" };
    case "signing-in":
      return { color: AMBER, word: "Signing in…" };
    case "sign-in":
      return {
        color: RED,
        word:
          input.entry?.auth === "kicked"
            ? "Removed"
            : input.entry?.auth === "rotate-required"
              ? "Change password"
              : s.paired
                ? PAIR_AGAIN
                : "Sign in",
      };
    case "too-old":
      return { color: GREY, word: s.appTooOld ? "Update app" : "Needs an update" };
    case "no-access":
      return { color: GREY, word: "No access" };
    default:
      return { color: GREEN, word: "Live" };
  }
}
