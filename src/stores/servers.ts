import { create } from "zustand";
import { load } from "@tauri-apps/plugin-store";
import { netFetch as tauriFetch } from "../lib/netStats";
import { withNetRetry } from "../lib/netRetry";
import {
  k2DevApexLabel,
  loginUrlFor,
  LOGIN_404_K2DEV_MESSAGE,
} from "../lib/loginUrl";
import { loginErrorFromStatus } from "../lib/loginError";
import { tryHostKey } from "../lib/hostKey";
import { ADDRESS_EXAMPLE_ERROR, ZONE_SITE_ERROR, connectFailureText, k5UnreachableHint } from "../lib/hostCopy";
import { isHostedHost, isHostedZoneSite, sameHostedBox } from "../lib/hostedZones";
import { isInexactPartnerName, partnerHostParts } from "../lib/partnerZones";
import {
  checkOffListHost,
  LOGIN_AS_DEVICE_FEATURE,
  loginDevice,
  PARTNER_ADDRESS_ERROR,
  postPartnerLogin,
  readBootStatusBare,
  readDeviceLogin,
  readSignInFeatures,
  refusedOverDevice,
  resolvePartnerSignIn,
  mfaMustRestart,
  SIGN_IN_CHECK_UNREACHABLE,
  verifyPartnerMfa,
  type DeviceLogin,
  type MfaChallenge,
  type PartnerLoginResult,
} from "../lib/partnerSignIn";
import { cliAuthHeaders } from "../api/cliAuth";
import { noteServerRole, roleFromWhoami } from "../api/serverRole";
import { syncSecureTokens, syncVoiceHosts } from "../lib/secureTokens";

// Multi-server model — the companion mirror of the desktop's
// `stores/connect-host.ts`. Each saved server is a K2 daemon reachable over
// K2 Connect (or localhost dev), with its own session token and its own
// recovery state. Exactly one server is ACTIVE; the API layer
// (`api/client.ts`) derives base URL + token from it.
//
// Persistence (tauri-plugin-store `servers.json`; localStorage fallback for
// plain-browser dev):
//   "servers"        → ServerEntry[]
//   "activeServerId" → string | null
//   "tokens"         → Record<serverId, sessionToken>
// OPEN 12: never write a `passwords` key. Hydrate deletes any leftover
// `passwords` map from older builds (a tester's device was the
// positive control). Session survives via the token.
//
// One-time migration: the pre-v2 single session in plugin-store `auth.json`
// + the saved-server list in localStorage `k2_connections` fold into this
// model on first hydrate (the previously-signed-in server becomes active).

export type RecoveryState =
  | "connected"
  | "reconnecting"
  | "reauthenticating"
  | "signin-required";

export interface ServerEntry {
  id: string;
  nickname: string;
  /** Normalized origin, e.g. `https://foo.k2.dev` (no trailing slash). */
  url: string;
  username: string;
  /** Leftover flag from when remember-me stored a password. Always false now. */
  rememberPassword: boolean;
  /** Derived canonical host key (MS1/MS2, `lib/hostKey.ts`), recomputed on
   *  hydrate and on every save. For dedupe, addresses and display only:
   *  storage and caches key by `id` (MA2). Read it through
   *  `serverHostKey()`, which also covers an entry built without it. */
  hostKey?: string;
  /** How this phone holds its session (K2 0.46.4 `companion-pairing-v1`):
   *  `paired` = a device session from a pairing code, renewed by use and
   *  never by a password ("Pair again" when it ends); absent = a password
   *  sign-in. */
  auth?: "paired";
  /** A password sign-in that named this phone (`login-as-device-v1`, K2
   *  0.47.1+): the same kind of session a pairing makes, but the way back
   *  is the password. Absent = a plain 7-day session, or a pairing. */
  deviceLogin?: DeviceLogin;
}

/** The phone is paired with this server (no password sign-in). */
export function isPairedServer(entry: Pick<ServerEntry, "auth"> | null | undefined): boolean {
  return entry?.auth === "paired";
}

/** This phone's session with the server is its own device session: paired,
 *  or a password sign-in that named this phone. It says how the phone last
 *  signed in, not that the session is still live. Never use it to choose
 *  the way back: that is `isPairedServer`. */
export function hasDeviceSession(entry: Pick<ServerEntry, "auth" | "deviceLogin"> | null | undefined): boolean {
  return isPairedServer(entry) || !!entry?.deviceLogin;
}

// ─── URL / id helpers (pure) ───

/** Normalize user input into an origin: add https:// when no scheme was
 *  typed, strip trailing slashes. */
export function normalizeServerUrl(input: string): string {
  const trimmed = input.trim();
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  return withScheme.replace(/\/+$/, "");
}

