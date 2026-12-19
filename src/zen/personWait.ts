// Who waits on a person, as K5 0.47.7 and later say it. The one place that
// reads these fields. Two shapes, one fact (the daemon makes both from the
// session's row):
//
//   a snapshot row, and an `activity_changed` frame's row:
//     waitsOnPerson: {by: "lead"|"subagent", on, since, confirmed} | null
//   the owner's Thread turn:
//     sessionId, waitingBy, waitingSince, waitingConfirmed (null: nobody)
//
// A missing field is "not known", never "nobody": an older server, or a
// guest's frame. So is a value this phone can't read.

export type PersonWait = {
  /** The agent itself, or a subagent of it (the agent may be at work).
   *  Null: not known. */
  by: "lead" | "subagent" | null;
  /** On what. Null: not known, or a word this phone doesn't have. The
   *  server's own text is never shown. */
  on: "permission" | "question" | null;
  /** When it asked (server ms). Null: not known. */
  since: number | null;
  /** False: nothing has confirmed the wait for 30 minutes. It isn't over. */
  confirmed: boolean;
};

/** A wait, null (nobody is waited for) or undefined (not known). */
export type SaidWait = PersonWait | null | undefined;

type Raw = Record<string, unknown>;

const byOf = (v: unknown): PersonWait["by"] => (v === "lead" || v === "subagent" ? v : null);
const onOf = (v: unknown): PersonWait["on"] => (v === "permission" || v === "question" ? v : null);
const sinceOf = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);

/** A snapshot or frame row's `waitsOnPerson`. An object always means that
 *  somebody waits, also when part of it can't be read. */
export function rowWait(row: unknown): SaidWait {
  const v = (row as Raw | null | undefined)?.waitsOnPerson;
  if (v === null) return null;
  if (typeof v !== "object" || Array.isArray(v)) return undefined;
  const w = v as Raw;
  return { by: byOf(w.by), on: onOf(w.on), since: sinceOf(w.since), confirmed: w.confirmed !== false };
}

/** A Thread turn body's `waiting…` fields.
 *
 *  Null is no news while a message is being delivered, or before the turn
 *  has a session: the server fills these fields only in phase `waiting`,
 *  and a message sent to an agent at a prompt is "delivering". */
export function turnWait(body: unknown): SaidWait {
  if (!body || typeof body !== "object") return undefined;
  const b = body as Raw;
  const by = byOf(b.waitingBy);
  if (by) return { by, on: onOf(b.waitingOn), since: sinceOf(b.waitingSince), confirmed: b.waitingConfirmed !== false };
  const nobody = b.waitingBy === null && b.waitingSince == null && b.waitingConfirmed == null;
  return nobody && b.phase !== "delivering" && turnSession(b) ? null : undefined;
}

/** The session a turn body is about; null: it doesn't say. */
export function turnSession(body: unknown): string | null {
  const v = (body as Raw | null | undefined)?.sessionId;
  return typeof v === "string" && v ? v : null;
}

export function sameWait(a: SaidWait, b: SaidWait): boolean {
  if (!a || !b) return a === b;
  return a.by === b.by && a.on === b.on && a.since === b.since && a.confirmed === b.confirmed;
}

/** One wait for a chat with several sessions, in the order of the server's
 *  own summary, so a list row and the open chat's strip name the same one:
 *  a confirmed wait, then the agent's own before a subagent's, then the
 *  longest (an unknown time last). Undefined when any is not known. */
export function oneWait(all: readonly SaidWait[]): SaidWait {
  if (!all.length || all.some((w) => w === undefined)) return undefined;
  const waits = all.filter((w): w is PersonWait => !!w);
  const rank = (w: PersonWait) => (w.confirmed ? 0 : 2) + (w.by === "subagent" ? 1 : 0);
  const since = (w: PersonWait) => w.since ?? Number.MAX_SAFE_INTEGER;
  return waits.sort((a, b) => rank(a) - rank(b) || since(a) - since(b))[0] ?? null;
}

/** A clock a little behind the server's is no future time. */
const AHEAD_MS = 60_000;
/** No prompt is this old: better no time than a wrong one. */
const TOO_OLD_MS = 30 * 24 * 60 * 60_000;

/** `since` when it can be shown at `serverNow`, else null. */
export function shownSince(since: number | null, serverNow: number): number | null {
  return since !== null && since <= serverNow + AHEAD_MS && since >= serverNow - TOO_OLD_MS ? since : null;
}
