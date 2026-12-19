// Thread notice groups (K2 Design, thread-notice-groups, for 0.46.20
// parity): runs of 3 or more K2 notices of the same family fold into one
// row, "4 jobs added by this workspace’s agent: collect-ovh, backup-db,
// sync-prices and rotate-logs". Pure: what folds, and the group's words.
//
//   - A family comes from a table keyed by `systemNotice.code` (an
//     allowlist). A code not in it never folds: new daemon notices stand
//     alone until someone decides.
//   - Never folded, and a run breaks there: a kind other than info, a
//     notice with actions, a failure (some are posted as info), a security
//     notice (some are posted as info), one that mentions the viewer.
//   - Any person's or agent's message between notices breaks the run. Who
//     made the change doesn't: a group whose members' actors differ (or
//     aren't known) drops "by …".
//   - The subject (the name the group lists) and the actor come from the
//     notice's `subject` and `actor` fields (K2 0.46.19); older servers
//     have only the words, so they are read from those then.
//
// The Thread groups the loaded list first, then windows it (`snapRange`),
// so a group is never split at the window's edge.

import type { CardAuthor } from "./threadModel";
import type { SystemNotice } from "./systemNotice";

/** The fewest notices that fold. Two in a row stay as they are. */
export const MIN_GROUP = 3;

export type NoticeFamily = "job" | "job-ran" | "heartbeat" | "reminder" | "sidecar";

/** The allowlist: code → family. Only job.* is posted to the Thread
 *  today; the others are for when those notices exist. */
const FAMILY_BY_CODE: Readonly<Record<string, NoticeFamily>> = {
  // K2's codes (0.46.19): an edit is job.changed; the same-job 30-minute
  // summary is job.changes_summary. job.secrets_paused and
  // job.grant_added are deliberately NOT here: they never fold.
  "job.added": "job",
  "job.changed": "job",
  "job.removed": "job",
  "job.changes_summary": "job",
  "job.ran": "job-ran",
  "reminder.set": "reminder",
  "reminder.fired": "reminder",
  "sidecar.landed": "sidecar",
  "sidecar.retired": "sidecar",
};

/** A notice's family, or null when it never folds by its code. */
export function noticeFamily(code: string): NoticeFamily | null {
  const c = code.trim();
  if (Object.prototype.hasOwnProperty.call(FAMILY_BY_CODE, c)) return FAMILY_BY_CODE[c];
  if (/^heartbeat\.changed(\.[a-z0-9_]+)*$/i.test(c)) return "heartbeat";
  return null;
}

/** Failures, whatever their kind (some are posted as info). */
const FAILURE_CODES: ReadonlySet<string> = new Set([
  "reminder.missed",
  "reminder.undeliverable",
  "sidecar.land_conflict",
  "doc.conflict",
]);
/** Security notices: secrets, vault grants, access and role changes. */
const SECURITY_PREFIXES = ["vault.", "secrets.", "access.", "role."] as const;
const SECURITY_CODES: ReadonlySet<string> = new Set([
  "app.test_guest_added",
  "app.voice_record_granted",
  // K2 Design's family table, never folded by name (so a later family
  // entry can't pull them in): a job's secrets paused or a grant added,
  // and a wake-when rename.
  "job.secrets_paused",
  "job.grant_added",
  "heartbeat.when.renamed",
]);

export function isFailureCode(code: string): boolean {
  const c = code.trim().toLowerCase();
  return FAILURE_CODES.has(c) || c.split(".").includes("failed");
}

export function isSecurityCode(code: string): boolean {
  const c = code.trim().toLowerCase();
  return SECURITY_CODES.has(c) || SECURITY_PREFIXES.some((p) => c.startsWith(p));
}

// ── Reading the words (older servers) ─────────────────────────────────

const BOLD = /\*\*(.+?)\*\*/;
/** After the subject: a verb or two, "by", then who, up to the end of the
 *  clause (": ", ". ", "; ", ", " or the end of the line). */
const BY_ACTOR = /^(\s+[a-z0-9][\w-]*(?:\s+[a-z0-9][\w-]*){0,2}?)\s+by\s+(.+?)\s*(?=:\s|:$|\.\s|\.$|;\s|;$|,\s|$)/i;