/** Human label for an origin: the URL without its scheme. */
export function hostLabel(url: string): string {
  return url.replace(/^https?:\/\//i, "");
}

/** The canonical host key of a saved server (MS1). An address that does not
 *  parse (never saved by this build) falls back to its lowercase origin, so
 *  it still dedupes against itself. */
export function serverHostKey(entry: Pick<ServerEntry, "url"> & { hostKey?: string }): string {
  return entry.hostKey || tryHostKey(entry.url) || entry.url.trim().toLowerCase();
}

/** `entry` with its derived `hostKey` (re)computed from `url`. */
export function withHostKey(entry: ServerEntry): ServerEntry {
  const hostKey = tryHostKey(entry.url) ?? entry.url.trim().toLowerCase();
  return entry.hostKey === hostKey ? entry : { ...entry, hostKey };
}

/** MS2: the saved server (other than `exceptId`) that already uses the
 *  host key of `url`, or null. Two saved entries for one server are
 *  refused on save. One box under two hosted zones (`alice.k2.dev`,
 *  `alice.k5.dev`) is two entries, each with its own sign-in: a token is
 *  never sent to the other name. */
export function duplicateServer(
  servers: ServerEntry[],
  url: string,
  exceptId: string | null
): ServerEntry | null {
  const key = serverHostKey({ url: normalizeServerUrl(url) });
  return servers.find((s) => s.id !== exceptId && serverHostKey(s) === key) ?? null;
}

/** The refusal copy for a duplicate saved server. */
export function duplicateServerMessage(dup: Pick<ServerEntry, "nickname" | "url">): string {
  return `Already saved as ${dup.nickname || hostLabel(dup.url)}.`;
}

/** MS2, read side: the saved server for a host key. Entries saved before the
 *  duplicate rule may share a key; the one holding a token wins (desktop
 *  `savedHostForKey`). */
export function serverForHostKey(
  state: Pick<ServersState, "servers" | "tokens">,
  hostKey: string
): ServerEntry | null {
  const matches = state.servers.filter((s) => serverHostKey(s) === hostKey);
  if (matches.length === 0) return null;
  return matches.find((s) => (state.tokens[s.id] ?? "").length > 0) ?? matches[0];
}

// ─── Forget hooks (MS3 / MA2) ───
//
// Per-server memories elsewhere (scopes, route memories, identity, revive
// backoff, zen caches) key by server id. When a server is removed, or its
// address is edited to a DIFFERENT host key (it may be a different daemon),
// every one of them must drop that id's state. servers.ts imports nothing
// app-side, so they subscribe here instead of being imported.

export type ServerForgetReason = "removed" | "rekeyed";
type ForgetListener = (serverId: string, reason: ServerForgetReason) => void;
const forgetListeners = new Set<ForgetListener>();

/** Subscribe to "drop everything you hold for this server id". */
export function onServerForget(fn: ForgetListener): () => void {
  forgetListeners.add(fn);
  return () => forgetListeners.delete(fn);
}

function fireForget(serverId: string, reason: ServerForgetReason): void {
  for (const fn of forgetListeners) {
    try {
      fn(serverId, reason);
    } catch (e) {
      console.warn("[servers] forget listener failed", e);
    }
  }
}

function newId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `s-${Date.now().toString(36)}`;
}

// ─── Persistence backend (plugin-store with localStorage fallback) ───

export const PASSWORDS_STORE_KEY = "passwords";

interface Backend {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
}

const STORE_FILE = "servers.json";
const LS_PREFIX = "k2_servers.";

let backendPromise: Promise<Backend> | null = null;

function getBackend(): Promise<Backend> {
  if (!backendPromise) {
    backendPromise = (async (): Promise<Backend> => {
      try {
        const store = await load(STORE_FILE, { defaults: {} });
        return {
          get: async <T>(key: string) => store.get<T>(key),
          set: async (key, value) => {
            await store.set(key, value);
            await store.save();
          },
          delete: async (key) => {
            await store.delete(key);
            await store.save();
          },
        };
      } catch {
        // Plain-browser dev (no tauri runtime) — localStorage keeps the
        // model usable so `npm run dev` still boots to /servers.
        return {
          get: async <T>(key: string) => {
            try {
              const raw = localStorage.getItem(LS_PREFIX + key);
              return raw ? (JSON.parse(raw) as T) : undefined;
            } catch {
              return undefined;
            }
          },
          set: async (key, value) => {
            try {
              localStorage.setItem(LS_PREFIX + key, JSON.stringify(value));
            } catch {
              /* quota / private mode — model stays in-memory */
            }
          },
          delete: async (key) => {
            try {
              localStorage.removeItem(LS_PREFIX + key);
            } catch {
              /* private mode */
            }
          },
        };
      }
    })();
  }
  return backendPromise;
}

/** OPEN 12 condition 2: drop a leftover `passwords` key. Empty `{}` still
 *  names the key; delete it. Called on every hydrate, login or not. */
export async function purgeStoredPasswords(
  backend: Pick<Backend, "delete">
): Promise<void> {
  await backend.delete(PASSWORDS_STORE_KEY);
}

/** Always null. The password is not on disk and not used after login. */
export async function resolvePassword(_serverId: string): Promise<string | null> {
  return null;
}

/** OPEN 12 condition 1: never write a password. Forget-only. */
export async function setRememberedPassword(
  _serverId: string,
  _password: string | null
): Promise<void> {
  try {
    const backend = await getBackend();
    await purgeStoredPasswords(backend);
  } catch {
    /* store unavailable */
  }
}

// ─── Leave hooks (push unregister before a token is dropped) ───

/** May return a promise: the session revoke waits for it (bounded), so a
 *  hook's request (push unregister) still carries a live token. */
