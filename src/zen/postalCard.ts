// The Postal friend card (`postal.pair.accept`, values `pairing: code`):
// both people compare 6-digit codes in K2's own form, so a friend request
// is accepted only when nobody sits between the two servers. On a server
// listing `postal`, the phone draws that form in place of Allow
// (PostalCodeBox), like the desktop's PostalPairCard:
//   GET  /cli/postal/code?workspace=&id=   → {ok, id, peer, code, hint}
//   POST /cli/postal/decide {workspace, id, decision:"accept", code}
// The daemon closes the card as Approved itself: no Allow is sent after.
// Deny stays the card's own answer. Pure: no fetches here.

import type { PermissionItem } from "./permissionCardModel";

export const POSTAL_PAIR_ACTION = "postal.pair.accept";
export const POSTAL_CODE_ROUTE = "/cli/postal/code";
export const POSTAL_DECIDE_ROUTE = "/cli/postal/decide";
export const CODE_LENGTH = 6;

/** The workspace and request a code-pairing friend card answers, or null
 *  (another card, or a friend card without codes). */
export function postalPairing(item: Pick<PermissionItem, "action" | "values" | "requestId">): { workspace: string; id: string } | null {
  if (item.action !== POSTAL_PAIR_ACTION) return null;
  const value = (key: string) => item.values.find((v) => v.key === key)?.value.trim() ?? "";
  if (value("pairing") !== "code") return null;
  const workspace = value("workspace");
  const id = value("id") || item.requestId.trim();
  return workspace && id ? { workspace, id } : null;
}

/** Digits only, at most six (what the person types or pastes). */
export function cleanCode(text: string): string {
  return text.replace(/\D/g, "").slice(0, CODE_LENGTH);
}

/** "123456" → "123 456". */
export function spacedCode(code: string): string {
  return code.length === CODE_LENGTH ? `${code.slice(0, 3)} ${code.slice(3)}` : code;
}

type O = Record<string, unknown>;
const obj = (v: unknown): O | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as O) : null);
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");

export const YOUR_CODE_LINE = "Read this code to the other person.";

/** `GET /cli/postal/code` → this side's code (6 digits, as the daemon
 *  formats it: spaces or a dash allowed) and the daemon's hint. Null when
 *  the body has no usable code. */
export function parsePostalCode(data: unknown): { code: string; hint: string | null } | null {
  const o = obj(data);
  if (!o) return null;
  const raw = str(o.code) || str(obj(o.pairing)?.code) || str(obj(o.mine)?.code);
  const code = raw.replace(/\D/g, "");
  if (code.length !== CODE_LENGTH) return null;
  return { code, hint: str(o.hint) || null };
}

/** A refusal's `error.code` and `hint`, from `{ok:false, error:{code,
 *  hint}}`, `{error:{code,hint}}` or `{error:"code"}`. */
export function refusalOf(text: string | null | undefined): { code: string; hint: string } {
  try {
    const e = obj(JSON.parse(text || ""))?.error;
    if (typeof e === "string") return { code: e, hint: "" };
    const o = obj(e);
    return { code: str(o?.code), hint: str(o?.hint) };
  } catch {
    return { code: "", hint: "" };
  }
}

export const CODE_LOAD_FAILED = "Couldn't load your code";
export const PEOPLE_ONLY_TEXT = "Only the server's owner can accept this friend request.";
export const NO_CODE_TEXT = "This request was answered, or the server restarted. Ask them to send a new request.";

/** A refused code read: `people` hides the code box behind one line; `gone`
 *  says the request is over; anything else is a retry. */
export function codeReadRefusal(text: string | null | undefined): { kind: "people" | "gone" | "retry"; text: string } {
  const { code } = refusalOf(text);
  if (code === "postal_people_only") return { kind: "people", text: PEOPLE_ONLY_TEXT };
  if (code === "postal_no_code") return { kind: "gone", text: NO_CODE_TEXT };
  return { kind: "retry", text: CODE_LOAD_FAILED };
}

export const MISMATCH_TEXT = "The codes didn't match, so this request was closed. Nobody was added. Ask them to send a new request.";
export const NEED_CODE_TEXT = "Type the 6-digit code first.";
export const ROLE_TEXT = "Only an owner or admin can answer this.";

/** A refused decide as one plain line, read by its code (never the raw
 *  body). `closed`: the daemon closed the card (re-read it). */
export function decideRefusal(text: string | null | undefined): { text: string; closed: boolean } {
  const { code, hint } = refusalOf(text);
  if (code === "postal_code_mismatch") return { text: MISMATCH_TEXT, closed: true };
  if (code === "postal_code_needed") return { text: NEED_CODE_TEXT, closed: false };
  if (code === "role_required" || code === "forbidden") return { text: ROLE_TEXT, closed: false };
  if (code === "postal_people_only") return { text: PEOPLE_ONLY_TEXT, closed: false };
  if (code === "postal_no_code") return { text: NO_CODE_TEXT, closed: true };
  return { text: hint || "Couldn't accept it. Try again.", closed: false };
}

/** The confirm and the device check's words. */
export const acceptTitle = (whatChanges: string) => `Accept ${whatChanges.replace(/\.\s*$/, "")}?`;
export const acceptReason = (workspace: string) => `Accept a Postal friend for ${workspace}`;
export const DEVICE_UNAVAILABLE_TEXT = "This phone needs Face ID or a passcode to do this.";