/** The straight apostrophe as the curly one (our own words use ’). */
export function curly(s: string): string {
  return s.replace(/'/g, "’");
}

/** The first bold `**…**` in the words: the name a job notice carries. */
export function subjectFromWords(text: string): string | null {
  const m = BOLD.exec(text);
  const s = m ? m[1].trim() : "";
  return s || null;
}

/** "by …" right after the subject, and where it sits in `text`. */
function actorMatch(text: string): { actor: string; start: number; end: number } | null {
  const b = BOLD.exec(text);
  if (!b) return null;
  const from = b.index + b[0].length;
  const rest = text.slice(from);
  const nl = rest.indexOf("\n");
  const line = nl >= 0 ? rest.slice(0, nl) : rest;
  const m = BY_ACTOR.exec(line);
  if (!m) return null;
  const actor = m[2].trim();
  if (!actor) return null;
  // " by <actor>": from the end of the verb to the end of the clause.
  return { actor, start: from + m[1].length, end: from + m[0].length };
}

/** Who the words say made the change ("job **x** added by this
 *  workspace's agent: …" → "this workspace’s agent"), curly apostrophes;
 *  null when they don't say. */
export function actorFromWords(text: string): string | null {
  const m = actorMatch(text);
  return m ? curly(m.actor) : null;
}

// ── Subject and actor ─────────────────────────────────────────────────

/** The name a group lists for a notice. */
export function noticeSubject(n: SystemNotice): string | null {
  return n.subject?.trim() || subjectFromWords(n.text);
}

/** Who made the change: a key to compare members by, and what "by …"
 *  says. Null when unknown. */
export type NoticeActorInfo = { key: string; words: string };

const OWN_AGENT = "this workspace’s agent";

/** K2 Design's actor words (design.md): the owner token → "Owner"; a login
 *  → its username; the workspace's own agent → "this workspace’s agent",
 *  any other agent → its handle; anything else → its name or login. The
 *  field has no "own workspace" bit, so the notice's words decide that
 *  one (the daemon writes "this workspace's agent" for its own agent). */
function actorWordsFromField(a: CardAuthor, fromWords: string | null): string {
  const kind = a.kind.toLowerCase();
  if (kind === "owner") return "Owner";
  if (kind === "user") return a.login;
  if (kind === "agent") return fromWords && fromWords.toLowerCase() === OWN_AGENT ? OWN_AGENT : a.login;
  return a.name || a.login;
}

export function noticeActor(n: SystemNotice): NoticeActorInfo | null {
  const fromWords = actorFromWords(n.text);
  if (n.actor) {
    // The field decides who and how it's worded; the words only say
    // whether an agent is this workspace's own.
    const key = `${n.actor.kind.toLowerCase()}:${n.actor.login.toLowerCase()}`;
    return { key, words: actorWordsFromField(n.actor, fromWords) };
  }
  if (!fromWords) return null;
  return { key: `words:${fromWords.toLowerCase()}`, words: fromWords };
}

// ── Mentions ──────────────────────────────────────────────────────────

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The viewer's login or display name as a whole word in the words (no
 *  `mentions` field exists). Being the actor ("added by pat") is not a
 *  mention: that phrase is left out. */
export function mentionsViewer(n: SystemNotice, viewer: readonly string[]): boolean {
  const names = viewer.map((v) => v.trim()).filter((v) => v.length > 0);
  if (!names.length) return false;
  let text = n.text;
  const by = actorMatch(text);
  if (by) text = text.slice(0, by.start) + text.slice(by.end);
  // Not inside a longer name or path: `pat-backup`, `job:pat.sh`.
  const wordRe = (name: string, flags: string) => new RegExp(`(^|[^\\w.:/-])@?${escapeRe(name)}(?![\\w-]|\\.\\w)`, flags);
  // Being the actor isn't a mention. When the words don't say "by <you>"
  // (e.g. a summary line) but the actor field names a person who is the
  // viewer, their one appearance is the actor's, not a mention.
  if (!by && n.actor && n.actor.kind.toLowerCase() === "user") {
    const actor = n.actor.login.trim().toLowerCase();
    const me = names.find((name) => name.toLowerCase() === actor);
    if (me) text = text.replace(wordRe(me, "i"), "$1");
  }
  return names.some((name) => wordRe(name, "i").test(text));
}

// ── Folding ───────────────────────────────────────────────────────────

/** Why a notice can never be in a group (a run breaks on it). */
export function neverFolds(n: SystemNotice, viewer: readonly string[]): boolean {
  if (n.kind !== "info") return true;
  if (n.actions.length > 0) return true;
  if (isFailureCode(n.code) || isSecurityCode(n.code)) return true;
  if (mentionsViewer(n, viewer)) return true;
  return false;
}

/** The family a notice folds by, or null when it stands alone. */
export function foldFamily(n: SystemNotice, viewer: readonly string[]): NoticeFamily | null {
  if (neverFolds(n, viewer)) return null;
  const fam = noticeFamily(n.code);
  // Nothing to name it by: it stands alone.
  if (!fam || !noticeSubject(n)) return null;
  return fam;
}

/** What the Thread draws, in order. `start`/`end` index the input. */
export type FoldItem =
  | { kind: "message"; index: number }
  | { kind: "notice"; index: number }
  | { kind: "group"; family: NoticeFamily; start: number; end: number };

/** Fold the loaded Thread: each item is a drawn notice or null (a message
 *  from a person or agent, or anything else that isn't a notice row). */