type LeaveHook = (server: ServerEntry, token: string) => void | Promise<unknown>;
const leaveHooks = new Set<LeaveHook>();

/** Run `fn(server, token)` just before a signed-in server is removed or
 *  signed out of, while its token is still known. Returns the remover. */
export function onServerLeave(fn: LeaveHook): () => void {
  leaveHooks.add(fn);
  return () => leaveHooks.delete(fn);
}

/** Revoke this device's session on the daemon (`POST /cli/auth/logout`,
 *  K2 0.46.1: Bearer = the session token, idempotent, other devices stay
 *  signed in). Fire and forget: an unreachable server just keeps the
 *  token until it expires; the phone forgets it either way. */
export function revokeSession(serverUrl: string, token: string): void {
  const base = serverUrl.replace(/\/+$/, "");
  void Promise.race([
    tauriFetch(`${base}/cli/auth/logout`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: "{}",
    }),
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), 5000)),
  ]).catch(() => {});
}

/** Hooks first (they still need the token), then the revoke. */
const LEAVE_HOOKS_WAIT_MS = 4000;

function announceLeave(server: ServerEntry | undefined, token: string | undefined): Promise<void> {
  if (!server || !token) return Promise.resolve();
  const pending: Promise<unknown>[] = [];
  for (const fn of leaveHooks) {
    try {
      const r = fn(server, token);
      if (r && typeof (r as Promise<unknown>).then === "function") pending.push(r as Promise<unknown>);
    } catch {
      /* a hook never blocks the removal */
    }
  }
  const url = server.url;
  if (!pending.length) {
    revokeSession(url, token);
    return Promise.resolve();
  }
  return Promise.race([
    Promise.allSettled(pending),
    new Promise((resolve) => setTimeout(resolve, LEAVE_HOOKS_WAIT_MS)),
  ]).then(() => revokeSession(url, token));
}

// ─── Store ───

interface ServersState {
  /** True once `hydrate()` finished (persisted model + migration applied). */
  hydrated: boolean;
  servers: ServerEntry[];
  activeServerId: string | null;
  /** Per-server cached session token (from POST /cli/auth/login). */
  tokens: Record<string, string>;
  /** Per-server connection/recovery state (drives dots + the footer). */
  recovery: Record<string, RecoveryState>;

  hydrate: () => Promise<void>;
  setActive: (id: string) => void;
  /** Save (insert or replace by id). Returns false, saving nothing, when
   *  another entry already uses the new address's host key (MS2). An entry
   *  that already shared its key before this rule keeps saving. */
  upsertServer: (entry: ServerEntry) => boolean;
  removeServer: (id: string) => void;
  setToken: (id: string, token: string) => void;
  clearToken: (id: string) => void;
  setRecovery: (id: string, state: RecoveryState) => void;
}

function persistModel(state: Pick<ServersState, "servers" | "activeServerId" | "tokens">): void {
  void getBackend().then(async (backend) => {
    await backend.set("servers", state.servers);
    await backend.set("activeServerId", state.activeServerId);
    await backend.set("tokens", state.tokens);
  });
}

export const useServersStore = create<ServersState>((set, get) => ({
  hydrated: false,
  servers: [],
  activeServerId: null,
  tokens: {},
  recovery: {},

  hydrate: async () => {
    try {
      const backend = await getBackend();
      // OPEN 12 condition 2: drop leftover passwords before anything else,
      // including when there are no servers and the user does not log in.
      try {
        await purgeStoredPasswords(backend);
      } catch {
        /* still load the rest of the model */
      }
      let servers = (await backend.get<ServerEntry[]>("servers"))?.map(withHostKey);
      let tokens = (await backend.get<Record<string, string>>("tokens")) ?? {};
      let activeServerId =
        (await backend.get<string | null>("activeServerId")) ?? null;

      if (!servers) {
        // First boot on the multi-server model — migrate the legacy
        // single-session world. Persisting (even an empty list) marks the
        // migration done.
        const migrated = await migrateLegacy();
        servers = migrated.servers.map(withHostKey);
        tokens = migrated.tokens;
        activeServerId = migrated.activeServerId;
        await backend.set("servers", servers);
        await backend.set("tokens", tokens);
        await backend.set("activeServerId", activeServerId);
      }

      if (activeServerId && !servers.some((s) => s.id === activeServerId)) {
        activeServerId = servers[0]?.id ?? null;
      }
      if (!activeServerId && servers.length > 0) {
        activeServerId = servers[0].id;
      }

      // Optimistic restore (same stance as the old auth store): a persisted
      // token counts as connected; the first failing `/cli/*` call routes
      // through the revive path and corrects the state.
      const recovery: Record<string, RecoveryState> = {};
      for (const s of servers) {
        recovery[s.id] = tokens[s.id] ? "connected" : "signin-required";
      }
      set({ hydrated: true, servers, tokens, activeServerId, recovery });
    } catch {
      set({ hydrated: true });
    }
  },

  setActive: (id) => {
    if (!get().servers.some((s) => s.id === id)) return;
    set({ activeServerId: id });
    persistModel(get());
  },

  upsertServer: (input) => {
    const entry = withHostKey(input);
    const newKey = serverHostKey(entry);
    const servers = get().servers.slice();
    const idx = servers.findIndex((s) => s.id === entry.id);
    const prevKey = idx >= 0 ? serverHostKey(servers[idx]) : null;
    const dup = servers.find((s) => s.id !== entry.id && serverHostKey(s) === newKey);
    if (dup && prevKey !== newKey) {
      console.warn(`[servers] refused a duplicate saved server: ${newKey} is ${dup.nickname}`);
      return false;
    }
    if (idx >= 0) servers[idx] = entry;
    else servers.push(entry);
    set({ servers });
    persistModel(get());
    // MS3 / MA2: a new host key may be a different daemon — drop what the
    // app holds for this id (it keys by id, so nothing needs re-keying).
    if (prevKey !== null && prevKey !== newKey) fireForget(entry.id, "rekeyed");
    return true;
  },

  removeServer: (id) => {
    void announceLeave(get().servers.find((s) => s.id === id), get().tokens[id]);
    const servers = get().servers.filter((s) => s.id !== id);
    const tokens = { ...get().tokens };
    delete tokens[id];
    const recovery = { ...get().recovery };
    delete recovery[id];
    let activeServerId = get().activeServerId;
    if (activeServerId === id) activeServerId = servers[0]?.id ?? null;
    set({ servers, tokens, recovery, activeServerId });
    persistModel(get());
    void setRememberedPassword(id, null);
    fireForget(id, "removed");
  },

  setToken: (id, token) => {
    set({ tokens: { ...get().tokens, [id]: token } });
    persistModel(get());
  },

  clearToken: (id) => {
    const tokens = { ...get().tokens };
    delete tokens[id];
    set({ tokens });
    persistModel(get());
  },

  setRecovery: (id, state) => {
    if (get().recovery[id] === state) return;
    set({ recovery: { ...get().recovery, [id]: state } });
  },
}));

