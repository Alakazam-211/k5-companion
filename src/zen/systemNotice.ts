// K2's own notices in an agent's Thread (thread-system-notice-v1, K2
// 0.46.15): a message the agent didn't take, a job added, an App's test
// guest, a heartbeat turned off. The daemon posts them from `k2`, stamped
// `author: {kind: "system", login: "k2"}`, with a `systemNotice` field
// that says what it is. Only the daemon can set either (every post door
// refuses or strips them), so the stamp and the field, never the words,
// say a post is K2's. `notice` is a different field: a mail notice's card,
// which keeps drawing as it did.
//
//   systemNotice: {kind: "info" | "delivery" | "action", code,
//                  actions?: [{id, label, route?, body?, workspace?, doneAt?, doneBy?}]}
//
// Every read of that shape is here (`parseSystemNotice`, the desktop's
// rule), so a change to the wire shape is a change to this one file. A row
// draws only on a server that lists the feature (`drawnNotice`).

import type { CardAuthor } from "./threadModel";
import { productOr } from "../lib/serverBrand";

/** The `/boot-status` key of a server that posts these. */
export const FEATURE_THREAD_SYSTEM_NOTICE = "thread-system-notice-v1" as const;

/** info: something K2 says (quiet). delivery: a message may not have
 *  reached the agent (the warning tone). action: a step waits on a person. */
export type SystemNoticeKind = "info" | "delivery" | "action";

const KINDS: ReadonlySet<string> = new Set<SystemNoticeKind>(["info", "delivery", "action"]);

/** What a button does. `post`: send `body` to a daemon route on the
 *  Thread's own server. `open_terminal`: this app opens the terminal of the
 *  agent at `workspace` (null: this Thread's agent). `link_calendar` and
 *  `add_login` are desktop steps (a Settings form, a sign-in sheet) this
 *  app has no screen for: they draw a line that says so, not a button. */
export type SystemNoticeCall =
  | { kind: "post"; route: string; body: Record<string, unknown> }
  | { kind: "open_terminal"; workspace: string | null }
  | { kind: "link_calendar"; address: string; provider: "gmail" | "microsoft"; workspace: string }
  | { kind: "add_login"; tool: string };

/** A button that already ran (the daemon's `doneAt` and `doneBy`). */
export type SystemNoticeDone = {
  /** Unix seconds. */
  at: number;
  /** Who pressed it; null when the notice doesn't say. */
  by: CardAuthor | null;
};

export type SystemNoticeAction = {
  id: string;
  label: string;
  call: SystemNoticeCall;
  /** Set once it ran (Send again runs once): drawn done, not as a button. */
  done: SystemNoticeDone | null;
};

export type SystemNotice = {
  kind: SystemNoticeKind;
  /** The server sent a kind this app doesn't know, or none: drawn as info,
   *  but never folded (noticeGroups.ts). */
  unknownKind?: true;
  /** The daemon's stable code (`delivery.not_taken.never_read_in`,
   *  `job.added`, …); "" when none. */
  code: string;
  /** The words without the leading "K2: " or "[K2] " (the row's label
   *  says who). What Copy, Save to stash and Search use. */
  text: string;
  actions: SystemNoticeAction[];
  /** What it is about (`collect-ovh`), K2 0.46.19; absent on older
   *  servers (noticeGroups.ts reads the words then). */
  subject?: string;
  /** Who made the change, K2 0.46.19 (`{kind, login, name?}` as `doneBy`,
   *  or `agent:<handle>` / `login:<username>` / `owner`); absent on older
   *  servers. */
  actor?: CardAuthor;
};

/** Send again. */
export const RESEND_ACTION_ID = "resend";
/** Open its terminal (a step this app takes). */
export const OPEN_TERMINAL_ACTION_ID = "open_terminal";
/** "Link read-only" on a calendar link request (a desktop form). */
export const LINK_CALENDAR_ACTION_ID = "link_calendar";
/** Out of usage: switch the server default to the login with room. */
export const LLM_SWITCH_ACTION_ID = "llm_switch";
/** The one route `llm_switch` posts to. */
export const LLM_SWITCH_ROUTE = "llm/accounts/switch";
/** Out of usage: add a login for the tool (a desktop sign-in sheet). */
export const LLM_ADD_LOGIN_ACTION_ID = "llm_add_login";
/** Turn back on a heartbeat the daemon turned off after repeated failures. */
export const HEARTBEAT_ENABLE_ACTION_ID = "heartbeat_enable";
/** The one route `heartbeat_enable` posts to. */
export const HEARTBEAT_ENABLE_ROUTE = "heartbeat/enable";

/** The most buttons one notice draws. */
const MAX_ACTIONS = 4;

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The lead older servers put on their notices ("K2: " / "[K2] "). */
const OLD_LEAD_NAME = "K2";