export function foldNotices(items: readonly (SystemNotice | null)[], viewer: readonly string[]): FoldItem[] {
  const out: FoldItem[] = [];
  const fams = items.map((n) => (n ? foldFamily(n, viewer) : null));
  let i = 0;
  while (i < items.length) {
    const fam = fams[i];
    if (!items[i]) {
      out.push({ kind: "message", index: i });
      i++;
      continue;
    }
    if (!fam) {
      out.push({ kind: "notice", index: i });
      i++;
      continue;
    }
    let j = i + 1;
    while (j < items.length && fams[j] === fam) j++;
    if (j - i >= MIN_GROUP) {
      out.push({ kind: "group", family: fam, start: i, end: j });
    } else {
      for (let k = i; k < j; k++) out.push({ kind: "notice", index: k });
    }
    i = j;
  }
  return out;
}

export type GroupSpan = { start: number; end: number };

/** The groups' spans, in order. */
export function groupSpans(items: readonly FoldItem[]): GroupSpan[] {
  const spans: GroupSpan[] = [];
  for (const it of items) if (it.kind === "group") spans.push({ start: it.start, end: it.end });
  return spans;
}

/** A drawn range [lo, hi) widened so no group is cut at either edge. */
export function snapRange(lo: number, hi: number, spans: readonly GroupSpan[]): { lo: number; hi: number } {
  let a = lo;
  let b = hi;
  for (const s of spans) {
    if (s.start < a && a < s.end) a = s.start;
    if (s.start < b && b < s.end) b = s.end;
  }
  return { lo: a, hi: b };
}

/** An index moved past the group it falls inside (a trim's new top: the
 *  whole group leaves rather than half of it). */
export function snapPast(idx: number, spans: readonly GroupSpan[]): number {
  for (const s of spans) if (s.start < idx && idx < s.end) return s.end;
  return idx;
}

// ── Words ─────────────────────────────────────────────────────────────

const VERB_BY_CODE: Readonly<Record<string, string>> = {
  "job.added": "added",
  "job.changed": "changed",
  "reminder.set": "set",
  "reminder.fired": "fired",
  // job.changes_summary has no verb of its own: any group with one reads
  // "N job changes" (K2 Design).
  "job.removed": "removed",
  "sidecar.landed": "landed",
  "sidecar.retired": "retired",
};

/** Families whose notices have no actor ("3 jobs ran"). */
const NO_ACTOR: ReadonlySet<NoticeFamily> = new Set<NoticeFamily>(["job-ran"]);

function countPhrase(family: NoticeFamily, members: readonly SystemNotice[]): string {
  const n = members.length;
  const verbs = new Set(members.map((m) => VERB_BY_CODE[m.code] ?? ""));
  const verb = verbs.size === 1 ? [...verbs][0] : "";
  switch (family) {
    case "job":
      return verb ? `${n} jobs ${verb}` : `${n} job changes`;
    case "sidecar":
      return verb ? `${n} sidecars ${verb}` : `${n} sidecar changes`;
    case "job-ran":
      return `${n} jobs ran`;
    case "heartbeat":
      return `${n} heartbeat changes`;
    case "reminder":
      return verb ? `${n} reminders ${verb}` : `${n} reminder updates`;
  }
}

export type GroupWords = {
  /** "4 jobs added" (weight 500, the primary colour). */
  count: string;
  /** "this workspace’s agent", or null: actors differ or aren't known. */
  by: string | null;
  /** The names shown, oldest first (bold, never broken). */
  names: string[];
  /** How many more names there are ("and N more"); 0 for none. */
  more: number;
  /** "4 jobs added by this workspace’s agent": the label and the head of
   *  the words. */
  label: string;
  /** The whole line: "4 jobs added by this workspace’s agent: a, b, c and d". */
  text: string;
};

/** "a", "a and b", "a, b and c". */
export function joinNames(parts: readonly string[]): string {
  if (parts.length <= 1) return parts[0] ?? "";
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

/** The group row's words. Names: each distinct subject once, oldest first;
 *  up to four are all named, five or more name three, then "and N more". */
export function groupWords(family: NoticeFamily, members: readonly SystemNotice[]): GroupWords {
  const count = countPhrase(family, members);
  let by: string | null = null;
  if (!NO_ACTOR.has(family)) {
    const actors = members.map(noticeActor);
    const first = actors[0];
    if (first && actors.every((a) => a && a.key === first.key)) by = first.words;
  }
  const all: string[] = [];
  const seen = new Set<string>();
  for (const m of members) {
    const s = noticeSubject(m);
    if (!s || seen.has(s)) continue;
    seen.add(s);
    all.push(s);
  }
  const names = all.length <= 4 ? all : all.slice(0, 3);
  const more = all.length - names.length;
  const label = by ? `${count} by ${by}` : count;
  const list = more ? `${names.join(", ")} and ${more} more` : joinNames(names);
  return { count, by, names, more, label, text: list ? `${label}: ${list}` : label };
}

/** The group row's spoken label: "4 jobs added by this workspace’s agent,
 *  9:10 to 10:45 AM. Show them." (", new" before the full stop when it holds
 *  unread). `when`: the group's time, "" when not known. */
export function groupAriaLabel(words: GroupWords, open: boolean, unread: boolean, when = ""): string {
  return `${words.label}${when ? `, ${when}` : ""}${unread ? ", new" : ""}. ${open ? "Hide" : "Show"} them.`;
}