/** The active server entry, or null. */
export function getActiveServer(): ServerEntry | null {
  const s = useServersStore.getState();
  return s.servers.find((x) => x.id === s.activeServerId) ?? null;
}

// ─── One-time legacy migration ───

interface LegacyConn {
  id?: string;
  nickname?: string;
  serverUrl?: string;
  username?: string;
}

async function migrateLegacy(): Promise<{
  servers: ServerEntry[];
  tokens: Record<string, string>;
  activeServerId: string | null;
}> {
  const servers: ServerEntry[] = [];
  const tokens: Record<string, string> = {};
  let activeServerId: string | null = null;

  // 1. The saved-server list the old Login page kept in localStorage.
  try {
    const raw = localStorage.getItem("k2_connections");
    if (raw) {
      for (const c of JSON.parse(raw) as LegacyConn[]) {
        if (!c?.serverUrl || !c?.username) continue;
        servers.push({
          id: c.id || newId(),
          nickname: c.nickname || c.serverUrl,
          url: normalizeServerUrl(c.serverUrl),
          username: c.username,
          rememberPassword: false,
        });
      }
    }
  } catch {
    /* unreadable legacy list — nothing to migrate from it */
  }

  // 2. The single persisted session from plugin-store auth.json — the
  //    previously-signed-in server becomes the active one, token intact.
  try {
    const authStore = await load("auth.json", { defaults: {} });
    const s = await authStore.get<{
      serverUrl?: string;
      username?: string;
      token?: string;
    }>("session");
    if (s?.serverUrl && s.token) {
      const url = normalizeServerUrl(s.serverUrl);
      const username = s.username ?? "";
      let entry = servers.find((e) => e.url === url && e.username === username);
      if (!entry) {
        entry = {
          id: newId(),
          nickname: hostLabel(url),
          url,
          username,
          rememberPassword: false,
        };
        servers.unshift(entry);
      }
      tokens[entry.id] = s.token;
      activeServerId = entry.id;
    }
  } catch {
    /* no tauri store (browser dev) or no legacy session */
  }

  if (!activeServerId && servers.length > 0) activeServerId = servers[0].id;
  return { servers, tokens, activeServerId };
}

// ─── Login (the raw mint flow — shared by the add-server page + revive) ───

export type LoginResult =
  /** `mustChangePassword`: the login's password is temporary and this
   *  session is restricted until it is changed (K2 Cloud S1). `device`:
   *  the session is this phone's own (`login-as-device-v1`). */
  | { ok: true; token: string; mustChangePassword: boolean; device?: DeviceLogin }
  /** `webOff`: a 403 `web_client_disabled` (the box has web access off;
   *  this phone signs in there by pairing). */
  | {
      ok: false;
      kind: "auth" | "forbidden" | "network" | "not-found";
      error: string;
      webOff?: true;
      /** The HTTP status when the server answered (none for no answer). */
      status?: number;
      /** A lock's wait (a partner server's 423). */
      retryAfterSecs?: number;
    }
  /** A partner server asks for a second step (lib/partnerSignIn): a code,
   *  sent to the same edge with `verifyPartnerMfa`. No session yet. */
  | { ok: false; kind: "mfa"; error: string; status: number; mfa: MfaChallenge };

