import { useEffect, useState } from "react";
import { bootInfoFor, ensureBootStatus, isPartialBootView, onBootInfo, scopeFor } from "../../api/scope";

// Can this server's DM calls work from this phone? (K2 0.46.18)
//
// Before 0.46.18, K2 joined a DM call under a different Sew session from a
// room call, so the phone read as a second device and Sew refused its
// enrolment (403): every DM call from here ended "the secure connection
// failed". K2 0.46.18 fixes that and says so in `/boot-status` `features`:
// `dm-call-voice-session-v1`. Without it, no DM call is made or answered
// here: the Call button (drawn dimmed), Call back, a row's call, a ring's
// Accept and a CallKit answer say why instead.
//
// Read from the boot memory (api/scope, the same one `scope.supports`
// reads), which the pool refreshes every 30 s while the app is in front.
// A refusal re-reads `/boot-status` first when the memory is older than
// DM_CALL_GATE_RECHECK_MS, so a server that just updated works on the
// first try.

/** The `/boot-status` key: DM calls join under the room calls' Sew session. */
export const FEATURE_DM_CALL_VOICE_SESSION = "dm-call-voice-session-v1" as const;

/** A "no" older than this is read again before a call is refused. */
export const DM_CALL_GATE_RECHECK_MS = 30_000;

/** The refusal's own code (dmCallText `dmJoinErrorText`). */
export const DM_CALL_NEEDS_UPDATE = "dm_call_needs_update" as const;

/** `unknown`: this server's `/boot-status` hasn't been read (or only a
 *  stranger's view without `features`). */
export type DmCallSupport = "yes" | "no" | "unknown";

/** From the boot memory now (no I/O). */
export function dmCallSupportNow(serverId: string | null | undefined): DmCallSupport {
  if (!serverId) return "no";
  const info = bootInfoFor(serverId);
  if (!info) return "unknown";
  if (!info.features) return isPartialBootView(info.view) ? "unknown" : "no";
  return info.features.has(FEATURE_DM_CALL_VOICE_SESSION) ? "yes" : "no";
}

/** Does `serverId`'s K2 take DM calls from this phone? Unknown → false. */
export function dmCallsSupported(serverId: string | null | undefined): boolean {
  return dmCallSupportNow(serverId) === "yes";
}

/** As `dmCallSupportNow`, after one `/boot-status` read when the answer
 *  isn't "yes" and the memory is older than `maxAgeMs`. Never throws. */
export async function readDmCallSupport(
  serverId: string | null | undefined,
  maxAgeMs = DM_CALL_GATE_RECHECK_MS
): Promise<DmCallSupport> {
  const now = dmCallSupportNow(serverId);
  if (now === "yes" || !serverId) return now;
  try {
    await ensureBootStatus(scopeFor(serverId), maxAgeMs);
  } catch {
    /* the memory keeps what it knew */
  }
  return dmCallSupportNow(serverId);
}

/** For a Call button: re-read whenever this server's `/boot-status` is
 *  recorded; asks on mount (cached: a "yes" for the usual 5 min, anything
 *  else for DM_CALL_GATE_RECHECK_MS, so a DM opened again after its server
 *  updated gets its full button). */
export function useDmCallsSupported(serverId: string): boolean {
  const [on, setOn] = useState(() => dmCallsSupported(serverId));
  useEffect(() => {
    let live = true;
    const read = () => {
      if (live) setOn(dmCallsSupported(serverId));
    };
    read();
    const off = onBootInfo((id) => {
      if (id === serverId) read();
    });
    if (serverId) {
      try {
        const maxAge = dmCallsSupported(serverId) ? undefined : DM_CALL_GATE_RECHECK_MS;
        void ensureBootStatus(scopeFor(serverId), maxAge).then(read, () => {});
      } catch {
        /* nothing to read */
      }
    }
    return () => {
      live = false;
      off();
    };
  }, [serverId]);
  return on;
}
