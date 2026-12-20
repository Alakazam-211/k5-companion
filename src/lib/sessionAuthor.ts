// Acting human for Project / Feedback attribution.
//
// Daemon D3: owner token stores author `"owner"` (agent injection uses
// the server display name). A Connect-user token stores their username
// and the agent is framed `[from <username>]`. The phone must treat
// "mine" as that session identity — not every `"owner"` row.

import { scopedFetch } from "../api/scopedFetch";
import type { ServerScope } from "../api/scope";
import { noteServerRole, roleFromWhoami } from "../api/serverRole";
import { onServerForget, onServerLeave, useServersStore } from "../stores/servers";

export interface SessionIdentity {
  /** Connect login name, or `"owner"` when the token is the host. */
  username: string;
  owner: boolean;
  /** whoami `role`: "owner" | "admin" | "member". Absent on older daemons
   *  or when whoami failed. */
  role?: string | null;
  /** whoami couldn't be read (a timeout, no network, a refusal): this is a
   *  stand-in with no role. Never final: the next read asks again. */
  unverified?: true;
}

/** How soon a failed read may be asked again by an ordinary read (a page
 *  opening); `fresh` asks at once. */
export const IDENTITY_RETRY_GAP_MS = 2000;
/** `useSessionIdentity`: one more try this long after a failed read. */
export const IDENTITY_RETRY_AFTER_MS = 3000;

/** Who is signed in to a server, with which session: the name (as the
 *  server lowercases it) and the token. */
export interface IdentityLogin {
  user: string;
  token: string;
}

/** `scope`'s login now ("" for what can't be read: signed out, removed). */
function loginOf(scope: ServerScope): IdentityLogin {
  let user = "";
  let token = "";
  try {
    user = (scope.username() || "").trim().toLowerCase();
  } catch {
    /* removed */
  }
  try {
    token = scope.token() || "";
  } catch {
    /* removed */
  }
  return { user, token };
}

const sameLogin = (a: IdentityLogin, b: IdentityLogin) => a.user === b.user && a.token === b.token;

type Slot = {
  /** The login this identity (and the read in flight) belongs to. */
  login: IdentityLogin;
  identity: SessionIdentity | null;
  /** When the last read failed (ms), for the retry gap. */
  failedAt: number;
  /** The read in flight: callers with the same login share it. */
  reading: Promise<SessionIdentity | null> | null;
};

// One identity per server (MA6) AND per login: a whoami for server B never
// answers for server A, and one for a login never answers for the next
// person, or the same person's next session, on that saved server (its id
// stays). Dropped when a server is removed or re-keyed (MS3), signed out
// of, or its login or token changes; an answer that comes back after the
// login changed is dropped too.
const cached = new Map<string, Slot>();
onServerForget((id) => forgetLogin(id));
const listeners = new Set<() => void>();

function emit(): void {
  for (const fn of listeners) fn();
}

/** `scope`'s slot, only while it belongs to the login signed in now (one
 *  for an earlier login is dropped here). */
function current(scope: ServerScope): Slot | null {
  const slot = cached.get(scope.id);
  if (!slot) return null;
  if (sameLogin(slot.login, loginOf(scope))) return slot;
  cached.delete(scope.id);
  return null;
}

/** Forget what was read for `serverId` (its login ended or changed). */
function forgetLogin(serverId: string): void {
  if (!cached.has(serverId)) return;
  cached.delete(serverId);
  emit();
}

// Signing out, or pairing again over this login.
onServerLeave((server) => forgetLogin(server.id));
// Any other way a login ends or changes (a sign-in over the old one, a
// session that died, a changed password, the same person's new session):
// inside the change itself, before anything is drawn for the new login.
type Saved = Pick<ReturnType<typeof useServersStore.getState>, "servers" | "tokens">;
function storeLogin(s: Saved, serverId: string): IdentityLogin {
  const user = s.servers.find((x) => x.id === serverId)?.username ?? "";
  return { user: user.trim().toLowerCase(), token: s.tokens[serverId] ?? "" };
}
useServersStore.subscribe((now, before) => {
  if (now.tokens === before.tokens && now.servers === before.servers) return;
  const ids = new Set([...now.servers, ...before.servers].map((x) => x.id).concat(Object.keys(now.tokens), Object.keys(before.tokens)));
  for (const id of ids) {
    if (!sameLogin(storeLogin(before, id), storeLogin(now, id))) forgetLogin(id);
  }
});

/** The saved login of a server as a key (name and token), for a hook to
 *  read again when it changes. */
export function identityLoginKey(s: Saved, serverId: string): string {
  const l = storeLogin(s, serverId);
  return `${l.user}\n${l.token}`;
}

