// K5 Admin Agents from the phone (K5 0.47.x, prd-k5-admin-agent-v3 §6):
// the server's switch and one agent's. The server's owner only (the owner
// token or an Owner login, a paired phone's included); an Admin is refused
// `owner_only` and the phone never shows them the switches.
//
//   GET  /cli/admin-agent/beta                          → {on, available, ready, notReady[]}
//   POST /cli/admin-agent/beta   {mode: "on"|"off", confirmToken?}
//   GET  /cli/admin-agent/list                          → {on, agents: [{workspace, direct}]}
//   POST /cli/admin-agent/switch {workspace, mode: "on"|"off", confirmToken?}
//
// OFF is one tap. ON answers 403 `vault_presence_required` with
// `confirm: {action, secretId}` (action `admin-agents` for the server,
// `admin-agent` for one agent): the Owner types their own sign-in password
// in the confirm sheet (`/cli/vault/confirm/start|finish`), and the same
// request goes again with the one-use `confirmToken`. A 409 with
// `confirm: null` means this server has no way to check it's the Owner
// (no password sign-in of theirs): say how to set one up. The routes
// answer 409 `admin_agents_not_available` while the server can't have
// admin agents at all. `workspace` is the agent's project id.

import type { ServerScope } from "./scope";
import { scopedFetch } from "./scopedFetch";
import { deviceKeepRequired, OWNER_KEEP_SHORT } from "../lib/ownerKeep";

export const BETA_ROUTE = "/cli/admin-agent/beta";
export const LIST_ROUTE = "/cli/admin-agent/list";
export const SWITCH_ROUTE = "/cli/admin-agent/switch";

/** The confirm a step asks for: the vault confirm's action and binding. */
export type AdminConfirm = { action: "admin-agent" | "admin-agents"; secretId: string };

export type AdminAnswer =
  | { ok: true }
  | { ok: false; confirm: AdminConfirm }
  | { ok: false; confirm: null; text: string };

export type AdminServerStatus = { on: boolean; available: boolean; ready: boolean; notReady: string[] };

// ── Words ──────────────────────────────────────────────────────────────

/** The per-agent row: the drawer's label says what it does; Settings uses
 *  the product's name (the desktop's labels). */
export const ADMIN_AGENT_DRAWER_LABEL = "Let this agent manage other agents\u2019 permissions";
export function adminAgentLabel(product: string): string {
  return `${product} Admin Agent`;
}
export const ADMIN_AGENT_HINT =
  "This agent can manage your other agents' permissions with its own judgement and what you tell it. You're told of every change and can undo it. It never changes itself, other admin agents, secrets, logins, roles or billing.";

/** The server's switch, in the server's settings. */
export function adminAgentsLabel(product: string): string {
  return `${product} Admin Agents`;
}
export const ADMIN_AGENTS_HINT =
  "Let the agents you choose manage your other agents' permissions. Turn it on here, then for each agent in its Permissions.";

export const ADMIN_OWNER_ONLY = "Only the server's owner can change this.";
export const ADMIN_NOT_AVAILABLE = "Not available on this server yet.";
export const ADMIN_SERVER_OFF = "Admin Agents are off on this server. Turn them on in the server's settings first.";
/** 409 with no `confirm`: no way to check it's the Owner on this server. */
export const ADMIN_NO_CHECK =
  "Turning this on needs you to confirm it's you, and this server has no way to yet. On your computer, make your own sign-in with a password (Settings \u2192 Admin Access), then turn it on here.";
export const ADMIN_FAILED = "Couldn't change this. Try again.";
export const ADMIN_UNREACHABLE = "Couldn't reach the server. Try again.";
export const ADMIN_LOAD_FAILED = "Couldn't read this from the server.";

const WORDS: Record<string, string> = {
  owner_only: ADMIN_OWNER_ONLY,
  admin_agents_not_available: ADMIN_NOT_AVAILABLE,
  admin_agents_off: ADMIN_SERVER_OFF,
  device_session_needs_own_pairing: OWNER_KEEP_SHORT,
  admin_agent_holds_org_manage: "This agent can manage the org chart. Turn that off first: an admin agent can't hold it.",
  admin_agent_cant_fence: "This server can't fence an agent's folders, which an admin agent needs.",
  admin_agent_needs_fence: "Turn on this agent's folder fence first.",
  admin_agent_session_unfenced: "Restart this agent's chat so it runs fenced, then try again.",
  workspace_not_found: "This agent's workspace isn't on the server any more.",
  bad_request: "The server didn't accept that change.",
  unknown_key: "The server didn't accept that change.",
  rate_limited: "Too many tries. Wait a minute, then try again.",
};

