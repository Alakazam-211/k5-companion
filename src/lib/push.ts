import { invoke, addPluginListener } from "@tauri-apps/api/core";
import { netFetch as tauriFetch } from "./netStats";
import { load } from "@tauri-apps/plugin-store";
import { cliAuthHeaders } from "../api/cliAuth";
import { FEATURE_THREAD_PUSH, getBootStatus } from "../api/client";
import { bootInfoFor, scopeFor, versionAtLeast, type ServerScope } from "../api/scope";
import { sharedAgentOfAddr, sharedPushAgent } from "../api/shared";
import { useMultiServerPrefs } from "../zen/multi/prefs";
import { PHONE_FLOOR } from "../zen/multi/rowStatus";
import { withServerParam } from "../zen/room/serverRef";
import { openApproval } from "../zen/approvals";
import { scopedFetch } from "../api/scopedFetch";
import {
  onServerLeave,
  serverHostKey,
  useServersStore,
  type ServerEntry,
} from "../stores/servers";
import { connectServer } from "./revive";
import { parseHomeAddress, selectedHome, useHomesStore } from "../zen/homes";
import { entryMatchesHomeHost } from "../zen/homeServerIds";
import { zenProjectPath, zenTicketPath } from "../zen/terminalJump";
import { pushAvailability, pushIsAvailable } from "./pushAvailability";
import { routeCallTap } from "../zen/calls/dmCall";
import { HOME_CHAT_PUSH_KIND, homeChatTapTarget, noteHomeChatPushArrived } from "./homeChatPush";
import type { HomeChatTarget } from "../zen/homeChat/homeChatModel";
import type { PushNavigate } from "../zen/pushReturn";
import { pickAliasedServer, sameHostedBox, sealedPushServer, serversForPush } from "./hostedZones";
import { badgeKeyFromReply, learnBadgeKey, normalizeBadgeKey, readBadgeKeys } from "./badgeKeys";
import {
  FEATURE_PUSH_ENVIRONMENT,
  FEATURE_PUSH_PREVIEWS,
  parseRegisterReply,
  previewsPref,
  usePushPreviewsStore,
} from "../stores/pushPreviews";
import {
  FEATURE_PUSH_E2E,
  FEATURE_PUSH_E2E_V2,
  e2eCapablePlatform,
  e2eField,
  e2eForget,
  e2eKey,
  e2eLabel,
  e2eSetEnforce,
  parseE2eReply,
  readBook,
  rotationDue,
  writeBook,
} from "./pushE2e";
import { VOIP_TOKEN_FIELD, isFieldRefusal, readVoipToken } from "./voipPush";
import { loadCallRing } from "../zen/calls/callRing";

// Push glue — Companion C6 (prd-companion-v2 §4). Talks to the local
// `tauri-plugin-k2-push` plugin and the daemon's `/cli/push/*` routes.
//
// DORMANT-FIRST: in today's builds (no aps-environment entitlement, no
// google-services.json) `pushIsAvailable()` is false and every other
// export is a silent no-op — the Settings toggle shows "Not available
// in this build" and nothing here can throw into a caller, prompt, or
// block the connect flow.
//
// Registration contract (daemon push_routes.rs): POST
// `/cli/push/register-device` `{deviceId, platform:"apns"|"fcm", token}`
// upserted by a STABLE deviceId — generated once, persisted in
// plugin-store `push.json` — and re-sent on every app launch, which
// absorbs APNs/FCM token rotation for free. `unregister-device`
// `{deviceId}` on toggle-off (blind; removing a gone device is a no-op).
//
// Optional register-device fields, each sent ONLY to a server whose
// `/boot-status` lists its key (an older daemon may reject an unknown
// field; see `registrationBody`):
//   - `previews` (K2 0.46.1 `push-previews-v1`): this phone's "Show
//     message previews" pref for that server (stores/pushPreviews). The
//     reply's `previews` / `previewsAllowed` are recorded there.
//   - `environment` (`push-environment-v1`): the APNs environment this
//     build's token belongs to, from the app's `aps_environment` command.
//
// One more goes to every server on EVERY APNs registration, without a
// feature key: `voipToken` (./voipPush `VOIP_TOKEN_FIELD`, K2 0.46.17), the
// DM call ring by VoIP push. PushKit's token, or `""` while there is none
// (that clears the server's: leaving the field out would too, so it is
// never left out on a build that has the native ring). Never on FCM. A
// daemon that answers 400 / 422 to it gets the registration again without.
// Settings → Calls → "Ring for incoming calls" Off sends `""` too: the
// server then holds no VoIP token, so no ring reaches CallKit, and the call
// comes as the alert push alone (which the NSE delivers quietly, still with
// Accept / Decline). Turning it back on sends the token again; each change
// re-registers at once (callRing.ts → `reregisterAllSignedIn`).
//
// The register reply and `GET /cli/push/device` (K2 0.46.1) also carry
// this login's `badgeKey` (stable per person per server); it is learned
// into `./badgeKeys` (badge-totals key, tap routing).

const PLUGIN = "k2-push";
const STORE_FILE = "push.json";

