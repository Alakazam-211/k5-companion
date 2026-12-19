// An ended device session (403 `device_session_ended`) on a server this
// phone signed in to with a password (`login-as-device-v1`). The server's
// code and words are the pairing's ("pair it again with a new code"); here
// the way back is the password, so both are read as a sign-in. A paired
// server, or one this phone doesn't know, keeps them.

import { isPairedServer, useServersStore } from "../stores/servers";

const ENDED = "device_session_ended";

function passwordServer(serverId: string): boolean {
  const entry = useServersStore.getState().servers.find((s) => s.id === serverId);
  return !!entry && !isPairedServer(entry);
}

/** `code`, or `signin_required` ("Sign in to … again") for an ended
 *  session whose way back is the password. */
export function endedSessionCode<C extends string>(serverId: string, code: C): C | "signin_required" {
  return code === ENDED && passwordServer(serverId) ? "signin_required" : code;
}

/** The hint of a refusal, in this phone's words when it says to pair again
 *  and the way back is the password. */
export function endedSessionHint(serverId: string, r: { code: string; hint: string; reason?: string | null }): string {
  if (r.reason === "owner_keep_required" || endedSessionCode(serverId, r.code) === r.code) return r.hint;
  return "This phone was signed out of this server. Sign in again with your password.";
}
