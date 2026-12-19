import { toldClock24 } from "../lib/phoneClock";
import type { ThreadDoc, ThreadItem } from "../api/client";
import type { ProjectGroupMessage } from "../api/projectGroups";
import { parseThreadAttachments, type ThreadAttachment } from "../api/threadAttachmentPure";
import { parseLinkPreview, type LinkPreview } from "../api/linkPreviewPure";
import { cardSettledAt } from "./cardTime";
import { parsePermissionCard, type PermissionCardModel } from "./permissionCardModel";
import { approvalCardOf, type ApprovalCardModel } from "./approvals";
import { parseSystemNotice, type SystemNotice } from "./systemNotice";
import { parseThreadDelivery, type ThreadDelivery } from "./deliveryState";
import {
  CARD_STUB_KIND,
  parseCardStub,
  parseCardTiers,
  parseGeneralCard,
  type CardStub,
  type CardTiers,
} from "./cardTiers";

export type ThreadChoice = {
  prompt: string;
  options: string[];
  answer: string | null;
  /** K2 0.46.3 action cards: what the answer did ("Kept as yours. Undo in
   *  Settings → Gardens → Local Data."), once answered. Null otherwise. */
  resultMessage?: string | null;
  /** K2 0.46.3 permission card (`cards=2`): the rich, per-viewer view. */
  permission?: PermissionCardModel | null;
  /** The card's wire status: `pending` | `answered` | `voided` | `expired`.
   *  Absent from older servers (then an answer is the only close). */
  status?: string;
  /** K2 0.46.11 (prd-popup-close-and-card-dismiss-v1 B1): how a `voided`
   *  card closed, when a person dismissed it or its agent withdrew it.
   *  A `voided` card without it is a daemon close (hidden, as on desktop). */
  closedAs?: CardClosedAs;
  /** The one-line reason given with a dismiss or withdraw. */
  closeReason?: string;
  /** Who answered or dismissed it (`choice.answeredBy`). */
  closedBy?: CardAuthor;
  /** Unix seconds the card was settled: answered, dismissed, withdrawn or
   *  expired (`cardSettledAt`). Absent while open, or when the server
   *  doesn't say. */
  settledAt?: number;
  /** K2 0.46.19/20 (`cards=3`): a general-tier card's `choice.general`
   *  kind. Drawn from the prompt and options (always complete). */
  general?: { kind: string };
};

export type CardClosedAs = "dismissed" | "withdrawn";
/** `answeredBy` on a card: `{kind: "owner" | "user" | "imported" | …, login, name?}`. */
export type CardAuthor = { kind: string; login: string; name?: string };

/** The daemon's limit on a dismiss reason (`CLOSE_REASON_MAX_CHARS`). */
export const CARD_DISMISS_REASON_MAX = 200;

export function parseCardAuthor(raw: unknown): CardAuthor | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const kind = typeof r.kind === "string" ? r.kind.trim() : "";
  const login = typeof r.login === "string" ? r.login.trim() : "";
  if (!kind || !login) return null;
  const name = typeof r.name === "string" ? r.name.trim() : "";
  return name ? { kind, login, name } : { kind, login };
}

/** Who closed a card, as the desktop says it (K2 `cardAnswererLabel`):
 *  "You" for the signed-in person, the owner's name, else the login. */
export function cardAuthorLabel(a: CardAuthor | null | undefined, username: string): string | null {
  if (!a) return null;
  const me = username.trim().toLowerCase();
  if (me && a.kind === "user" && a.login.toLowerCase() === me) return "You";
  if (a.kind === "owner") {
    // The phone can't tell whether its person is the owner (only a login
    // of "owner" says so): the owner's name, never a guessed "You".
    if (me === "owner") return "You";
    return a.name && a.name.toLowerCase() !== "owner" ? a.name : "the owner";
  }
  if (a.kind === "imported") return a.name || a.login;
  return a.login;
}

/** An answered question's line: "Answered by beta"; without a name (an
 *  older server), "Answered." */
export function answeredCardLine(who: string | null): string {
  return who ? `Answered by ${who}` : "Answered.";
}

/** "Dismissed by Bob: Shipped yesterday" / "Withdrawn by sales" (K2
 *  `closedCardLine`). */
