// The phone's pairing steps (K2 0.46.4 `companion-pairing-v1`; requests in
// `api/pairing.ts`, the store commit in `stores/servers.ts`):
//
//   pair    a code (typed, scanned or from a link) → POST pair → commit
//   switch  a password session → pair-code {password} → pair → commit,
//           which logs the old session out after its push unregister

import { requestPairCode, pairDevice, phoneName } from "../api/pairing";
import { scopeFor } from "../api/scope";
import { getDeviceId } from "../lib/push";
import { TEMP_PASSWORD_HELP } from "../lib/tempPassword";
import { commitPairedSession, useServersStore } from "../stores/servers";

/** This install's device for the pairing body: the push deviceId (stable
 *  per install; re-pairing the same install ends its earlier session). */
async function thisDevice(): Promise<{ id: string; name: string }> {
  let id = "";
  try {
    id = await getDeviceId();
  } catch {
    id = globalThis.crypto?.randomUUID?.() ?? `d-${Date.now().toString(36)}`;
  }
  return { id, name: phoneName() };
}

export type PairOutcome =
  | { ok: true; id: string; username: string; serverName?: string | null }
  /** `mustChange`: the login has a temporary password to replace first
   *  (K2 0.46.16 names the login and the ticket route). `k2Host`: a k5.dev
   *  address that couldn't be reached; its k2.dev address to offer. */
  | { ok: false; error: string; mustChange?: boolean; user?: string; ticketPath?: string; k2Host?: string };

/** Where a pairing is, for the progress list: the server's answer, signing
 *  the replaced session out (only when there is one), saving this phone. */
export type PairStep = "pair" | "leave" | "save";

/** Pair with `serverUrl` using `code` and save it. `replaceId`: the saved
 *  server this takes over (the user confirmed it). */
export async function pairServer(input: {
  serverUrl: string;
  code: string;
  nickname?: string;
  replaceId?: string | null;
  activate?: boolean;
  onStep?: (step: PairStep) => void;
}): Promise<PairOutcome> {
  input.onStep?.("pair");
  const r = await pairDevice(input.serverUrl, input.code, await thisDevice());
  if (!r.ok) {
    if (r.kind !== "must-change") return { ok: false, error: r.error, ...(r.k2Host ? { k2Host: r.k2Host } : {}) };
    return {
      ok: false,
      error: r.error,
      mustChange: true,
      ...(r.user ? { user: r.user } : {}),
      ...(r.ticketPath ? { ticketPath: r.ticketPath } : {}),
    };
  }
  const saved = await commitPairedSession({
    replaceId: input.replaceId ?? null,
    url: input.serverUrl,
    nickname: input.nickname ?? "",
    username: r.username,
    token: r.token,
    activate: input.activate,
    onStep: input.onStep,
  });
  return saved.ok ? { ok: true, id: saved.id, username: r.username, serverName: r.serverName } : saved;
}

/** Move a password-signed-in server onto pairing: the password once (never
 *  stored), a code for this login, then the pairing over the same entry. */
export async function switchToPairing(
  serverId: string,
  password: string,
  onStep?: (step: PairStep | "code") => void
): Promise<PairOutcome & { wrongPassword?: boolean }> {
  const server = useServersStore.getState().servers.find((s) => s.id === serverId);
  if (!server) return { ok: false, error: "That server was removed from this phone." };
  onStep?.("code");
  const code = await requestPairCode(scopeFor(serverId), password);
  if (!code.ok) return { ok: false, error: code.error, wrongPassword: code.kind === "password" };
  const paired = await pairServer({ serverUrl: server.url, code: code.code, replaceId: serverId, activate: false, onStep });
  // This screen has no "Set your new password" step: say what works.
  if (!paired.ok && paired.mustChange) return { ok: false, error: TEMP_PASSWORD_HELP };
  return paired;
}
