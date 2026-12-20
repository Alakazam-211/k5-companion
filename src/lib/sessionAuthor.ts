// Acting human for Project / Feedback attribution.
//
// Daemon D3: owner token stores author `"owner"` (agent injection uses
// the server display name). A Connect-user token stores their username
// and the agent is framed `[from <username>]`. The phone must treat
// "mine" as that session identity — not every `"owner"` row.

import { scopedFetch } from "../api/scopedFetch";
import { serverMemory, type ServerScope } from "../api/scope";
import { noteServerRole, roleFromWhoami } from "../api/serverRole";
import { useServersStore } from "../stores/servers";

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

// One identity per server (MA6): a whoami for server B never answers for
// server A. Dropped when a server is removed or re-keyed (MS3).
const cached = serverMemory<{
  identity: SessionIdentity | null;
  /** When the last read failed (ms), for the retry gap. */
  failedAt: number;
  /** The read in flight: callers share it. */
  reading: Promise<SessionIdentity | null> | null;
}>(() => ({ identity: null, failedAt: 0, reading: null }));
const listeners = new Set<() => void>();

function emit(): void {
  for (const fn of listeners) fn();
}

export function subscribeIdentity(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** The cached identity for `scope`'s server, or null before the first probe. */
export function getIdentity(scope: ServerScope): SessionIdentity | null {
  return cached.peek(scope.id)?.identity ?? null;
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
  const mem = cached.peek(scope.id);
  const hit = mem?.identity;
  if (hit && !opts.fresh && (!hit.unverified || Date.now() - (mem?.failedAt ?? 0) < IDENTITY_RETRY_GAP_MS)) return hit;
  if (mem?.reading) return mem.reading;
  const slot = cached.get(scope.id);
  const reading = readIdentity(scope, hit ?? null);
  slot.reading = reading;
  try {
    return await reading;
  } finally {
    if (slot.reading === reading) slot.reading = null;
  }
}

async function readIdentity(
  scope: ServerScope,
  hit: SessionIdentity | null
): Promise<SessionIdentity | null> {
  const entry = useServersStore.getState().servers.find((s) => s.id === scope.id);
  const fallback: SessionIdentity = {
    username: entry?.username ?? "owner",
    owner: false,
    unverified: true,
  };
  const remember = (identity: SessionIdentity): SessionIdentity => {
    const slot = cached.get(scope.id);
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
    if (hit && !hit.unverified) return hit;
    return remember(fallback);
  }
}

/** K2 0.46.17 `access_changed`: read this server's identity again, only
 *  when something has read it (a surface shows it). */
export function refreshIdentity(scope: ServerScope): Promise<SessionIdentity | null> | null {
  if (!cached.peek(scope.id)?.identity) return null;
  return ensureIdentity(scope, { fresh: true });
}

/** Tests only. */
export function __resetIdentityForTests(): void {
  cached.clear();
}
