// K2 0.46.19/20 permission card tiers (`cards=3`) on a card in a Thread
// bubble (model: cardTiers.ts): a small "Admin" mark on admin-tier cards,
// a "For <name>" line from `cardFor`, the muted line on a card this person
// can't answer, and the read-only stub a non-admin gets for an admin card.
// Nothing here draws for a `cards=2` doc (no tiers).

import type { CardStub, CardTiers } from "./cardTiers";
import { ADMIN_MARK, cannotAnswerText, cardForLine } from "./cardTiers";

// Inside the agent bubble (--color-bubble-agent): its quieter words.
const MUTED = "var(--color-text-secondary)";

function AdminMark() {
  return (
    <span
      className="k2-pill-line text-[11px] rounded-pill px-1.5 leading-[16px]"
      style={{ color: MUTED, border: `1px solid ${MUTED}` }}
      data-testid="card-admin-mark"
    >
      {ADMIN_MARK}
    </span>
  );
}

/** The Admin mark and the "For …" line, above the card. Null when neither. */
export function CardTierHeader({ tiers, className = "" }: { tiers: CardTiers | null | undefined; className?: string }) {
  if (!tiers) return null;
  const admin = tiers.tier === "admin";
  const forLine = cardForLine(tiers.cardFor);
  if (!admin && !forLine) return null;
  return (
    <div className={`flex flex-wrap items-center ${className}`} style={{ gap: 6 }} data-testid="card-tier-header">
      {admin ? <AdminMark /> : null}
      {forLine ? (
        <span className="text-[12px] leading-snug" style={{ color: MUTED, overflowWrap: "anywhere" }} data-testid="card-for">
          {forLine}
        </span>
      ) : null}
    </div>
  );
}

/** The one muted line on a card this person can't answer (`canAnswer`
 *  false): why, in plain words. Null on an answerable card. */
export function CannotAnswerLine({ tiers, className = "" }: { tiers: CardTiers | null | undefined; className?: string }) {
  if (!tiers || tiers.canAnswer) return null;
  return (
    <p className={`text-[12px] leading-snug ${className}`} style={{ color: MUTED }} data-testid="card-read-only" data-why={tiers.why ?? undefined}>
      {cannotAnswerText(tiers.why)}
    </p>
  );
}

/** An admin card as a non-admin sees it under `cards=3`: K2's own words
 *  and why it can't be answered here. Read-only: no buttons. */
export function CardStubCard({ stub }: { stub: CardStub }) {
  return (
    <div className="flex flex-col" style={{ gap: 6 }} data-testid="card-stub" data-state={stub.state ?? undefined}>
      {stub.tier === "admin" ? (
        <div className="flex items-center" style={{ gap: 6 }}>
          <AdminMark />
        </div>
      ) : null}
      {stub.text ? (
        <p className="text-[15px] leading-snug" style={{ overflowWrap: "anywhere" }} data-testid="card-stub-text">
          {stub.text}
        </p>
      ) : null}
      <p className="text-[12px] leading-snug" style={{ color: MUTED }} data-testid="card-read-only" data-why={stub.why ?? undefined}>
        {cannotAnswerText(stub.why)}
      </p>
    </div>
  );
}
