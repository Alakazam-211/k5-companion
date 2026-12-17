// The sign-in form's line for a partner server (lib/partnerSignIn):
// "Signing in to <host> (<product>)", shown BEFORE the password can be
// typed. For an address exactly `<label>.<partner zone>` the form reads
// that server's `/boot-status` (no credentials, no redirects) and keeps the
// password field shut until the line is up; a refusal or no answer says
// so instead. Every other address: `none`, and the form is as it always
// was. The sign-in itself reads `/boot-status` again (stores/servers).

import { useEffect, useState } from "react";
import { partnerHostParts } from "../lib/partnerZones";
import { resolvePartnerSignIn, signingInLine } from "../lib/partnerSignIn";
import { normalizeServerUrl } from "../stores/servers";

export type PartnerLineState =
  /** Not a partner host: the form as always. */
  | { kind: "none" }
  | { kind: "checking"; host: string }
  | { kind: "ready"; host: string; line: string }
  | { kind: "refused"; host: string; reason: string }
  | { kind: "unreachable"; host: string };

/** How long typing settles before the read. */
export const PARTNER_LINE_SETTLE_MS = 350;

/** The partner host of a typed address, or null. */
export function typedPartnerHost(typed: string): string | null {
  const url = typed.trim() ? normalizeServerUrl(typed) : "";
  const parts = url ? partnerHostParts(url) : null;
  return parts ? `${parts.label}.${parts.zone}` : null;
}

/** The line's state for `typed`, and a way to read again (after no answer). */
export function usePartnerSignInLine(typed: string): [PartnerLineState, () => void] {
  const host = typedPartnerHost(typed);
  const [state, setState] = useState<PartnerLineState>(host ? { kind: "checking", host } : { kind: "none" });
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    if (!host) {
      setState({ kind: "none" });
      return;
    }
    setState({ kind: "checking", host });
    let live = true;
    const t = setTimeout(() => {
      void resolvePartnerSignIn(`https://${host}`).then((plan) => {
        if (!live) return;
        if (plan.kind === "edge") setState({ kind: "ready", host, line: signingInLine(plan.host, plan.productName) });
        else if (plan.kind === "refused") setState({ kind: "refused", host, reason: plan.reason });
        else if (plan.kind === "unreachable") setState({ kind: "unreachable", host });
        else setState({ kind: "none" });
      });
    }, PARTNER_LINE_SETTLE_MS);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [host, nonce]);
  // While the effect hasn't caught up with a new address, never show the
  // old host's line.
  const shown: PartnerLineState = !host ? { kind: "none" } : state.kind !== "none" && state.host === host ? state : { kind: "checking", host };
  return [shown, () => setNonce((n) => n + 1)];
}
