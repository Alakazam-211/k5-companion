// Signing in to another brand's server (a partner's), the phone's port of
// the desktop app's cross-brand sign-in.
//
// The server says where its sign-in address is (`signIn` in its
// `/boot-status`, present only while its owner allows other brands' apps);
// this app only checks that answer against what is BUILT INTO it
// (lib/partnerZones), and never follows an address it can't check:
//
//   1. The saved address must be exactly `https://<label>.<zone>` for a zone
//      on the built-in partner list: one DNS label, the whole zone, no
//      port, no path, not `app` / `www`.
//   2. `GET https://<label>.<zone>/boot-status` with no token, cookie or
//      account, redirects refused. Unreadable: nothing is sent.
//   3. No `signIn`: nothing is sent (its owner can turn it on).
//   4. `signIn.edge` must equal `<label>.app.<zone>` for that very label and
//      zone. The URL is built from our own label and zone, never copied
//      from the server.
//   5. The line "Signing in to <host> (<product>)" is shown before the
//      password field (zen/OverlayAddServer), with the product name
//      cleaned (`cleanProductName`).
//   6. ONE POST per tap to `https://<label>.app.<zone>/cli/auth/login`,
//      redirects refused, never retried here: `{username, password,
//      app: "k5"}`, plus `device: {id, name}` only when `signInFeatures`
//      lists `login-as-device-v1`. Nothing else: never our Connect
//      account, an owner token, or another server's token.
//   7. Two-step sign-in: `POST <the same edge>/cli/auth/mfa/verify`.
//   8. After it, everything goes to `https://<label>.<zone>` (the saved
//      server's own address), never the edge.
//
// Hosts on no list (a LAN address, a self-hosted domain) keep the direct
// password sign-in, after a `/boot-status` read that refuses a server
// advertising `signIn` (another brand's server we can't check), and sends
// nothing when that read fails (`checkOffListHost`).
//
// No server-supplied words are shown here: every refusal has our own.

import { netFetch as tauriFetch } from "./netStats";
import { loginRateLimitText } from "./loginError";
import { partnerHostParts, PARTNER_ZONES } from "./partnerZones";

/** This app's brand id in a login body. `k2`, `k5` and `k5-preview` are
 *  one family on our own servers; any other value would be refused there. */
export const SIGN_IN_APP_ID = "k5";

/** `/boot-status` `signInFeatures`: a login may name this phone. */
export const LOGIN_AS_DEVICE_FEATURE = "login-as-device-v1";

/** What `/boot-status` says while the owner allows other brands' apps. */
export interface SignInAdvert {
  /** `<label>.app.<zone>`, a host only. */
  edge: string;
  /** The server's brand id (cleaned). */
  brand: string;
  /** The server's product name (cleaned), for the sign-in line. */
  productName: string;
}

// ─── Words ───

/** The server hasn't turned it on (no `signIn`, or 403 `other_apps_off`). */
export const PARTNER_NOT_ENABLED_MESSAGE =
  "This server hasn't turned on sign-in from other apps. Its owner can turn it on, or you can pair with a code.";

/** The server named a sign-in address that isn't its own edge. */
export const PARTNER_BAD_EDGE_MESSAGE =
  "This server named a sign-in address this app can't use, so nothing was sent. Its owner can check the server's name and its sign-in setting.";

/** `/boot-status` couldn't be read (or answered with a redirect). */
export const SIGN_IN_CHECK_UNREACHABLE =
  "Can't reach this server to check how it signs in, so nothing was sent. Try again.";

/** A server on no list that advertises sign-in for its own brand. */
export const OTHER_BRAND_MESSAGE = "This app can't sign in to this server's brand.";

/** A name under a partner zone that isn't exactly `<label>.<zone>`. */
export const PARTNER_ADDRESS_ERROR = "Enter the server's own address, with no port or path.";

const WEB_OFF_TEXT = "This server has web access turned off, so it can't take a password from this app. Pair with a code instead.";
const NOT_FOUND_TEXT = "This server's sign-in isn't answering (404). Its owner can check its sign-in setting, or you can pair with a code.";
const WRONG_TEXT = "Wrong username or password.";
const USAGE_TEXT = "This server didn't accept this phone's details. Update the app and try again, or pair with a code.";
const BROWSER_TEXT = "This server took this sign-in for a web browser. Update the app and try again, or pair with a code.";
const RESERVED_TEXT = "This login can't sign in from an app. Use another login.";
const CODES_DOWN_TEXT = "This server can't check sign-in codes right now. Try again later.";
const NO_ANSWER_TEXT = "No answer from this server. Check your connection and try again.";
const NO_SESSION_TEXT = "The server's answer had no session.";

