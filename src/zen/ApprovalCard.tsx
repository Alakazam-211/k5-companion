import { useState } from "react";
import { approvalStatusLine, openApproval, type ApprovalCardModel } from "./approvals";
import { productOr } from "../lib/serverBrand";
import { LineWithWhen } from "./CardWhen";

/** A signed-approval request on the Thread (K2 signed approvals S1). The
 *  daemon's card says only that an approval is asked for, by whom (as the
 *  daemon reports it) and its status. Review opens the phone's native
 *  screen, which reads the request itself, shows it, and signs it with
 *  Face ID or the passcode. Approving never happens here. */
export function ApprovalCard({
  card,
  server,
  url,
  product,
  onClosed,
}: {
  card: ApprovalCardModel;
  server: string;
  url: string;
  /** The server's product name ("K5 says …"); K2 when not given. */
  product?: string;
  /** The native screen closed: re-read the Thread for the new status. */
  onClosed: () => void;
}) {
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const waiting = card.status === "waiting";
  const open = async () => {
    setOpening(true);
    setError(null);
    const r = await openApproval(server, url, card.requestId);
    setOpening(false);
    if (r.outcome === "failed") setError("Couldn't open the approval screen.");
    onClosed();
  };
  return (
    <div className="flex flex-col" style={{ gap: 6 }} data-testid="approval-card" data-status={card.status}>
      <p className="text-[15px] font-semibold">Approval requested</p>
      {card.requestedBy ? (
        <p className="text-[13px]" style={{ opacity: 0.7 }} data-testid="approval-requested-by">
          {productOr(product)} says {card.requestedBy} asked for this.
        </p>
      ) : null}
      <p className="text-[13px]" style={{ opacity: 0.85 }} data-testid="approval-status">
        <LineWithWhen words={approvalStatusLine(card)} at={card.answeredAt} />
      </p>
      {waiting ? (
        <button
          type="button"
          disabled={opening || !server || !url}
          onClick={() => void open()}
          className="k2-edge self-start rounded-pill px-3 py-1.5 text-[15px] leading-none border"
          style={{ ["--k2-edge" as string]: "var(--color-text-primary)", ["--k2-pill-h" as string]: "29px", borderColor: "var(--color-text-primary)", background: "var(--color-text-primary)", color: "var(--color-bg-surface)", opacity: opening ? 0.55 : 1 }}
          data-testid="approval-review"
        >
          {opening ? "Opening…" : "Review"}
        </button>
      ) : null}
      {error ? (
        <p className="text-[12px]" role="alert" style={{ opacity: 0.8 }}>
          {error}
        </p>
      ) : null}
    </div>
  );
}
