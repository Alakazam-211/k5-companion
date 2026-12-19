import { create } from "zustand";
import {
  FEATURE_THREAD_PUSH,
  getNotifyPrefs,
  parseNotifyPrefs,
  serverHasFeature,
  setNotifyPrefs,
  type ApiResponse,
  type NotifyPrefs,
  type NotifyPrefsWrite,
  type NotifySoundWhen,
  type NotifyWorkspacePref,
} from "../api/client";
import { bootInfoFor, notifySoundOn, scopeFor, type ServerScope } from "../api/scope";
import { onServerForget, onServerLeave, useServersStore } from "./servers";

// Thread push prefs, per saved server (K2 0.45.5 `thread-push-v1`). Keyed
// by server id (MA2); every call runs on `scopeFor(serverId)` (MS32).
//
// GATE: `threadPush[serverId]` mirrors that server's `/boot-status`
// `features[]`. Until it reads true, no bell renders and nothing here
// calls `/cli/notify/*`. Prefs are fetched when the Servers sheet or the
// Sessions drawer opens, and again on `notify_prefs_changed`. Writes are
// optimistic and roll back on any error.
//
// The same record holds the person's computer sounds (K5 0.47.7
// `notify-sound-v1`): which agents make a sound on their computers. Gate
// two: `sound` is sent only while the server lists that feature
// (`notifySoundOn`, read when it is chosen and again when the request goes
// out), because an older server answers 200 and drops it. It has nothing to
// do with this phone's pushes.
//
// ONE LOGIN: all of it is one person's. A saved server keeps its id when
// someone else signs in, so every change and every read is tied to the
// login (name and token) it started with: it goes out only with that one,
// and its answer counts only while that one stands. Another person, or
// nobody, signed in: what was held is forgotten at once.

/** What a read came to: "later" may be tried again by itself; "signin"
 *  waits for a new session; "refused" hides the sounds (`soundClosed`). */
export type NotifyRead = "ok" | "later" | "signin" | "refused";

/** Why this login gets no sound choices on a server. `reserved` and
 *  `no-route` are for good: not asked again (until another login, or a
 *  server that restarted, maybe newer). `role` may change. */
export interface SoundClosed {
  why: "reserved" | "role" | "no-route";
  /** The server's own words, for `reserved`. */
  hint: string | null;
}

/** A sound choice that was not saved: `at` is the switch it belongs to
 *  ("all", "when", or an agent's project id). */
export interface SoundError {
  at: string;
  text: string;
}

interface NotifyPrefsState {
  /** Server id → has `thread-push-v1`. Absent = not probed yet. */
  threadPush: Record<string, boolean>;
  /** Server id → the caller's prefs there (last good read or write). */
  prefs: Record<string, NotifyPrefs>;
  /** Server id → the last bell write's error, cleared by the next one. */
  errors: Record<string, string | null>;
  /** Server id → the last sound write's error, cleared by the next one. */
  soundErrors: Record<string, SoundError | null>;
  /** Server id → no sound choices for this login there. */
  soundClosed: Record<string, SoundClosed>;
  /** Probe the feature only (cached boot-status). True when on. */
  probe: (serverId: string) => Promise<boolean>;
  /** Probe the feature, then fetch prefs when on. */
  load: (serverId: string) => Promise<NotifyRead>;
  /** Refetch prefs for a server already known to have the feature. */
  refresh: (serverId: string) => Promise<NotifyRead>;
  setServerEnabled: (serverId: string, enabled: boolean) => Promise<boolean>;
  /** `null` resets the workspace to its default. */
  setWorkspacePush: (
    serverId: string,
    projectId: string,
    threadPush: boolean | null
  ) => Promise<boolean>;
  /** One agent's sound on my computers; `null` = not chosen. */
  setAgentSound: (serverId: string, projectId: string, sound: boolean | null) => Promise<boolean>;
  /** Every agent's, `null` = not chosen. The server drops the choices made
   *  for single agents, whatever the value. */
  setEveryAgentSound: (serverId: string, all: boolean | null) => Promise<boolean>;
  /** What makes a sound. */
  setSoundWhen: (serverId: string, when: NotifySoundWhen) => Promise<boolean>;
  clearSoundError: (serverId: string) => void;
  /** The server's login changed. `same`: the same person, with a new
   *  session: what is shown stays, changes not saved yet are dropped. Else
   *  everything of theirs goes. */
  loginChanged: (serverId: string, same: boolean) => void;
  forget: (serverId: string) => void;
}

