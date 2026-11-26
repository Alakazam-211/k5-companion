// A phone the server's owner must keep (K2 0.46.19's pairing check).
//
// A phone the owner paired for someone else before 0.46.19 is "unchecked"
// until the owner taps Keep (desktop or web) or the person pairs again.
// Until then Home chat, voice, DM calls, Gardens and the like answer 403
// `device_session_ended` WITH `details.reason: "owner_keep_required"`. The
// phone's session is alive (`/cli/auth/whoami`, Threads and files still
// work): never sign out, drop a token or mark the server signed out on it.
// A session that really ended sends no reason, and stays "Pair again".
//
// Bodies: `{ok:false, error:{code, hint, details}}`; Home chat and voice
// also carry `code` and `details` at the top level; the desktop stream's
// upgrade refusal carries a top-level `code` and `reason`. Pure.

export const OWNER_KEEP_REASON = "owner_keep_required";

/** The full words, where a "Pair again" line would show. */
export const OWNER_KEEP_TEXT =
  "This phone needs the server's owner to keep it. Ask them to open Settings > Network > Companion > Paired phones on the desktop and tap Keep, or pair again from your own sign-in.";

/** A one-line notice's words. */
export const OWNER_KEEP_SHORT = "Ask the server's owner to keep this phone, or pair again.";

function obj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** A body: the raw text (JSON) or an already-parsed object. */
function bodyOf(body: unknown): Record<string, unknown> | null {
  if (typeof body === "string") {
    if (!body.includes(OWNER_KEEP_REASON)) return null;
    try {
      return obj(JSON.parse(body));
    } catch {
      return null;
    }
  }
  return obj(body);
}

/** True when a refusal says the owner must keep this phone: 403, code
 *  `device_session_ended` (top-level `code`, `error.code`, or `error` as a
 *  string), and reason `owner_keep_required` (`error.details.reason`,
 *  top-level `details.reason`, or top-level `reason`). */
export function deviceKeepRequired(status: number | null | undefined, body: unknown): boolean {
  if (status !== 403) return false;
  const b = bodyOf(body);
  if (!b) return false;
  const err = obj(b.error);
  const codes = [b.code, err?.code, typeof b.error === "string" ? b.error : null];
  if (!codes.includes("device_session_ended")) return false;
  const reasons = [obj(err?.details)?.reason, obj(b.details)?.reason, b.reason];
  return reasons.includes(OWNER_KEEP_REASON);
}
