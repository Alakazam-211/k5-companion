// Voice rooms on the phone: what the app reads from each hosting server's
// `/cli/voice/*` routes, and the words it shows. Ported from K2's desktop
// `src/renderer/lib/voice/voice-wire.ts` (main, 2026-11-04) so both clients
// read the daemon the same way; only the phone's words differ (Settings,
// not "your system's privacy settings").
//
// From the desktop file:
//
// Pure: parsing and copy only, no requests. The daemon owns the truth
// (rooms, occupants, `hosting`); this client gathers each signed-in server's
// list with that server's own login (§4.3, §5) and never relays one server's
// rooms to another.
//
// The shapes are lane C's (`crates/k2-daemon/src/voice/routes.rs`, `bff.rs`).
// A field this client doesn't know is ignored, a malformed room is dropped
// (never guessed), and a body that isn't a rooms list throws.

import { deviceKeepRequired, OWNER_KEEP_TEXT } from "../../lib/ownerKeep";
import { APP_NAME, appSettingsPath } from "../../lib/brand";
import { productOr } from "../../lib/serverBrand";

/** `/boot-status` `features` key a daemon reports while it hosts rooms
 *  (`voice::occupancy::hosts_rooms`: preview on, Linux, the K5 Space
 *  ready, Pro, at least one room). A daemon with the preview off never lists
 *  it, so the Rooms button shows nothing at all. */
export const VOICE_ROOMS_FEATURE = "voice-rooms-v1";

/** The daemon's §4.5 state (`voice::Hosting`). The daemon owns the set and
 *  the words; the client branches on only a few of them. */
export interface VoiceHosting {
  /** `ok`, `not_linux`, `sew_off`, `voice_off`, `starting`, `not_pro`,
   *  `count_zero`, `voice_lane_reconnecting`, `voice_lane_down`… */
  state: string;
  /** The line people see. */
  line: string | null;
  /** The failed check or the reason, when there is one. */
  detail: string | null;
}

export interface VoiceOccupant {
  /** Who this is on the box: `owner`, a Connect login's name, or Sew's id
   *  when neither fits (`Occupant.person`). */
  user: string;
  /** Display name, when the server sends one. */
  name: string | null;
  /** Sew's member id: how the native engine's people (who have no names) are
   *  matched to this list. */
  memberId?: string;
  role: string | null;
  color: string | null;
  muted: boolean;
  deafened: boolean;
  speaking: boolean;
}

export interface VoiceRoom {
  /** The room's slug (`room-1`): what join, rename and close take. Never
   *  changes, unlike the name. */
  id: string;
  name: string;
  /** Sew's channel id: what the native engine reports after a moderator's move. */
  channelId?: string;
  /** At most this many people (§4.3 "count against its limit"). */
  limit: number | null;
  occupants: VoiceOccupant[];
  /** Close-when-empty grace or a count change (§3, SW-4): no joins. */
  closing: boolean;
  /** "Close now": unix ms when everyone is disconnected (§3.4). */
  closesAt: number | null;
  /** Why the room takes no joins, from the daemon: `room_full`,
   *  `media_path_down` (§6.6 M11), or a hosting state. */
  unavailable: string | null;
}

/** The daemon says full at the limit; a list read a moment ago still counts. */
export function roomIsFull(r: Pick<VoiceRoom, "limit" | "occupants" | "unavailable">): boolean {
  return r.unavailable === "room_full" || (r.limit !== null && r.occupants.length >= r.limit);
}

export interface VoiceRoomsList {
  hosting: VoiceHosting;
  rooms: VoiceRoom[];
  /** `voice_rooms_changed {rev}`'s counter. */
  rev: number | null;
  /** This login may change rooms here (Owner/Admin, §9.4): the §4.5
   *  footer and Settings' stepper and renames show only then. */
  canManage: boolean;
  /** The daemon's occupancy follower is live, so `occupants` is current. */
  feedLive: boolean;
  /** This login's own call on this server (K2 0.46.9, phone voice). */
  me: VoiceMe | null;
  /** An agent on this server may read its rooms' transcripts (K2
   *  0.46.11): the recording notice says so. */
  agentReaders: boolean;
}