export function closedCardLine(closedAs: CardClosedAs, who: string | null, agent: string, reason?: string | null): string {
  const head = closedAs === "dismissed" ? `Dismissed${who ? ` by ${who}` : ""}` : `Withdrawn${agent ? ` by ${agent}` : ""}`;
  const why = reason?.trim();
  return why ? `${head}: ${why}` : head;
}

/** A card the daemon closed by itself (a newer card replaced it, a switch
 *  went off): `voided` with no `closedAs`. Kept in memory, not drawn (K2
 *  `isVoidedHitl`). */
export function daemonClosedCard(c: ThreadChoice | null | undefined): boolean {
  return !!c && c.status === "voided" && !c.closedAs;
}

/** Still waiting for an answer (no answer, not voided or expired). */
export function cardOpen(c: ThreadChoice | null | undefined): boolean {
  if (!c) return false;
  if (c.answer != null && String(c.answer) !== "") return false;
  return !c.status || c.status === "pending";
}

export type ThreadMessage = {
  id: string;
  seq: number | null;
  text: string;
  from: string;
  at: number | null;
  mine: boolean;
  kind: string;
  choice: ThreadChoice | null;
  pending?: boolean;
  failed?: boolean;
  /** A project chat line's own seq (K2 0.46.1); `seq` there is the
   *  list position. What a read cursor is posted with. */
  readSeq?: number | null;
  /** K2 0.46.1: files riding this message (`doc.attachments`). Absent
   *  when none. Shown only on a server listing `thread-attachments-v1`. */
  files?: readonly ThreadAttachment[];
  /** K2 0.46.7 `stash.offer` card: an agent offers a prompt for the
   *  person's stash (`doc.stash`). Saved on this device only; nothing is
   *  answered back. `text` keeps `doc.body`'s readable fallback. */
  stashOffer?: StashOffer;
  /** Signed approvals (K2 S1): `doc.kind === "approval"`. The card says
   *  only that an approval is asked for and its status; the native screen
   *  reads, shows and signs the request itself. */
  approval?: ApprovalCardModel;
  /** From a sealed push (lib/pushInbox), not yet confirmed by a server
   *  read: shown, but never a delta cursor (a gap before it would be
   *  skipped), and replaced by the server's copy. */
  provisional?: boolean;
  /** Cut short to fit the push: the rest arrives with the server's copy. */
  partial?: boolean;
  /** K2 0.46.13 tombstone (`deleted: true`): one muted "Message deleted"
   *  line on the sender's side. No bubble, name, status, receipt, files or
   *  menu; the receipt moves to the message before it. */
  deleted?: true;
  /** A secret-request card (`doc.kind === "secret"`, `k2 thread secret`):
   *  what the agent asked for and how K2 keeps it. Names and choices only;
   *  the value the person pastes never lands here. */
  secret?: ThreadSecret;
  /** The doc carries a card this app can't draw (a `handoff`, a `secret`
   *  without its card, a kind it doesn't know): a small "open it in the K2
   *  desktop app" card shows under any words it has (cardFallback). */
  unsupportedCard?: true;
  /** K2 0.46.15 (`thread-system-notice-v1`): K2's own notice (the system
   *  stamp and `systemNotice`). Drawn as a system row only on a server
   *  that lists the feature (`drawnNotice`); elsewhere `text` keeps the
   *  bubble, words and all. */
  systemNotice?: SystemNotice;
  /** `thread-reply-to-v1`: the message or card this one replies to
   *  (`doc.replyTo`). The jump prefers it over the header's `#N`. */
  replyTo?: ThreadReplyRef;
  /** K2 0.46.19 `link-preview-v1`: the card for the message's first URL
   *  (`doc.linkPreview`, read by linkPreviewPure's `parseLinkPreview`).
   *  Drawn only on a server that lists the feature. */
  linkPreview?: LinkPreview;
  /** K2 0.46.19/20 permission card tiers (`cards=3`): the card's tier,
   *  who it is for, whether this person can answer it, and the
   *  `shownSha256` its answer echoes. Absent on a `cards=2` doc. */
  tiers?: CardTiers;
  /** `cards=3`: the read-only stub a non-admin gets for an admin card
   *  (`doc.kind === "card_stub"`). */
  cardStub?: CardStub;
  /** `thread-delivery-state-v1`: not with the agent yet (`doc.delivery`).
   *  Absent once it was typed in. Drawn only on a server that lists the
   *  feature (deliveryState). */
  delivery?: ThreadDelivery;
};