export function subscribeIdentity(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** The cached identity for `scope`'s server and login now, or null before
 *  the first probe. */
export function getIdentity(scope: ServerScope): SessionIdentity | null {
  return current(scope)?.identity ?? null;
}

/** True when this row was posted by the signed-in session. */
export function isMyAuthor(
  author: string,
  identity: SessionIdentity | null,
): boolean {
  if (!author) return false;
  if (!identity) return author === "owner";
  // K2 0.46.0 stamps the owner token as its linked username when one is
  // linked, else `owner`.
  if (identity.owner) return author === "owner" || author === identity.username;
  return author === identity.username;
}

export function displayAuthor(
  author: string,
  identity: SessionIdentity | null,
): string {
  return isMyAuthor(author, identity) ? "You" : author;
}

/** Probe `/cli/auth/whoami` on `scope`'s server. Cached per server. No
 *  revive: an identity probe must not move recovery state. `fresh` reads
 *  again past the cache (K2 0.46.17 `access_changed`); the old identity
 *  stays until the new one is in. A failed read is never final: it is
 *  kept as an `unverified` stand-in (no role) and the next read asks
 *  again (an ordinary read once `IDENTITY_RETRY_GAP_MS` has passed).
 *  Reads in flight are shared. */
export async function ensureIdentity(
  scope: ServerScope,
  opts: { fresh?: boolean } = {}
): Promise<SessionIdentity | null> {
  const mem = current(scope);
  const hit = mem?.identity;
  if (hit && !opts.fresh && (!hit.unverified || Date.now() - (mem?.failedAt ?? 0) < IDENTITY_RETRY_GAP_MS)) return hit;
  if (mem?.reading) return mem.reading;
  let slot = mem;
  if (!slot) {
    slot = { login: loginOf(scope), identity: null, failedAt: 0, reading: null };
    cached.set(scope.id, slot);
  }
  const reading = readIdentity(scope, slot, hit ?? null);
  slot.reading = reading;
  try {
    return await reading;
  } finally {
    if (slot.reading === reading) slot.reading = null;
  }
}

async function readIdentity(
  scope: ServerScope,
  slot: Slot,
  hit: SessionIdentity | null
): Promise<SessionIdentity | null> {
  const entry = useServersStore.getState().servers.find((s) => s.id === scope.id);
  const fallback: SessionIdentity = {
    username: entry?.username ?? "owner",
    owner: false,
    unverified: true,
  };
  /** Still the slot and the login this read started for? */
  const stands = () => cached.get(scope.id) === slot && sameLogin(slot.login, loginOf(scope));
  /** Keep `identity` for this login, or drop it (null) when the login
   *  changed while it was read: it is never kept, shown or returned as the
   *  next login's. */
  const remember = (identity: SessionIdentity): SessionIdentity | null => {
    if (!stands()) return null;
    slot.identity = identity;
    slot.failedAt = identity.unverified ? Date.now() : 0;
    emit();
    return identity;
  };
  let base = "";
  let token = "";
  try {
    base = scope.httpBase();
    token = scope.token();
  } catch {
    return remember(fallback);
  }
  if (!base || !token) return remember(fallback);
  try {
    const res = await scopedFetch(scope, "/cli/auth/whoami", { revive: false });
    if (!res.ok) throw new Error(String(res.status));
    const j = JSON.parse(res.text) as {
      username?: string | null;
      owner?: boolean;
      role?: string | null;
    } | null;
    if (!j || typeof j !== "object") throw new Error("not an identity");
    if (!stands()) return null;
    // `voiceChatOnly: true` says Voice & Chat only as well (K2 0.46.10).
    const role = roleFromWhoami(j).role;
    // Remembered for a cold start (a Voice & Chat only login, api/serverRole).
    if (role) noteServerRole(scope.id, role, (j.username && j.username.trim()) || fallback.username);
    return remember({
      username: (j.username && j.username.trim()) || fallback.username,
      owner: j.owner === true,
      role,
    });
  } catch {
    // A failed read keeps what was known (a confirmed identity stays).
    if (!stands()) return null;
    if (hit && !hit.unverified) return hit;
    return remember(fallback);
  }
}

/** K2 0.46.17 `access_changed`: read this server's identity again, only
 *  when something has read it (a surface shows it). */
export function refreshIdentity(scope: ServerScope): Promise<SessionIdentity | null> | null {
  if (!current(scope)?.identity) return null;
  return ensureIdentity(scope, { fresh: true });
}

/** Tests only. */
export function __resetIdentityForTests(): void {
  cached.clear();
}
