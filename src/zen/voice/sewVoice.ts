import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { isIosWebView } from "../../lib/nativePicker";
import { APP_NAME } from "../../lib/brand";
import { shareOrSaveBytes, type ShareOutcome } from "../files/shareFile";
import type { CameraAsk, ConsentSheet, EngineEvents, EngineNow, PhoneVoiceEngine, SelfFlags } from "./voiceCall";
import { nativeJoinErrorCode } from "./voiceWire";
import { onPluginParticipants, onPluginState, onRecordingControls, onRecordingEvent } from "./callRecording";
import { applyNoiseRemoval, type NoiseRemovalState } from "./noiseRemoval";

// The call engine in this build (iOS): Sew's native voice plugin, in Rust
// (src-tauri/src/voice.rs). Rust drives the system call (CallKit) and joins
// with the Keychain's token; the webview only asks and follows:
//   - commands `plugin:sew-voice|join` / `leave` / `mute` / `consent`;
//   - events `sew-voice://state` (the call), `sew-voice://participants`
//     (your own mute and deafen, which the system's button or a moderator
//     can change; the call tile's buttons send `mute {muted?, deafened?}`),
//     `k2-voice://consent` (the recording notice's facts, which the page
//     words as K2's own notice: OK or leave), `k2-voice://video` (the call
//     has video: Sew's `video_changed`), and `sew-voice://recording` /
//     `sew-voice://recording_controls` for Record and Stop
//     (callRecording.ts);
//   - "Join with camera": `camera_permission` / `request_camera_permission`
//     (the plugin never prompts on its own), then K2's `voice_join_camera`
//     (Sew's `join_with`: CallKit starts a video call);
//   - noise removal (Settings → Calls): `set_noise_removal {mode}` before
//     each join (noiseRemoval.ts), and `sew-voice://noise_removal` into the
//     call log (which model runs, why it stepped down, the stage's timing
//     and grace window, and the phone's capture: os/raw, its switches and
//     their pause).

const CMD = "plugin:sew-voice|";

type StatePayload = { state?: string; reason?: string };

/** The plugin's `ErrorInfo`: `{code, message?, detail?}`. `raw` keeps the
 *  server's own code (a DM call's `chat_unavailable`, `dm_not_found`, …),
 *  which the voice rooms' codes fold into `unknown`. */
export function joinError(err: unknown): { code: string; hint?: string; raw: string } {
  const e = err && typeof err === "object" ? (err as { code?: unknown; detail?: unknown }) : {};
  const code = typeof e.code === "string" ? e.code : "unknown";
  const detail = e.detail && typeof e.detail === "object" ? (e.detail as Record<string, unknown>) : null;
  const hint = typeof detail?.hint === "string" ? detail.hint : undefined;
  // Sew's `invalid_state` for a DM call still ending (K2 passes Sew's
  // error through in `details.sew`): the call is over, said as such.
  const raw = callNotActive(code, detail) ? "call_not_active" : code;
  return { code: nativeJoinErrorCode(code, detail), ...(hint ? { hint } : {}), raw };
}

/** Sew's `call_not_active`, as the code or a reason, Sew's own or inside
 *  K2's refusal (`details.sew`), in any case. */
export function callNotActive(code: string, detail: Record<string, unknown> | null): boolean {
  const is = (v: unknown) => typeof v === "string" && v.toLowerCase() === "call_not_active";
  const o = (v: unknown) => (v && typeof v === "object" ? (v as Record<string, unknown>) : null);
  const details = o(detail?.details);
  const sew = o(details?.sew);
  return is(code) || is(details?.reason) || is(sew?.code) || is(o(sew?.details)?.reason);
}

/** A DM call's ids once its native join is taken (Rust `voice.rs`
 *  `dm_call_ids`): K2's `vc_…` call record (leave) and Sew's call (cancel,
 *  ring again). Ids only. */
export type NativeDmCallIds = { room: string; dm: string; callId: string | null; sewCallId: string | null };

export function parseDmCallIds(v: unknown): NativeDmCallIds | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  if (typeof o.room !== "string" || typeof o.dm !== "string" || !o.dm) return null;
  return {
    room: o.room,
    dm: o.dm,
    callId: typeof o.callId === "string" && o.callId ? o.callId : null,
    sewCallId: typeof o.sewCallId === "string" && o.sewCallId ? o.sewCallId : null,
  };
}

/** Any join's K2 call id (`k2-voice://dm-call`: a voice room's has
 *  `dm: null`), with the room it is for. K2's `vc_…` only. */