/** `doc.replyTo`: the target's seq in this Thread, and its id when the
 *  target is a card (any kind but `text`). A reply to part of it (rev 2)
 *  has `part: true` and the selected words as K2 stored them (`quote`,
 *  whitespace squashed). */
export type ThreadReplyRef = { seq: number; cardId?: string; part?: true; quote?: string };

/** `doc.replyTo`, read defensively: a whole seq above 0 (a number, or the
 *  digits as a string), else null. */
export function parseReplyRef(raw: unknown): ThreadReplyRef | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as { seq?: unknown; cardId?: unknown; part?: unknown; quote?: unknown };
  const seq =
    typeof r.seq === "number"
      ? r.seq
      : typeof r.seq === "string" && /^#?\d{1,15}$/.test(r.seq.trim())
        ? Number(r.seq.trim().replace(/^#/, ""))
        : NaN;
  if (!Number.isSafeInteger(seq) || seq <= 0) return null;
  const cardId = typeof r.cardId === "string" && r.cardId.trim() ? r.cardId.trim() : null;
  const out: ThreadReplyRef = cardId ? { seq, cardId } : { seq };
  if (r.part === true) {
    out.part = true;
    const quote = typeof r.quote === "string" ? r.quote.trim() : "";
    if (quote) out.quote = quote;
  }
  return out;
}

/** What a deleted message shows, in the chat and as a list preview. */
export const DELETED_TEXT = "Message deleted";

export type StashOffer = { text: string; title: string | null };

/** Offer limits (shared with desktop, K2 4.1.4 review): longer text is
 *  not an offer (the body shows as a message); a title is one line. */
export const STASH_OFFER_TEXT_MAX = 20_000;
export const STASH_OFFER_TITLE_MAX = 200;

/** A post's author stamp kind (`agent` | `owner` | `user` | `guest` |
 *  `imported` | a later kind), or null with no stamp. The daemon stamps it
 *  from the request's credential; K2 0.46.13 (`thread-author-agent-v1`)
 *  adds `agent`. */
export function threadAuthorKind(raw: unknown): string | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const kind = (raw as { kind?: unknown }).kind;
  return typeof kind === "string" && kind.trim() ? kind.trim() : null;
}

/** A person's post (K2's rule, desktop thread-viewer.ts isPersonThreadPost,
 *  K2 m_4xhkftZ9ra): any stamp that isn't `agent`, whatever the `via`; with
 *  no stamp (rows from before 0.46.13), `via:"compose"`. */
export function isPersonThreadPost(doc: { via?: unknown; author?: unknown }): boolean {
  const kind = threadAuthorKind(doc.author);
  if (kind) return kind !== "agent";
  // A bare string stamp (an older shape): a person's, as the phone always
  // read any author. An unknown stamp never turns a person into the agent.
  if (typeof doc.author === "string" && doc.author.trim()) return true;
  return doc.via === "compose";
}

/** An agent's post: the `agent` stamp, or no stamp and not `via:"compose"`
 *  (older rows, K2's own notes). */
export function isAgentThreadPost(doc: { via?: unknown; author?: unknown }): boolean {
  return !isPersonThreadPost(doc);
}

/** `doc.kind === "stash.offer"` with `doc.stash = {text, title?}`, posted
 *  by an agent (isAgentThreadPost: an `agent` stamp, or no stamp and not
 *  `via:"compose"`). A person's offer shows as a plain message. */
export function stashOfferOf(doc: { kind?: unknown; stash?: unknown; author?: unknown; via?: unknown }): StashOffer | null {
  if (doc.kind !== "stash.offer" || !doc.stash || typeof doc.stash !== "object") return null;
  if (!isAgentThreadPost(doc)) return null;
  const o = doc.stash as { text?: unknown; title?: unknown };
  if (typeof o.text !== "string" || !o.text.trim() || o.text.length > STASH_OFFER_TEXT_MAX) return null;
  const line = typeof o.title === "string" ? o.title.replace(/\s+/g, " ").trim().slice(0, STASH_OFFER_TITLE_MAX) : "";
  return { text: o.text, title: line || null };
}