export interface TapPayload {
  /** `"ticket"` (daemon since 2026-07-23), legacy `"feedback"`, or
   *  `"project"`. */
  kind?: string;
  /** The ticket id. The daemon sends `feedbackId` (k2-core
   *  `push/mod.rs` `PushEvent::data`); `ticketId` / `id` are accepted
   *  too in case the wire key is renamed later. */
  feedbackId?: string;
  ticketId?: string;
  id?: string;
  groupId?: string;
  /** The tunnel label of the server that sent the push. K2's relay
   *  overwrites it with the label it authenticated, so it is trusted. */
  subdomain?: string;
  /** The box's full host (`<label>.<zone>`), next to `subdomain`, if a
   *  relay adds it (none does today). When valid it picks the saved
   *  servers at exactly that host, else under the same label in another
   *  hosted zone (`lib/hostedZones` `serversForPush`). */
  fqdn?: string;
  /** Thread pushes (K2 0.45.5 `thread-push-v1`). All values are strings.
   *  `instanceId` is daemon-chosen: a tiebreaker only, never a match. */
  instanceId?: string;
  addr?: string;
  conversationId?: string;
  seq?: string;
  projectId?: string;
  agentName?: string;
  msgKind?: string;
  count?: string;
  /** The recipient's person key (TP28): `"owner"` or a Connect username.
   *  Picks between saved accounts on the same host (`matchTapServer`).
   *  Older daemons; K2 0.46.1 sends `badgeKey` instead by default. */
  principal?: string;
  /** K2 0.46.1: the recipient's opaque key, stable per person per server
   *  (`./badgeKeys`). Picks between saved accounts on the same host, ahead
   *  of `instanceId` / `principal`. */
  badgeKey?: string;
  /** Communication Notifications (read by the iOS Notification Service
   *  Extension, not by tap routing): hash of the agent's current avatar,
   *  and the agent's colour (hex) for the initials fallback. */
  avatarRev?: string;
  agentColor?: string;
  /** DM calls (K2 0.46.13 `call`): Sew's call id and the call's state
   *  (`ringing|missed|ended|answered`); `conversationId` is the DM. */
  callId?: string;
  callState?: string;
  /** The saved server whose key opened a sealed push, and that key's id
   *  (K2PushSealed; `sealedPushServer`). */
  k2ServerId?: string;
  k2KeyId?: string;
  /** A call notification's title (the caller) and button (`accept`, or a
   *  `decline` the native side couldn't send). */
  title?: string;
  action?: string;
  /** Signed approvals (K2 S1): `"1"` on an approval request's push, with
   *  `requestId` (`ap_` + 16 hex). The tap opens the Thread, then the
   *  phone's native approval screen for that request. The push's own text
   *  is generic; nothing is approved from the notification. */
  approval?: string;
  requestId?: string;
  /** Home chat (K2 0.46.16 push kind `home_chat`): `conversationId` is the
   *  DM or channel, `convKind` `dm` | `channel`; the sender's ext and name
   *  (the DM's other person) and the channel's name. The generic lane has
   *  none of these (a tap opens Home). */
  convKind?: string;
  messageId?: string;
  reason?: string;
  senderExt?: string;
  senderName?: string;
  channelName?: string;
  passive?: string;
}

// ─── Availability (session-cached probe; see ./pushAvailability) ───

export { pushAvailability, pushIsAvailable };

// ─── Persisted state (deviceId + the Settings toggle) ───

async function pushStore() {
  return load(STORE_FILE, { defaults: {} });
}

/** Stable device identity for the daemon's upsert key: a UUID minted
 *  once per install and persisted in plugin-store. */
export async function getDeviceId(): Promise<string> {
  const store = await pushStore();
  const existing = await store.get<string>("deviceId");
  if (existing) return existing;
  const id = globalThis.crypto?.randomUUID?.() ?? `d-${Date.now().toString(36)}`;
  await store.set("deviceId", id);
  await store.save();
  return id;
}

/** The stored Settings toggle: true / false once the person (or the
 *  onboarding prompt's yes) set it, null when never set. */
export async function getPushPref(): Promise<boolean | null> {
  try {
    const store = await pushStore();
    const v = await store.get<boolean>("enabled");
    return typeof v === "boolean" ? v : null;
  } catch {
    return null;
  }
}

/** Whether push is on for this device (what the Settings switch shows).
 *  The stored choice when there is one (an explicit off is kept). Never
 *  set, it is ON by default (4.3.0), which takes effect once the OS allows
 *  notifications: until then nothing registers and nothing prompts (see
 *  `deviceRegistration`), so the switch shows off, and turning it on
 *  asks iOS. */
export async function getPushEnabled(): Promise<boolean> {
  const pref = await getPushPref();
  if (pref !== null) return pref;
  return osAllowsNotifications(await notificationState());
}

export async function setPushEnabled(enabled: boolean): Promise<void> {
  const store = await pushStore();
  await store.set("enabled", enabled);
  await store.save();
}

// ─── OS notification permission (never prompts, except `requestPushPermission`) ───

/** The OS notification permission (iOS `UNAuthorizationStatus`).
 *  "unknown" when the native side can't say: Android (no `notificationOp`),
 *  the browser, an older native build. */
export type NotificationState =
  | "notDetermined"
  | "denied"
  | "authorized"
  | "provisional"
  | "ephemeral"
  | "unknown";

const KNOWN_STATES = new Set(["notDetermined", "denied", "authorized", "provisional", "ephemeral"]);

/** The OS lets this app notify (no prompt needed). */
export function osAllowsNotifications(state: NotificationState): boolean {
  return state === "authorized" || state === "provisional" || state === "ephemeral";
}

/** Read the OS notification permission without prompting. Never throws. */
export async function notificationState(): Promise<NotificationState> {
  try {
    const r = await invoke<{ state?: unknown }>(`plugin:${PLUGIN}|notification_op`, { op: "state" });
    const s = r?.state;
    return typeof s === "string" && KNOWN_STATES.has(s) ? (s as NotificationState) : "unknown";
  } catch {
    return "unknown";
  }
}

/** The system notification alert (shows at most once per install; after
 *  that it answers the current permission). True when granted. Never
 *  throws. */
export async function requestPushPermission(): Promise<boolean> {
  try {
    const r = await invoke<{ granted: boolean }>(`plugin:${PLUGIN}|request_permission`);
    return !!r?.granted;
  } catch {
    return false;
  }
}

/** Open this app's notification settings in iOS Settings (once iOS says
 *  denied, the system alert can't show again). False when it couldn't. */
export async function openNotificationSettings(): Promise<boolean> {
  try {
    const r = await invoke<{ ok?: boolean }>(`plugin:${PLUGIN}|notification_op`, { op: "openSettings" });
    return r?.ok !== false;
  } catch {
    return false;
  }
}

// ─── Daemon calls (same Bearer transport as api/client.ts) ───

/** POST on `scope`'s server only (MS32: its own token, never another's).
 *  No revive: push is best-effort and must not move recovery state. */
async function postPush(
  scope: ServerScope,
  path: string,
  body: Record<string, unknown>
): Promise<string> {
  if (!scope.token()) throw new Error("no session token");
  const res = await scopedFetch(scope, path, {
    method: "POST",
    body: JSON.stringify(body),
    revive: false,
  });
  if (!res.ok) throw new Error(`${path} -> ${res.status}`);
  return res.text;
}

/** POST with credentials captured BEFORE the store drops them (a server
 *  being removed or signed out of — its scope no longer answers). */
