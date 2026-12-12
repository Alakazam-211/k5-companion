// Permission card tiers (K2 0.46.19/20, `cards=3`, a superset of `cards=2`).
// Pure (no React): `CardTierMarks.tsx` draws them.
//
// Under `cards=3` every card doc carries, at the top level:
//   cardTier      "general" | "admin"
//   cardKind      the kind ("permission", a general kind, …)
//   shownSha256   what the card shows, hashed by K2. The phone never
//                 computes it: it echoes the value from the doc it drew on
//                 every answer, and K2 answers 409 `card_changed` (with the
//                 card's current doc) when the card moved on meanwhile.
//   cardFor       {kind: person|agent|app_user|room, id, name} or null
//   canAnswer     false → read-only, `canAnswerWhy` says why
// Permission views gain `tier: "admin"`; the four general kinds (send
// confirm, connect, share, accept/consent) carry `choice.general {kind, …}`
// and always a complete prompt and options. A non-admin viewing an admin
// card gets a `card_stub` doc instead (no prompt, no options, no sha).
// A `cards=2` doc has none of this and reads exactly as before (null).
// Unknown fields and values are ignored.
// Golden samples: src/test/fixtures/permission-cards-cards3/.

export type CardTier = "general" | "admin";

/** `cardFor.kind` as K2 sends it today; another kind still reads. */
export type CardForKind = "person" | "agent" | "app_user" | "room";

export type CardFor = { kind: string; id: string; name: string };

export type CannotAnswerWhy = "not_for_you" | "admin_only" | "closed" | "answered";

export type CardTiers = {
  tier: CardTier | null;
  cardKind: string | null;
  /** Echoed on the answer, never computed here. */
  shownSha256: string | null;
  cardFor: CardFor | null;
  /** Absent → true (answerable as before). */
  canAnswer: boolean;
  /** Why not, when `canAnswer` is false and K2 said a reason it knows. */
  why: CannotAnswerWhy | null;
};

/** The read-only doc a non-admin gets for an admin card under `cards=3`. */
export type CardStub = {
  tier: CardTier | null;
  /** K2's own words ("Waiting on an administrator."). */
  text: string;
  state: string | null;
  required: string | null;
  why: CannotAnswerWhy | null;
};

/** The doc kind of a read-only stub. */
export const CARD_STUB_KIND = "card_stub";

type O = Record<string, unknown>;
const obj = (v: unknown): O | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as O) : null);
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

const TIERS = new Set<CardTier>(["general", "admin"]);
const WHYS = new Set<CannotAnswerWhy>(["not_for_you", "admin_only", "closed", "answered"]);

function tierOf(v: unknown): CardTier | null {
  return TIERS.has(v as CardTier) ? (v as CardTier) : null;
}

function whyOf(v: unknown): CannotAnswerWhy | null {
  return WHYS.has(v as CannotAnswerWhy) ? (v as CannotAnswerWhy) : null;
}

function cardForOf(v: unknown): CardFor | null {
  const o = obj(v);
  if (!o) return null;
  const kind = str(o.kind);
  const id = str(o.id);
  const name = str(o.name);
  if (!kind || (!id && !name)) return null;
  return { kind, id, name };
}

/** The tier fields of a card doc, or null for a doc with none of them (a
 *  `cards=2` or older doc: everything draws and answers as before). */
export function parseCardTiers(doc: unknown): CardTiers | null {
  const d = obj(doc);
  if (!d) return null;
  const view = obj(obj(obj(d.choice)?.action)?.view);
  const has =
    "cardTier" in d ||
    "cardKind" in d ||
    "shownSha256" in d ||
    "cardFor" in d ||
    "canAnswer" in d ||
    "canAnswerWhy" in d ||
    (view != null && "tier" in view);
  if (!has) return null;
  const canAnswer = d.canAnswer !== false;
  return {
    tier: tierOf(d.cardTier) ?? tierOf(view?.tier),
    cardKind: str(d.cardKind) || null,
    shownSha256: str(d.shownSha256) || null,
    cardFor: cardForOf(d.cardFor),
    canAnswer,
    why: canAnswer ? null : whyOf(d.canAnswerWhy),
  };
}

/** A `card_stub` doc, or null for any other doc. */
export function parseCardStub(doc: unknown): CardStub | null {
  const d = obj(doc);
  if (!d || d.kind !== CARD_STUB_KIND) return null;
  return {
    tier: tierOf(d.cardTier),
    text: str(d.text) || str(d.body),
    state: str(d.state) || null,
    required: str(d.required) || null,
    why: whyOf(d.canAnswerWhy),
  };
}

/** `choice.general` of a general-tier card: its kind, or null. No general
 *  kind's own fields are fixed yet (K2 reserves them), so every kind draws
 *  from the card's prompt and options, which are always complete. */
export function parseGeneralCard(choice: unknown): { kind: string } | null {
  const g = obj(obj(choice)?.general);
  const kind = str(g?.kind);
  return kind ? { kind } : null;
}

// ─── Words ───

/** "For Sam", "For the agent billing", "For the app user Sam", "For the
 *  room #general". Null without a name or id. */
export function cardForLine(f: CardFor | null | undefined): string | null {
  if (!f) return null;
  const name = f.name || f.id;
  if (!name) return null;
  switch (f.kind) {
    case "agent":
      return `For the agent ${name}`;
    case "app_user":
      return `For the app user ${name}`;
    case "room":
      return `For the room ${name}`;
    default:
      return `For ${name}`;
  }
}

/** The muted line on a card this person can't answer. */
export function cannotAnswerText(why: CannotAnswerWhy | null): string {
  switch (why) {
    case "not_for_you":
      return "This is for someone else.";
    case "admin_only":
      return "Only an admin can answer this.";
    case "closed":
      return "This request is closed.";
    case "answered":
      return "Already answered.";
    default:
      return "You can't answer this here.";
  }
}

/** A card button's smallest side, in CSS px (44pt hit area). */
export const CARD_HIT_MIN = 44;

/** A card or notice button that isn't the main one: outlined. (The main one is
 *  `k2-filled-button`, index.css.) */
export const CARD_BUTTON_QUIET = {
  ["--k2-edge" as string]: "var(--color-control-edge)",
  borderColor: "var(--color-control-edge)",
  background: "transparent",
  color: "var(--color-text-primary)",
};

/** The small mark on an admin-tier card. */
export const ADMIN_MARK = "Admin";

/** Read-only: K2 said this person can't answer it. */
export function readOnlyCard(t: CardTiers | null | undefined): boolean {
  return !!t && !t.canAnswer;
}