/** How K2 sends a secret: `dst` is `basic`, `header:<Name>` or
 *  `query:<param>`; `fmt` holds one `{}` where the value goes. */
export type SecretInject = { dst: string; fmt: string };

/** A secret card as served (K2 `SecretBody`, desktop `OverlaySecret`).
 *  Never a value: names, the agent's choices, and after a save the
 *  `k2v://` reference. */
export type ThreadSecret = {
  name: string;
  /** `pending` | `set` | `voided` | `expired`. */
  status: string;
  prompt: string | null;
  /** `workspace` | `server` | `session`. */
  scope: string | null;
  /** Sites, normalised origins (`https://api.stripe.com:443`). */
  hosts: string[];
  /** `fetch` | `file` | `env` | `agent`. */
  delivery: string | null;
  secretKind: string | null;
  /** After a save: the `k2v://` reference. */
  ref: string | null;
  answeredBy: CardAuthor | null;
  answeredAt: number | null;
  expiresAt: number | null;
  inject: SecretInject | null;
  envName: string | null;
  replaces: boolean;
  once: boolean;
  closedAs: CardClosedAs | null;
  closeReason: string | null;
};

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/** `doc.secret`, read defensively. Null without a name. Only the fields
 *  the card shows are kept; anything else on the wire is dropped. */
export function parseThreadSecret(raw: unknown): ThreadSecret | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const name = str(r.name);
  if (!name) return null;
  const inj = r.inject && typeof r.inject === "object" ? (r.inject as Record<string, unknown>) : null;
  const closedAs = r.closedAs === "dismissed" || r.closedAs === "withdrawn" ? r.closedAs : null;
  return {
    name,
    status: str(r.status) ?? "pending",
    prompt: str(r.prompt),
    scope: str(r.scope),
    hosts: Array.isArray(r.hosts) ? r.hosts.filter((h): h is string => typeof h === "string" && h.trim() !== "") : [],
    delivery: str(r.delivery),
    secretKind: str(r.secretKind),
    ref: str(r.ref),
    answeredBy: parseCardAuthor(r.answeredBy),
    answeredAt: num(r.answeredAt),
    expiresAt: num(r.expiresAt),
    inject: inj && typeof inj.dst === "string" && typeof inj.fmt === "string" ? { dst: inj.dst, fmt: inj.fmt } : null,
    envName: str(r.envName),
    replaces: r.replaces === true,
    once: r.once === true,
    closedAs,
    closeReason: str(r.closeReason),
  };
}

/** Kinds this app draws (as text, or as its own card). Any other kind gets
 *  the fallback card under its words. */
const PHONE_KINDS = new Set(["text", "chatter", "choice", "secret", "approval", "stash.offer", "changes", CARD_STUB_KIND]);

/** Card payloads the desktop draws that this app has no card for. */
const UNDRAWN_CARD_FIELDS = ["handoff"] as const;

/** Does this message show the "this app can't show it yet" card? The
 *  general rule, so a card can never vanish silently again: a card this app
 *  can't draw (a `handoff`, a secret without its card, an unknown kind), or
 *  a message that would otherwise draw nothing at all (no words, no card,
 *  no files). */
export function cardFallback(m: ThreadMessage): boolean {
  if (m.deleted) return false;
  if (m.unsupportedCard) return true;
  if (m.secret) return false;
  if (m.cardStub) return false;
  if (m.choice && (m.choice.permission || m.choice.prompt.trim() || m.choice.options.length)) return false;
  if (m.approval) return false;
  if (m.stashOffer && !m.mine) return false;
  if (m.text.trim()) return false;
  if (m.files?.length) return false;
  return true;
}

// Times read in the phone's own time zone. (The `mountain…` names are from
// when they were fixed to Mountain Time.)
function asDate(at: number): Date {
  return new Date(at > 1e12 ? at : at * 1000);
}

// One formatter per option set, built on first use. Building an
// Intl.DateTimeFormat is costly (it loads ICU data); the lists format a
// time for every row on every render. `toLocaleTimeString` /
// `toLocaleDateString` with these same options format the same text.
let dayKeyFmt: Intl.DateTimeFormat | null = null;
let timeFmt: Intl.DateTimeFormat | null = null;
let shortDateFmt: Intl.DateTimeFormat | null = null;
let weekdayFmt: Intl.DateTimeFormat | null = null;
let numericDateFmt: Intl.DateTimeFormat | null = null;