/** Who is signed in to a saved server, and with which session. */
interface Login {
  user: string;
  token: string;
}

type Saved = Pick<ReturnType<typeof useServersStore.getState>, "servers" | "tokens">;

function loginIn(s: Saved, serverId: string): Login {
  const user = s.servers.find((x) => x.id === serverId)?.username ?? "";
  return { user: user.trim().toLowerCase(), token: s.tokens[serverId] ?? "" };
}

const loginOf = (serverId: string): Login => loginIn(useServersStore.getState(), serverId);
const sameLogin = (a: Login, b: Login) => a.user === b.user && a.token === b.token;

/** `scope` for one request that may go out only while `ok` holds. The token
 *  is read when the request really leaves (it may wait for one of the
 *  server's places, or go twice), so that is where it is refused. The name
 *  too: the answer's role isn't noted for someone else. */
function whileOk(scope: ServerScope, ok: () => boolean): ServerScope {
  const held =
    (read: () => string): (() => string) =>
    () => {
      if (!ok()) throw new Error(SESSION_CHANGED);
      return read();
    };
  return Object.create(scope, {
    id: { value: scope.id, enumerable: true },
    token: { value: held(() => scope.token()), enumerable: true },
    username: { value: held(() => scope.username()), enumerable: true },
  }) as ServerScope;
}

/** Why a change was dropped, after "Could not save: " on a bell. */
const SESSION_CHANGED = "your sign-in changed";
const SOUND_NOT_SAVED = "Could not save. Try again later.";

/** An agent's sound when nobody chose for it alone: the choice for every
 *  agent, else the default. The default also takes the agent's own shared
 *  switch, which isn't in the caller's GET: a guess the server's answer
 *  corrects a moment later. */
function followSound(
  w: NotifyWorkspacePref,
  all: boolean | null,
  defaultOn: boolean | null
): NotifyWorkspacePref {
  if (w.sound === undefined) return w;
  if (all !== null) return { ...w, sound: all, soundSource: "all" };
  // Already on the default: that value is the server's own.
  if (w.soundSource === "default") return w;
  return { ...w, sound: defaultOn ?? w.sound, soundSource: "default" };
}

/** Same shape the server will answer with, applied ahead of the answer. */
function applyWrite(p: NotifyPrefs, body: NotifyPrefsWrite): NotifyPrefs {
  let next = p;
  if (body.server) {
    next = { ...next, server: { enabled: body.server.enabled, source: "user" } };
  }
  if (body.sound && next.sound) {
    const { all, when } = body.sound;
    const sound = { ...next.sound, ...(all === undefined ? {} : { all }), ...(when === undefined ? {} : { when }) };
    next = { ...next, sound };
    if (all !== undefined) {
      next = { ...next, workspaces: next.workspaces.map((w) => followSound(w, all, sound.default.on)) };
    }
  }
  if (body.workspace) {
    const { projectId, threadPush, sound } = body.workspace;
    next = {
      ...next,
      workspaces: next.workspaces.map((w): NotifyWorkspacePref => {
        if (w.projectId !== projectId) return w;
        let row = w;
        if (threadPush === null) {
          // The workspace's `*` default is not in the caller's GET; the
          // server's answer corrects this guess a moment later.
          const { updatedBy: _by, updatedAt: _at, ...rest } = row;
          row = { ...rest, threadPush: next.default, source: "default" };
        } else if (threadPush !== undefined) {
          row = { ...row, threadPush, source: "user", updatedBy: next.principal || row.updatedBy };
        }
        if (sound === null) {
          row = followSound(row, next.sound?.all ?? null, next.sound?.default.on ?? null);
        } else if (sound !== undefined) {
          row = { ...row, sound, soundSource: "user" };
        }
        return row;
      }),
    };
  }
  return next;
}

/** The server's refusal by name. `error` is an object `{code, hint}` from
 *  the route itself, or a plain string from the checks before it. */
const refusalOf = (r: ApiResponse<unknown>): string => r.code ?? r.error ?? "";

function closedBy(r: ApiResponse<unknown>): SoundClosed | null {
  const why = refusalOf(r);
  if (r.status === 403 && why === "reserved_login") return { why: "reserved", hint: r.code ? r.error ?? null : null };
  if (r.status === 403 && why === "role_required") return { why: "role", hint: null };
  // Any other 404 is not the server's: the relay says it while the server
  // is away.
  if (r.status === 404 && (why === "route not found" || why === "route_unclassified")) {
    return { why: "no-route", hint: null };
  }
  return null;
}