/**
 * `POST /cli/auth/login {username,password}` against a server. Does NOT
 * touch the store; callers commit the token. Every login call site comes
 * through here. Token-bearing traffic stays on `server.url`.
 *
 *   - Hosted zones (lib/hostedZones): a hosted apex
 *     `https://<label>.<zone>` POSTs through `https://<label>.app.<zone>`
 *     (desktop `loginUrlFor`), riding `withNetRetry` so a dead pooled
 *     WKWebView socket is evicted and retried.
 *   - A partner server (lib/partnerZones, lib/partnerSignIn): its
 *     `/boot-status` is read, its advertised edge checked, then ONE POST
 *     to that edge, never retried, or nothing at all.
 *   - Any other name under a partner zone: nothing is sent.
 *   - A host on no list: its `/boot-status` first (no credentials, no
 *     redirects). Unreadable: nothing is sent. It advertises `signIn`
 *     (another brand's server): refused, nothing is sent. Else today's
 *     direct sign-in.
 *
 * On every one of them the login names this phone (`device: {id, name}`)
 * when the server lists `login-as-device-v1` (`deviceForLogin`), and the
 * answer is this phone's own session. Otherwise the body is as before.
 *
 * `serverId`: the saved server this sign-in is for, when it is one.
 */
export async function loginToServer(
  server: Pick<ServerEntry, "url" | "username">,
  password: string,
  serverId?: string | null
): Promise<LoginResult> {
  const base = server.url.trim().replace(/\/+$/, "");
  const at: LoginAt = { base, username: server.username, serverId: serverId ?? null };
  let boot: unknown;
  // Hosted zones (k2.dev, k5.dev) go to their own edge, whatever
  // `/boot-status` says.
  if (!isHostedHost(base)) {
    // A partner server (lib/partnerZones): its own advertised edge, or
    // nothing at all.
    if (partnerHostParts(base)) return loginToPartner(at, password);
    // Any other name under a partner zone: never sent anything.
    if (isInexactPartnerName(base)) return { ok: false, kind: "not-found", error: PARTNER_ADDRESS_ERROR };
    // A host on no list: today's direct sign-in, only once its
    // `/boot-status` reads (no credentials, no redirects) and shows no
    // other brand's sign-in.
    const check = await checkOffListHost(base);
    if (check.kind === "unreachable") return { ok: false, kind: "network", error: SIGN_IN_CHECK_UNREACHABLE };
    if (check.kind === "refused") return { ok: false, kind: "forbidden", error: check.reason };
    boot = check.body;
  }
  return loginDirect(server, password, await deviceForLogin(at, boot));
}

/** Where a login goes and who it is for. */
interface LoginAt {
  base: string;
  username: string;
  /** The saved server being signed in to, or null for a new one. */
  serverId: string | null;
}

/** How long a hosted sign-in waits for `/boot-status` before it goes
 *  without naming this phone. */
export const LOGIN_BOOT_TIMEOUT_MS = 4000;

/**
 * This phone's device for a login, or null to log in as before.
 *
 * Named only when the server is known to take it: `boot` (its
 * `/boot-status` body, when the sign-in already read it), else what this
 * launch remembers of the saved server, else one read with no credentials.
 * An unreadable answer means no. Never throws.
 *
 * Not named when another saved server is the same box and login and holds
 * this phone's live session (`alice.k2.dev` beside `alice.k5.dev`): the
 * server keeps one session per device id and login, so naming the phone
 * here would sign that one out. This sign-in is then a plain one.
 */
async function deviceForLogin(at: LoginAt, boot?: unknown): Promise<{ id: string; name: string } | null> {
  try {
    const { bootInfoFor, parseBoxServerId } = await import("../api/scope");
    const { servers } = useServersStore.getState();
    const key = serverHostKey({ url: at.base });
    const saved = servers.find((s) => serverHostKey(s) === key);
    const known = saved ? bootInfoFor(saved.id) : null;
    let takesDevice = boot === undefined && known?.features?.has(LOGIN_AS_DEVICE_FEATURE) === true;
    let body = boot;
    if (!takesDevice) {
      if (body === undefined) {
        const read = await readBootStatusBare(at.base, LOGIN_BOOT_TIMEOUT_MS);
        body = read.kind === "ok" ? read.body : null;
      }
      takesDevice = readSignInFeatures(body).includes(LOGIN_AS_DEVICE_FEATURE);
    }
    if (!takesDevice) return null;
    const box = parseBoxServerId((body as { serverId?: unknown } | null | undefined)?.serverId) ?? known?.serverId ?? null;
    const sameBox = (s: ServerEntry) => {
      const other = bootInfoFor(s.id)?.serverId ?? null;
      return box && other ? box === other : sameHostedBox(serverHostKey(s), key);
    };
    const now = useServersStore.getState();
    const login = at.username.trim().toLowerCase();
    const heldElsewhere = now.servers.some(
      (s) =>
        s.id !== at.serverId &&
        serverHostKey(s) !== key &&
        hasDeviceSession(s) &&
        !!now.tokens[s.id] &&
        now.recovery[s.id] !== "signin-required" &&
        s.username.trim().toLowerCase() === login &&
        sameBox(s)
    );
    if (heldElsewhere) return null;
    const { phoneDevice } = await import("../zen/phoneDevice");
    return loginDevice(await phoneDevice());
  } catch {
    return null;
  }
}

