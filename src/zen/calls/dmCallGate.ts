// K2 0.46.18's DM call session key in `/boot-status` `features`: K2 joins a
// DM call under the same Sew session as a room call.
//
// DM calls are NOT gated on it. They work on servers without it too (the
// refusals once blamed on its absence were Sew's per-person cap on call
// devices: POST /api/v1/devices → 403 `quota_exceeded`). Kept, with its
// DAEMON_FEATURES entry (api/scope), for later use.

/** The `/boot-status` key: DM calls join under the room calls' Sew session. */
export const FEATURE_DM_CALL_VOICE_SESSION = "dm-call-voice-session-v1" as const;