const needsSignIn = (r: ApiResponse<unknown>) =>
  r.status === 401 || (r.status === 403 && /invalid or missing (?:auth )?token|device_session_ended/i.test(refusalOf(r)));

/** The line under a sound switch whose change wasn't saved. */
function soundErrorText(r: ApiResponse<unknown> | null): string {
  if (r && needsSignIn(r)) return "Could not save. Sign in to this server again.";
  if (r && r.status === 403 && refusalOf(r) === "password_change_required") {
    return "Could not save. Change your password on this server first.";
  }
  // The route's own hint (a 400): what was wrong, in its words.
  if (r?.status === 400 && r.error) return `Could not save: ${r.error}`;
  return SOUND_NOT_SAVED;
}

interface Op {
  body: NotifyPrefsWrite;
  /** The sound switch it belongs to; null: a bell. */
  soundAt: string | null;
  /** Who made it. */
  login: Login;
  done: (ok: boolean) => void;
}

/** Writes to one server still under way: what it last said, and the
 *  changes shown on top of it, sent one after another. */
interface Lane {
  base: NotifyPrefs;
  ops: Op[];
  /** A read was asked for, or came back, in the meantime: read again after. */
  reread: boolean;
}

export const useNotifyPrefsStore = create<NotifyPrefsState>((set, get) => {
  const lanes = new Map<string, Lane>();
  /** Counts every read started and every write, per server: an answer from
   *  before a newer one never lands over it. */
  const turns = new Map<string, number>();
  /** The newest read's turn, per server. */
  const reads = new Map<string, number>();
  let turn = 0;
  const nextTurn = (id: string) => {
    turns.set(id, ++turn);
    return turn;
  };
  /** The run of the server that said it has no such route: one that
   *  restarted is maybe newer. */
  const closedBoot = new Map<string, string>();
  const bootOf = (id: string) => bootInfoFor(id)?.instanceId ?? "";

  const put = (serverId: string, p: NotifyPrefs) => set({ prefs: { ...get().prefs, [serverId]: p } });

  function close(serverId: string, c: SoundClosed): void {
    closedBoot.set(serverId, bootOf(serverId));
    set({ soundClosed: { ...get().soundClosed, [serverId]: c } });
  }

  function reopen(serverId: string): void {
    closedBoot.delete(serverId);
    if (!get().soundClosed[serverId]) return;
    const { [serverId]: _c, ...soundClosed } = get().soundClosed;
    set({ soundClosed });
  }

  /** Refused for good, and nothing changed since. */
  function shut(serverId: string): boolean {
    const c = get().soundClosed[serverId];
    return c?.why === "reserved" || (c?.why === "no-route" && closedBoot.get(serverId) === bootOf(serverId));
  }

  /** May sound choices go to this server now? */
  const soundOpen = (serverId: string) => notifySoundOn(scopeFor(serverId)) && !get().soundClosed[serverId];

  /** The line for a change that was not saved. */
  function notSaved(serverId: string, soundAt: string | null, soundText: string, bellText: string): void {
    if (soundAt === null) set({ errors: { ...get().errors, [serverId]: bellText } });
    else set({ soundErrors: { ...get().soundErrors, [serverId]: { at: soundAt, text: soundText } } });
  }

  async function drain(serverId: string, lane: Lane): Promise<void> {
    while (lane.ops.length) {
      const op = lane.ops[0];
      // Checked here and again as the request leaves: it belongs to the
      // login that made it, and a sound only goes to a server that takes it.
      const ok = () => sameLogin(op.login, loginOf(serverId)) && (op.soundAt === null || soundOpen(serverId));
      let r: ApiResponse<unknown> | null = null;
      let error: string | null = null;
      try {
        if (!ok()) throw new Error(SESSION_CHANGED);
        r = await setNotifyPrefs(whileOk(scopeFor(serverId), ok), op.body);
        if (!r.ok) error = r.error || "Could not save";
      } catch (e) {
        error = e instanceof Error ? e.message : String(e);
      }
      // Another login, or the server is gone: `dropLane` finished them all.
      if (lanes.get(serverId) !== lane) return;
      lane.ops.shift();
      if (error === null) {
        const fresh = parseNotifyPrefs(r?.data);
        lane.base = fresh ?? applyWrite(lane.base, op.body);
        if (!fresh) lane.reread = true;
      } else if (op.soundAt !== null) {
        const closed = r && closedBy(r);
        if (closed) close(serverId, closed);
        // No line where the switches are hidden.
        else if (soundOpen(serverId)) notSaved(serverId, op.soundAt, soundErrorText(r), error);
      } else {
        notSaved(serverId, null, "", error);
      }
      put(serverId, lane.ops.reduce((p, o) => applyWrite(p, o.body), lane.base));
      op.done(error === null);
    }
    lanes.delete(serverId);
    nextTurn(serverId);
    if (lane.reread) void get().refresh(serverId);
  }

  /** End a server's writes now: none of those left goes out, and the answer
   *  to the one that did is ignored. */
  function dropLane(serverId: string): Lane | undefined {
    const lane = lanes.get(serverId);
    if (!lane) return undefined;
    lanes.delete(serverId);
    nextTurn(serverId);
    for (const op of lane.ops) op.done(false);
    return lane;
  }

  function write(serverId: string, body: NotifyPrefsWrite, soundAt: string | null = null): Promise<boolean> {
    const before = get().prefs[serverId];
    if (!before || !get().threadPush[serverId]) return Promise.resolve(false);
    const running = lanes.get(serverId);
    const lane: Lane = running ?? { base: before, ops: [], reread: false };
    nextTurn(serverId);
    put(serverId, applyWrite(before, body));
    if (soundAt === null) set({ errors: { ...get().errors, [serverId]: null } });
    else set({ soundErrors: { ...get().soundErrors, [serverId]: null } });
    return new Promise((done) => {
      lane.ops.push({ body, soundAt, login: loginOf(serverId), done });
      if (running) return;
      lanes.set(serverId, lane);
      void drain(serverId, lane);
    });
  }

  /** Every sound write: never to a server without the feature. */
  function writeSound(serverId: string, at: string, body: NotifyPrefsWrite): Promise<boolean> {
    if (!soundOpen(serverId)) return Promise.resolve(false);
    return write(serverId, body, at);
  }

  return {
    threadPush: {},
    prefs: {},
    errors: {},
    soundErrors: {},
    soundClosed: {},

    probe: async (serverId) => {
      let on = false;
      try {
        on = await serverHasFeature(scopeFor(serverId), FEATURE_THREAD_PUSH);
      } catch {
        on = false;
      }
      if (get().threadPush[serverId] !== on) {
        set({ threadPush: { ...get().threadPush, [serverId]: on } });
      }
      return on;
    },

    load: async (serverId) => {
      if (!(await get().probe(serverId))) return "later";
      return get().refresh(serverId);
    },

    refresh: async (serverId) => {
      if (!get().threadPush[serverId]) return "later";
      if (shut(serverId)) return "refused";
      const lane = lanes.get(serverId);
      if (lane) {
        lane.reread = true;
        return "ok";
      }
      const mine = nextTurn(serverId);
      reads.set(serverId, mine);
      const login = loginOf(serverId);
      const ok = () => sameLogin(login, loginOf(serverId));
      let r: ApiResponse<unknown> | undefined;
      try {
        r = await getNotifyPrefs(whileOk(scopeFor(serverId), ok));
      } catch {
        /* keep the last good read */
      }
      // Whatever it says, it is about another login.
      if (!ok()) return "later";
      if (turns.get(serverId) !== mine) {
        // A newer read stands in for this one. A change was made meanwhile:
        // this answer may be from before it, so read again after it.
        if (reads.get(serverId) !== mine) return "ok";
        return get().refresh(serverId);
      }
      if (!r) return "later";
      if (!r.ok) {
        const closed = closedBy(r);
        if (closed) {
          close(serverId, closed);
          return "refused";
        }
        return needsSignIn(r) ? "signin" : "later";
      }
      const p = parseNotifyPrefs(r.data);
      if (!p) return "later";
      reopen(serverId);
      put(serverId, p);
      return "ok";
    },

    setServerEnabled: (serverId, enabled) => write(serverId, { server: { enabled } }),

    setWorkspacePush: (serverId, projectId, threadPush) =>
      write(serverId, { workspace: { projectId, threadPush } }),

    setAgentSound: (serverId, projectId, sound) =>
      writeSound(serverId, projectId, { workspace: { projectId, sound } }),

    setEveryAgentSound: (serverId, all) => writeSound(serverId, "all", { sound: { all } }),

    setSoundWhen: (serverId, when) => writeSound(serverId, "when", { sound: { when } }),

    clearSoundError: (serverId) => {
      if (get().soundErrors[serverId]) set({ soundErrors: { ...get().soundErrors, [serverId]: null } });
    },

    loginChanged: (serverId, same) => {
      const lane = dropLane(serverId);
      if (same) {
        if (!lane) return;
        put(serverId, lane.base);
        for (const op of lane.ops) notSaved(serverId, op.soundAt, SOUND_NOT_SAVED, SESSION_CHANGED);
        return;
      }
      // What the server can do (`threadPush`) stays: it isn't the person's.
      const { threadPush } = get();
      get().forget(serverId);
      set({ threadPush });
    },

    forget: (serverId) => {
      dropLane(serverId);
      const { [serverId]: _p, ...prefs } = get().prefs;
      const { [serverId]: _t, ...threadPush } = get().threadPush;
      const { [serverId]: _e, ...errors } = get().errors;
      const { [serverId]: _s, ...soundErrors } = get().soundErrors;
      const { [serverId]: _c, ...soundClosed } = get().soundClosed;
      turns.delete(serverId);
      reads.delete(serverId);
      closedBoot.delete(serverId);
      set({ prefs, threadPush, errors, soundErrors, soundClosed });
    },
  };
});

