import { onServerLeave, useServersStore } from "./servers";

// Who is signed in to a saved server, for state that belongs to that login
// (the badge's counts, tickets, Home chat's count). The same rules as
// `notifyPrefs.ts`: a login is the saved username (lowercased) and its
// session token.
//   - `loginOf(id)` before an await, `stillLogin(id, before)` after it: a
//     late answer for a login that ended or changed is dropped;
//   - `onLoginEnd(fn)`: signing out (`onServerLeave`, while the token is
//     still known), the token going, or a sign-in as someone else on the
//     same saved server. A refreshed token for the same person is not an
//     end.

export interface Login {
  user: string;
  token: string;
}

type Saved = Pick<ReturnType<typeof useServersStore.getState>, "servers" | "tokens">;

export function loginIn(s: Saved, serverId: string): Login {
  const user = s.servers.find((x) => x.id === serverId)?.username ?? "";
  return { user: user.trim().toLowerCase(), token: s.tokens[serverId] ?? "" };
}

export function loginOf(serverId: string): Login {
  return loginIn(useServersStore.getState(), serverId);
}

export const sameLogin = (a: Login, b: Login): boolean => a.user === b.user && a.token === b.token;

/** Signed in now, as the same login (user and session) as `before`. */
export function stillLogin(serverId: string, before: Login): boolean {
  return !!before.token && sameLogin(before, loginOf(serverId));
}

/** Signed in to `serverId` now. */
export function signedIn(serverId: string): boolean {
  return !!loginOf(serverId).token;
}

/** `fn(serverId)` when a login ends or another takes its place. Returns
 *  the remover. */
export function onLoginEnd(fn: (serverId: string) => void): () => void {
  const call = (id: string) => {
    try {
      fn(id);
    } catch (e) {
      console.warn("[serverLogin] listener failed", e);
    }
  };
  const offLeave = onServerLeave((server) => call(server.id));
  const offStore = useServersStore.subscribe((now, before) => {
    if (now.tokens === before.tokens && now.servers === before.servers) return;
    const ids = new Set([...Object.keys(before.tokens), ...before.servers.map((s) => s.id)]);
    for (const id of ids) {
      const was = loginIn(before, id);
      if (!was.token) continue;
      const is = loginIn(now, id);
      if (!is.token || is.user !== was.user) call(id);
    }
  });
  return () => {
    offLeave();
    offStore();
  };
}
