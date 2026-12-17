// Phone pairing (K2 0.46.4 `companion-pairing-v1`; wiki "Plan - Phone
// Pairing"; final contract K2 m_5ClOC889BH): the phone gets its own device
// session from a one-time code instead of a password, so it also works on a
// server with web access off.
//
//   code   K2P-XXXXX-XXXXX-XXXXX-XXXXX (any case, dashes optional),
//          single use, 10 minutes; a daemon restart drops it
//   link   https://<label>.<zone>/pair#<code>            (the QR)
//          k2companion://pair?server=<label>.<zone>#<code> (the /pair page)
//          <zone>: any hosted zone (lib/hostedZones: k2.dev, k5.dev)
//          The code rides in the fragment: it never reaches a server.
//   check  POST /cli/auth/device/pair/check {code} → {user, host,
//          expiresInSecs}; does not use the code up (K2 m_RFURuuaXzV)
//   pair   POST /cli/auth/device/pair {code, device:{id, name}}, no auth,
//          through <label>.app.<zone> (exempt from the web-off gate) or
//          direct → {token, username, role, expiresAt, maxExpiresAt, …};
//          0.46.6 adds `serverName` (the computer's friendly name, else
//          its host) for the "Paired" screen (K2 m_ZypN68RDln)
//   ended  403 `device_session_ended` on any route (WS close 4003): "Pair
//          again". Slides 30 days with use, never past 180 days. A paired
//          server never falls back to a password sign-in.
//   keep   K2 0.46.19: the same 403 with `details.reason:
//          "owner_keep_required"` is NOT ended: the owner must keep the
//          phone (lib/ownerKeep.ts). Never a sign-out.
//   switch POST /cli/auth/device/pair-code {password} with a password
//          session (the direct host), pair with that code, then log the
//          old session out; push re-registers on the token change.
//   errors {ok:false, error:{code, hint}}; check and pair answer 409
//          `password_change_required` for a login with a temporary password
//          (it can't pair until it sets its own: zen/SetPasswordStep.tsx);
//          K2 0.46.16 adds {user, ticketPath} to that 409
//
// Security (K2's review): any page can fire a pair link at any server, so
// the phone always shows the host and the login and asks first, never
// silently replaces a saved server, and warns on a host outside the hosted
// zones (`lib/hostedZones`) and the built-in partner zones
// (`lib/partnerZones`). Before a code is sent (`pairHostKind`):
//   hosted   any name under a hosted zone: as always, no warning;
//   partner  exactly `https://<label>.<partner zone>`: no warning, and the
//            code goes to that host itself (pairing needs no edge);
//   other    any other host (LAN, self-hosted): the warning first;
//   refused  a zone's own site, or any other name under a partner zone
//            (nested, the edge, http, a port): nothing is sent.
// Whole labels and whole zones only, never "ends with".

import { netFetch as tauriFetch } from "../lib/netStats";
import { withNetRetry } from "../lib/netRetry";
import { apiErrorText } from "../lib/apiError";
import { deviceKeepRequired } from "../lib/ownerKeep";
import { saysPasswordChangeRequired, TEMP_PASSWORD_HELP } from "../lib/tempPassword";
import { hostedApexOf } from "../lib/loginUrl";
import { appEdgeLabelOf, isHostedHost, isHostedZoneSite, webEdgeHost } from "../lib/hostedZones";
import { k5UnreachableHint } from "../lib/hostCopy";
import { isInexactPartnerName, partnerHostParts } from "../lib/partnerZones";
import { PARTNER_ADDRESS_ERROR } from "../lib/partnerSignIn";
import type { ServerScope } from "./scope";
import { DEFAULT_PRODUCT_NAME, productForVersion } from "../lib/serverBrand";
import { scopedFetch } from "./scopedFetch";

export const FEATURE_COMPANION_PAIRING = "companion-pairing-v1";
export const PAIR_SCHEME = "k2companion";
const CODE_BODY = /^[A-Z0-9]{20}$/;