/** A partner server's sign-in (lib/partnerSignIn): read its `/boot-status`,
 *  check its edge, then ONE POST there (never retried here, never the
 *  hosted retry). The token is for `base` alone; nothing else of ours is
 *  sent. */
async function loginToPartner(at: LoginAt, password: string): Promise<PartnerLoginResult> {
  const plan = await resolvePartnerSignIn(at.base);
  if (plan.kind === "unreachable") return { ok: false, kind: "network", error: SIGN_IN_CHECK_UNREACHABLE };
  if (plan.kind === "refused") return { ok: false, kind: "forbidden", error: plan.reason };
  if (plan.kind !== "edge") return { ok: false, kind: "not-found", error: PARTNER_ADDRESS_ERROR };
  const device = await deviceForLogin(at, { signInFeatures: plan.signInFeatures });
  return postPartnerLogin(plan, at.username, password, device);
}

/** A partner server's second step: the code, to the same edge. */
export async function verifyMfaCode(challenge: MfaChallenge, code: string): Promise<LoginResult> {
  return verifyPartnerMfa(challenge, code);
}

/** The password sign-in: a hosted apex through its zone's edge, any other
 *  host to itself. With `device` the password is sent once; only a refusal
 *  over the device itself (made before the password is checked) sends it
 *  again, once, without it. Without `device`, as before. */
async function loginDirect(
  server: Pick<ServerEntry, "url" | "username">,
  password: string,
  device: { id: string; name: string } | null
): Promise<LoginResult> {
  if (device) {
    const named = await postLogin(server, password, device, true);
    if (named !== "device-refused") return named;
    return (await postLogin(server, password, null, true)) as LoginResult;
  }
  return (await postLogin(server, password, null, false)) as LoginResult;
}

/** One login request. `once`: never sent again by itself, not even after a
 *  connection error (the server may have had it, and every try counts). */
async function postLogin(
  server: Pick<ServerEntry, "url" | "username">,
  password: string,
  device: { id: string; name: string } | null,
  once: boolean
): Promise<LoginResult | "device-refused"> {
  const url = loginUrlFor(server.url);
  const viaEdge = k2DevApexLabel(server.url) !== null;
  let answered: number | null = null;
  try {
    const send = () =>
      Promise.race([
        tauriFetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username: server.username, password, ...(device ? { device } : {}) }),
          // Never follow a redirect: a 307/308 would resend the password.
          maxRedirections: 0,
        }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("Request timed out")), 10000)
        ),
      ]);
    const res = await (once ? send() : withNetRetry(send));
    if (!res.ok) {
      answered = res.status;
      const bodyText = await res.text();
      if (device && refusedOverDevice(res.status, bodyText)) return "device-refused";
      const fail = loginErrorFromStatus(
        res.status,
        bodyText,
        viaEdge,
        LOGIN_404_K2DEV_MESSAGE,
        res.headers?.get?.("retry-after") ?? null
      );
      if (fail) return { ok: false, ...fail, status: res.status };
      return { ok: false, kind: "network", error: `Login failed (HTTP ${res.status})`, status: res.status };
    }
    answered = res.status;
    const data = (await res.json()) as { token?: string; mustChangePassword?: unknown };
    if (!data?.token) {
      return { ok: false, kind: "network", error: "Login response missing token", status: res.status };
    }
    const own = readDeviceLogin(data);
    return { ok: true, token: data.token, mustChangePassword: data.mustChangePassword === true, ...(own ? { device: own } : {}) };
  } catch (err) {
    // `status` stays off only when no HTTP answer came at all; then the
    // words say so (offline, or the connect failure's reason).
    const msg = err instanceof Error ? err.message : typeof err === "string" && err.trim() ? err.trim() : "Unknown error";
    return {
      ok: false,
      kind: "network",
      error: answered !== null ? `Could not connect: ${msg}` : connectFailureText(err),
      ...(answered !== null ? { status: answered } : {}),
    };
  }
}

/**
 * The add/edit-server flow: log in, then commit the server entry + token
 * and (by default) make it the active server. Returns the saved server id
 * on success.
 *
 * Dedupe is by host key (MS2 / MA1), checked BEFORE the login so no token
 * is minted for a save that would be refused:
 *   - editing `id` onto another saved server's address → refused;
 *   - adding a server already saved under the same username → that entry is
 *     signed in again (today's re-login), not duplicated;
 *   - adding it under another username → refused.
 * `activate: false` (MA3) saves and signs in without switching the active
 * server (a row's "Sign in" in the multi-server list).
 */
export async function loginAndSaveServer(input: {
  id?: string;
  nickname: string;
  url: string;
  username: string;
  password: string;
  rememberPassword: boolean;
  /** Make it the active server after sign-in. Default true. */
  activate?: boolean;
}): Promise<
  | { ok: true; id: string }
  /** `k2Host`: a k5.dev address that couldn't be reached; the same
   *  box's k2.dev address, offered to fill in (lib/hostCopy). `mfa`: a
   *  partner server asks for a code (`verifyMfaAndSave`). */
  | { ok: false; error: string; mustChange?: PendingPasswordChange; k2Host?: string; mfa?: PendingMfa }