export function parseJoinCallId(v: unknown): { room: string; callId: string } | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  if (typeof o.room !== "string" || !o.room) return null;
  return typeof o.callId === "string" && o.callId.startsWith("vc_") ? { room: o.room, callId: o.callId } : null;
}

/** The last join's DM call ids (`null`: a voice room, none, or no native engine). */
export async function readDmCallIds(): Promise<NativeDmCallIds | null> {
  if (!isIosWebView()) return null;
  try {
    return parseDmCallIds(await invoke<unknown>("voice_dm_call"));
  } catch {
    return null;
  }
}

/** Hear each DM call join's ids (`k2-voice://dm-call`). */
export function listenDmCallIds(fn: (ids: NativeDmCallIds | null) => void): () => void {
  if (!isIosWebView()) return () => {};
  let off: UnlistenFn | null = null;
  let stopped = false;
  void listen<unknown>("k2-voice://dm-call", ({ payload }) => fn(parseDmCallIds(payload))).then(
    (u) => {
      if (stopped) u();
      else off = u;
    },
    () => {}
  );
  return () => {
    stopped = true;
    off?.();
  };
}

/** Rust's `k2-voice://consent` sheet (voice.rs `consent_sheet`, its own
 *  camelCase JSON, not the plugin's): the notice's facts, which the page
 *  words as K2's own notice (K2 0.46.11). */
export function parseConsentSheet(body: unknown): ConsentSheet | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  if (typeof b.noticeVersion !== "number") return null;
  return {
    ask: b.ask === "join" ? "join" : "in_call",
    ...(typeof b.recordingId === "string" ? { recordingId: b.recordingId } : {}),
    noticeVersion: b.noticeVersion,
    startedByName: typeof b.startedByName === "string" && b.startedByName.trim() ? b.startedByName : null,
    required: b.required === true,
    audioKeepDays: typeof b.audioKeepDays === "number" && b.audioKeepDays >= 0 ? b.audioKeepDays : 0,
    appReaders: Array.isArray(b.appReaders) ? b.appReaders.filter((x): x is string => typeof x === "string") : [],
    agentReaders: b.agentReaders === true,
  };
}

/** One row of the plugin's roster (`Participant`, wire.rs). */
type Row = {
  is_self?: boolean;
  muted?: boolean;
  deafened?: boolean;
  server_muted?: boolean;
  server_deafened?: boolean;
  speak_denied?: boolean;
};

type Snapshot = {
  state?: string;
  reason?: string;
  target?: string;
  room?: string;
  participants?: Row[];
  has_video?: boolean;
};

/** Your own row's deafen and what a moderator (or a lost SPEAK) holds. */
export function selfFlags(me: Row): SelfFlags {
  return {
    deafened: me.deafened === true,
    muteLocked: me.server_muted === true || me.speak_denied === true,
    deafLocked: me.server_deafened === true,
  };
}

/** The plugin's `state` answer as the store reads it. */
export function parseSnapshot(snap: unknown, consent: unknown): EngineNow {
  const s = snap && typeof snap === "object" ? (snap as Snapshot) : {};
  const state =
    s.state === "connecting" || s.state === "connected" || s.state === "reconnecting" || s.state === "ended"
      ? s.state
      : s.state === "consent_required"
        ? "held"
        : "idle";
  const me = Array.isArray(s.participants) ? s.participants.find((p) => p?.is_self) : undefined;
  const flags = me ? selfFlags(me) : null;
  return {
    state,
    ...(typeof s.reason === "string" ? { reason: s.reason } : {}),
    ...(typeof s.target === "string" ? { serverId: s.target } : {}),
    ...(typeof s.room === "string" ? { roomId: s.room } : {}),
    muted: me?.muted === true || me?.deafened === true,
    consent: parseConsentSheet(consent),
    ...(s.has_video === true ? { video: true } : {}),
    ...(flags?.deafened ? { deafened: true } : {}),
    ...(flags?.muteLocked ? { muteLocked: true } : {}),
    ...(flags?.deafLocked ? { deafLocked: true } : {}),
  };
}

/** The camera permission as the plugin reports it. */
type CameraPermission = "granted" | "denied" | "prompt" | "unsupported";

/** Read the camera permission and, never asked, ask (iOS's prompt). Only
 *  from the person's own tap. The kit's own gate (`ensureCameraPermission`)
 *  does the same for the call screen's camera button. */