// A formatter keeps the time zone and the clock it was built in. When the
// phone's offset changes while the app runs (a flight), or its 24-Hour Time
// switch, build them again.
let fmtOffset: number | null = null;
let fmtClock24: boolean | null = null;
function keepFormattersLocal(): void {
  const offset = new Date().getTimezoneOffset();
  const clock24 = phoneClock24();
  if (offset === fmtOffset && clock24 === fmtClock24) return;
  fmtOffset = offset;
  fmtClock24 = clock24;
  dayKeyFmt = timeFmt = shortDateFmt = weekdayFmt = numericDateFmt = null;
}

function mountainDayKey(d: Date): string {
  keepFormattersLocal();
  dayKeyFmt ??= new Intl.DateTimeFormat("en-CA", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return dayKeyFmt.format(d);
}

/** Today's date on this phone (`2026-12-12`): a cache key for list times
 *  ("3:04 PM" becomes "Yesterday" when it changes). */
export function mountainTodayKey(): string {
  return mountainDayKey(new Date());
}

/** 24-hour, going by the phone's language and region. Read once: building
 *  a formatter is costly, and the web view's locale holds while it runs. */
let localeClock24: boolean | null = null;
function readLocaleClock24(): boolean {
  // `hourCycle` isn't in TypeScript's ES2020 types yet.
  const o = new Intl.DateTimeFormat(undefined, { hour: "numeric" }).resolvedOptions() as { hourCycle?: string };
  const cycle = o.hourCycle;
  return cycle === "h23" || cycle === "h24";
}

/** The phone's clock: 24-hour when the phone says so (its own switch,
 *  lib/phoneClock), else when its language and region do. The words around
 *  it stay English, like the rest of the app. */
export function phoneClock24(): boolean {
  return toldClock24() ?? (localeClock24 ??= readLocaleClock24());
}

function mountainClock(d: Date): string {
  keepFormattersLocal();
  timeFmt ??= new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    minute: "2-digit",
    ...(phoneClock24() ? { hourCycle: "h23" as const } : null),
  });
  return timeFmt.format(d);
}

/** Tests only: build the formatters again (another clock or language). */
export function __resetTimeFormattersForTests(): void {
  fmtOffset = null;
  localeClock24 = null;
}

/** What the words of a time depend on besides the time: today's date, the
 *  phone's time zone and its 12 or 24-hour clock. A memoized row takes it as
 *  a prop, so it draws again when one of them changes and not before. */
export function timeLookKey(): string {
  return `${mountainTodayKey()} ${new Date().getTimezoneOffset()} ${phoneClock24() ? "24" : "12"}`;
}

/** A time's two halves: the day ("" today, "Yesterday", "Dec 1") and the
 *  clock ("9:05 AM"). Null for no time or a bad one. */
export function mountainParts(at: number | null): { day: string; clock: string } | null {
  if (at == null || !Number.isFinite(at)) return null;
  const d = asDate(at);
  if (Number.isNaN(d.getTime())) return null;
  const clock = mountainClock(d);
  const key = mountainDayKey(d);
  if (key === mountainDayKey(new Date())) return { day: "", clock };
  if (key === mountainDayKey(new Date(Date.now() - 86400000))) return { day: "Yesterday", clock };
  shortDateFmt ??= new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });
  return { day: shortDateFmt.format(d), clock };
}

export function mountainTime(at: number | null): string {
  const p = mountainParts(at);
  if (!p) return "";
  return p.day ? `${p.day} ${p.clock}` : p.clock;
}

/** Chats-list when: today = time, yesterday = Yesterday, this week =
 *  weekday, older = numeric date. Empty if no at. */