async function postWithCaptured(
  server: ServerEntry,
  token: string,
  path: string,
  body: Record<string, string>
): Promise<void> {
  if (!token) throw new Error("no session token");
  const res = await tauriFetch(`${server.url.replace(/\/+$/, "")}${path}`, {
    method: "POST",
    headers: cliAuthHeaders(token),
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${path} -> ${res.status}`);
}

// ─── Register / unregister ───

type DeviceReg = { deviceId: string; platform: string; token: string };

/** Gates: plugin available AND the push preference on → request
 *  permission (the OS prompts at most once; a denial just ends here) →
 *  vendor token. Null when any gate says no.
 *
 *  A preference that is only on by default (never set) never brings up
 *  the system alert cold: it registers only once the OS already allows
 *  notifications. Asking is the onboarding prompt's job (pushOnboard.ts),
 *  whose yes stores the preference; so does the Settings toggle. */
async function deviceRegistration(): Promise<DeviceReg | null> {
  if (!(await pushIsAvailable())) return null;
  const pref = await getPushPref();
  if (pref === false) return null;
  if (pref === null && !osAllowsNotifications(await notificationState())) return null;
  const perm = await invoke<{ granted: boolean }>(`plugin:${PLUGIN}|request_permission`);
  if (!perm.granted) return null;
  const tok = await invoke<{ token: string; platform: string }>(`plugin:${PLUGIN}|get_token`);
  return { deviceId: await getDeviceId(), platform: tok.platform, token: tok.token };
}

let apsEnv: Promise<string | null> | null = null;

/** `"production"` (Release / App Store / TestFlight) or `"development"`
 *  (Xcode Debug), from the app's `aps_environment` command; null when
 *  the command is missing or answers anything else. Read once. */
function apsEnvironment(): Promise<string | null> {
  apsEnv ??= invoke<unknown>("aps_environment")
    .then((v) => (v === "production" || v === "development" ? v : null))
    .catch(() => null);
  return apsEnv;
}

/** The register-device body for one server: the device registration,
 *  plus `previews` when that server lists `push-previews-v1` and
 *  `environment` (APNs only) when it lists `push-environment-v1`. An
 *  unreadable boot-status adds neither. */
export async function registrationBody(
  scope: ServerScope,
  reg: DeviceReg
): Promise<Record<string, unknown>> {
  const body: Record<string, unknown> = { ...reg };
  const boot = await getBootStatus(scope).catch(() => null);
  const features = boot?.features ?? [];
  if (features.includes(FEATURE_PUSH_PREVIEWS)) body.previews = previewsPref(scope.id);
  if (features.includes(FEATURE_PUSH_ENVIRONMENT) && reg.platform === "apns") {
    const env = await apsEnvironment();
    if (env) body.environment = env;
  }
  if (reg.platform === "apns") {
    const voip = await readVoipToken();
    if (voip !== null) body[VOIP_TOKEN_FIELD] = loadCallRing() ? voip : "";
  }
  return body;
}

/** register-device; a refusal of a body carrying `voipToken` (an older
 *  daemon that rejects fields it doesn't know) is sent again without it.
 *  The next registration tries the field again (K2: on every register). */
async function postRegistration(scope: ServerScope, body: Record<string, unknown>): Promise<string> {
  try {
    return await postPush(scope, "/cli/push/register-device", body);
  } catch (e) {
    if (!(VOIP_TOKEN_FIELD in body) || !isFieldRefusal(e)) throw e;
    delete body[VOIP_TOKEN_FIELD];
    return postPush(scope, "/cli/push/register-device", body);
  }
}

/** Remember a reply's `badgeKey` for a server that is still saved. */
function learnFromReply(serverId: string, text: unknown): void {
  const key = badgeKeyFromReply(text);
  if (!key || !useServersStore.getState().servers.some((x) => x.id === serverId)) return;
  learnBadgeKey(serverId, key);
}

/** Register on one server; null when it took it, else the error. The
 *  reply's previews fields are recorded (stores/pushPreviews), and its
 *  `badgeKey` learned (./badgeKeys). */
async function registerOn(scope: ServerScope, reg: DeviceReg): Promise<string | null> {
  try {
    // The active server registers at launch, often before its boot-status
    // is known; without it, it would look like a server without sealed
    // push and get the install-wide row back next to its sealed one, so
    // every alert arrived twice (owner 2026-10-29). Learn it first.
    if (reg.platform === "apns" && e2eCapablePlatform() && !bootInfoFor(scope.id)) {
      await getBootStatus(scope).catch(() => null);
    }
    const sealed = await sealedRegistration(scope, reg);
    let plain = reg;
    if (sealed) {
      // Remembered before the POST: a kill between the reply and the
      // bookkeeping must not leave the next offline launch thinking this
      // server was never sealed.
      await writeBook((b) => {
        b.devices[scope.id] = sealed.deviceId;
      });
    } else {
      // An unreadable book is not "never sealed": skip, retry later.
      const migratedId = (await readBook({ strict: true })).devices[scope.id];
      if (migratedId) {
        // Sealed here before. Features still unknown: try again later
        // rather than register the install-wide id. Known and no longer
        // sealed (an older server, no key): keep the one per-server row.
        if (bootInfoFor(scope.id)?.features == null) return "server features unknown";
        plain = { ...reg, deviceId: migratedId };
      }
    }
    const body = await registrationBody(scope, sealed ? { ...reg, deviceId: sealed.deviceId } : plain);
    if (sealed) body.e2e = sealed.field;
    const text = await postRegistration(scope, body);
    if (sealed) await noteSealedReply(scope, reg, sealed, text);
    learnFromReply(scope.id, text);
    const sent = typeof body.previews === "boolean" ? body.previews : undefined;
    usePushPreviewsStore.getState().noteReply(scope.id, sent, parseRegisterReply(text));
    return null;
  } catch (e) {
    // Push is best-effort; the next foreground/launch/connect retries.
    console.warn("[push] register skipped:", e);
    return e instanceof Error ? e.message : String(e);
  }
}

type Sealed = { deviceId: string; label: string; field: Record<string, unknown>; rotated: boolean };

/** K2 0.46.3 `push-e2e-v1` (iOS, direct path): this server's per-server
 *  deviceId and `e2e` key, or null for today's registration. */
async function sealedRegistration(scope: ServerScope, reg: DeviceReg): Promise<Sealed | null> {
  if (reg.platform !== "apns" || !e2eCapablePlatform() || !scope.supports(FEATURE_PUSH_E2E)) return null;
  let url = "";
  try {
    url = scope.httpBase();
  } catch {
    return null;
  }
  const label = e2eLabel(url, bootInfoFor(scope.id)?.publicHost ?? null);
  if (!label) return null;
  const book = await readBook();
  const rotate = !!book.rotate[scope.id];
  const key = await e2eKey(scope.id, label, rotate);
  if (!key) return null;
  const v = scope.supports(FEATURE_PUSH_E2E_V2) ? 2 : 1;
  return { deviceId: key.deviceId, label, field: e2eField(key, v), rotated: rotate };
}

/** After a sealed registration: the install-wide row goes, the
 *  per-server id is remembered, `enforce` reaches the extension, and a
 *  due rotation is queued for the next registration. The server counts as
 *  migrated only once the old row is gone (removed, or already unknown):
 *  a failed removal is tried again on the next registration. Left behind,
 *  that row shares this phone's push token and every alert arrives twice,
 *  once sealed and once legacy (owner 2026-10-29). */
async function noteSealedReply(scope: ServerScope, reg: DeviceReg, sealed: Sealed, text: string): Promise<void> {
  const reply = parseE2eReply(text);
  const book = await readBook();
  let oldGone = !!book.migrated[scope.id] || reg.deviceId === sealed.deviceId;
  if (!oldGone) {
    try {
      await postPush(scope, "/cli/push/unregister-device", { deviceId: reg.deviceId });
      oldGone = true;
    } catch (e) {
      // A daemon answers an unknown id with 200 `removed:false` (already
      // gone, or not ours to remove): that counts as done above. A 404
      // means a daemon too old to have the route: nothing to remove.
      oldGone = e instanceof Error && /-> 404$/.test(e.message);
      if (!oldGone) console.warn("[push] old device row not removed (retried next registration):", e);
    }
  }
  await e2eSetEnforce(sealed.label, !!reply?.enforce);
  const due = rotationDue(reply, Date.now() / 1000);
  await writeBook((b) => {
    b.devices[scope.id] = sealed.deviceId;
    if (oldGone) b.migrated[scope.id] = true;
    if (due && !sealed.rotated) b.rotate[scope.id] = true;
    else delete b.rotate[scope.id];
  });
}

/** The deviceId this phone is registered under on `serverId`. */
async function deviceIdOn(serverId: string): Promise<string> {
  return (await readBook()).devices[serverId] || (await getDeviceId());
}

/** True when the server took the registration. */
async function registerWith(scope: ServerScope, reg: DeviceReg): Promise<boolean> {
  return (await registerOn(scope, reg)) === null;
}

const previewGens = new Map<string, number>();

/** Server settings → "Show message previews": save the pref at once
 *  (optimistic), then re-register with that server only. On a failure
 *  the pref goes back and the row shows an error. With no registration
 *  on this phone (push off, permission denied, a dormant build) the pref
 *  is just saved; the next registration carries it. True when saved. */
export async function setServerPreviews(serverId: string, on: boolean): Promise<boolean> {
  const store = usePushPreviewsStore.getState();
  const before = previewsPref(serverId);
  const gen = (previewGens.get(serverId) ?? 0) + 1;
  previewGens.set(serverId, gen);
  store.setPref(serverId, on);
  store.setError(serverId, null);
  let error: string | null = null;
  try {
    const reg = await deviceRegistration();
    if (reg) error = await registerOn(scopeFor(serverId), reg);
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  // A newer toggle owns the row now.
  if (previewGens.get(serverId) !== gen) return !error;
  if (error) {
    store.setPref(serverId, before);
    store.setError(serverId, "Could not save. Try again.");
    return false;
  }
  return true;
}

/** Server settings opened: read this device's stored previews choice and
 *  the owner's switch back from the server (`GET /cli/push/device`, K2
 *  0.46.1 `push-previews-v1`). Quiet on any failure (404 = this device
 *  is not registered there yet). Skipped while a toggle is in flight. */
export async function readBackPreviews(serverId: string): Promise<void> {
  try {
    const store = usePushPreviewsStore.getState();
    if (!(await store.probe(serverId))) return;
    const scope = scopeFor(serverId);
    if (!scope.token()) return;
    const gen = previewGens.get(serverId) ?? 0;
    const res = await scopedFetch(scope, "/cli/push/device", {
      query: { deviceId: await deviceIdOn(serverId) },
      revive: false,
    });
    if (!res.ok) return;
    learnFromReply(serverId, res.text);
    if ((previewGens.get(serverId) ?? 0) !== gen) return;
    store.noteReadBack(serverId, parseRegisterReply(res.text));
  } catch (e) {
    console.warn("[push] previews read-back skipped:", e);
  }
}

/** Register this device on one server (upsert by stable deviceId).
 *  Never throws. */
export async function ensureRegistered(scope: ServerScope): Promise<void> {
  try {
    const reg = await deviceRegistration();
    if (reg) await registerWith(scope, reg);
  } catch (e) {
    console.warn("[push] register skipped:", e);
  }
}

/** The servers this device registers on: the ACTIVE one (as before) plus
 *  every other signed-in server that advertises `thread-push-v1` — an
 *  older server's pushes carry no `subdomain`, so a tap could not find
 *  its way back to it. */
export async function registrationTargets(): Promise<ServerEntry[]> {
  return (await sortTargets()).targets;
}

/** `registrationTargets` (of `only`, when given), plus the signed-in
 *  servers that could not be checked (boot-status unreadable: offline,
 *  tunnel timeout; misses to retry) and those that answered without the
 *  feature (`skipped`). */
async function sortTargets(
  only: ReadonlySet<string> | null = null
): Promise<{ targets: ServerEntry[]; unknownIds: string[]; skipped: string[] }> {
  const s = useServersStore.getState();
  const signedIn = s.servers.filter((x) => s.tokens[x.id] && (!only || only.has(x.id)));
  const keep = await Promise.all(
    signedIn.map(async (x): Promise<boolean | null> => {
      if (x.id === s.activeServerId) return true;
      const b = await getBootStatus(scopeFor(x.id)).catch(() => null);
      // Unknown (unreachable, or a stranger's view with nothing cached)
      // is a miss to retry, not "unsupported".
      if (!b || b.featuresKnown === false) return null;
      return b.features.includes(FEATURE_THREAD_PUSH);
    })
  );
  return {
    targets: signedIn.filter((_, i) => keep[i] === true),
    unknownIds: signedIn.filter((_, i) => keep[i] === null).map((x) => x.id),
    skipped: signedIn.filter((_, i) => keep[i] === false).map((x) => x.id),
  };
}

/** Re-register on foreground at most this often on a server that took it
 *  (or answered without `thread-push-v1`). */
export const PUSH_REREGISTER_MS = 30 * 60_000;
/** A server whose register (or boot-status read) failed: the foreground
 *  retries THAT server after these pauses (the last repeats), never the
 *  ones that took it. One flaky server no longer re-registers everywhere
 *  on every foreground. */
export const PUSH_RETRY_MS = [2 * 60_000, 10 * 60_000, 30 * 60_000] as const;

let allRun: Promise<void> | null = null;
/** Per server: the last run's time, and the misses in a row (0: took it). */
const regMarks = new Map<string, { at: number; misses: number }>();

function markRegistration(id: string, ok: boolean, now: number): void {
  regMarks.set(id, { at: now, misses: ok ? 0 : (regMarks.get(id)?.misses ?? 0) + 1 });
}

/** When the foreground may register on this server again. */
function registrationDueAt(m: { at: number; misses: number }): number {
  if (m.misses === 0) return m.at + PUSH_REREGISTER_MS;
  return m.at + PUSH_RETRY_MS[Math.min(m.misses, PUSH_RETRY_MS.length) - 1];
}

/** One registration run, on every signed-in server or only `only`.
 *  Concurrent calls share one run. Never throws. */
function runRegistration(only: ReadonlySet<string> | null): Promise<void> {
  allRun ??= (async () => {
    try {
      const reg = await deviceRegistration();
      if (!reg) return;
      // A server whose boot-status could not be read (tunnel down) is not
      // a target this time; count it as missed so a later foreground tries
      // it again (on its backoff) instead of waiting out the throttle.
      const { targets, unknownIds, skipped } = await sortTargets(only);
      const ok = await Promise.all(targets.map((x) => registerWith(scopeFor(x.id), reg)));
      const now = Date.now();
      targets.forEach((x, i) => markRegistration(x.id, ok[i], now));
      for (const id of unknownIds) markRegistration(id, false, now);
      for (const id of skipped) markRegistration(id, true, now);
    } catch (e) {
      const now = Date.now();
      const s = useServersStore.getState();
      for (const x of s.servers) if (s.tokens[x.id] && (!only || only.has(x.id))) markRegistration(x.id, false, now);
      console.warn("[push] register skipped:", e);
    } finally {
      allRun = null;
    }
  })();
  return allRun;
}

/** Register on every signed-in server (see `registrationTargets`): on
 *  launch, foreground, server switch, after a login, and when the toggle
 *  turns on. Concurrent calls share one run. Never throws. */
export function registerAllSignedIn(): Promise<void> {
  return runRegistration(null);
}

/** Register everywhere again now, after any run already going (one that
 *  started before a change would send the old body). Never throws. */
export async function reregisterAllSignedIn(): Promise<void> {
  const running = allRun;
  if (running) await running;
  await registerAllSignedIn();
}

/** Foreground re-register: a registration missed at launch (a server
 *  offline, a tunnel timeout) heals on a later foreground. Only the servers
 *  due go: one that took it after PUSH_REREGISTER_MS, one that missed on
 *  its PUSH_RETRY_MS backoff, one never run yet at once. Null: none due. */
export function registerOnForeground(now = Date.now()): Promise<void> | null {
  const s = useServersStore.getState();
  const signedIn = s.servers.filter((x) => s.tokens[x.id]).map((x) => x.id);
  const due = signedIn.filter((id) => {
    const m = regMarks.get(id);
    return !m || now >= registrationDueAt(m);
  });
  if (!due.length) return null;
  if (due.length === signedIn.length) return registerAllSignedIn();
  return runRegistration(new Set(due));
}

/** Test hook: forget the throttle state. */
export function resetPushRegisterState(): void {
  allRun = null;
  apsEnv = null;
  previewGens.clear();
  regMarks.clear();
}

/** Register now, again on foreground (throttled; see
 *  `registerOnForeground`), and whenever a server gains a new session
 *  token (any login or revive). Returns the unsubscribe. */
export function watchPushRegistrations(): () => void {
  void registerAllSignedIn();
  const onVisible = () => {
    if (document.visibilityState === "visible") void registerOnForeground();
  };
  const doc = typeof document === "undefined" ? null : document;
  doc?.addEventListener("visibilitychange", onVisible);
  let prev = useServersStore.getState().tokens;
  const stopTokens = useServersStore.subscribe((state) => {
    if (state.tokens === prev) return;
    const before = prev;
    prev = state.tokens;
    // A session that ended (expired, revoked) takes its registration along.
    for (const x of state.servers) {
      if (before[x.id] && !state.tokens[x.id]) void registerAgainOn(twinsOf(x));
    }
    const changed = state.servers.filter(
      (x) => state.tokens[x.id] && state.tokens[x.id] !== before[x.id]
    );
    if (!changed.length) return;
    void (async () => {
      try {
        const reg = await deviceRegistration();
        if (!reg) return;
        const targets = new Set((await registrationTargets()).map((x) => x.id));
        await Promise.all(
          changed.filter((x) => targets.has(x.id)).map((x) => registerWith(scopeFor(x.id), reg))
        );
      } catch (e) {
        console.warn("[push] register skipped:", e);
      }
    })();
  });
  return () => {
    doc?.removeEventListener("visibilitychange", onVisible);
    stopTokens();
  };
}

/** The other saved servers that are the same box as `server` (one box saved
 *  under two addresses): the same `/boot-status` serverId when both are
 *  known, else the same label in the hosted zones. */
function twinsOf(server: ServerEntry): string[] {
  try {
    const box = bootInfoFor(server.id)?.serverId ?? null;
    const host = serverHostKey(server);
    return useServersStore
      .getState()
      .servers.filter((x) => {
        if (x.id === server.id) return false;
        const other = bootInfoFor(x.id)?.serverId ?? null;
        return box && other ? box === other : sameHostedBox(serverHostKey(x), host);
      })
      .map((x) => x.id);
  } catch {
    return [];
  }
}

/** Register again on `ids` now, those still signed in. A box keeps ONE
 *  registration per push token and person, the last one made: when the
 *  entry holding it goes, the box's other entry has none, and stays silent
 *  until it registers again. Never throws. */
async function registerAgainOn(ids: readonly string[]): Promise<void> {
  if (!ids.length) return;
  // A run already going may have registered before the row went.
  while (allRun) await allRun;
  const { tokens } = useServersStore.getState();
  const left = ids.filter((id) => tokens[id]);
  if (left.length) await runRegistration(new Set(left));
}

/** Toggle-off: remove this device from a server's registry (blind). */
export async function unregister(scope: ServerScope): Promise<void> {
  try {
    const deviceId = await deviceIdOn(scope.id);
    await postPush(scope, "/cli/push/unregister-device", { deviceId });
  } catch (e) {
    console.warn("[push] unregister skipped:", e);
  }
}

/** Toggle-off hygiene: any saved server we still hold a session for may
 *  know this device — unregister from all of them. */
export async function unregisterAll(): Promise<void> {
  const s = useServersStore.getState();
  await Promise.all(
    s.servers.filter((x) => s.tokens[x.id]).map((x) => unregister(scopeFor(x.id)))
  );
}

/** The owner's Q8: removing or signing out of a server unregisters this device
 *  from it first, with the token captured before the store drops it.
 *  Blind and best-effort; a dormant build does nothing. */
export async function unregisterLeaving(server: ServerEntry, token: string): Promise<void> {
  // Read now: the store drops this server right after this call.
  const twins = twinsOf(server);
  try {
    if (!(await pushIsAvailable())) return;
    const shared = await getDeviceId();
    const own = (await readBook()).devices[server.id];
    for (const deviceId of own && own !== shared ? [own, shared] : [shared]) {
      await postWithCaptured(server, token, "/cli/push/unregister-device", { deviceId }).catch((e) =>
        console.warn("[push] unregister skipped:", e)
      );
    }
  } catch (e) {
    console.warn("[push] unregister skipped:", e);
  } finally {
    // Sealed-push keys for this server go with the login (prd §7.4).
    await e2eForget(server.id);
    await writeBook((b) => {
      delete b.devices[server.id];
      delete b.migrated[server.id];
      delete b.rotate[server.id];
    });
  }
  // Not awaited: signing out doesn't wait for another entry's request.
  void registerAgainOn(twins);
}

onServerLeave((server, token) => unregisterLeaving(server, token));

// ─── Tap deep-link + token rotation wiring ───

/** Ticket push kinds: the daemon sends `"ticket"`; `"feedback"` is the
 *  pre-2026-07-23 wire value, still accepted. */
const TICKET_KINDS = new Set(["ticket", "feedback"]);

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

/** First non-empty ticket id key (`feedbackId`, then `ticketId`, `id`). */
export function tapTicketId(tap: TapPayload): string {
  return str(tap.feedbackId) || str(tap.ticketId) || str(tap.id);
}

/** Where a notification tap goes, or null to ignore it. Zen is the only
 *  UI (the pre-Zen pages were removed in 4.1.0). */
export function tapPath(tap: TapPayload | null | undefined): string | null {
  if (!tap) return null;
  // Ticket / project taps navigate on the current server. Thread taps
  // pick their server first (`routeTap`).
  const kind = str(tap.kind);
  if (kind === "thread") return threadTapPath(tap);
  if (TICKET_KINDS.has(kind)) {
    const id = tapTicketId(tap);
    if (!id) return null;
    return zenTicketPath(id);
  }
  const groupId = str(tap.groupId);
  // Zen Projects, then that project chat on top.
  if (kind === "project" && groupId) return zenProjectPath(groupId);
  return null;
}

/** `/zen?addr=<addr>&seq=<seq>`: open that Thread, scrolled to `seq`. */
export function threadTapPath(tap: TapPayload): string | null {
  const addr = str(tap.addr);
  if (!addr) return null;
  const seq = str(tap.seq);
  const q = new URLSearchParams({ addr });
  if (/^\d+$/.test(seq)) q.set("seq", seq);
  return `/zen?${q.toString()}`;
}

/** What a server's `/cli/auth/whoami` says about the saved account. */
export interface TapIdentity {
  username?: string | null;
  owner?: boolean;
  /** "owner" | "admin" | "member" (absent on older daemons). */
  role?: string | null;
}

function isOwnerIdentity(id: TapIdentity | null | undefined): boolean {
  return id?.owner === true || str(id?.role).toLowerCase() === "owner";
}

/** Is saved account `x` the push's recipient `principal`? `"owner"`
 *  matches the account whose whoami says owner (an Owner-role Connect
 *  user included). Any other key matches the saved `username` or the
 *  whoami username. */
function isPrincipal(
  principal: string,
  x: ServerEntry,
  identity: TapIdentity | null | undefined
): boolean {
  const key = principal.toLowerCase();
  if (key === "owner" && isOwnerIdentity(identity)) return true;
  return (
    str(x.username).toLowerCase() === key ||
    str(identity?.username).toLowerCase() === key
  );
}

/**
 * Which saved server a push came from (K2 contract, TP28/TP29):
 *   1. `subdomain` — stamped by the relay from the label it authenticated,
 *      so trusted. Saved servers whose URL host is `<subdomain>.<zone>` in
 *      any hosted zone; or, when the push carries a valid `fqdn` that names
 *      a saved server, those at exactly that host, else under its label in
 *      another hosted zone (`lib/hostedZones` `serversForPush`). One box
 *      saved under both zones is two entries with their own tokens; steps
 *      1b-3 pick between them. Every later step only narrows
 *      THESE candidates (never another host).
 *   1b. `badgeKey` (K2 0.46.1) — the recipient's per-person-per-server key.
 *      The candidates whose learned badgeKey equals it; exactly one wins.
 *      None (key unknown, not learned yet): fall through to step 2.
 *   2. `instanceId` — chosen by the daemon, so only a tiebreaker when
 *      more than one saved server matched step 1.
 *   3. `principal` — the recipient's person key (`"owner"` or a Connect
 *      username; K2 sends one dispatch per recipient). Picks the account
 *      when two saved servers share a host and instance, e.g. an owner
 *      login and a member login on `example.k2.dev`.
 *   No `subdomain` match → null (ignore the tap). Never `projectId`.
 *   Still ambiguous after step 3: the active server if it is one of the
 *   candidates; else, when the candidates are one login on one box saved
 *   under several hosted zones, the first; otherwise null.
 */
export function matchTapServer(
  tap: TapPayload,
  servers: ServerEntry[],
  ctx: {
    instanceIds?: Record<string, string | null | undefined>;
    identities?: Record<string, TapIdentity | null | undefined>;
    /** Server id → learned badgeKey (`./badgeKeys`). */
    badgeKeys?: Record<string, string | null | undefined>;
    activeServerId?: string | null;
  } = {}
): ServerEntry | null {
  const hits = serversForPush(servers, tap);
  if (hits.length <= 1) return hits[0] ?? null;
  let pool = hits;
  const key = normalizeBadgeKey(tap.badgeKey);
  if (key) {
    const byKey = pool.filter((x) => ctx.badgeKeys?.[x.id] === key);
    if (byKey.length === 1) return byKey[0];
    if (byKey.length) pool = byKey;
  }
  const inst = str(tap.instanceId);
  if (inst) {
    const byInst = pool.filter((x) => ctx.instanceIds?.[x.id] === inst);
    if (byInst.length) pool = byInst;
  }
  if (pool.length === 1) return pool[0];
  const principal = str(tap.principal);
  if (principal) {
    const byPrincipal = pool.filter((x) => isPrincipal(principal, x, ctx.identities?.[x.id]));
    if (byPrincipal.length === 1) return byPrincipal[0];
    if (byPrincipal.length) pool = byPrincipal;
  }
  return pool.find((x) => x.id === ctx.activeServerId) ?? pickAliasedServer(pool);
}

const TAP_PROBE_MS = 4000;

/** One saved server's whoami, or null (signed out, timeout, error). On
 *  that server only; no revive (a tap must not move recovery state). */
async function tapWhoami(scope: ServerScope): Promise<TapIdentity | null> {
  try {
    if (!scope.token()) return null;
    const res = await scopedFetch(scope, "/cli/auth/whoami", {
      timeoutMs: TAP_PROBE_MS,
      revive: false,
    });
    if (!res.ok) return null;
    const j = JSON.parse(res.text) as TapIdentity;
    return { username: j.username ?? null, owner: j.owner === true, role: j.role ?? null };
  } catch {
    return null;
  }
}

/** `matchTapServer` with live data for servers tied on host: the learned
 *  badgeKeys, then (only when those do not settle it) `instanceId` read
 *  fresh from each one's `/boot-status` (it changes on every daemon
 *  restart), and whoami (role) when the push names a `principal`. */
export async function resolveTapServer(tap: TapPayload): Promise<ServerEntry | null> {
  const s = useServersStore.getState();
  // A sealed push names the saved server whose key opened it (set on this
  // phone, K2PushSealed): that one, or none when it is gone (fail closed).
  const sealed = sealedPushServer(tap, (id) => s.servers.some((x) => x.id === id));
  if (sealed !== undefined) return sealed ? (s.servers.find((x) => x.id === sealed) ?? null) : null;
  const tied = serversForPush(s.servers, tap);
  const badgeKeys = readBadgeKeys();
  const instanceIds: Record<string, string | null> = {};
  const identities: Record<string, TapIdentity | null> = {};
  const key = normalizeBadgeKey(tap.badgeKey);
  const settledByKey = !!key && tied.filter((x) => badgeKeys[x.id] === key).length === 1;
  if (tied.length > 1 && !settledByKey) {
    const wantInst = !!str(tap.instanceId);
    const wantWho = !!str(tap.principal);
    await Promise.all(
      tied.map(async (x) => {
        const [b, who] = await Promise.all([
          wantInst ? getBootStatus(scopeFor(x.id), { fresh: true }) : null,
          wantWho ? tapWhoami(scopeFor(x.id)) : null,
        ]);
        instanceIds[x.id] = b?.instanceId ?? null;
        identities[x.id] = who;
      })
    );
  }
  return matchTapServer(tap, s.servers, {
    instanceIds,
    identities,
    badgeKeys,
    activeServerId: s.activeServerId,
  });
}

/** Make `serverId` active the way the Servers sheet does: (re)connect,
 *  then switch. False when it needs a sign-in or cannot be reached. */
async function switchToServer(serverId: string): Promise<boolean> {
  const store = useServersStore.getState();
  if (store.activeServerId === serverId) return true;
  const outcome = await connectServer(serverId);
  if (outcome !== "still-valid" && outcome !== "revived") return false;
  useServersStore.getState().setActive(serverId);
  return true;
}

/** Is the Thread's agent a row of the Home on screen? `addr` may be a
 *  sidecar (`handle/sidecar`): its workspace's handle is what Home holds.
 *  A row's host may be the host key or the box's `serverId` (K2 0.46.1,
 *  `zen/homeServerIds`); either names this server. */
export function agentInSelectedHome(
  server: Pick<ServerEntry, "url"> & { id?: string; hostKey?: string },
  addr: string
): boolean {
  const handle = addr.trim().toLowerCase().split("/")[0];
  if (!handle) return false;
  const home = selectedHome(useHomesStore.getState());
  return home.rows.some((r) => {
    const a = parseHomeAddress(r.address);
    return !!a && a.handle === handle && entryMatchesHomeHost(server, a.host);
  });
}

/** A known version below the phone floor cannot hold a room (MS30). */
function belowFloor(serverId: string): boolean {
  const v = scopeFor(serverId).version();
  return !!v && !versionAtLeast(v, PHONE_FLOOR);
}

/** The approval request a tap should open natively, or null. */
export function approvalTapRequest(tap: TapPayload): string | null {
  const id = str(tap.requestId);
  return str(tap.approval) === "1" && /^ap_[0-9a-f]{16}$/.test(id) ? id : null;
}

/** After the Thread opens: the native approval screen for the push's
 *  request, on the push's server; the Thread re-reads when it closes. */
function openApprovalAfterTap(tap: TapPayload, serverId: string): void {
  const id = approvalTapRequest(tap);
  if (!id) return;
  let url = "";
  try {
    url = scopeFor(serverId).httpBase();
  } catch {
    return;
  }
  if (!url) return;
  void openApproval(serverId, url, id).then(() =>
    import("../zen/zenStore").then((m) => m.useZenStore.getState().refreshOpenThread()).catch(() => {})
  );
}

/** How a tap is routed. `cold`: the tap launched the app. `here`: the
 *  router path on screen (default: the window's location). */
export interface TapRouteOpts {
  cold?: boolean;
  here?: string;
}

/** Open a Home chat from a tap (lazy: the chat view's store and the lists
 *  are not push's to load). */
function openHomeChatView(target: HomeChatTarget, navigate: PushNavigate, opts: TapRouteOpts): void {
  void import("../zen/pushReturn")
    .then((m) => m.openHomeChatFromTap(target, navigate, opts))
    .catch((e) => console.warn("[push] home chat tap dropped:", e));
}

/** A Home chat tap: that DM or channel, on the push's own server (the
 *  saved server whose key opened it, else the one its label names). It
 *  opens over Home, so Back is Home (zen/pushReturn). The generic lane, or
 *  a server this phone doesn't hold, goes to Home. Never switches the
 *  active server: Home chat is per server already. */
export async function routeHomeChatTap(
  tap: TapPayload,
  navigate: PushNavigate,
  open: (target: HomeChatTarget, navigate: PushNavigate, opts: TapRouteOpts) => void = openHomeChatView,
  opts: TapRouteOpts = {}
): Promise<void> {
  // A cold start shows Home at once; the chat follows once its server is known.
  if (opts.cold) navigate("/zen");
  const home = () => {
    if (!opts.cold) navigate("/zen");
  };
  const conv = str(tap.conversationId);
  if (!/^\d{1,20}$/.test(conv)) return home();
  let serverId: string | null;
  try {
    serverId = (await resolveTapServer(tap))?.id ?? null;
  } catch {
    serverId = null;
  }
  if (!serverId) return home();
  const target = homeChatTapTarget(tap, serverId);
  if (!target) return home();
  open(target, navigate, opts);
}

/** A tap's Thread address on `serverId`: a Voice & Chat only conversation
 *  address (`vc:<agent>:<login>`) is its shared agent's address, on a
 *  server with `voice-chat-push-v1` (read first when it isn't known yet,
 *  as on a cold start). Any other address, or a server without the
 *  feature: unchanged. */
export async function sharedTapAddr(serverId: string, addr: string): Promise<string> {
  if (!sharedAgentOfAddr(addr)) return addr;
  try {
    return (await sharedPushAgent(scopeFor(serverId), addr)) ?? addr;
  } catch {
    return addr;
  }
}

/** An agent Thread tap, read before it moves anything. The step it returns
 *  runs right before the Thread opens: it puts the list that holds the
 *  agent under it, which is where Back goes (zen/pushReturn). A no-op when
 *  that can't be loaded. */
async function prepareThreadOpen(serverId: string, addr: string): Promise<() => void> {
  try {
    const m = await import("../zen/pushReturn");
    return m.prepareThreadTap(serverId, addr);
  } catch (e) {
    console.warn("[push] thread tap list dropped:", e);
    return () => {};
  }
}

/** Route one tap.
 *
 *  Thread taps resolve their server first and are dropped when no saved
 *  server matches. With the multi-server flag on (MA23, MS21) a tap from
 *  another server whose agent is on the Home on screen opens a ROOM there
 *  — `/zen?addr=&seq=&server=` — and the active server never changes. An
 *  agent not on that Home (or a server below the phone floor) switches
 *  first. Flag off: switch, then open (as before).
 *
 *  Ticket taps: Tickets live on the DEFAULT server (NG6, MA34). Flag off,
 *  they open on the current server (as before). Flag on, a ticket whose
 *  `subdomain` names another saved server makes that server the default
 *  first (the user's tap is the explicit choice); no match keeps the
 *  default. Project taps switch to the push's server first (a project
 *  chat exists on one server only); no match keeps the current one. */
export async function routeTap(
  tap: TapPayload | null | undefined,
  navigate: PushNavigate,
  opts: TapRouteOpts = {}
): Promise<void> {
  if (!tap) return;
  // A sealed push whose saved server is gone: the tap only opens the app
  // (no server switch, nothing opened).
  const saved = useServersStore.getState().servers;
  if (sealedPushServer(tap, (id) => saved.some((x) => x.id === id)) === null) return;
  const kind = str(tap.kind);
  // A DM call (K2 0.46.13 push kind `call`): Accept joins, a tap opens the
  // DM (dmCall.ts). On the push's own server, never the active one.
  if (kind === "call") {
    const known = new Set(useServersStore.getState().servers.map((s) => s.id));
    try {
      await routeCallTap(
        tap,
        async () => (await resolveTapServer(tap))?.id ?? null,
        (id) => known.has(id),
        (serverId, conversationId) =>
          openHomeChatView({ serverId, kind: "dm", conversationId, title: "", ext: null }, navigate, opts)
      );
    } catch (e) {
      console.warn("[push] call tap dropped:", e);
    }
    return;
  }
  if (kind === HOME_CHAT_PUSH_KIND) {
    await routeHomeChatTap(tap, navigate, undefined, opts);
    return;
  }
  if (kind !== "thread") {
    const path = tapPath(tap);
    if (!path) return;
    // Tickets (flag on) and project chats follow the push's server: a
    // project chat lives on one server only, so opening it on another
    // shows the wrong project (or none).
    const followServer =
      (TICKET_KINDS.has(kind) && useMultiServerPrefs.getState().multiServer) || kind === "project";
    if (followServer && str(tap.subdomain)) {
      try {
        const server = await resolveTapServer(tap);
        const active = useServersStore.getState().activeServerId;
        if (server && server.id !== active && !(await switchToServer(server.id))) return;
      } catch (e) {
        console.warn("[push] tap server check failed:", e);
      }
    }
    navigate(path);
    return;
  }
  if (!threadTapPath(tap)) return;
  const sent = tap;
  try {
    const server = await resolveTapServer(sent);
    if (!server) return;
    // A Voice & Chat only login's own conversation (`vc:<agent>:<login>`,
    // `voice-chat-push-v1`) opens as that shared agent's Thread: its
    // address is what the list and `/cli/shared/thread` use.
    const tap: TapPayload = { ...sent, addr: await sharedTapAddr(server.id, str(sent.addr)) };
    const path = threadTapPath(tap) as string;
    // Read before any server switch; run only once the Thread will open.
    const settle = await prepareThreadOpen(server.id, str(tap.addr));
    const active = useServersStore.getState().activeServerId;
    // An agent on the Home on screen opens there, as a room on its server
    // (Home stays, the active server never changes). Any other agent:
    // switch to its server first (owner, 2026-10-17).
    if (
      server.id !== active &&
      useMultiServerPrefs.getState().multiServer &&
      !belowFloor(server.id) &&
      agentInSelectedHome(server, str(tap.addr))
    ) {
      settle();
      navigate(withServerParam(path, server.id));
      openApprovalAfterTap(tap, server.id);
      return;
    }
    if (!(await switchToServer(server.id))) return;
    settle();
    navigate(path);
    openApprovalAfterTap(tap, server.id);
  } catch (e) {
    console.warn("[push] thread tap dropped:", e);
  }
}

/** Wire tap→navigation and tokenRefresh→re-register. Mounted once by
 *  <PushBridge/> inside the router. No-op (returning a no-op cleanup)
 *  when push is unavailable. */
export async function attachPushNavigation(
  navigate: PushNavigate
): Promise<() => void> {
  if (!(await pushIsAvailable())) return () => {};
  const route = (tap: TapPayload | null | undefined) => routeTap(tap, navigate);

  // Cold-start tap: the notification launched the app; the native side
  // buffered the payload before JS booted.
  try {
    const launch = await invoke<{ tap: TapPayload | null }>(`plugin:${PLUGIN}|get_launch_tap`);
    await routeTap(launch?.tap, navigate, { cold: true });
  } catch {
    /* no buffered tap */
  }

  const listeners = await Promise.all([
    addPluginListener(PLUGIN, "tap", (tap: TapPayload) => {
      void route(tap);
    }),
    addPluginListener(PLUGIN, "tokenRefresh", () => {
      // Vendor rotated the token — re-upsert (same deviceId) everywhere.
      void registerAllSignedIn();
    }),
    addPluginListener(PLUGIN, "voipToken", () => {
      // PushKit's token came (first launch) or changed: send it everywhere.
      void registerAllSignedIn();
    }),
    addPluginListener(PLUGIN, "homeChatArrived", (data: unknown) => {
      // A Home chat push reached the app in front (lib/homeChatPush.ts).
      noteHomeChatPushArrived(data);
    }),
  ]).catch(() => []);

  return () => {
    for (const l of listeners ?? []) void l.unregister();
  };
}