/** The second step's words. */
export const MFA_PROMPT = "Enter the code from your authenticator app, or a recovery code.";
export const MFA_WRONG_CODE_TEXT = "That code didn't work. Check it and try again.";
export const MFA_RESTART_TEXT = "This sign-in timed out. Enter your password again.";

/** A lock's words: `Too many tries. Try again in N min.` */
export function lockedText(retryAfterSecs: number | null): string {
  if (retryAfterSecs === null || !(retryAfterSecs > 0)) return "Too many tries. Try again later.";
  return `Too many tries. Try again in ${Math.ceil(retryAfterSecs / 60)} min.`;
}

// ─── The product name ───

/** The longest server-supplied product name shown, in characters. */
export const PRODUCT_NAME_MAX = 40;

/**
 * A server-supplied name made safe to show: whitespace folded to one space,
 * control characters and the direction marks, embeddings, overrides and
 * isolates removed (they can make "Globex" read as another name), trimmed,
 * and cut to {@link PRODUCT_NAME_MAX} characters with an ellipsis. Plain
 * text only (React renders it as text).
 */
export function cleanProductName(raw: string): string {
  const stripped = raw
    .replace(/\s+/g, " ")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f‎‏؜‪-‮⁦-⁩]/g, "")
    .replace(/ {2,}/g, " ")
    .trim();
  const chars = Array.from(stripped);
  return chars.length > PRODUCT_NAME_MAX ? `${chars.slice(0, PRODUCT_NAME_MAX - 1).join("").trimEnd()}…` : stripped;
}

/** The sign-in line for a partner server: `Signing in to <host> (<product>)`,
 *  so nobody types one brand's password without seeing whose it is. */
export function signingInLine(hostname: string, productName: string): string {
  return `Signing in to ${hostname} (${cleanProductName(productName)})`;
}

// ─── /boot-status ───

/** The `signIn` block of a `/boot-status` body when every field is a
 *  string; the product name cleaned (empty once cleaned: the brand id). */
export function readSignInAdvert(body: unknown): SignInAdvert | null {
  if (!body || typeof body !== "object") return null;
  const s = (body as { signIn?: unknown }).signIn;
  if (!s || typeof s !== "object") return null;
  const { edge, brand, productName } = s as Record<string, unknown>;
  if (typeof edge !== "string" || typeof brand !== "string" || typeof productName !== "string") return null;
  const cleanBrand = cleanProductName(brand);
  return { edge, brand: cleanBrand, productName: cleanProductName(productName) || cleanBrand };
}

/** `/boot-status` `signInFeatures` (NOT the server's `features`). */
export function readSignInFeatures(body: unknown): string[] {
  if (!body || typeof body !== "object") return [];
  const f = (body as { signInFeatures?: unknown }).signInFeatures;
  return Array.isArray(f) ? f.filter((x): x is string => typeof x === "string") : [];
}

/** Does the body carry a `signIn` key of any shape (another brand's
 *  server advertising sign-in)? */
function advertisesSignIn(body: unknown): boolean {
  return !!body && typeof body === "object" && (body as { signIn?: unknown }).signIn != null;
}

export type BootRead =
  | { kind: "ok"; body: unknown }
  /** No answer, a redirect, any non-2xx, or a body that isn't JSON. */
  | { kind: "unreadable"; status: number | null };

export const BOOT_READ_TIMEOUT_MS = 8000;

/** `GET <host>/boot-status` with no credentials of any kind (no token,
 *  cookie or account; no headers at all) and redirects refused. */
export async function readBootStatusBare(hostBaseUrl: string, timeoutMs = BOOT_READ_TIMEOUT_MS): Promise<BootRead> {
  const base = hostBaseUrl.trim().replace(/\/+$/, "");
  let status: number | null = null;
  try {
    const res = await Promise.race([
      tauriFetch(`${base}/boot-status`, {
        method: "GET",
        credentials: "omit",
        cache: "no-store",
        // A redirect is never followed: the read goes to the host asked, only.
        maxRedirections: 0,
      }),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Request timed out")), timeoutMs)),
    ]);
    status = res.status;
    if (!res.ok) return { kind: "unreadable", status };
    return { kind: "ok", body: JSON.parse(await res.text()) as unknown };
  } catch {
    return { kind: "unreadable", status };
  }
}