/** `me` on `/cli/voice/rooms`. Never claimed live: Sew's presence lags
 *  about 40 s behind a call that ended (`presenceLagSecs`). */
export interface VoiceMe {
  inCall: boolean;
  /** The room's slug and name. */
  roomId: string | null;
  roomName: string | null;
  /** This phone's own call (the app was killed mid-call): "Rejoin". */
  here: boolean;
  /** Another device's: "Move the call here" (joining moves it). */
  elsewhere: boolean;
  /** That other device: a desktop login, or a named phone. */
  on: { kind: "login" } | { kind: "phone"; name: string } | null;
  /** Only when `here`. */
  callId: string | null;
}

function parseMe(raw: unknown): VoiceMe | null {
  if (!raw || typeof raw !== "object") return null;
  const m = raw as Record<string, unknown>;
  const room = m.room && typeof m.room === "object" ? (m.room as Record<string, unknown>) : null;
  const roomId = room ? str(room.id) : str(m.room);
  const roomName = room ? str(room.name) : null;
  const on = m.on && typeof m.on === "object" ? (m.on as Record<string, unknown>) : null;
  return {
    inCall: m.inCall === true,
    roomId,
    roomName,
    here: m.here === true,
    elsewhere: m.elsewhere === true,
    on:
      on?.kind === "login"
        ? { kind: "login" }
        : on?.kind === "phone"
          ? { kind: "phone", name: str(on.name) ?? "another phone" }
          : null,
    callId: str(m.callId),
  };
}

/** The line and button for `me`, or null when there's nothing to offer. */
export function meOffer(me: VoiceMe | null, serverLabel: string): { line: string; action: "rejoin" | "move" } | null {
  if (!me?.inCall || !me.roomId) return null;
  const room = me.roomName ?? "a room";
  if (me.here) return { line: `You may still be in ${room} on ${serverLabel} from this phone.`, action: "rejoin" };
  if (me.elsewhere) {
    const where = me.on?.kind === "phone" ? `on ${me.on.name}` : "on your computer";
    return { line: `You're in ${room} ${where}.`, action: "move" };
  }
  return null;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}

/** A missing state reads as `unknown`, never `ok`. */
function parseHosting(raw: unknown): VoiceHosting {
  const h = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return { state: str(h.state) ?? "unknown", line: str(h.line), detail: str(h.detail) };
}

function parseOccupant(raw: unknown): VoiceOccupant | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const user = str(r.user);
  if (!user) return null;
  return {
    user,
    name: str(r.name),
    memberId: str(r.memberId) ?? undefined,
    role: str(r.role),
    color: str(r.color),
    muted: r.muted === true,
    deafened: r.deafened === true,
    speaking: r.speaking === true,
  };
}

function parseRoom(raw: unknown): VoiceRoom | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const id = str(r.id);
  const name = str(r.name);
  if (!id || !name) return null;
  const limit = typeof r.limit === "number" && Number.isFinite(r.limit) && r.limit > 0 ? Math.floor(r.limit) : null;
  const occupants = Array.isArray(r.occupants)
    ? r.occupants.map(parseOccupant).filter((o): o is VoiceOccupant => o !== null)
    : [];
  const closesAt = typeof r.closesAt === "number" && Number.isFinite(r.closesAt) ? r.closesAt : null;
  const channelId = str(r.channelId);
  return {
    id,
    name,
    ...(channelId ? { channelId } : {}),
    limit,
    occupants,
    closing: r.closing === true,
    closesAt,
    unavailable: str(r.unavailable),
  };
}

/** `GET /cli/voice/rooms`. Throws when the body is not a rooms list. */
export function parseVoiceRooms(body: unknown): VoiceRoomsList {
  if (!body || typeof body !== "object" || !Array.isArray((body as { rooms?: unknown }).rooms)) {
    throw new Error("voice/rooms: not a rooms list");
  }
  const b = body as {
    rooms: unknown[];
    hosting?: unknown;
    rev?: unknown;
    canManage?: unknown;
    feed?: unknown;
    me?: unknown;
    agentReaders?: unknown;
  };
  return {
    hosting: parseHosting(b.hosting),
    rooms: b.rooms.map(parseRoom).filter((r): r is VoiceRoom => r !== null),
    rev: typeof b.rev === "number" && Number.isFinite(b.rev) ? b.rev : null,
    canManage: b.canManage === true,
    feedLive: b.feed === "live",
    me: parseMe(b.me),
    agentReaders: b.agentReaders === true,
  };
}

