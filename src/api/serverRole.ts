// What each saved server's login is: its whoami `role`, remembered per
// server and login so a cold start knows before the first list read.
//
// One role matters here: `voice_chat` (K2 0.46.10, "Voice & Chat only").
// Such a login may use only its own account routes, voice, the Gardens and
// agents the owner shared with it (`/cli/shared*`). Every other `/cli/*`
// route answers 403 `role_required`, and every live socket (the events
// hub, the Thread socket, `/events`) is refused at the door.
//
// So, for a server whose login is known to be `voice_chat`:
//   - `scopedFetch` answers the refused route families below itself (a
//     local 403 `role_required`), never sending them (`voiceChatRefusal`);
//   - the socket openers do not dial (`socketRefused`);
//   - the lists and the Thread use `/cli/shared*` (api/shared.ts).
//
// The role is learned from whoami (the pool, the session identity) and
// from any 403 `role_required` body that names `voice_chat`. It is kept on
// the device per server and login (`k2.zen.serverRoles.v1`), so a cold
// start does not ask the refused routes again. Another login on the same
// server starts unknown. Owner, Admin and Member logins are never touched
// by anything here: `isVoiceChat` is false for them and for an unknown
// role.

export const VOICE_CHAT_ROLE = "voice_chat";

const STORAGE_KEY = "k2.zen.serverRoles.v1";

type Known = { role: string; user: string };

let memory: Map<string, Known> | null = null;
const listeners = new Set<(change: RoleChange) => void>();

function load(): Map<string, Known> {
  if (memory) return memory;
  memory = new Map();
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    if (parsed && typeof parsed === "object") {
      for (const [id, v] of Object.entries(parsed as Record<string, unknown>)) {
        const r = v as { role?: unknown; user?: unknown } | null;
        if (r && typeof r.role === "string" && r.role) {
          memory.set(id, { role: r.role, user: typeof r.user === "string" ? r.user : "" });
        }
      }
    }
  } catch {
    /* storage unreadable: start empty */
  }
  return memory;
}

function save(): void {
  try {
    const out: Record<string, Known> = {};
    for (const [id, v] of load()) out[id] = v;
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(out));
  } catch {
    /* storage full or blocked: memory still holds it */
  }
}

const norm = (u: string | null | undefined) => (u || "").trim().toLowerCase();

/** The remembered role of `serverId`'s login, or null when unknown (never
 *  read, or read for another login on that server). */
export function serverRole(serverId: string | null | undefined, username?: string | null): string | null {
  if (!serverId) return null;
  const k = load().get(serverId);
  if (!k) return null;
  const want = norm(username);
  if (want && k.user && k.user !== want) return null;
  return k.role;
}

/** Is `serverId`'s login known to be Voice & Chat only? */
export function isVoiceChat(serverId: string | null | undefined, username?: string | null): boolean {
  return serverRole(serverId, username) === VOICE_CHAT_ROLE;
}

/** The same, for a scope (its id and saved username). Never throws. */
export function isVoiceChatScope(scope: { readonly id: string; username(): string }): boolean {
  try {
    return isVoiceChat(scope.id, scope.username());
  } catch {
    return false;
  }
}

/** Where a role came from: a whoami read, or a route's refusal (learned
 *  in the middle of a request the caller still finishes). */
export type RoleSource = "whoami" | "refusal";

export type RoleChange = { serverId: string; role: string | null; prev: string | null; source: RoleSource };

/** Remember what a whoami (or a refusal) said. `null` forgets. */
export function noteServerRole(
  serverId: string,
  role: string | null,
  username?: string | null,
  source: RoleSource = "whoami"
): void {
  if (!serverId) return;
  const m = load();
  const prev = m.get(serverId) ?? null;
  const next = role ? { role, user: norm(username) || prev?.user || "" } : null;
  if (!next) {
    if (!prev) return;
    m.delete(serverId);
  } else {
    if (prev && prev.role === next.role && prev.user === next.user) return;
    m.set(serverId, next);
  }
  save();
  const was = prev?.role ?? null;
  const now = next?.role ?? null;
  if (was === now) return;
  for (const fn of [...listeners]) {
    try {
      fn({ serverId, role: now, prev: was, source });
    } catch {
      /* a listener never stops the others */
    }
  }
}

/** Told when a server's remembered role changes (null = forgotten). */
export function onServerRoleChange(fn: (change: RoleChange) => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** What one whoami body says: the role (`voiceChatOnly: true` is the same
 *  as `role: "voice_chat"`, a second signal) and the canonical login
 *  name (K2 always lowercases it). Nulls when it doesn't say. */
export function roleFromWhoami(body: unknown): { role: string | null; username: string | null } {
  const b = (body && typeof body === "object" ? body : {}) as { role?: unknown; voiceChatOnly?: unknown; username?: unknown };
  const named = typeof b.role === "string" && b.role.trim() ? b.role.trim() : null;
  const role = b.voiceChatOnly === true ? VOICE_CHAT_ROLE : named;
  const username = typeof b.username === "string" && b.username.trim() ? b.username.trim().toLowerCase() : null;
  return { role, username };
}

/** A 403 body that says this login is Voice & Chat only: K2's
 *  `{"error":"role_required","role":"voice_chat",…}`. */
export function isVoiceChatRefusal(status: number, text: string): boolean {
  if (status !== 403 || !text) return false;
  try {
    const j = JSON.parse(text) as { error?: unknown; role?: unknown };
    return j?.error === "role_required" && j?.role === VOICE_CHAT_ROLE;
  } catch {
    return false;
  }
}

/** The `/cli/*` families the phone calls that K2 refuses a Voice & Chat
 *  only login (`route_policy.rs` VOICE_CHAT_ALLOWLIST: everything off that
 *  list is refused). Push registration and Home chat are left alone. */
const REFUSED_PREFIXES = [
  "/cli/thread",
  "/cli/overlay/",
  "/cli/projects/",
  "/cli/project-group/",
  "/cli/agent/",
  "/cli/agents/",
  "/cli/companion/",
  "/cli/sessions/",
  "/cli/activity/",
  "/cli/settings/",
  "/cli/focus-groups/",
  "/cli/me/",
  "/cli/fs/",
  "/cli/vault/",
  "/cli/terminal/",
  "/cli/workspace/",
  "/cli/chat/",
  "/cli/chatter",
  "/cli/feedback/",
  "/cli/notify/",
  "/cli/llm/",
  "/cli/heartbeat/",
  "/cli/compute/",
  "/cli/zen/remote/agents-order",
];

/** Would K2 refuse `path` (query or not) to a Voice & Chat only login? */
export function voiceChatRefuses(path: string): boolean {
  const p = path.split("?")[0];
  if (p === "/cli/shared" || p.startsWith("/cli/shared/")) return false;
  return REFUSED_PREFIXES.some((x) => p.startsWith(x));
}

/** The answer `scopedFetch` gives a refused route itself: K2's own 403
 *  body, marked `local` (nothing was sent). */
export function localVoiceChatRefusal(): { status: number; ok: false; text: string } {
  return {
    status: 403,
    ok: false,
    text: JSON.stringify({
      error: "role_required",
      required: "member",
      role: VOICE_CHAT_ROLE,
      local: true,
      message: "This login is Voice & Chat only on this server.",
    }),
  };
}

/** Sockets a Voice & Chat only login may not open: on a known
 *  `voice_chat` server, a socket opener does not dial. */
export function socketRefused(scope: { readonly id: string; username(): string }): boolean {
  return isVoiceChatScope(scope);
}

/** Tests only. */
export function __resetServerRolesForTests(): void {
  memory = null;
  listeners.clear();
}