// ─── The plan ───

/** Where a login goes for a partner host, or why it goes nowhere. */
export type PartnerPlan =
  /** Not exactly `https://<label>.<partner zone>`. */
  | { kind: "not-partner" }
  /** Send the login to the server's own edge. */
  | {
      kind: "edge";
      /** `<label>.<zone>`, the server's own host. */
      host: string;
      /** `<label>.app.<zone>`, built from our own label and zone. */
      edgeHost: string;
      loginUrl: string;
      verifyUrl: string;
      brand: string;
      productName: string;
      signInFeatures: string[];
    }
  /** Nothing is sent; `reason` says why. */
  | { kind: "refused"; reason: string };

/** The plan for `hostBaseUrl` given what its `/boot-status` said. Pure. */
export function planPartnerLogin(
  hostBaseUrl: string,
  advert: SignInAdvert | null,
  zones: readonly string[] = PARTNER_ZONES,
  signInFeatures: string[] = []
): PartnerPlan {
  const parts = partnerHostParts(hostBaseUrl, zones);
  if (!parts) return { kind: "not-partner" };
  if (!advert) return { kind: "refused", reason: PARTNER_NOT_ENABLED_MESSAGE };
  const want = `${parts.label}.app.${parts.zone}`;
  if (advert.edge.trim().toLowerCase() !== want) return { kind: "refused", reason: PARTNER_BAD_EDGE_MESSAGE };
  return {
    kind: "edge",
    host: `${parts.label}.${parts.zone}`,
    edgeHost: want,
    loginUrl: `https://${want}/cli/auth/login`,
    verifyUrl: `https://${want}/cli/auth/mfa/verify`,
    brand: advert.brand,
    productName: advert.productName,
    signInFeatures,
  };
}

/** The plan for a host, reading its `/boot-status` only when the host is
 *  on the partner list. `unreachable` when that read failed. */
export async function resolvePartnerSignIn(
  hostBaseUrl: string,
  opts: { zones?: readonly string[]; timeoutMs?: number } = {}
): Promise<PartnerPlan | { kind: "unreachable" }> {
  const zones = opts.zones ?? PARTNER_ZONES;
  if (!partnerHostParts(hostBaseUrl, zones)) return { kind: "not-partner" };
  const read = await readBootStatusBare(hostBaseUrl, opts.timeoutMs);
  if (read.kind !== "ok") return { kind: "unreachable" };
  return planPartnerLogin(hostBaseUrl, readSignInAdvert(read.body), zones, readSignInFeatures(read.body));
}

/** A host on no list, before today's direct password sign-in: `direct`
 *  only when its `/boot-status` reads and has no `signIn`. */
export async function checkOffListHost(
  hostBaseUrl: string,
  timeoutMs = BOOT_READ_TIMEOUT_MS
): Promise<{ kind: "direct"; body: unknown } | { kind: "refused"; reason: string } | { kind: "unreachable" }> {
  const read = await readBootStatusBare(hostBaseUrl, timeoutMs);
  if (read.kind !== "ok") return { kind: "unreachable" };
  if (advertisesSignIn(read.body)) return { kind: "refused", reason: OTHER_BRAND_MESSAGE };
  return { kind: "direct", body: read.body };
}

// ─── The login ───

/** A second step owed (a 200 with `mfaRequired` and no token). */
export interface MfaChallenge {
  /** `https://<label>.app.<zone>/cli/auth/mfa/verify`: the same edge. */
  verifyUrl: string;
  mfaToken: string;
  methods: string[];
}

/** A login that named this phone and was answered with its device session
 *  (30 days sliding, listed under Devices on the server). */
export interface DeviceLogin {
  /** When it ends however much it is used (180 days), as the server sent
   *  it; null when it didn't say. */
  maxExpiresAt: string | null;
}