/** `GET /cli/voice/status` (Owner/Admin; §3.3, §4.5): what Settings needs
 *  beyond the rooms list. Unknown or missing fields read as null. */
export interface VoiceStatus {
  hosting: VoiceHosting;
  /** `voice.rooms.count`, 0–10 (§3.1). */
  count: number | null;
  /** The media mode (§3.3): tunnel, or the direct fallback. */
  mediaTier: "tunnel" | "direct" | null;
}

export function parseVoiceStatus(body: unknown): VoiceStatus {
  if (!body || typeof body !== "object") throw new Error("voice/status: empty answer");
  const b = body as Record<string, unknown>;
  const count = b.count;
  const media = b.media && typeof b.media === "object" ? (b.media as Record<string, unknown>) : {};
  const tier = str(media.tier);
  return {
    hosting: parseHosting(b.hosting),
    count: typeof count === "number" && Number.isInteger(count) && count >= 0 && count <= 10 ? count : null,
    mediaTier: tier === "tunnel" || tier === "direct" ? tier : null,
  };
}

/** What the client keeps from `POST /cli/voice/join`: K2's call id, the room,
 *  and Sew's join answer (`VoiceJoinResponse`, under `join`, §9.2). Passes
 *  never reach the client: only the media token, signalling URL, e2ee init
 *  and policy. */
export interface VoiceJoinAnswer {
  /** K2's call id: the session routes take it (§9.1). */
  callId: string;
  roomId: string;
  roomName: string;
  /** `wss://voice.<label>.k2.dev` (§4.4). */
  signalUrl: string;
  /** The ES256 media token (a bearer for the signalling connect). */
  mediaToken: string;
  /** `CallKeysInit` for the MLS E2EE: opaque here, the engine reads it. */
  e2ee: unknown;
  /** §6.6 M10 (2): Sew's `media.relay_only` (the daemon mirrors it as
   *  `relayOnly`). Absent reads as `false`. */
  relayOnly: boolean;
}

