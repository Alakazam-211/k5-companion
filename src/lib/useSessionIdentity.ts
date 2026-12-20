import { useEffect, useState } from "react";
import type { ServerScope } from "../api/scope";
import { useServersStore } from "../stores/servers";
import {
  ensureIdentity,
  getIdentity,
  IDENTITY_RETRY_AFTER_MS,
  identityLoginKey,
  subscribeIdentity,
  type SessionIdentity,
} from "./sessionAuthor";

/** Live whoami for `scope`'s server (Connect username + owner bit). Pass the
 *  surface's scope: `useActiveScope()` on classic pages, `useZenScope()` in
 *  Zen. A new scope, or a new login or session on it (another person, a
 *  sign-in again), re-probes: what was read for the last one is never
 *  shown for the next. A failed read (an `unverified` stand-in) is asked
 *  again on the next mount and once more after `IDENTITY_RETRY_AFTER_MS`
 *  here. */
export function useSessionIdentity(scope: ServerScope): SessionIdentity | null {
  const login = useServersStore((s) => identityLoginKey(s, scope.id));
  const [identity, setIdentity] = useState<SessionIdentity | null>(() => getIdentity(scope));
  useEffect(() => {
    let live = true;
    let retry: ReturnType<typeof setTimeout> | null = null;
    setIdentity(getIdentity(scope));
    const unsub = subscribeIdentity(() => {
      if (live) setIdentity(getIdentity(scope));
    });
    void ensureIdentity(scope).then((id) => {
      if (!live) return;
      // A read that ended after the login changed answers null: show what
      // the cache holds for the login now.
      setIdentity(id ?? getIdentity(scope));
      if (id?.unverified) {
        retry = setTimeout(() => {
          retry = null;
          if (!live) return;
          void ensureIdentity(scope, { fresh: true }).then((again) => {
            if (live) setIdentity(again ?? getIdentity(scope));
          });
        }, IDENTITY_RETRY_AFTER_MS);
      }
    });
    return () => {
      live = false;
      if (retry) clearTimeout(retry);
      unsub();
    };
    // `login`: read again for a new person or session on the same server.
  }, [scope, login]);
  return identity;
}
