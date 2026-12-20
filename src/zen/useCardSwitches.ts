import { useCallback, useEffect, useRef, useState } from "react";
import type { ServerScope } from "../api/scope";
import { scopedFetch } from "../api/scopedFetch";
import { identityLoginKey } from "../lib/sessionAuthor";
import { loginOf, sameLogin } from "../stores/serverLogin";
import { useServersStore } from "../stores/servers";
import { cardAgentsPath, cardSwitchStateOf, type CardSwitchState } from "./cardSwitches";

/** One agent's two card switches (`GET /cli/cards/agents`), read while
 *  `enabled` (the server lists `card-tiers-v1`) and again on `reload`.
 *  Tied to the server, the agent and the login they were read for: another
 *  of any of them starts from nothing, and an answer that comes back after
 *  that, after the login changed or ended, or after a newer read began, is
 *  dropped. A failed first read is null (the switches don't show); a
 *  failed re-read keeps what was shown. `patch`: a write the server took,
 *  shown until the next read. */
export function useCardSwitchState(scope: ServerScope, projectId: string, enabled: boolean) {
  const login = useServersStore((s) => identityLoginKey(s, scope.id));
  const key = `${scope.id}\u0000${projectId}\u0000${login}`;
  const [held, setHeld] = useState<{ key: string; state: CardSwitchState | null }>({ key, state: null });
  const live = useRef(true);
  const now = useRef(key);
  now.current = key;
  const latest = useRef(0);
  const load = useCallback(async () => {
    if (!enabled || !projectId) return;
    const mine = ++latest.current;
    const before = loginOf(scope.id);
    let next: CardSwitchState | null = null;
    try {
      const r = await scopedFetch(scope, cardAgentsPath(projectId), { timeoutMs: 15000 });
      next = r.ok ? cardSwitchStateOf(r.text, projectId) : null;
    } catch {
      next = null;
    }
    if (!live.current || now.current !== key || mine !== latest.current) return;
    // Signed out, or someone else now: not theirs.
    if (!sameLogin(before, loginOf(scope.id))) return;
    setHeld((h) => {
      if (next) return { key, state: next };
      if (h.key === key && h.state) return h;
      return { key, state: null };
    });
  }, [scope, projectId, key, enabled]);
  useEffect(() => {
    live.current = true;
    void load();
    return () => {
      live.current = false;
    };
  }, [load]);
  const patch = useCallback(
    (toggle: "general_cards" | "permission_cards", value: boolean) => {
      setHeld((h) => {
        if (h.key !== key || !h.state) return h;
        return { key, state: { ...h.state, [toggle === "general_cards" ? "general" : "admin"]: value } };
      });
    },
    [key]
  );
  const state = enabled && held.key === key ? held.state : null;
  return { state, reload: load, patch };
}