// A removed or re-keyed server starts over (MA2).
onServerForget((id) => useNotifyPrefsStore.getState().forget(id));
// Signing out, or pairing again over this login.
onServerLeave((server) => useNotifyPrefsStore.getState().loginChanged(server.id, false));
// Any other way a login ends or changes (a sign-in over the old one, a
// session that died, a changed password). Runs inside the change itself, so
// nothing is drawn or sent for the new login before.
useServersStore.subscribe((now, before) => {
  if (now.tokens === before.tokens && now.servers === before.servers) return;
  const held = useNotifyPrefsStore.getState();
  const ids = new Set([held.prefs, held.errors, held.soundErrors, held.soundClosed].flatMap((m) => Object.keys(m)));
  for (const id of ids) {
    const was = loginIn(before, id);
    const is = loginIn(now, id);
    if (sameLogin(was, is)) continue;
    held.loginChanged(id, was.user === is.user && !!was.token && !!is.token);
  }
});

/** True once that server is known to have `thread-push-v1`. */
export function threadPushOn(serverId: string | null | undefined): boolean {
  return !!serverId && useNotifyPrefsStore.getState().threadPush[serverId] === true;
}

// ─── Copy (pure) ───

/** Muted line under a server's name in the Servers sheet. */
export function serverBellStatus(p: NotifyPrefs): string {
  if (p.push === "airgap") return "Off: air-gap";
  if (!p.server.enabled) return "Notifications off";
  if (p.push === "dormant") return "Can't send pushes yet";
  return "Notifications on";
}