> {
  const url = normalizeServerUrl(input.url);
  const username = input.username.trim();
  if (!tryHostKey(url)) return { ok: false, error: ADDRESS_EXAMPLE_ERROR };
  if (isHostedZoneSite(url)) return { ok: false, error: ZONE_SITE_ERROR };
  if (isInexactPartnerName(url)) return { ok: false, error: PARTNER_ADDRESS_ERROR };

  const before = useServersStore.getState();
  let id = input.id;
  const dup = duplicateServer(before.servers, url, id ?? null);
  if (dup) {
    const editingSharedKey =
      id !== undefined &&
      before.servers.some((s) => s.id === id && serverHostKey(s) === serverHostKey(dup));
    if (!id && dup.username.toLowerCase() === username.toLowerCase()) id = dup.id;
    else if (!editingSharedKey) return { ok: false, error: duplicateServerMessage(dup) };
  }

  const result = await loginToServer({ url, username }, input.password, id);
  if (!result.ok && result.kind === "mfa") {
    // A partner server's second step: nothing is saved until the code.
    return {
      ok: false,
      error: "",
      mfa: { id: id ?? null, url, username, nickname: input.nickname.trim(), activate: input.activate, challenge: result.mfa },
    };
  }
  return saveLoginResult(result, { id, url, username, nickname: input.nickname, activate: input.activate });
}

/** A partner sign-in waiting for its second step: where it would be saved
 *  and the challenge. Memory only, never persisted. */
export interface PendingMfa {
  id: string | null;
  url: string;
  username: string;
  nickname: string;
  activate?: boolean;
  challenge: MfaChallenge;
}

/**
 * The second step of a partner sign-in: the code, ONE POST to the same
 * edge, then the same save as `loginAndSaveServer`. `restart`: the
 * challenge is gone (timed out, or too many wrong codes); sign in again
 * with the password.
 */
export async function verifyMfaAndSave(
  pending: PendingMfa,
  code: string
): Promise<{ ok: true; id: string } | { ok: false; error: string; mustChange?: PendingPasswordChange; restart?: true }> {
  const result = await verifyMfaCode(pending.challenge, code);
  if (!result.ok && result.kind !== "mfa" && mfaMustRestart(result)) return { ok: false, error: result.error, restart: true };
  const saved = await saveLoginResult(result, pending);
  return saved.ok ? saved : { ok: false, error: saved.error, ...(saved.mustChange ? { mustChange: saved.mustChange } : {}) };
}

/** A login's answer saved: a temporary password waits for the new one, a
 *  session is committed, a refusal says why. */
async function saveLoginResult(
  result: LoginResult,
  at: { id?: string | null; url: string; username: string; nickname: string; activate?: boolean }
): Promise<{ ok: true; id: string } | { ok: false; error: string; mustChange?: PendingPasswordChange; k2Host?: string }> {
  const { url, username } = at;
  const id = at.id ?? undefined;
  if (!result.ok) {
    // A k5.dev name that isn't there yet (no answer, or 503): say so.
    const k5 = k5UnreachableHint(url, result.status ?? null);
    if (k5) return { ok: false, error: k5.message, ...(k5.k2Host ? { k2Host: k5.k2Host } : {}) };
    return { ok: false, error: result.error };
  }
  if (result.mustChangePassword) {
    // A temporary password: nothing is saved until the new one is set
    // (zen/setPasswordFlow.ts commits through commitPasswordSession).
    return {
      ok: false,
      error: "",
      mustChange: { id: id ?? null, url, username, nickname: at.nickname.trim(), token: result.token },
    };
  }
  return commitPasswordSession({
    id,
    nickname: at.nickname,
    url,
    username,
    token: result.token,
    activate: at.activate,
    device: result.device,
  });
}

/** How long the sign-in waits for its whoami. */
export const SIGN_IN_WHOAMI_TIMEOUT_MS = 5_000;

/**
 * `GET /cli/auth/whoami` once, with a token just minted (a sign-in, a
 * pairing), BEFORE it is stored: `/cli/auth/login` carries no role, and a
 * Voice & Chat only login (K2 0.46.10) must be known before the first list
 * read, or the lists K2 refuses it would go out. The role is remembered
 * for this server (api/serverRole); `voiceChatOnly: true` counts too.
 * Never throws and never blocks a sign-in for long: on any failure the
 * role stays unknown (the first refusal then teaches it).
 */
export async function readSignInRole(
  serverId: string,
  url: string,
  token: string
): Promise<{ role: string | null; username: string | null }> {
  const none = { role: null, username: null };
  const base = url.replace(/\/+$/, "");
  if (!base || !token) return none;
  try {
    const res = await Promise.race([
      tauriFetch(`${base}/cli/auth/whoami`, { method: "GET", headers: cliAuthHeaders(token) }),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Request timed out")), SIGN_IN_WHOAMI_TIMEOUT_MS)),
    ]);
    if (!res || !res.ok) return none;
    const who = roleFromWhoami(JSON.parse(await res.text()) as unknown);
    if (who.role) noteServerRole(serverId, who.role, who.username);
    return who;
  } catch {
    return none;
  }
}

/** A sign-in that worked with a temporary password: the restricted session
 *  and where it would be saved. Memory only, never persisted. */
export interface PendingPasswordChange {
  /** The saved server this signs in again, or null for a new one. */
  id: string | null;
  url: string;
  username: string;
  nickname: string;
  /** The restricted session (whoami / change-password / logout only). */
  token: string;
}

