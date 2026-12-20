import { useEffect, useState } from "react";
import type { ServerScope } from "../api/scope";
import {
  ensureIdentity,
  getIdentity,
  IDENTITY_RETRY_AFTER_MS,
  subscribeIdentity,
  type SessionIdentity,
} from "./sessionAuthor";

/** Live whoami for `scope`'s server (Connect username + owner bit). Pass the
 *  surface's scope: `useActiveScope()` on classic pages, `useZenScope()` in
 *  Zen. A new scope re-probes (cached per server). A failed read (an
 *  `unverified` stand-in) is asked again on the next mount and once more
 *  after `IDENTITY_RETRY_AFTER_MS` here. */
export function useSessionIdentity(scope: ServerScope): SessionIdentity | null {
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
      setIdentity(id);
      if (id?.unverified) {
        retry = setTimeout(() => {
          retry = null;
          if (!live) return;
          void ensureIdentity(scope, { fresh: true }).then((again) => {
            if (live) setIdentity(again);
          });
        }, IDENTITY_RETRY_AFTER_MS);
      }
    });
    return () => {
      live = false;
      if (retry) clearTimeout(retry);
      unsub();
    };
  }, [scope]);
  return identity;
}
