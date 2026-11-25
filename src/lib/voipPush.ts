import { invoke } from "@tauri-apps/api/core";

// A DM call's native ring on iOS (PushKit VoIP push + CallKit; the native
// side is K2VoipPush.swift / K2CallShim.swift, the join on answer is Rust's,
// voice.rs `answer_dm_call`). What the webview does:
//
//   - Sends PushKit's token with EVERY device registration on an iOS build
//     that has the native ring (push.ts `registrationBody`), as
//     `VOIP_TOKEN_FIELD` (K2 0.46.17: lowercase hex, APNs devices only).
//     No token yet, or PushKit took it back: `""`, which clears the one the
//     server holds (as missing or null would): so the field is never left
//     out while the feature is on. Never on FCM (K2 answers 400). An older
//     daemon that refuses the field (400 / 422) gets the same registration
//     again without it.
//   - Adopts a ring answered in CallKit (`voipAnswer` event, or
//     `takeVoipAnswer` at start for an answer that came before the webview):
//     dmCall.ts `adoptAnsweredDmCall`. Rust already joins; nothing joins here.
//     On a server without `dm-call-voice-session-v1` (zen/calls/dmCallGate)
//     the answer is let go instead: `failNativeAnswer`, then the media's
//     leave.
//   - Tells CallKit when its ring card goes (`endNativeRing`): declined here,
//     answered here, the call over.

const PLUGIN = "k2-push";

/** The register-device field carrying PushKit's token. */
export const VOIP_TOKEN_FIELD = "voipToken";

/** APNs tokens are 32 bytes today (64 hex); allow some room. */
const HEX = /^[0-9a-f]{32,256}$/i;

/** PushKit's token on an iOS build that has the native ring: the hex
 *  token, or `""` while there is none (sent as is: it clears the server's).
 *  Null on a build without it (the field is left out). Never throws. */
export async function readVoipToken(): Promise<string | null> {
  try {
    const r = await invoke<{ ok?: unknown; token?: unknown } | null>(`plugin:${PLUGIN}|call_op`, { op: "voipToken" });
    if (!r || r.ok !== true) return null;
    const t = r.token;
    return typeof t === "string" && HEX.test(t) ? t.toLowerCase() : "";
  } catch {
    return null;
  }
}

/** postPush's error for a 400 or 422: what a daemon that rejects unknown
 *  fields answers. Anything else (offline, 401, 5xx) isn't about the field. */
export function isFieldRefusal(e: unknown): boolean {
  return e instanceof Error && /-> (400|422)$/.test(e.message);
}

// ─── Answered in CallKit ───

export interface VoipAnswer {
  /** The saved server whose key opened the push. */
  server: string;
  /** The DM's conversation id (digits). */
  conv: string;
  /** Sew's call id (digits). */
  callId: string;
  /** The caller's name as the push titled it ("" when it had none). */
  title: string;
}

const DIGITS = /^\d{1,20}$/;

function text(v: unknown): string {
  return typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "";
}

/** The native side's answer (`voipAnswer`, `voipTake`), or null. */
export function parseVoipAnswer(v: unknown): VoipAnswer | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const server = text(o.server);
  const conv = text(o.conv);
  const callId = text(o.callId);
  if (!server || !DIGITS.test(conv) || !DIGITS.test(callId)) return null;
  const title = text(o.title);
  // No video flag: K2's call pushes carry none (a ring is audio first).
  return { server, conv, callId, title: title === "K2" || title === "Incoming call" ? "" : title };
}

/** A ring answered in CallKit before the webview could hear it (a cold
 *  launch by the push, the webview asleep), once. Null on any other build. */
export async function takeVoipAnswer(): Promise<VoipAnswer | null> {
  try {
    const r = await invoke<{ answer?: unknown } | null>(`plugin:${PLUGIN}|call_op`, { op: "voipTake" });
    return parseVoipAnswer(r?.answer);
  } catch {
    return null;
  }
}

// ─── A ring with no ids (K2's no-content "K2 / Incoming call") ───

/** A generic ring CallKit shows, waiting for its call: the push's clues. */
export interface VoipGeneric {
  /** CallKit's UUID for it. */
  uuid: string;
  /** What CallKit shows ("Incoming call", or a clear push's caller). */
  title: string;
  callId: string | null;
  conv: string | null;
  /** The saved server the native side matched, if any. */
  server: string | null;
  subdomain: string;
  badgeKey: string;
  instanceId: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseVoipGeneric(v: unknown): VoipGeneric | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const uuid = text(o.uuid);
  if (!UUID_RE.test(uuid)) return null;
  const callId = text(o.callId);
  const conv = text(o.conv);
  const title = text(o.title);
  return {
    uuid,
    title: title === "K2" || title === "Incoming call" ? "" : title,
    callId: DIGITS.test(callId) ? callId : null,
    conv: DIGITS.test(conv) ? conv : null,
    server: text(o.server) || null,
    subdomain: text(o.subdomain),
    badgeKey: text(o.badgeKey),
    instanceId: text(o.instanceId),
  };
}

/** What the webview found for a generic ring (null: nothing; the call ends). */
export function resolveVoipGeneric(
  uuid: string,
  found: { callId: string; conv: string; server: string; caller: string } | null
): void {
  const args = found
    ? { op: "voipResolve", uuid, callId: found.callId, conv: found.conv, server: found.server, title: found.caller }
    : { op: "voipResolve", uuid };
  try {
    void Promise.resolve(invoke(`plugin:${PLUGIN}|call_op`, args)).catch(() => {});
  } catch {
    /* no native side here */
  }
}

/** At start: a ring answered before the webview ran, and the generic rings
 *  still waiting. */
export async function takeVoipState(): Promise<{ answer: VoipAnswer | null; generic: VoipGeneric[] }> {
  try {
    const r = await invoke<{ answer?: unknown; generic?: unknown } | null>(`plugin:${PLUGIN}|call_op`, { op: "voipTake" });
    const generic = Array.isArray(r?.generic) ? r.generic.map(parseVoipGeneric).filter((g): g is VoipGeneric => !!g) : [];
    return { answer: parseVoipAnswer(r?.answer), generic };
  } catch {
    return { answer: null, generic: [] };
  }
}

/** The call answered in CallKit can't be had here (a server whose DM calls
 *  can't work from this phone, dmCallGate): CallKit's call ends as failed,
 *  the way it does when Rust's join fails (K2CallShim `answerFailed`). Only
 *  while the engine hasn't taken the call over; after that the engine's
 *  leave ends it. A build without the native ring ignores it. */
export function failNativeAnswer(): void {
  try {
    void Promise.resolve(invoke(`plugin:${PLUGIN}|call_op`, { op: "answerFailed" })).catch(() => {});
  } catch {
    /* no native side here */
  }
}

/** CallKit's ring for this call goes (report only: no decline is sent). A
 *  build without the native ring ignores it. */
export function endNativeRing(callId: string, reason = "ended"): void {
  if (!DIGITS.test(callId)) return;
  try {
    void Promise.resolve(invoke(`plugin:${PLUGIN}|call_op`, { op: "voipEnd", callId, reason })).catch(() => {});
  } catch {
    /* no native side here */
  }
}