/** `POST /cli/voice/join`. Throws when a required field is missing. */
export function parseJoinAnswer(body: unknown): VoiceJoinAnswer {
  if (!body || typeof body !== "object") throw new Error("voice/join: empty answer");
  const b = body as Record<string, unknown>;
  const join = b.join && typeof b.join === "object" ? (b.join as Record<string, unknown>) : null;
  const callId = str(b.callId);
  const room = b.room && typeof b.room === "object" ? (b.room as Record<string, unknown>) : {};
  const signalUrl = join ? str(join.url) : null;
  const mediaToken = join ? str(join.token) : null;
  if (!callId || !join || !signalUrl || !mediaToken)
    throw new Error("voice/join: answer is missing callId, join.url or join.token");
  if (!/^wss:\/\//.test(signalUrl)) throw new Error("voice/join: the signalling URL is not wss://");
  const media = join.media && typeof join.media === "object" ? (join.media as Record<string, unknown>) : {};
  return {
    callId,
    roomId: str(room.id) ?? "",
    roomName: str(room.name) ?? "",
    signalUrl,
    mediaToken,
    e2ee: join.e2ee ?? null,
    relayOnly: media.relay_only === true || b.relayOnly === true,
  };
}

/** Join refusals the client explains (§4.6, vs-live V16). Anything else
 *  shows the daemon's own hint. */
export type VoiceErrorCode =
  | "room_full"
  | "room_closing"
  | "host_not_pro"
  | "voice_unavailable"
  | "media_path_down"
  | "member_pending"
  | "e2ee_unsupported"
  | "server_too_old"
  | "mic_denied"
  | "mic_unavailable"
  | "e2ee_refused"
  | "turn_unreachable"
  | "signin_required"
  | "device_session_ended"
  /** K2 0.46.19: `device_session_ended` with reason `owner_keep_required`:
   *  the server's owner must keep this phone. Never a sign-out. */
  | "owner_keep_required"
  | "join_timeout"
  | "owner_token_cannot_join"
  | "unknown";

const CODE_OF: Readonly<Record<string, VoiceErrorCode>> = {
  room_full: "room_full",
  room_closing: "room_closing",
  host_not_pro: "host_not_pro",
  voice_unavailable: "voice_unavailable",
  voice_member_pending: "member_pending",
  chat_member_pending: "member_pending",
  e2ee_unsupported_client: "e2ee_unsupported",
  unauthenticated: "signin_required",
  // A paired phone's session ended (revoked, unpaired, expired): pair again.
  device_session_ended: "device_session_ended",
  owner_token_cannot_join: "owner_token_cannot_join",
};

/** The §4.6 code of a refusal: lane C's `code`, and the `details` beside it.
 *  `details.engine = media_path_down` is the lane or Sew's media path (§6.6
 *  M11). A Sew refusal the daemon doesn't translate keeps Sew's error under
 *  `details.sew`, where its code or reason may say more. */
export function voiceErrorCode(code: string | null, details: Record<string, unknown> | null): VoiceErrorCode {
  if (details?.engine === "media_path_down") return "media_path_down";
  if (deviceKeepRequired(403, { code, details })) return "owner_keep_required";
  const sew = details?.sew && typeof details.sew === "object" ? (details.sew as Record<string, unknown>) : null;
  const sewDetails = sew?.details && typeof sew.details === "object" ? (sew.details as Record<string, unknown>) : null;
  for (const c of [code, str(sew?.code), str(sewDetails?.reason)]) {
    if (c !== null && Object.prototype.hasOwnProperty.call(CODE_OF, c)) return CODE_OF[c];
  }
  return "unknown";
}

/** The §4.6 code of a native engine's `join` rejection: the plugin's own codes,
 *  or a server refusal K2's provider passed on as `{hint, details}`. */
export function nativeJoinErrorCode(code: string, detail: Record<string, unknown> | null): VoiceErrorCode {
  // Rust passes K2's refusal on as `{hint, details}` (voice.rs): a phone the
  // owner must keep is `device_session_ended` with that reason in `details`.
  if (deviceKeepRequired(403, { code, details: detail?.details, reason: detail?.reason })) return "owner_keep_required";
  switch (code) {
    case "mic_denied":
    case "mic_unavailable":
    case "turn_unreachable":
    case "signin_required":
    case "device_session_ended":
    case "join_timeout":
    case "e2ee_refused":
      return code;
    case "ca_pin_mismatch":
    case "relay_only_no_turns":
      return "turn_unreachable";
    case "unavailable":
      return "voice_unavailable";
    case "voice_server_too_old":
      return "server_too_old";
  }
  const details =
    detail?.details && typeof detail.details === "object" ? (detail.details as Record<string, unknown>) : null;
  const mapped = voiceErrorCode(code, details);
  // A native join has its keys: this refusal means the server's Sew is behind.
  return mapped === "e2ee_unsupported" ? "server_too_old" : mapped;
}

/** §4.6 join errors (with V16's `media_path_down` row). `hint` is the
 *  daemon's own line, for a refusal this client has no words for. */
export function joinErrorText(
  code: VoiceErrorCode,
  roomName: string,
  serverLabel: string,
  limit: number | null,
  hint = "",
  /** The server's product name (K2 when not given). */
  product?: string | null
): string {
  const p = productOr(product);
  switch (code) {
    case "room_full":
      return limit !== null ? `${roomName} is full (${limit}).` : `${roomName} is full.`;
    case "room_closing":
      return `${roomName} is closing.`;
    case "host_not_pro":
      return `${serverLabel}'s voice rooms are paused.`;
    case "voice_unavailable":
      return `Voice on ${serverLabel} is restarting. Try again in a moment.`;
    case "media_path_down":
      return `Voice on ${serverLabel} is unavailable (its network lane is down).`;
    case "member_pending":
      return `${p} is still setting up your login on ${serverLabel}. Try again in a moment.`;
    case "e2ee_unsupported":
      return `Call audio arrives in a later ${APP_NAME} update. You can see who is in the rooms now.`;
    case "server_too_old":
      return `${serverLabel} is running an older ${p}. Ask its owner to update it.`;
    case "mic_denied":
      return `${APP_NAME} can't use your microphone. Turn it on in ${appSettingsPath()}, then join again.`;
    case "mic_unavailable":
      return MIC_UNAVAILABLE_LINE;
    case "e2ee_refused":
      return `Couldn't join ${roomName}. The secure connection failed. Try again.`;
    case "turn_unreachable":
      return `Can't reach ${serverLabel}'s voice server from this network.`;
    case "signin_required":
      return `Sign in to ${serverLabel} again to join.`;
    case "device_session_ended":
      return `This phone was signed out of ${serverLabel}. Pair it again to join.`;
    case "owner_keep_required":
      return OWNER_KEEP_TEXT;
    case "join_timeout":
      return `${serverLabel} didn't answer in time. Try again in a moment.`;
    case "owner_token_cannot_join":
      return `Sign in to ${serverLabel} with your own login to join.`;
    case "unknown":
      return hint
        ? `Couldn't join ${roomName} on ${serverLabel}: ${hint}`
        : `Couldn't join ${roomName} on ${serverLabel}.`;
  }
}

/** Sew refused this phone's call device enrolment (Rust's
 *  `device_enrolment_refused`: a 403, most often the account's cap on call
 *  devices). Rooms and DMs say it alike; no "Try again". */
export function deviceEnrolmentRefusedText(serverLabel: string): string {
  return `This phone couldn't register for calls on ${serverLabel || "that server"}. Its admin may need to clear old call devices on your account.`;
}

/** Why a call ended (§4.4 "a one-line toast says why"): Sew's leave reasons
 *  (`VoiceLeaveReason`) and the client's own `signed_out`, `network` and
 *  `seat_lost`, and the native engine's end reasons. Treats a reason it doesn't
 *  know as "ended" (§14.3). */
export function callEndedText(
  reason: string,
  roomName: string,
  serverLabel: string,
  native = false,
  /** The server's product name (K2 when not given). */
  product?: string | null
): string {
  switch (reason) {
    case "left":
      return `You left ${roomName}.`;
    case "media_path_down":
      return `The call ended: voice on ${serverLabel} is unavailable (its network lane is down).`;
    case "channel_archived":
    case "room_closed":
      return `${roomName} closed.`;
    case "perms_lost":
      return `You no longer have access to ${roomName}.`;
    case "timed_out":
      return `You were timed out, so you left ${roomName}.`;
    case "account_removed":
      return `Your account was removed from ${serverLabel}.`;
    case "device_revoked":
      return `This device was signed out of ${serverLabel}.`;
    case "removed_by_moderator":
    case "removed_from_space":
    case "kicked":
      return `You were removed from ${roomName}.`;
    case "session_revoked":
    case "signed_out":
    case "signin_required":
      return `You were signed out of ${serverLabel}.`;
    case "device_session_ended":
      return `This phone was signed out of ${serverLabel}. Pair it again to join.`;
    case "owner_keep_required":
      return OWNER_KEEP_TEXT;
    case "network":
    case "disconnected":
      return `The call to ${roomName} dropped: the connection was lost.`;
    case "seat_lost":
    case "connect_timeout":
      if (native)
        return `${serverLabel} dropped you from ${roomName}. Join again, or ask its owner if it keeps happening.`;
      return `${serverLabel} dropped you from ${roomName}. This ${productOr(product)} can't carry call audio yet.`;
    case "unavailable":
      return `The call to ${roomName} ended: ${APP_NAME} lost contact with ${serverLabel}. Check your internet, then join again.`;
    case "e2ee_refused":
      return `The call to ${roomName} ended: the secure connection failed. Join again to continue.`;
    case "device_enrolment_refused":
      return deviceEnrolmentRefusedText(serverLabel);
    case "credential_lost":
      // Sew's `replaced`; a Sew older than 0.7.1 also ends a sign-out this way.
      return `The call to ${roomName} ended: you were signed out, or joined from another device.`;
    case "mic_denied":
      return `The call to ${roomName} ended: ${APP_NAME} lost your microphone. Turn it on in ${appSettingsPath()}.`;
    case "system_call_refused":
      return `iPhone wouldn't start the call to ${roomName}. Try again, and if it keeps happening, send the call log from Rooms.`;
    case "room_unavailable":
      return `${roomName} isn't available on ${serverLabel} right now. Try another room, or ask its owner.`;
    case "recording_consent_timeout":
      // K2 left a held re-join after 30 s (or Sew gave up waiting).
      return `You left ${roomName}: a recording started while you were reconnecting, and its notice wasn't answered. Join again to answer it.`;
    default:
      return `The call to ${roomName} ended.`;
  }
}

/** The camera permission's refusals (Sew's plugin never asks on its own:
 *  the camera button and "Join with camera" do), in Sew's kit's words, with
 *  the iPhone's own settings path. */
export type CameraRefusal = "camera_permission_not_determined" | "camera_permission_denied" | "camera_denied";

export function isCameraRefusal(code: unknown): code is CameraRefusal {
  return code === "camera_permission_not_determined" || code === "camera_permission_denied" || code === "camera_denied";
}

export function cameraRefusalText(code: CameraRefusal): string {
  return code === "camera_permission_not_determined"
    ? "Allow camera access to turn your camera on."
    : `Camera access is off. Turn it on in ${appSettingsPath("Camera")}.`;
}

/** This app can't open the mic (another app holds it). */
export const MIC_UNAVAILABLE_LINE = `${APP_NAME} can't open your microphone. Another app may be using it.`;

/** The system refused the mic: the person stays in the call and can listen. */
export const MIC_DENIED_LINE = "Your microphone is blocked, so no one can hear you. You can still listen.";

/** Why this person's mic is off and not theirs to turn on (live access §11). */
export function micBlockedText(why: "speak_denied" | "server_muted", roomName: string): string {
  return why === "speak_denied"
    ? `You can't speak in ${roomName}. You can still listen.`
    : `A moderator muted you in ${roomName}.`;
}

/** What an `errors` event from the native engine says during a call. Null: not
 *  something to show (`key_storage_file`, an unknown code): the log has it. */
export function engineErrorText(code: string, serverLabel: string): { line: string; kind: "error" | "info" } | null {
  switch (code) {
    case "mic_denied":
      return { line: MIC_DENIED_LINE, kind: "error" };
    case "mic_unavailable":
      return { line: MIC_UNAVAILABLE_LINE, kind: "error" };
    case "device_lost":
      return { line: "Your headset disconnected. Sound is back on this phone.", kind: "info" };
    case "turn_unreachable":
      return { line: `Can't reach ${serverLabel}'s voice server from this network.`, kind: "error" };
    default:
      return null;
  }
}

/** §4.5: the line Settings and the owner footer show: the daemon's own
 *  words. Null while the server hosts normally. */
export function hostingStateText(h: VoiceHosting): string | null {
  if (h.state === "ok") return null;
  return h.line ?? h.detail ?? "Voice rooms are not available right now.";
}

/** True while the server's own lane is briefly down (< 20 s): joins are
 *  held server-side (§6.6 M11), so the client says "reconnecting", not
 *  "unavailable". */
export function isLaneReconnecting(h: VoiceHosting): boolean {
  return h.state === "voice_lane_reconnecting";
}

// ── Recording (K2 0.46.11; plugin 0.9.1, Sew 0.11.1) ─────────────────
// Ported from K2 desktop's recording-controls.ts and voice-core.ts so both
// clients say the same.

/** `set_recording_rights`' arguments (tauri-plugin-sew-voice 0.6.1+,
 *  unchanged through 0.9.1), exactly as the daemon read them: K2 adds no
 *  rule of its own. A flag left out reads `false` in the plugin. */
export interface RecordingRights {
  room: string;
  my_perms: string;
  dm: boolean;
  recording_enabled?: boolean;
  recording_dm_enabled?: boolean;
  record_capped: boolean;
  agent: boolean;
}

/** `POST /cli/voice/recording/controls {room}`: the rights to hand the
 *  plugin, or none (a Voice & Chat only login never records). `recordCalls`
 *  and `manageChannels` are for the call log only: the plugin decides. */
export interface RecordingControlsAnswer {
  rights: RecordingRights | null;
  voiceChatOnly: boolean;
  agentReaders: boolean;
  recordCalls: boolean;
  manageChannels: boolean;
}

export function parseRecordingControlsAnswer(body: unknown, roomId: string): RecordingControlsAnswer {
  if (!body || typeof body !== "object") throw new Error("voice/recording/controls: not an answer");
  const v = body as Record<string, unknown>;
  const r = v.rights && typeof v.rights === "object" ? (v.rights as Record<string, unknown>) : null;
  const rights: RecordingRights | null =
    r && typeof v.myPerms === "string"
      ? {
          room: roomId,
          my_perms: v.myPerms,
          dm: r.dm === true,
          ...(typeof r.recordingEnabled === "boolean" ? { recording_enabled: r.recordingEnabled } : {}),
          ...(typeof r.recordingDmEnabled === "boolean" ? { recording_dm_enabled: r.recordingDmEnabled } : {}),
          record_capped: r.recordCapped === true,
          agent: r.agent === true,
        }
      : null;
  return {
    rights,
    voiceChatOnly: v.voiceChatOnly === true,
    agentReaders: v.agentReaders === true,
    recordCalls: v.recordCalls === true,
    manageChannels: v.manageChannels === true,
  };
}

/** The facts of a recording notice (K2's own for its rooms: OK or leave). */
export interface RecordingNoticeFacts {
  ask: "join" | "in_call";
  startedByName: string | null;
  required: boolean;
  /** 0 = deleted once the transcript is final. */
  audioKeepDays: number;
  appReaders: string[];
  agentReaders: boolean;
}

/** K2's own line when an agent on this server may read its rooms' transcripts. */
export const AGENT_READERS_LINE = "Agents on this server may read the transcript.";

/** K2's notice for its rooms: who started it, what is kept and how long,
 *  who reads it, and that staying means being recorded. */
export function recordingNoticeText(
  roomName: string,
  n: RecordingNoticeFacts,
  agentReaders: boolean
): { title: string; lines: string[]; ok: string; leave: string } {
  const lines: string[] = [];
  if (n.startedByName) lines.push(`${n.startedByName} started recording this call.`);
  else if (n.required) lines.push("This room records every call with more than one person.");
  else lines.push("This room records its calls.");
  lines.push("Everyone's voice is recorded and transcribed. The transcript is kept in this room's chat.");
  lines.push(
    n.audioKeepDays === 0
      ? "The audio is deleted once the transcript is final."
      : `The audio is kept for ${n.audioKeepDays} ${n.audioKeepDays === 1 ? "day" : "days"}.`
  );
  if (n.appReaders.length > 0) lines.push(`${n.appReaders.join(", ")} can read the transcript.`);
  if (agentReaders || n.agentReaders) lines.push(AGENT_READERS_LINE);
  lines.push(n.ask === "join" ? "Joining means being recorded." : "Staying in the call means being recorded.");
  return {
    title: n.ask === "join" ? `${roomName} is being recorded` : "This call is being recorded",
    lines,
    ok: "OK",
    leave: n.ask === "join" ? "Don't join" : "Leave call",
  };
}

/** A refused Record or Stop, in K2 desktop's words. */
export function recordingErrorText(what: "start" | "stop", code: string, product?: string | null): string {
  if (code === "recording_required")
    return "This room records every call with more than one person, so its recording keeps going while two or more are here.";
  if (code === "recording_active") return "This call is already being recorded.";
  if (code === "recording_disabled") return "Recording is off on this server.";
  if (code === "not_in_call") return "That call ended.";
  const p = productOr(product);
  return what === "start" ? `${p} couldn't start recording this call.` : `${p} couldn't stop the recording.`;
}

/** Sew's `record_unavailable` hint (plugin 0.7.0): Record is allowed but
 *  would be refused for now. Null: no hint. */
export function recordUnavailableText(hint: string | null): string | null {
  if (!hint) return null;
  if (hint === "recording_capacity") return "Recording is busy on this server right now. Try again in a little while.";
  if (hint === "recorder_unavailable") return "The recorder isn't available right now. Try again in a little while.";
  return "Recording isn't available right now.";
}
