import { invoke } from "@tauri-apps/api/core";

// A DM call's native ring on iOS (PushKit VoIP push + CallKit; the native
// side is K2VoipPush.swift / K2CallShim.swift, the join on answer is Rust's,
// voice.rs `answer_dm_call`). What the webview does:
//
//   - Sends PushKit's token with each server's device registration
//     (push.ts `registrationBody`), as `VOIP_TOKEN_FIELD`. K2 has not
//     confirmed the field's name yet: it is this one constant. A daemon that
//     ignores the field is fine (the ring then comes as the alert push only);
//     one that REJECTS a registration carrying it (400 / 422) gets the same
//     registration again without it, and not the field again this session.
//   - Adopts a ring answered in CallKit (`voipAnswer` event, or
//     `takeVoipAnswer` at start for an answer that came before the webview):
//     dmCall.ts `adoptAnsweredDmCall`. Rust already joins; nothing joins here.
//   - Tells CallKit when its ring card goes (`endNativeRing`): declined here,
//     answered here, the call over.

const PLUGIN = "k2-push";

/** The register-device field carrying PushKit's token. */
export const VOIP_TOKEN_FIELD = "voipToken";

/** APNs tokens are 32 bytes today (64 hex); allow some room. */
const HEX = /^[0-9a-f]{32,256}$/i;

/** PushKit's token (iOS builds that have it), else null. Never throws. */
export async function readVoipToken(): Promise<string | null> {
  try {
    const r = await invoke<{ token?: unknown } | null>(`plugin:${PLUGIN}|call_op`, { op: "voipToken" });
    const t = r?.token;
    return typeof t === "string" && HEX.test(t) ? t.toLowerCase() : null;
  } catch {
    return null;
  }
}

/** Servers that refused a registration carrying the field this session. */
const refused = new Set<string>();

export function voipFieldAllowed(serverId: string): boolean {
  return !refused.has(serverId);
}

export function noteVoipFieldRefused(serverId: string): void {
  refused.add(serverId);
}

/** postPush's error for a 400 or 422: what a daemon that rejects unknown
 *  fields answers. Anything else (offline, 401, 5xx) isn't about the field. */
export function isFieldRefusal(e: unknown): boolean {
  return e instanceof Error && /-> (400|422)$/.test(e.message);
}

/** Test hook. */
export function resetVoipState(): void {
  refused.clear();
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
  video: boolean;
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
  return { server, conv, callId, title: title === "K2" || title === "K2 call" ? "" : title, video: o.video === true };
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