/** The device session in a login's answer; null for a plain 7-day one. */
export function readDeviceLogin(answer: unknown): DeviceLogin | null {
  if (!answer || typeof answer !== "object") return null;
  const { device, maxExpiresAt } = answer as Record<string, unknown>;
  if (!device || typeof device !== "object" || typeof (device as { sessionId?: unknown }).sessionId !== "string") return null;
  const max = typeof maxExpiresAt === "string" && Number.isFinite(Date.parse(maxExpiresAt)) ? maxExpiresAt : null;
  return { maxExpiresAt: max };
}

/** A login refused over the `device` it named, not over the login: the
 *  server says so before it checks the password (so it is no wrong try). */
export function refusedOverDevice(status: number, text: string): boolean {
  const code = partnerErrorCode(text);
  return (status === 400 && code === "usage") || (status === 403 && code === "device_pairing_not_from_browser");
}

export type PartnerLoginResult =
  /** `device`: the session is this phone's own (`login-as-device-v1`). */
  | { ok: true; token: string; mustChangePassword: boolean; device?: DeviceLogin }
  | {
      ok: false;
      kind: "auth" | "forbidden" | "network" | "not-found";
      error: string;
      webOff?: true;
      status?: number;
      retryAfterSecs?: number;
    }
  | { ok: false; kind: "mfa"; error: string; status: number; mfa: MfaChallenge };

/** The error code of a body: `error.code`, then `code`, then `error` as
 *  text; "" when none (lowercased). */
export function partnerErrorCode(text: string): string {
  try {
    const j = JSON.parse(text) as { error?: unknown; code?: unknown };
    const e = j?.error;
    if (e && typeof e === "object" && typeof (e as { code?: unknown }).code === "string") {
      return (e as { code: string }).code.trim().toLowerCase();
    }
    if (typeof j?.code === "string" && j.code.trim()) return j.code.trim().toLowerCase();
    if (typeof e === "string") return e.trim().toLowerCase();
  } catch {
    /* not JSON */
  }
  return "";
}

function retryAfterSecsOf(text: string, header: string | null | undefined): number | null {
  const h = Number.parseInt(String(header ?? ""), 10);
  if (Number.isFinite(h) && h > 0) return h;
  try {
    const n = (JSON.parse(text) as { retryAfterSecs?: unknown })?.retryAfterSecs;
    if (typeof n === "number" && Number.isFinite(n) && n > 0) return n;
  } catch {
    /* not JSON */
  }
  return null;
}

const MFA_DOWN_CODES = new Set(["mfa_busy", "vault_locked", "logins_unreadable", "mfa_record_damaged", "mfa_store"]);

/** A partner login's (or second step's) refusal, in our own words. */
export function partnerLoginRefusal(
  status: number,
  text: string,
  retryAfter?: string | null
): Exclude<PartnerLoginResult, { ok: true } | { kind: "mfa" }> {
  const code = partnerErrorCode(text);
  const fail = (kind: "auth" | "forbidden" | "network" | "not-found", error: string, extra: { webOff?: true; retryAfterSecs?: number } = {}) => ({
    ok: false as const,
    kind,
    error,
    status,
    ...extra,
  });
  if (status === 429) return fail("network", loginRateLimitText(retryAfter));
  if (code === "web_client_disabled") return fail("forbidden", WEB_OFF_TEXT, { webOff: true });
  if (code === "other_apps_off") return fail("forbidden", PARTNER_NOT_ENABLED_MESSAGE);
  if (code === "device_pairing_not_from_browser") return fail("forbidden", BROWSER_TEXT);
  if (code === "reserved_name") return fail("forbidden", RESERVED_TEXT);
  if (status === 423 || code === "signin_locked") {
    const secs = retryAfterSecsOf(text, retryAfter);
    return fail("network", lockedText(secs), secs !== null ? { retryAfterSecs: secs } : {});
  }
  if (MFA_DOWN_CODES.has(code)) return fail("network", CODES_DOWN_TEXT);
  if (code === "mfa_wrong_code") return fail("auth", MFA_WRONG_CODE_TEXT);
  if (code === "mfa_token_invalid") return fail("auth", MFA_RESTART_TEXT);
  if (status === 400 || code === "usage") return fail("forbidden", USAGE_TEXT);
  if (status === 401) return fail("auth", WRONG_TEXT);
  if (status === 404) return fail("not-found", NOT_FOUND_TEXT);
  return fail("network", `Sign-in failed (HTTP ${status}).`);
}