// ── Reading answers ───────────────────────────────────────────────────

function parse(text: string | null | undefined): Record<string, unknown> | null {
  try {
    const v = JSON.parse(text || "");
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function codeOf(body: Record<string, unknown> | null): string {
  const e = body?.error;
  if (typeof e === "string") return e;
  if (e && typeof e === "object") {
    const c = (e as { code?: unknown }).code;
    if (typeof c === "string") return c;
  }
  return "";
}

/** The step's confirm when this is the "confirm it's you" refusal for an
 *  admin-agent step (403 `vault_presence_required` with `confirm`), else
 *  null. Only the two admin actions, only a non-empty binding. */
export function adminConfirmOf(status: number, text: string | null | undefined): AdminConfirm | null {
  if (status !== 403) return null;
  const body = parse(text);
  if (codeOf(body) !== "vault_presence_required") return null;
  const c = body?.confirm as { action?: unknown; secretId?: unknown } | null | undefined;
  if (!c || (c.action !== "admin-agent" && c.action !== "admin-agents")) return null;
  if (typeof c.secretId !== "string" || !c.secretId.trim() || c.secretId.length > 512) return null;
  return { action: c.action, secretId: c.secretId };
}

/** A refused step as one plain line. Never the raw body, never the
 *  server's terminal commands. */
export function adminRefusalText(status: number, text: string | null | undefined): string {
  const body = parse(text);
  const code = codeOf(body);
  if (code === "vault_presence_required") return ADMIN_NO_CHECK;
  if (code === "device_session_ended") {
    return deviceKeepRequired(403, text) ? OWNER_KEEP_SHORT : "This phone was signed out of this server. Sign in again.";
  }
  if (WORDS[code]) return WORDS[code];
  if (status === 403) return ADMIN_OWNER_ONLY;
  if (status === 429) return WORDS.rate_limited;
  return ADMIN_FAILED;
}

function answerOf(r: { ok: boolean; status: number; text: string }): AdminAnswer {
  if (r.ok) return { ok: true };
  const confirm = adminConfirmOf(r.status, r.text);
  if (confirm) return { ok: false, confirm };
  return { ok: false, confirm: null, text: adminRefusalText(r.status, r.text) };
}

// ── Requests ───────────────────────────────────────────────────────────

async function post(scope: ServerScope, path: string, body: Record<string, unknown>): Promise<AdminAnswer> {
  try {
    const r = await scopedFetch(scope, path, {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
      timeoutMs: 15_000,
    });
    return answerOf(r);
  } catch {
    return { ok: false, confirm: null, text: ADMIN_UNREACHABLE };
  }
}

/** The body: exactly the keys the server reads (it refuses any other). */
function withToken(body: Record<string, unknown>, confirmToken?: string): Record<string, unknown> {
  return confirmToken ? { ...body, confirmToken } : body;
}

/** One agent's switch. `workspace`: its project id. */
export function setAdminAgent(scope: ServerScope, workspace: string, on: boolean, confirmToken?: string): Promise<AdminAnswer> {
  return post(scope, SWITCH_ROUTE, withToken({ workspace, mode: on ? "on" : "off" }, confirmToken));
}

/** The server's switch. */
export function setAdminAgents(scope: ServerScope, on: boolean, confirmToken?: string): Promise<AdminAnswer> {
  return post(scope, BETA_ROUTE, withToken({ mode: on ? "on" : "off" }, confirmToken));
}

/** Is this agent one of the server's admin agents? null: couldn't read. */
export async function readAdminAgent(scope: ServerScope, workspace: string): Promise<boolean | null> {
  try {
    const r = await scopedFetch(scope, LIST_ROUTE, { timeoutMs: 15_000 });
    if (!r.ok) return null;
    const agents = parse(r.text)?.agents;
    if (!Array.isArray(agents)) return null;
    return agents.some((a) => !!a && typeof a === "object" && (a as { workspace?: unknown }).workspace === workspace);
  } catch {
    return null;
  }
}

/** The server's switch and whether it can be on here. null: couldn't read. */
export async function readAdminAgents(scope: ServerScope): Promise<AdminServerStatus | null> {
  try {
    const r = await scopedFetch(scope, BETA_ROUTE, { timeoutMs: 15_000 });
    if (!r.ok) return null;
    const b = parse(r.text);
    if (!b || typeof b.on !== "boolean") return null;
    const notReady = Array.isArray(b.notReady) ? b.notReady.filter((x): x is string => typeof x === "string" && !!x.trim()) : [];
    return { on: b.on, available: b.available !== false, ready: b.ready !== false && notReady.length === 0, notReady };
  } catch {
    return null;
  }
}