/** The code in its canonical form, or null when it isn't one. Spaces,
 *  dashes and case don't matter; the `K2P` prefix may be left off. */
export function normalizePairCode(input: string): string | null {
  let s = input.replace(/[\s-]+/g, "").toUpperCase();
  if (s.startsWith("K2P")) s = s.slice(3);
  if (!CODE_BODY.test(s)) return null;
  return `K2P-${s.slice(0, 5)}-${s.slice(5, 10)}-${s.slice(10, 15)}-${s.slice(15, 20)}`;
}

/** A server host from a link: `<label>.<zone>` (a web-edge
 *  `<label>.app.<zone>` maps back to the box, in the same zone), or any
 *  other host as given. */
function serverUrlFromHost(host: string): string | null {
  const h = host.trim().toLowerCase().replace(/\/+$/, "");
  if (!h || /[^a-z0-9.:-]/.test(h)) return null;
  const app = appEdgeLabelOf(h);
  return `https://${app ? `${app.label}.${app.zone}` : h}`;
}

/** What a scanned or pasted text holds: the server (null for a bare code)
 *  and the code. Null when there is no valid code in it. */
export function parsePairText(text: string): { serverUrl: string | null; code: string } | null {
  const t = text.trim();
  const bare = normalizePairCode(t);
  if (bare) return { serverUrl: null, code: bare };
  let url: URL;
  try {
    url = new URL(t);
  } catch {
    return null;
  }
  const code = normalizePairCode(decodeURIComponent(url.hash.replace(/^#/, "")));
  if (!code) return null;
  if (url.protocol === `${PAIR_SCHEME}:`) {
    const server = url.searchParams.get("server");
    // A zone's own site (`k5.dev`) is never a box: not a pair link.
    if (server && isHostedZoneSite(server)) return null;
    return { serverUrl: server ? serverUrlFromHost(server) : null, code };
  }
  if (url.protocol === "https:" && url.pathname.replace(/\/+$/, "") === "/pair") {
    if (isHostedZoneSite(url.host)) return null;
    return { serverUrl: serverUrlFromHost(url.host), code };
  }
  return null;
}

/** Where to POST a pairing route (`/cli/auth/device/pair[/check]`):
 *  through the edge (`<label>.app.<zone>`) for a hosted apex
 *  `https://<label>.<zone>`, else the server itself. */
export function pairUrlFor(serverUrl: string, path = "/cli/auth/device/pair"): string {
  const base = serverUrl.trim().replace(/\/+$/, "");
  const apex = hostedApexOf(base);
  return apex ? `https://${webEdgeHost(apex.label, apex.zone)}${path}` : `${base}${path}`;
}

/** A hosted address (any name under a hosted zone, `lib/hostedZones`). */
export function isHostedServer(serverUrl: string): boolean {
  try {
    return isHostedHost(new URL(serverUrl).hostname);
  } catch {
    return false;
  }
}

/** What a pairing host is, before any code is sent (see the top). */
export function pairHostKind(serverUrl: string): "hosted" | "partner" | "other" | "refused" {
  if (isHostedZoneSite(serverUrl) || isInexactPartnerName(serverUrl)) return "refused";
  if (isHostedServer(serverUrl)) return "hosted";
  if (partnerHostParts(serverUrl.trim().replace(/\/+$/, ""))) return "partner";
  return "other";
}

/** Pairs with no warning: a hosted address or an exact partner host.
 *  Anything else gets a warning before pairing. */
export function pairsWithoutWarning(serverUrl: string): boolean {
  const kind = pairHostKind(serverUrl);
  return kind === "hosted" || kind === "partner";
}

const REFUSED_HOST = { ok: false as const, kind: "refused" as const, error: PARTNER_ADDRESS_ERROR };

/** A device session ended (lapsed or revoked): pair again. Not a phone
 *  the owner must keep (`owner_keep_required`): that session stands. */
export function isDeviceSessionEnded(status: number, body: string): boolean {
  return status === 403 && /device_session_ended/i.test(body) && !deviceKeepRequired(status, body);
}

/** The daemon's error code (`{error:{code}}` or `{error:"code"}`), or "". */
export function pairErrorCode(text: string): string {
  try {
    const e = (JSON.parse(text) as { error?: unknown })?.error;
    if (typeof e === "string") return e;
    if (e && typeof e === "object" && typeof (e as { code?: unknown }).code === "string") {
      return (e as { code: string }).code;
    }
  } catch {
    /* not JSON */
  }
  return "";
}

const CODE_TEXT = "That code didn't work. Codes last 10 minutes and work once. Get a new one.";
const RATE_TEXT = "Too many tries. Wait a minute and try again.";
/** The first server release that pairs phones (`companion-pairing-v1`). */
const PAIRING_MIN_VERSION = "0.46.4";

/** A server too old to pair. The release it needs shipped as K2, so the
 *  copy names it that (lib/serverBrand `productForVersion`). */
function oldServerText(): string {
  return `This server can't pair phones yet. It needs ${productForVersion(PAIRING_MIN_VERSION)} ${PAIRING_MIN_VERSION} or newer.`;
}

/** The hosted edge has no live tunnel for this address: its own HTML "Not
 *  Found" page, which a daemon never sends (a daemon 404 is JSON). Not an
 *  old server: K2 is closed, offline, or the address is wrong. */
function isEdgeNotFound(status: number, text: string): boolean {
  return status === 404 && /^\s*</.test(text);
}

function unreachableText(serverUrl: string): string {
  let host = serverUrl;
  try {
    host = new URL(serverUrl).host;
  } catch {
    /* keep as typed */
  }
  return `Couldn't reach ${host}. Make sure ${DEFAULT_PRODUCT_NAME} is open on that computer and online, then try again.`;
}

/** A daemon from before 0.46.4 has no pairing route, so its auth gate
 *  answers instead. */
function isPrePairingDaemon(status: number, text: string): boolean {
  return status === 403 && /invalid or missing auth token/i.test(text);
}

/** What this phone calls itself in the server's device list. */
export function phoneName(ua: string = typeof navigator === "undefined" ? "" : navigator.userAgent): string {
  if (/iPad/.test(ua)) return "iPad";
  if (/iPhone|iPod/.test(ua)) return "iPhone";
  if (/Android/.test(ua)) return "Android phone";
  return "Phone";
}

const PAIR_TIMEOUT_MS = 10000;

async function postPairing(url: string, body: unknown): Promise<{ status: number; ok: boolean; text: string }> {
  const res = await withNetRetry(() =>
    Promise.race([
      tauriFetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        // Never follow a redirect: a 307/308 would resend the code.
        maxRedirections: 0,
      }),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Request timed out")), PAIR_TIMEOUT_MS)),
    ])
  );
  return { status: res.status, ok: res.ok, text: await res.text() };
}

function connectError(err: unknown): string {
  return `Could not connect: ${err instanceof Error ? err.message : "unknown error"}`;
}

/** A k5.dev address that failed on first contact (`status` null: no HTTP
 *  answer): its own words and the k2.dev address to try, else null. */
function k5Unreachable(serverUrl: string, status: number | null): { error: string; k2Host?: string } | null {
  const hint = k5UnreachableHint(serverUrl, status);
  if (!hint) return null;
  return hint.k2Host ? { error: hint.message, k2Host: hint.k2Host } : { error: hint.message };
}

/** `k2Host`: a k5.dev address that couldn't be reached; the same box's
 *  k2.dev address, offered to fill in (lib/hostCopy `k5UnreachableHint`). */
type NetworkFailure = { ok: false; kind: "network"; error: string; k2Host?: string };

/** No HTTP answer at all (DNS, TLS, connect, timeout). */
function noAnswer(serverUrl: string, err: unknown): NetworkFailure {
  return { ok: false, kind: "network", ...(k5Unreachable(serverUrl, null) ?? { error: connectError(err) }) };
}

/** An HTTP answer none of the known cases matched. */
function otherAnswer(serverUrl: string, status: number, fallback: string): NetworkFailure {
  return { ok: false, kind: "network", ...(k5Unreachable(serverUrl, status) ?? { error: fallback }) };
}

export type PairCheck =
  | { ok: true; user: string; host: string | null; expiresInSecs: number | null }
  /** `unchecked`: the server has no check route (an early 0.46.4 build);
   *  the confirm shows the host only. */
  /** `must-change`: the login has a temporary password (409
   *  `password_change_required`); it sets its own first. */
  | ({ ok: false; kind: "code" | "unchecked" | "network" | "refused" | "must-change"; error: string; k2Host?: string } & MustChangeDetail);

/** The words for a code whose login must set its own password first. */
export const MUST_CHANGE_TEXT = "This login has a temporary password. Set your own password first.";

function isMustChange(status: number, text: string): boolean {
  // 409 is the contract; a 403 with the same code means the same thing.
  return (status === 409 || status === 403) && pairErrorCode(text) === "password_change_required";
}

/** K2 0.46.16 (`companion-password-ticket-v1`): the 409 names the login
 *  (`user`) and the ticket route (`ticketPath`). Absent from older servers. */
export interface MustChangeDetail {
  user?: string;
  ticketPath?: string;
}

function mustChangeOf(text: string): { ok: false; kind: "must-change"; error: string } & MustChangeDetail {
  const out: { ok: false; kind: "must-change"; error: string } & MustChangeDetail = {
    ok: false,
    kind: "must-change",
    error: MUST_CHANGE_TEXT,
  };
  try {
    const e = (JSON.parse(text) as { error?: unknown })?.error;
    if (e && typeof e === "object") {
      const { user, ticketPath } = e as Record<string, unknown>;
      if (typeof user === "string" && user.trim()) out.user = user.trim();
      if (typeof ticketPath === "string" && /^\/cli\/[A-Za-z0-9/_-]+$/.test(ticketPath)) out.ticketPath = ticketPath;
    }
  } catch {
    /* not JSON: the words only */
  }
  return out;
}

/** Who a code pairs as, without using it up. */
export async function checkPairCode(serverUrl: string, code: string): Promise<PairCheck> {
  if (pairHostKind(serverUrl) === "refused") return REFUSED_HOST;
  let r: Awaited<ReturnType<typeof postPairing>>;
  try {
    r = await postPairing(pairUrlFor(serverUrl, "/cli/auth/device/pair/check"), { code });
  } catch (err) {
    return noAnswer(serverUrl, err);
  }
  try {
    if (r.ok) {
      const j = JSON.parse(r.text) as Record<string, unknown>;
      const user = typeof j.user === "string" ? j.user : "";
      if (!user) return { ok: false, kind: "unchecked", error: "" };
      return {
        ok: true,
        user,
        host: typeof j.host === "string" && j.host ? j.host : null,
        expiresInSecs: typeof j.expiresInSecs === "number" ? j.expiresInSecs : null,
      };
    }
    if (r.status === 401) return { ok: false, kind: "code", error: CODE_TEXT };
    if (isMustChange(r.status, r.text)) return mustChangeOf(r.text);
    if (r.status === 429) return { ok: false, kind: "refused", error: RATE_TEXT };
    if (isEdgeNotFound(r.status, r.text)) return { ok: false, kind: "network", error: unreachableText(serverUrl) };
    if (r.status === 404 || r.status === 405) return { ok: false, kind: "unchecked", error: "" };
    return otherAnswer(serverUrl, r.status, apiErrorText(r.text, `Could not check the code (HTTP ${r.status})`));
  } catch (err) {
    return { ok: false, kind: "network", error: connectError(err) };
  }
}

export type PairResult =
  | {
      ok: true;
      token: string;
      username: string;
      role: string | null;
      expiresAt: string | null;
      maxExpiresAt: string | null;
      sessionId: string | null;
      /** K2 0.46.6+: the computer's friendly name; null before. */
      serverName: string | null;
    }
  | ({ ok: false; kind: "code" | "network" | "refused" | "must-change"; error: string; k2Host?: string } & MustChangeDetail);

/** Pair this phone with `code`. Does not touch the store. */
export async function pairDevice(
  serverUrl: string,
  code: string,
  device: { id: string; name: string }
): Promise<PairResult> {
  if (pairHostKind(serverUrl) === "refused") return REFUSED_HOST;
  let r: Awaited<ReturnType<typeof postPairing>>;
  try {
    r = await postPairing(pairUrlFor(serverUrl), { code, device: { id: device.id, name: device.name.slice(0, 80) } });
  } catch (err) {
    return noAnswer(serverUrl, err);
  }
  try {
    if (!r.ok) {
      const code = pairErrorCode(r.text);
      if (r.status === 401 || code === "pair_code_invalid") return { ok: false, kind: "code", error: CODE_TEXT };
      if (isMustChange(r.status, r.text)) return mustChangeOf(r.text);
      if (r.status === 429) return { ok: false, kind: "refused", error: RATE_TEXT };
      if (isEdgeNotFound(r.status, r.text)) return { ok: false, kind: "network", error: unreachableText(serverUrl) };
      if (r.status === 404 || isPrePairingDaemon(r.status, r.text)) return { ok: false, kind: "refused", error: oldServerText() };
      return otherAnswer(serverUrl, r.status, apiErrorText(r.text, `Pairing failed (HTTP ${r.status})`));
    }
    const j = JSON.parse(r.text) as Record<string, unknown>;
    const token = typeof j.token === "string" ? j.token : "";
    const username = typeof j.username === "string" ? j.username : "";
    if (!token || !username) return { ok: false, kind: "network", error: "The server's answer had no session." };
    const dev = (j.device ?? {}) as Record<string, unknown>;
    const str = (v: unknown) => (typeof v === "string" && v ? v : null);
    return {
      ok: true,
      token,
      username,
      role: str(j.role),
      expiresAt: str(j.expiresAt),
      maxExpiresAt: str(j.maxExpiresAt),
      sessionId: str(dev.sessionId),
      serverName: str(typeof j.serverName === "string" ? j.serverName.trim().slice(0, 80) : null),
    };
  } catch (err) {
    return { ok: false, kind: "network", error: connectError(err) };
  }
}

/** A one-time pairing code for this phone's own login (a password session
 *  switching to pairing): the login's password, once; the server's own
 *  host, no revive. */
export async function requestPairCode(
  scope: ServerScope,
  password: string
): Promise<{ ok: true; code: string } | { ok: false; kind: "password" | "other"; error: string }> {
  try {
    const r = await scopedFetch(scope, "/cli/auth/device/pair-code", {
      method: "POST",
      body: JSON.stringify({ password }),
      revive: false,
      noRedirects: true,
    });
    if (!r.ok) {
      const code = pairErrorCode(r.text);
      if (code === "password_invalid") return { ok: false, kind: "password", error: "That password isn't right." };
      // A temporary password can't mint a code; this screen has no way to
      // replace it, so say what works.
      if (saysPasswordChangeRequired(r.text)) return { ok: false, kind: "other", error: TEMP_PASSWORD_HELP };
      if (r.status === 429) return { ok: false, kind: "other", error: RATE_TEXT };
      if (r.status === 404) return { ok: false, kind: "other", error: oldServerText() };
      return { ok: false, kind: "other", error: apiErrorText(r.text, `Could not get a pairing code (HTTP ${r.status})`) };
    }
    const j = JSON.parse(r.text) as Record<string, unknown>;
    const code = typeof j.code === "string" ? normalizePairCode(j.code) : null;
    return code ? { ok: true, code } : { ok: false, kind: "other", error: "The server's answer had no pairing code." };
  } catch (err) {
    return { ok: false, kind: "other", error: connectError(err) };
  }
}