/** `text` without one leading "<product>: " or "[<product>] " (a server
 *  stamps its notices with its own productName; the brand when it hasn't
 *  said one), nor "K2: " / "[K2] " (older servers).
 *  Case-insensitive, at the start only. `product` is the notice's server's
 *  product name. */
export function stripSystemLead(text: string, product?: string | null): string {
  const names: string[] = [];
  for (const n of [productOr(product), OLD_LEAD_NAME]) {
    if (!names.some((m) => m.toLowerCase() === n.toLowerCase())) names.push(n);
  }
  const alt = names.map(escapeRe).join("|");
  return text.replace(new RegExp(`^(?:(?:${alt}):|\\[(?:${alt})\\])\\s*`, "i"), "");
}

/** A button's route without its `/cli/` (`thread/resend`), from
 *  `/cli/thread/resend` or `thread/resend`. Null for anything else: a host,
 *  a parent step, a query, another API. */
export function systemNoticeRoute(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const route = raw.startsWith("/cli/") ? raw.slice("/cli/".length) : raw;
  if (!/^[a-z0-9][a-z0-9_-]*(\/[a-z0-9][a-z0-9_-]*)*$/i.test(route)) return null;
  return route;
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** `doneBy` (`{kind, login, name?}`), or null when absent or malformed. */
function parseAuthor(raw: unknown): CardAuthor | null {
  if (!isRecord(raw)) return null;
  const kind = str(raw.kind);
  const login = str(raw.login);
  if (!kind || !login) return null;
  const name = str(raw.name);
  return name ? { kind, login, name } : { kind, login };
}

function parseDone(raw: Record<string, unknown>): SystemNoticeDone | null {
  const at = raw.doneAt;
  if (typeof at !== "number" || !Number.isFinite(at) || at <= 0) return null;
  return { at, by: parseAuthor(raw.doneBy) };
}

function parseAction(raw: unknown): SystemNoticeAction | null {
  if (!isRecord(raw)) return null;
  const id = str(raw.id);
  const label = str(raw.label);
  if (!id || !label) return null;
  const done = parseDone(raw);
  // A step this app takes: never a post, whatever else it carries.
  if (id === OPEN_TERMINAL_ACTION_ID) {
    return { id, label, call: { kind: "open_terminal", workspace: str(raw.workspace) || null }, done };
  }
  if (id === LINK_CALENDAR_ACTION_ID) {
    const body = isRecord(raw.body) ? raw.body : {};
    const provider = body.provider === "gmail" || body.provider === "microsoft" ? body.provider : null;
    const address = str(body.address);
    const workspace = str(body.workspace);
    if (!provider || !address || !workspace) return null;
    return { id, label, call: { kind: "link_calendar", address, provider, workspace }, done };
  }
  if (id === LLM_ADD_LOGIN_ACTION_ID) {
    const tool = str(isRecord(raw.body) ? raw.body.tool : "");
    if (!tool) return null;
    return { id, label, call: { kind: "add_login", tool }, done };
  }
  // Switch to the login with room: only to the switch route, with only
  // the login's id.
  if (id === LLM_SWITCH_ACTION_ID) {
    const accountId = str(isRecord(raw.body) ? raw.body.id : "");
    if (systemNoticeRoute(raw.route) !== LLM_SWITCH_ROUTE || !accountId) return null;
    return { id, label, call: { kind: "post", route: LLM_SWITCH_ROUTE, body: { id: accountId } }, done };
  }
  // Turn a heartbeat back on: only to its route, with only its workspace
  // and name, and only ever on.
  if (id === HEARTBEAT_ENABLE_ACTION_ID) {
    const body = isRecord(raw.body) ? raw.body : {};
    const project = str(body.project);
    const name = str(body.name);
    if (systemNoticeRoute(raw.route) !== HEARTBEAT_ENABLE_ROUTE || !project || !name) return null;
    return { id, label, call: { kind: "post", route: HEARTBEAT_ENABLE_ROUTE, body: { project, name, enabled: true } }, done };
  }
  // Send again posts its body to its route. Any other id is one this app
  // doesn't know: no button (as on the desktop).
  if (id !== RESEND_ACTION_ID) return null;
  const route = systemNoticeRoute(raw.route);
  if (!route) return null;
  return { id, label, call: { kind: "post", route, body: isRecord(raw.body) ? raw.body : {} }, done };
}

/** A doc's `systemNotice` when it draws as a notice row: the system stamp
 *  (the exact kind, so a look-alike never passes), a `systemNotice`
 *  object, a plain line (K2's changed-files card and a mail notice keep
 *  their cards) and not deleted. Null for anything else. */
function noticeField(doc: Record<string, unknown>): Record<string, unknown> | null {
  const author = doc.author;
  if (!isRecord(author) || author.kind !== "system") return null;
  if (doc.deleted === true) return null;
  if ((doc.kind ?? "text") !== "text" || doc.notice != null) return null;
  return isRecord(doc.systemNotice) ? doc.systemNotice : null;
}

/** The notice a Thread doc is, or null when it isn't K2's own (no system
 *  stamp or no `systemNotice`, whatever its words or other fields say), is
 *  a card, or was deleted. A kind this app doesn't know reads as info
 *  and says so (`unknownKind`). */
export function parseSystemNotice(doc: unknown, product?: string | null): SystemNotice | null {
  if (!isRecord(doc)) return null;
  const n = noticeField(doc);
  if (!n) return null;
  const known = typeof n.kind === "string" && KINDS.has(n.kind);
  const kind = known ? (n.kind as SystemNoticeKind) : "info";
  const actions = (Array.isArray(n.actions) ? n.actions : [])
    .map(parseAction)
    .filter((a): a is SystemNoticeAction => a !== null)
    .slice(0, MAX_ACTIONS);
  const body = typeof doc.body === "string" ? doc.body : typeof doc.text === "string" ? doc.text : "";
  const notice: SystemNotice = { kind, code: str(n.code), text: stripSystemLead(body, product), actions };
  if (!known) notice.unknownKind = true;
  // Additive (K2 0.46.19): set only when sent, so older servers' notices
  // keep their exact shape.
  const subject = str(n.subject);
  if (subject) notice.subject = subject;
  const actor = parseNoticeActor(n.actor);
  if (actor) notice.actor = actor;
  return notice;
}

/** `systemNotice.actor`: `{kind, login, name?}` (as `doneBy`), or the
 *  string form `agent:<handle>`, `login:<username>`, `owner`. Null when
 *  absent or malformed. */
export function parseNoticeActor(raw: unknown): CardAuthor | null {
  if (typeof raw !== "string") return parseAuthor(raw);
  const s = raw.trim();
  if (!s) return null;
  if (s.toLowerCase() === "owner") return { kind: "owner", login: "owner" };
  const at = s.indexOf(":");
  if (at <= 0 || at === s.length - 1) return null;
  const tag = s.slice(0, at).trim().toLowerCase();
  const login = s.slice(at + 1).trim();
  if (!login) return null;
  // `login:` is a person's login: the kind `doneBy` gives a person.
  return { kind: tag === "login" ? "user" : tag, login };
}

/** The notice a message draws as: its parsed notice on a server that
 *  lists the feature, else null (the bubble, words and all). */
export function drawnNotice(m: { systemNotice?: SystemNotice }, on: boolean): SystemNotice | null {
  return on ? m.systemNotice ?? null : null;
}

/** Send again's words: busy while it goes, a quiet done line after. */
export const RESEND_WORDS = { busy: "Sending…", done: "Sent again" } as const;
/** Switch to <login>'s words (out of usage). */
export const SWITCH_WORDS = { busy: "Switching…", done: "Switched" } as const;
/** Turn it back on's words (a heartbeat turned off after failures). */
export const HEARTBEAT_ENABLE_WORDS = { busy: "Turning on…", done: "Turned back on" } as const;

/** The words a post button wears. */
export function postWords(id: string): { busy: string; done: string } {
  if (id === LLM_SWITCH_ACTION_ID) return SWITCH_WORDS;
  if (id === HEARTBEAT_ENABLE_ACTION_ID) return HEARTBEAT_ENABLE_WORDS;
  return RESEND_WORDS;
}

/** What a refused Send again says (the daemon's 409 codes), in muted words
 *  in place of the button: pressing again would change nothing. */
export const RESEND_REFUSAL_WORDS: Readonly<Record<string, string>> = {
  already_resent: "Already sent again.",
  source_deleted: "The original message was deleted.",
  not_resendable: "This one can’t be sent again.",
};

/** "Sent again", with who pressed it when that wasn't this person. */
export function resendDoneText(done: SystemNoticeDone | "you", who: (a: CardAuthor) => string | null): string {
  const name = done === "you" || !done.by ? null : who(done.by);
  return name && name !== "You" ? `${RESEND_WORDS.done} by ${name}` : RESEND_WORDS.done;
}

/** A desktop step this app can't take: what the row says instead of a
 *  button. `product` is the notice's server's product name. */
export function desktopOnlyWords(call: SystemNoticeCall, product?: string | null): string | null {
  const p = productOr(product);
  if (call.kind === "link_calendar") return `Link the calendar from ${p} on your desktop.`;
  if (call.kind === "add_login") return `Add a login from ${p} on your desktop.`;
  return null;
}

/** When Open its terminal names another agent, or this chat has no
 *  terminal to open. */
export function terminalElsewhereWords(product?: string | null): string {
  return `Open its terminal from ${productOr(product)} on your desktop.`;
}

/** The label on every notice: the server's product name (`K5 · system`). */
export function systemNoticeLabel(product?: string | null): string {
  return `${productOr(product)} · system`;
}