export async function askCamera(): Promise<CameraAsk> {
  let p: CameraPermission;
  try {
    p = await invoke<CameraPermission>(`${CMD}camera_permission`);
  } catch {
    // An older plugin: the join's camera says itself.
    return { ok: true };
  }
  if (p === "prompt") {
    try {
      p = await invoke<CameraPermission>(`${CMD}request_camera_permission`);
    } catch {
      p = "prompt";
    }
  }
  if (p === "granted" || p === "unsupported") return { ok: true };
  return { ok: false, code: p === "denied" ? "camera_permission_denied" : "camera_permission_not_determined" };
}

/** Rust's end reason when Sew refused the phone's device enrolment (voice.rs
 *  `DEVICE_ENROLMENT_REFUSED`: a 403, e.g. too many call devices on the
 *  account). The engine's own end then says `e2ee_refused`. */
export const DEVICE_ENROLMENT_REFUSED = "device_enrolment_refused";

/** The engine says `left` for any leave: K2's own (a held re-join nobody
 *  answered) has its reason in Rust. An `e2ee_refused` end whose device
 *  enrolment Sew refused says so (DEVICE_ENROLMENT_REFUSED). */
export async function endReason(reason: string | undefined): Promise<string | undefined> {
  if (reason !== "left" && reason !== "e2ee_refused") return reason;
  try {
    const why = await invoke<unknown>("voice_ended_why");
    if (typeof why !== "string" || !why) return reason;
    // The enrolment refusal only ever explains an e2ee_refused end; K2's
    // own leave only ever explains a `left`.
    if (reason === "e2ee_refused") return why === DEVICE_ENROLMENT_REFUSED ? why : reason;
    return why === DEVICE_ENROLMENT_REFUSED ? reason : why;
  } catch {
    return reason;
  }
}

/** "Send call log": the last call events (codes and times only) to the
 *  Share sheet as a text file. */
export async function shareCallLog(): Promise<ShareOutcome> {
  let text: string;
  try {
    text = await invoke<string>("voice_call_log");
  } catch {
    return "failed";
  }
  if (!text) return "failed";
  return shareOrSaveBytes(new TextEncoder().encode(text), `${APP_NAME} call log.txt`, "text/plain");
}

/** The fields the call log prints first, in this order (old logs read the
 *  same): the reasons and the phone's capture, the stage's timing (Sew
 *  0.10.4), then DeepFilterNet3's state and the grace window (Sew 0.11.1). */
const NOISE_KNOWN = [
  "reason",
  "model_reason",
  "step_downs",
  "phone_mode",
  "phone_mode_reason",
  "phone_mode_switches",
  "phone_mode_gap_ms",
  "step_down_reason",
  "last_step_down_ms_ago",
  "slowest_block_us",
  "blocks_over_budget",
  "in_grace",
  "capture_stage_strikes",
  "capture_stage_bypassed",
  "capture_stage_p99_us",
  "dfn3_state",
  "retry_in_ms",
  "grace_step_downs",
  "slowest_block_cpu_us",
  "p99_block_us",
  "p99_block_cpu_us",
  "capture_stage_clock",
  "capture_stage_max_wall_us",
  "capture_stage_preempted_over_budget",
  "capture_stage_starved",
  "capture_stage_grace",
  "capture_stage_grace_blocks",
  "capture_stage_grace_over_budget",
  "capture_stage_last_transient",
  "capture_stage_dsp_scheduling",
  "capture_stage_dsp_sched_requested",
  "capture_stage_dsp_sched_effective",
  "capture_stage_dsp_sched_fallback",
  "capture_stage_dsp_period_us",
  "capture_stage_dsp_computation_us",
  "capture_stage_dsp_constraint_us",
  "capture_stage_dsp_interval_deadline_us",
  "capture_stage_dsp_intervals",
] as const;

/** A field's value as the call log writes it: false, 0 and null too;
 *  objects and arrays as compact JSON. */
function noiseValue(v: unknown): string {
  if (v === null) return "null";
  if (typeof v === "object") {
    try {
      return JSON.stringify(v);
    } catch {
      return "unreadable";
    }
  }
  return String(v);
}

/** The noise removal state as call log codes: `noise standard standard dfn3`
 *  (mode, active, model), then every other field of the payload as
 *  `key:value`, false, 0 and null included: the known fields first in
 *  their order (`model_reason:budget step_downs:0 phone_mode:os …
 *  in_grace:false …`), then any other field by name, so nothing the plugin
 *  sends is dropped. */
