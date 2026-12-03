import { apiErrorText } from "./apiError";
import { APP_NAME } from "./brand";
import { saysPasswordChangeRequired, TEMP_PASSWORD_HELP } from "./tempPassword";

/** 401 = credentials. 403 = not a password problem. Do not collapse them. */
/** /cli/auth/login 401: wrong credentials OR a temporary per-username lock. */
export const LOGIN_401_TEXT = `Wrong username or password. After a few misses ${APP_NAME} pauses sign-in for this username for 15 minutes, so if you're sure it's right, wait and try again.`;

export type LoginFailKind = "auth" | "forbidden" | "not-found" | "network";

/** /cli/auth/login 429: K2's per-IP limit (5 sign-in attempts per 5 min
 *  from one network), `Retry-After` in seconds. Rounded up to minutes;
 *  5 when the header is missing. */
export function loginRateLimitText(retryAfter: string | null | undefined): string {
  const secs = Number.parseInt(String(retryAfter ?? ""), 10);
  const mins = Number.isFinite(secs) && secs > 0 ? Math.ceil(secs / 60) : 5;
  return `Too many attempts. Try again in ${mins} min.`;
}

export function loginErrorFromStatus(
  status: number,
  bodyText: string,
  viaEdge: boolean,
  edge404: string,
  retryAfter?: string | null
): { kind: LoginFailKind; error: string; webOff?: true } | null {
  if (status === 429) {
    return { kind: "network", error: loginRateLimitText(retryAfter) };
  }
  if (status !== 401 && saysPasswordChangeRequired(bodyText)) {
    // A refusal that names a temporary password, not a sign-in the phone
    // can finish: say what works.
    return { kind: "forbidden", error: TEMP_PASSWORD_HELP };
  }
  if (status === 401) {
    // K2 answers a locked username (3 misses → 15 min) with the same 401
    // as a wrong password, on purpose: say both.
    return {
      kind: "auth",
      error: LOGIN_401_TEXT,
    };
  }
  if (status === 403 && /web_client_disabled/i.test(bodyText)) {
    // K2 2026-10-23: password sign-in to a hosted server goes through the
    // *.app.k2.dev web edge, which marks it as the web app; a server with
    // web access turned off refuses it.
    // `webOff` lets "Set your new password" send the person to pairing.
    return {
      kind: "forbidden",
      webOff: true,
      error:
        `This server has web access turned off, and the app signs in through ${APP_NAME}'s web sign-in. Ask the server's owner to turn web access on in the server's settings.`,
    };
  }
  if (status === 403) {
    return {
      kind: "forbidden",
      error: apiErrorText(
        bodyText,
        "Not allowed. Your password is not the problem."
      ),
    };
  }
  if (status === 404) {
    return {
      kind: "not-found",
      error: viaEdge
        ? edge404
        : `Server returned 404. It may not be a ${APP_NAME} server.`,
    };
  }
  if (status >= 400) {
    return {
      kind: "network",
      error: apiErrorText(bodyText, `Login failed (HTTP ${status})`),
    };
  }
  return null;
}