/**
 * Save a password sign-in: the entry (insert or replace by id), its token,
 * connected, and (by default) active. The tail of `loginAndSaveServer`,
 * shared with "Set your new password", which commits the session minted
 * with the NEW password. A replaced paired entry becomes a password one,
 * also when the login named this phone (`device`): the way back stays the
 * password.
 */
export async function commitPasswordSession(input: {
  id?: string | null;
  nickname: string;
  url: string;
  username: string;
  token: string;
  activate?: boolean;
  /** The login's answer was this phone's own session. */
  device?: DeviceLogin;
}): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const url = normalizeServerUrl(input.url);
  const id = input.id || newId();
  // The login's role before anything reads a list with the new token (a
  // Voice & Chat only login must never ask the lists K2 refuses it), and
  // its canonical name (K2 stamps posts with it, lowercased).
  const who = await readSignInRole(id, url, input.token);
  const store = useServersStore.getState();
  const saved = store.upsertServer({
    id,
    nickname: input.nickname.trim() || hostLabel(url),
    url,
    username: who.username || input.username.trim().toLowerCase(),
    rememberPassword: false,
    ...(input.device ? { deviceLogin: input.device } : {}),
  });
  if (!saved) {
    // Raced with another save of the same address while signing in.
    const other = duplicateServer(useServersStore.getState().servers, url, id);
    return { ok: false, error: other ? duplicateServerMessage(other) : "Could not save the server" };
  }
  store.setToken(id, input.token);
  store.setRecovery(id, "connected");
  await setRememberedPassword(id, null);
  if (input.activate !== false) store.setActive(id);
  return { ok: true, id };
}

/** Deliberate sign-out of one server: drop its token AND its remembered
 *  password (otherwise the revive path would silently log straight back
 *  in, making sign-out a no-op). Other servers are untouched. */
export function signOutServer(id: string): void {
  const store = useServersStore.getState();
  void announceLeave(store.servers.find((s) => s.id === id), store.tokens[id]);
  store.clearToken(id);
  store.setRecovery(id, "signin-required");
  void setRememberedPassword(id, null);
}

/**
 * Commit a device session from a pairing code (K2 0.46.4
 * `companion-pairing-v1`; the request itself is `api/pairing.ts`).
 *
 * `replaceId` is the saved server this pairing takes over: a "Pair again",
 * a "Switch to pairing", or an add the user confirmed over a server already
 * saved at that address. Without it, an address that is already saved is
 * refused: a pairing never silently replaces a server (K2's security
 * review). The old login, if any, leaves first (push unregister with its
 * token, then `/cli/auth/logout`), and only then does the new token land,
 * so the push watcher registers it afresh. A different login on the same
 * server drops what the app holds for that id.
 */
export async function commitPairedSession(input: {
  replaceId?: string | null;
  url: string;
  nickname: string;
  username: string;
  token: string;
  activate?: boolean;
  /** "leave": signing the replaced session out; "save": storing this one. */
  onStep?: (step: "leave" | "save") => void;
}): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const url = normalizeServerUrl(input.url);
  if (!tryHostKey(url)) return { ok: false, error: ADDRESS_EXAMPLE_ERROR };
  if (isHostedZoneSite(url)) return { ok: false, error: ZONE_SITE_ERROR };
  const before = useServersStore.getState();
  const old = input.replaceId ? before.servers.find((s) => s.id === input.replaceId) : undefined;
  if (input.replaceId && !old) return { ok: false, error: "That server was removed from this phone." };
  const dup = duplicateServer(before.servers, url, old?.id ?? null);
  if (dup) return { ok: false, error: duplicateServerMessage(dup) };

  const id = old?.id ?? newId();
  const oldToken = old ? before.tokens[id] : undefined;
  if (old && oldToken && oldToken !== input.token) {
    input.onStep?.("leave");
    await announceLeave(old, oldToken);
  }

  input.onStep?.("save");
  // The role first (as a password sign-in): see `readSignInRole`.
  const who = await readSignInRole(id, url, input.token);
  const store = useServersStore.getState();
  const saved = store.upsertServer({
    id,
    nickname: input.nickname.trim() || old?.nickname || hostLabel(url),
    url,
    username: who.username || input.username,
    rememberPassword: false,
    auth: "paired",
  });
  if (!saved) {
    const other = duplicateServer(useServersStore.getState().servers, url, id);
    return { ok: false, error: other ? duplicateServerMessage(other) : "Could not save the server" };
  }
  if (old && old.username !== input.username && serverHostKey(old) === serverHostKey({ url })) {
    fireForget(id, "rekeyed");
  }
  store.setToken(id, input.token);
  store.setRecovery(id, "connected");
  if (input.activate !== false) store.setActive(id);
  return { ok: true, id };
}

// The Keychain copy of every login token (iOS), and every server's address,
// for native call code.
useServersStore.subscribe((state, prev) => {
  if (state.hydrated && (state.tokens !== prev.tokens || !prev.hydrated)) syncSecureTokens(state.tokens);
  if (state.hydrated && (state.servers !== prev.servers || !prev.hydrated)) syncVoiceHosts(state.servers);
});
