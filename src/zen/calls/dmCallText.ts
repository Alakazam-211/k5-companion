import { deviceEnrolmentRefusedText, joinErrorText, type VoiceErrorCode } from "../voice/voiceWire";
import { OWNER_KEEP_REASON, OWNER_KEEP_SHORT } from "../../lib/ownerKeep";
import { APP_NAME } from "../../lib/brand";
import { productOr } from "../../lib/serverBrand";

// DM calls' words (K2 0.46.13, brief §3): the gates and the call's ends as
// plain lines. Pure.

/** THIS app's build can't call (not the server's). */
const BUILD_CANT_CALL = `This build of ${APP_NAME} can't make calls yet.`;

/** Refusals worth a "Try again": the server's voice lane restarting, a
 *  login still being set up, or no answer in time. */
const RETRYABLE = new Set([
  "voice_unavailable",
  "unavailable",
  "member_pending",
  "voice_member_pending",
  "chat_member_pending",
  "join_timeout",
  "network",
  "retry",
]);

/** The call is over, not refused (Sew 0.10.2): `call_not_active` (Sew's
 *  `invalid_state` for a call still ending, any case), and `call_ended`
 *  (Rust's re-join, voice.rs `CALL_ENDED`: the call ended while this phone
 *  re-joined it). Said "Call ended", never with "Try again". */
export function isCallOver(raw: string | null | undefined): boolean {
  const r = (raw ?? "").toLowerCase();
  return r === "call_not_active" || r === "call_ended";
}

export function dmCallRetryable(raw: string, code?: string): boolean {
  if (isCallOver(raw) || isCallOver(code)) return false;
  return RETRYABLE.has(raw) || (code !== undefined && RETRYABLE.has(code));
}

/** Why calling `name` on `serverLabel` didn't start. `raw` is the server's
 *  own code (or the engine's), `code` the voice rooms' reading of it. */
export function dmJoinErrorText(
  raw: string,
  code: VoiceErrorCode | string,
  name: string,
  serverLabel: string,
  hint = "",
  /** The server's product name (K2 when not given). */
  product?: string | null
): string {
  const where = serverLabel || "that server";
  const p = productOr(product);
  if (isCallOver(raw) || isCallOver(code)) return callingLine("ended", name);
  // K2 0.46.19: the owner must keep this phone (the native join's raw code
  // stays `device_session_ended`; its reading says the reason).
  if (raw === OWNER_KEEP_REASON || code === OWNER_KEEP_REASON) return OWNER_KEEP_SHORT;
  switch (raw) {
    case "host_not_pro":
    case "plan":
      return "Calls need the Pro plan on that server.";
    case "voice_unavailable":
    case "unavailable":
      return `Calls on ${where} are restarting. Try again in a moment.`;
    case "chat_unavailable":
    case "home_chat_off":
    case "off":
      return `Calls aren't available on ${where} right now.`;
    case "dm_not_found":
    case "not_found":
      return `Your conversation with ${name} isn't on ${where}.`;
    case "not_supported":
      return `${where} is running an older ${p} that can't make calls. Ask its owner to update it.`;
    case "member_pending":
    case "voice_member_pending":
    case "chat_member_pending":
      return `${p} is still setting up your login on ${where}. Try again in a moment.`;
    case "e2ee_unsupported":
      return BUILD_CANT_CALL;
    case "network":
    case "not_connected":
      return `Can't reach ${where}. Check your connection and try again.`;
    case "join_timeout":
      return `${where} didn't answer in time. Try again in a moment.`;
    case "signin_required":
    case "unauthenticated":
    case "auth":
      return `Sign in to ${where} again to call.`;
    case "device_session_ended":
      return `This phone was signed out of ${where}. Pair it again to call.`;
  }
  switch (code) {
    case "unknown":
      return hint ? `Couldn't call ${name}: ${hint}` : `Couldn't call ${name}.`;
    case "e2ee_unsupported":
      return BUILD_CANT_CALL;
    case "mic_denied":
    case "mic_unavailable":
    case "e2ee_refused":
    case "turn_unreachable":
    case "server_too_old":
    case "media_path_down":
    case "owner_token_cannot_join":
      return joinErrorText(code, name, where, 2, hint, product);
    default:
      return hint ? `Couldn't call ${name}: ${hint}` : `Couldn't call ${name}.`;
  }
}

/** Why a DM call's media ended, when the person didn't hang up. */
export function dmCallEndedText(reason: string, name: string, serverLabel: string): string {
  const where = serverLabel || "the server";
  if (isCallOver(reason)) return callingLine("ended", name);
  switch (reason) {
    case "network":
    case "disconnected":
      return `The call with ${name} dropped: the connection was lost.`;
    case "unavailable":
      return `The call with ${name} ended: ${APP_NAME} lost contact with ${where}.`;
    case "e2ee_refused":
      return `The call with ${name} ended: the secure connection failed.`;
    case "device_enrolment_refused":
      return deviceEnrolmentRefusedText(serverLabel);
    case "session_revoked":
    case "signed_out":
    case "signin_required":
      return `You were signed out of ${where}.`;
    case "device_session_ended":
      return `This phone was signed out of ${where}. Pair it again to call.`;
    case OWNER_KEEP_REASON:
      return OWNER_KEEP_SHORT;
    default:
      return `The call with ${name} ended.`;
  }
}

/** The caller's bar: what the other side is doing. */
export type CallingState = "joining" | "ringing" | "busy" | "declined" | "missed" | "cancelled" | "ended";

export function callingLine(state: CallingState, name: string): string {
  switch (state) {
    case "joining":
      return `Calling ${name}…`;
    case "ringing":
      return `Calling ${name}… Ringing`;
    case "busy":
      return `${name} is on another call`;
    case "declined":
      return `${name} declined`;
    case "missed":
      return `${name} didn't answer`;
    case "cancelled":
      return "Cancelled";
    case "ended":
      return "Call ended";
  }
}

/** Cancel without Sew's `callCancel`: the server left instead, and the
 *  other person sees a missed call. */
export function cancelFellBackText(name: string): string {
  return `Cancelled. ${name} will see a missed call: this server can't take a ring back yet.`;
}

/** What a ring stop or a call's end says on the caller's side. */
export function endReasonState(endReason: string | null): Extract<CallingState, "declined" | "missed" | "cancelled" | "ended"> {
  switch (endReason) {
    case "declined":
      return "declined";
    case "no_answer":
    case "timeout":
    case "missed":
    case "call_missed":
      return "missed";
    case "cancelled":
      return "cancelled";
    default:
      return "ended";
  }
}