export function mountainListWhen(at: number | null): string {
  if (at == null || !Number.isFinite(at)) return "";
  const d = asDate(at);
  if (Number.isNaN(d.getTime())) return "";
  const key = mountainDayKey(d);
  const today = mountainDayKey(new Date());
  if (key === today) return mountainClock(d);
  const yesterday = mountainDayKey(new Date(Date.now() - 86400000));
  if (key === yesterday) return "Yesterday";
  for (let i = 2; i <= 6; i++) {
    const k = mountainDayKey(new Date(Date.now() - i * 86400000));
    if (key === k) {
      weekdayFmt ??= new Intl.DateTimeFormat("en-US", { weekday: "short" });
      return weekdayFmt.format(d);
    }
  }
  numericDateFmt ??= new Intl.DateTimeFormat("en-US", {
    month: "numeric",
    day: "numeric",
    year: "2-digit",
  });
  return numericDateFmt.format(d);
}

export function isMine(from: string, username: string): boolean {
  if (!from) return false;
  if (from === "owner") return true;
  // K2 stamps a login's posts with its canonical (lowercase) name; a login
  // saved before that was stored as typed.
  return !!username && (from === username || from.toLowerCase() === username.toLowerCase());
}

/** Send authorship: owner or the signed-in username, never this
 *  thread's own agent handle — even when that handle equals username. */
export function isOwnerAuthored(
  from: string,
  username: string,
  agentHandle: string
): boolean {
  if (!from) return false;
  if (agentHandle && from === agentHandle) return false;
  return isMine(from, username);
}

/** Live GET /cli/thread (k2so-companion-qa seq 18, 2026-09-30):
 *  options are `{label}` objects, not strings. String(object) is
 *  "[object Object]". Take `label` from the wire; a plain string is
 *  still accepted. Drop an option that has neither. */
function optionLabel(o: unknown): string | null {
  if (typeof o === "string") {
    const s = o.trim();
    return s || null;
  }
  if (o && typeof o === "object" && "label" in o) {
    const label = (o as { label: unknown }).label;
    if (typeof label === "string") {
      const s = label.trim();
      return s || null;
    }
  }
  return null;
}

function choiceAnswer(raw: unknown): string | null {
  if (raw == null) return null;
  if (typeof raw === "string") return raw;
  if (raw && typeof raw === "object" && "label" in raw) {
    const label = (raw as { label: unknown }).label;
    if (typeof label === "string") return label;
  }
  return null;
}

function choiceOf(doc: ThreadDoc): ThreadChoice | null {
  const c = doc.choice;
  if (!c || typeof c !== "object") return null;
  const raw = c.options;
  const options = Array.isArray(raw)
    ? raw.map(optionLabel).filter((s): s is string => !!s)
    : typeof raw === "string"
      ? raw.split(",").map((s) => s.trim()).filter(Boolean)
      : [];
  const prompt = String(c.prompt || doc.body || doc.text || "");
  const out: ThreadChoice = {
    prompt,
    options,
    answer: choiceAnswer(c.answer),
  };
  const message = actionResultMessage(c);
  if (message) out.resultMessage = message;
  const status = typeof c.status === "string" ? c.status.trim() : "";
  if (status) out.status = status;
  const closedAs = (c as { closedAs?: unknown }).closedAs;
  if (closedAs === "dismissed" || closedAs === "withdrawn") out.closedAs = closedAs;
  const reason = (c as { closeReason?: unknown }).closeReason;
  if (typeof reason === "string" && reason.trim()) out.closeReason = reason.trim();
  const by = parseCardAuthor((c as { answeredBy?: unknown }).answeredBy);
  if (by) out.closedBy = by;
  const times = c as { answeredAt?: unknown; expiresAt?: unknown };
  const settled = cardSettledAt(status, times.answeredAt, times.expiresAt);
  if (settled != null) out.settledAt = settled;
  const permission = parsePermissionCard(c);
  if (permission) out.permission = permission;
  const general = parseGeneralCard(c);
  if (general) out.general = general;
  return out;
}

/** `choice.action.result.message` of an answered action card (K2 0.46.3),
 *  trimmed; null for any other card. */
export function actionResultMessage(c: { status?: unknown; action?: unknown } | null | undefined): string | null {
  if (!c || c.status !== "answered") return null;
  const action = c.action;
  if (!action || typeof action !== "object") return null;
  const result = (action as { result?: unknown }).result;
  if (!result || typeof result !== "object") return null;
  const message = (result as { message?: unknown }).message;
  return typeof message === "string" && message.trim() ? message.trim() : null;
}

