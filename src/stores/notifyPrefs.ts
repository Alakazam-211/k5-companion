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
import { bootInfoFor, notifySoundOn, scopeFor } from "../api/scope";
import { onServerForget } from "./servers";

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
// (`notifySoundOn`, read at the moment of sending), because an older server
// answers 200 and drops it. It has nothing to do with this phone's pushes.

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
  forget: (serverId: string) => void;
}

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
  return "Could not save. Try again later.";
}

/** Writes to one server still under way: what it last said, and the
 *  changes shown on top of it, sent one after another. */
interface Lane {
  base: NotifyPrefs;
  ops: { body: NotifyPrefsWrite; soundAt: string | null; done: (ok: boolean) => void }[];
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
  /** The login each server's prefs were read with. */
  const readAs = new Map<string, string>();
  /** What a server that refused for good was asked with. */
  const closedFor = new Map<string, string>();
  const askedWith = (id: string, why: SoundClosed["why"]) =>
    why === "reserved" ? scopeFor(id).username() : bootInfoFor(id)?.instanceId ?? "";

  const put = (serverId: string, p: NotifyPrefs) => set({ prefs: { ...get().prefs, [serverId]: p } });

  function close(serverId: string, c: SoundClosed): void {
    closedFor.set(serverId, askedWith(serverId, c.why));
    set({ soundClosed: { ...get().soundClosed, [serverId]: c } });
  }

  function reopen(serverId: string): void {
    closedFor.delete(serverId);
    if (!get().soundClosed[serverId]) return;
    const { [serverId]: _c, ...soundClosed } = get().soundClosed;
    set({ soundClosed });
  }

  /** Refused for good, and nothing changed since. */
  function shut(serverId: string): boolean {
    const c = get().soundClosed[serverId];
    return !!c && c.why !== "role" && closedFor.get(serverId) === askedWith(serverId, c.why);
  }

  async function drain(serverId: string, lane: Lane): Promise<void> {
    while (lane.ops.length) {
      const op = lane.ops[0];
      let r: ApiResponse<unknown> | null = null;
      let error: string | null = null;
      try {
        r = await setNotifyPrefs(scopeFor(serverId), op.body);
        if (!r.ok) error = r.error || "Could not save";
      } catch (e) {
        error = e instanceof Error ? e.message : String(e);
      }
      // Forgotten meanwhile: nothing left to show it on.
      if (lanes.get(serverId) !== lane) {
        for (const left of lane.ops) left.done(false);
        return;
      }
      lane.ops.shift();
      if (error === null) {
        const fresh = parseNotifyPrefs(r?.data);
        lane.base = fresh ?? applyWrite(lane.base, op.body);
        if (!fresh) lane.reread = true;
      } else if (op.soundAt !== null) {
        const closed = r && closedBy(r);
        if (closed) close(serverId, closed);
        else set({ soundErrors: { ...get().soundErrors, [serverId]: { at: op.soundAt, text: soundErrorText(r) } } });
      } else {
        set({ errors: { ...get().errors, [serverId]: error } });
      }
      put(serverId, lane.ops.reduce((p, o) => applyWrite(p, o.body), lane.base));
      op.done(error === null);
    }
    lanes.delete(serverId);
    nextTurn(serverId);
    if (lane.reread) void get().refresh(serverId);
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
      lane.ops.push({ body, soundAt, done });
      if (running) return;
      lanes.set(serverId, lane);
      void drain(serverId, lane);
    });
  }

  /** Every sound write: never to a server without the feature. */
  function writeSound(serverId: string, at: string, body: NotifyPrefsWrite): Promise<boolean> {
    if (!notifySoundOn(scopeFor(serverId)) || get().soundClosed[serverId]) return Promise.resolve(false);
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
      // Another login on this server: the last one's choices aren't theirs.
      const was = readAs.get(serverId);
      if (was !== undefined && was !== scopeFor(serverId).username()) get().forget(serverId);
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
      let r: ApiResponse<unknown> | undefined;
      try {
        r = await getNotifyPrefs(scopeFor(serverId));
      } catch {
        /* keep the last good read */
      }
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
      readAs.set(serverId, scopeFor(serverId).username());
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

    forget: (serverId) => {
      const { [serverId]: _p, ...prefs } = get().prefs;
      const { [serverId]: _t, ...threadPush } = get().threadPush;
      const { [serverId]: _e, ...errors } = get().errors;
      const { [serverId]: _s, ...soundErrors } = get().soundErrors;
      const { [serverId]: _c, ...soundClosed } = get().soundClosed;
      lanes.delete(serverId);
      turns.delete(serverId);
      reads.delete(serverId);
      readAs.delete(serverId);
      closedFor.delete(serverId);
      set({ prefs, threadPush, errors, soundErrors, soundClosed });
    },
  };
});

// A removed or re-keyed server starts over (MA2).
onServerForget((id) => useNotifyPrefsStore.getState().forget(id));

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