export function noiseWords(s: NoiseRemovalState | null | undefined): string[] | null {
  if (!s || typeof s !== "object" || typeof s.mode !== "string") return null;
  const words = ["noise", s.mode, String(s.active ?? "")];
  const printed = new Set<string>(["mode", "active"]);
  if (typeof s.model === "string" && s.model) {
    words.push(s.model);
    printed.add("model");
  }
  const word = (key: string) => {
    if (printed.has(key) || !Object.prototype.hasOwnProperty.call(s, key) || s[key] === undefined) return;
    printed.add(key);
    words.push(`${key}:${noiseValue(s[key])}`);
  };
  for (const key of NOISE_KNOWN) word(key);
  for (const key of Object.keys(s).sort()) word(key);
  return words;
}

function noteNoise(s: NoiseRemovalState | null | undefined): void {
  const words = noiseWords(s);
  if (words) void invoke("voice_note", { words }).catch(() => {});
}

export function sewVoiceEngine(): PhoneVoiceEngine {
  let events: EngineEvents | null = null;
  let listening: Promise<UnlistenFn[]> | null = null;

  function follow(): Promise<UnlistenFn[]> {
    listening ??= Promise.all([
      listen<StatePayload>("sew-voice://state", ({ payload }) => {
        onPluginState(payload);
        const s = payload?.state;
        if (s === "connecting" || s === "connected" || s === "reconnecting") events?.onState(s);
        else if (s === "consent_required") events?.onState("held");
        else if (s === "ended") {
          const e = events;
          void endReason(payload.reason).then((why) => e?.onState("ended", why));
        }
      }),
      listen<unknown>("k2-voice://consent", ({ payload }) => events?.onConsent?.(parseConsentSheet(payload))),
      listen<unknown>("k2-voice://video", ({ payload }) => events?.onVideo?.(payload === true)),
      // Record and Stop (K2 0.46.11): callRecording.ts follows these.
      listen<unknown>("sew-voice://recording", ({ payload }) => onRecordingEvent(payload)),
      listen<unknown>("sew-voice://recording_controls", ({ payload }) => onRecordingControls(payload)),
      listen<NoiseRemovalState>("sew-voice://noise_removal", ({ payload }) => noteNoise(payload)),
      // Each join's (and re-join's) K2 call id: for session/leave.
      listen<unknown>("k2-voice://dm-call", ({ payload }) => {
        const ids = parseJoinCallId(payload);
        if (ids) events?.onCallId?.(ids.room, ids.callId);
      }),
      listen<Row[]>("sew-voice://participants", ({ payload }) => {
        onPluginParticipants(payload);
        const me = Array.isArray(payload) ? payload.find((p) => p?.is_self) : undefined;
        if (me) events?.onSelfMute?.(me.muted === true || me.deafened === true, selfFlags(me));
      }),
    ]);
    return listening;
  }

  return {
    available: true,
    drivesSystemCall: true,
    cameraJoin: true,
    async join(serverId, roomId, e, options) {
      events = e;
      await follow();
      // The person's choice, set before the call starts (a call that starts
      // in Off opens the microphone raw from the start, so it opens once).
      noteNoise(await applyNoiseRemoval());
      try {
        if (options?.camera) await invoke("voice_join_camera", { target: serverId, room: roomId });
        else await invoke(`${CMD}join`, { target: serverId, room: roomId });
      } catch (err) {
        throw joinError(err);
      }
    },
    cameraPermission: askCamera,
    async callId() {
      try {
        return parseJoinCallId(await invoke<unknown>("voice_dm_call"));
      } catch {
        return null;
      }
    },
    async leave() {
      await invoke(`${CMD}leave`).catch(() => {});
    },
    setMuted(muted) {
      void invoke(`${CMD}mute`, { muted }).catch(() => {});
    },
    setDeafened(deafened, muted) {
      void invoke(`${CMD}mute`, muted === undefined ? { deafened } : { muted, deafened }).catch(() => {});
    },
    async consent(granted, noticeVersion) {
      await invoke(`${CMD}consent`, { granted, notice_version: noticeVersion });
    },
    // Rust hears the system call itself.
    system: () => {},
    async resync(e) {
      events = e;
      await follow();
      try {
        const [snap, consent] = await Promise.all([invoke(`${CMD}state`), invoke("voice_consent")]);
        const now = parseSnapshot(snap, consent);
        return now.state === "ended" ? { ...now, reason: await endReason(now.reason) } : now;
      } catch {
        return null;
      }
    },
  };
}

/** This build's engine, where it has one. */
export function phoneVoiceEngine(): PhoneVoiceEngine | null {
  return isIosWebView() ? sewVoiceEngine() : null;
}