/** Where a workspace's Thread push setting comes from. */
export function workspaceSourceText(w: NotifyWorkspacePref, principal: string): string {
  if (w.source === "user") {
    const by = (w.updatedBy || "").trim();
    return by && by !== principal ? `Set by ${by}` : "Set by you";
  }
  return `Default (${w.threadPush ? "on" : "off"})`;
}

/** The prefs row for a chat's workspace: by handle (`k2/reviewer` → `k2`),
 *  then by project id. Never guesses. */
export function workspacePrefFor(
  p: NotifyPrefs | undefined,
  match: { handle?: string | null; projectId?: string | null }
): NotifyWorkspacePref | null {
  if (!p) return null;
  const handle = (match.handle || "").trim().split("/")[0];
  if (handle) {
    const hit = p.workspaces.find((w) => w.handle === handle);
    if (hit) return hit;
  }
  const pid = (match.projectId || "").trim();
  if (pid) return p.workspaces.find((w) => w.projectId === pid) ?? null;
  return null;
}

// ─── Computer sounds: copy (pure) ───

/** Whose choice an agent's sound is, under its switch. */
export function soundSourceText(w: Pick<NotifyWorkspacePref, "sound" | "soundSource">): string {
  if (w.soundSource === "user") return "Set by you";
  const now = w.sound ? "on" : "off";
  return w.soundSource === "all" ? `Your choice for every agent (${now})` : `Default (${now})`;
}

/** How many agents this person chose for one by one. */
export function ownSoundChoices(p: NotifyPrefs): number {
  return p.workspaces.filter((w) => w.soundSource === "user").length;
}