type Device = { id: string; name: string };

/** A device the server will take: id 1-128 of `[A-Za-z0-9._:-]`, name at
 *  most 80 characters. Null otherwise (then none is sent). */
export function loginDevice(d: Device | null | undefined): Device | null {
  if (!d || !/^[A-Za-z0-9._:-]{1,128}$/.test(d.id)) return null;
  return { id: d.id, name: (d.name || "Phone").slice(0, 80) };
}

/** The login body: exactly these keys, nothing of ours beyond them. */
export function partnerLoginBody(username: string, password: string, device: Device | null): Record<string, unknown> {
  const body: Record<string, unknown> = { username, password, app: SIGN_IN_APP_ID };
  if (device) body.device = { id: device.id, name: device.name };
  return body;
}

export const PARTNER_LOGIN_TIMEOUT_MS = 10000;

/** One POST, redirects refused, never retried here: a throw doesn't prove
 *  the server never saw it, and every try counts toward its lockout. */
async function postOnce(
  url: string,
  body: unknown
): Promise<{ status: number; ok: boolean; text: string; retryAfter: string | null } | null> {
  try {
    const res = await Promise.race([
      tauriFetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        credentials: "omit",
        // Never follow a redirect: a 307/308 would carry the password on.
        maxRedirections: 0,
      }),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Request timed out")), PARTNER_LOGIN_TIMEOUT_MS)),
    ]);
    return { status: res.status, ok: res.ok, text: await res.text(), retryAfter: res.headers?.get?.("retry-after") ?? null };
  } catch {
    return null;
  }
}

/** A 200's session, or its second step, or why it has neither. */
function readLoginAnswer(text: string, status: number, verifyUrl: string): PartnerLoginResult {
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return { ok: false, kind: "network", error: NO_SESSION_TEXT, status };
  }
  const token = typeof j?.token === "string" ? j.token : "";
  if (token) {
    const device = readDeviceLogin(j);
    return { ok: true, token, mustChangePassword: j.mustChangePassword === true, ...(device ? { device } : {}) };
  }
  const mfaToken = typeof j?.mfaToken === "string" ? j.mfaToken.trim() : "";
  if (j?.mfaRequired === true && mfaToken && mfaToken.length <= 512) {
    const methods = Array.isArray(j.methods) ? j.methods.filter((m): m is string => typeof m === "string") : [];
    return { ok: false, kind: "mfa", error: MFA_PROMPT, status, mfa: { verifyUrl, mfaToken, methods } };
  }
  return { ok: false, kind: "network", error: NO_SESSION_TEXT, status };
}

/** The login POST for an `edge` plan: one try. */
export async function postPartnerLogin(
  plan: Extract<PartnerPlan, { kind: "edge" }>,
  username: string,
  password: string,
  device: Device | null
): Promise<PartnerLoginResult> {
  const r = await postOnce(plan.loginUrl, partnerLoginBody(username, password, device));
  if (!r) return { ok: false, kind: "network", error: NO_ANSWER_TEXT };
  if (!r.ok) return partnerLoginRefusal(r.status, r.text, r.retryAfter);
  return readLoginAnswer(r.text, r.status, plan.verifyUrl);
}

/** The second step: the code, on the same edge the login used. One try.
 *  A 401 `mfa_wrong_code` keeps the challenge; `mfa_token_invalid` means
 *  start again with the password. */
export async function verifyPartnerMfa(challenge: MfaChallenge, code: string): Promise<PartnerLoginResult> {
  const r = await postOnce(challenge.verifyUrl, { mfaToken: challenge.mfaToken, code: code.trim() });
  if (!r) return { ok: false, kind: "network", error: NO_ANSWER_TEXT };
  if (!r.ok) return partnerLoginRefusal(r.status, r.text, r.retryAfter);
  const out = readLoginAnswer(r.text, r.status, challenge.verifyUrl);
  // A second challenge from the second step is not a session.
  return out.ok || out.kind !== "mfa" ? out : { ok: false, kind: "network", error: NO_SESSION_TEXT, status: r.status };
}

/** Is a second-step refusal "start again" (the challenge is gone)? */
export function mfaMustRestart(r: PartnerLoginResult): boolean {
  return !r.ok && r.kind !== "mfa" && r.error === MFA_RESTART_TEXT;
}