export function normaliseThreadItem(
  raw: ThreadItem | null | undefined,
  username: string,
  /** The server's product name (a K5 server's notices lead "K5:"). */
  product?: string | null
): ThreadMessage | null {
  if (!raw || typeof raw !== "object") return null;
  const doc: ThreadDoc =
    raw.doc && typeof raw.doc === "object" ? raw.doc : raw;
  const id = String(doc.id || raw.id || "");
  const seqRaw = raw.seq ?? doc.seq;
  const seq = typeof seqRaw === "number" && Number.isFinite(seqRaw) ? seqRaw : null;
  const kind = String(doc.kind || "text");
  if (doc.deleted === true) {
    // A tombstone: kept (it replaces the message on screen and in the
    // cache), never dropped as empty, and nothing of the old one rides it.
    const from = String(doc.from || "");
    const atRaw = doc.created_at;
    const at = typeof atRaw === "number" && Number.isFinite(atRaw) ? atRaw : null;
    return { id, seq, text: "", from, at, mine: isMine(from, username), kind, choice: null, deleted: true };
  }
  const choice = choiceOf(doc);
  // Skin: item.doc.body ?? item.doc.text. Never item.text when doc exists.
  const textRaw = doc.body ?? doc.text ?? "";
  const text = typeof textRaw === "string" ? textRaw : "";
  // Files may ride a message with an empty body (chips, no bubble).
  const files = parseThreadAttachments(doc.attachments);
  // An empty plain message is nothing. Any other kind is kept, even with
  // no words: it is a card, and one this app can't draw shows the fallback
  // card (cardFallback) instead of vanishing.
  if (!text && !files.length && kind === "text") return null;
  const secret = kind === "secret" ? parseThreadSecret(doc.secret) : null;
  const from = String(doc.from || "");
  // A `card_stub` (cards=3) says `createdAt`.
  const atRaw = doc.created_at ?? (doc as Record<string, unknown>).createdAt;
  const at = typeof atRaw === "number" && Number.isFinite(atRaw) ? atRaw : null;
  const m: ThreadMessage = { id, seq, text, from, at, mine: isMine(from, username), kind, choice };
  if (files.length) m.files = files;
  if (secret) m.secret = secret;
  // K2 0.46.19/20 card tiers (`cards=3`); nothing on a `cards=2` doc.
  const tiers = parseCardTiers(doc);
  if (tiers) m.tiers = tiers;
  const stub = parseCardStub(doc);
  if (stub) m.cardStub = stub;
  const extra = doc as Record<string, unknown>;
  if (
    (kind === "secret" && !secret) ||
    !PHONE_KINDS.has(kind) ||
    UNDRAWN_CARD_FIELDS.some((f) => extra[f] != null && typeof extra[f] === "object")
  ) {
    m.unsupportedCard = true;
  }
  const offer = stashOfferOf(doc as Parameters<typeof stashOfferOf>[0]);
  if (offer) m.stashOffer = offer;
  const approval = approvalCardOf(doc as Parameters<typeof approvalCardOf>[0]);
  if (approval) m.approval = approval;
  const notice = parseSystemNotice(doc, product);
  if (notice) m.systemNotice = notice;
  // On the doc in reads, deltas and frames; beside it in a post's answer.
  const replyTo = parseReplyRef((doc as { replyTo?: unknown }).replyTo) ?? parseReplyRef((raw as { replyTo?: unknown }).replyTo);
  if (replyTo) m.replyTo = replyTo;
  const linkPreview = parseLinkPreview(doc.linkPreview);
  if (linkPreview) m.linkPreview = linkPreview;
  const delivery = parseThreadDelivery((doc as { delivery?: unknown }).delivery);
  if (delivery) m.delivery = delivery;
  return m;
}

/** Project chat lines as Thread messages: `seq` is the list position,
 *  `readSeq` the line's own seq (K2 0.46.1). */
export function groupMessagesToThread(
  messages: ProjectGroupMessage[],
  username: string
): ThreadMessage[] {
  return messages.map((m, i) => ({
    id: m.id,
    seq: i,
    text: m.body,
    from: m.author,
    at: m.createdAt,
    mine: isMine(m.author, username),
    kind: "text",
    choice: null,
    ...(typeof m.seq === "number" && Number.isFinite(m.seq) ? { readSeq: m.seq } : null),
  }));
}
