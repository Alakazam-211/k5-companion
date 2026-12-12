import { useCallback, useEffect, useState } from "react";
import type { ServerScope } from "../api/scope";
import { scopedFetch } from "../api/scopedFetch";
import { confirmWithDevice, deviceCheckText } from "../lib/localAuth";
import { CARD_HIT_MIN } from "./cardTiers";
import {
  CODE_LENGTH,
  CODE_LOAD_FAILED,
  DEVICE_UNAVAILABLE_TEXT,
  POSTAL_CODE_ROUTE,
  POSTAL_DECIDE_ROUTE,
  YOUR_CODE_LINE,
  acceptReason,
  acceptTitle,
  cleanCode,
  codeReadRefusal,
  decideRefusal,
  parsePostalCode,
  spacedCode,
} from "./postalCard";

const MUTED = "var(--color-text-secondary)";

type Mine =
  | { state: "loading" }
  | { state: "ok"; code: string; hint: string | null }
  | { state: "people" | "gone" | "retry"; text: string };

function Btn({ label, onClick, primary, disabled, testId }: { label: string; onClick: () => void; primary?: boolean; disabled?: boolean; testId: string }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="k2-edge rounded-pill px-3.5 py-1.5 text-[15px] leading-none border"
      style={{
        minHeight: CARD_HIT_MIN,
        minWidth: CARD_HIT_MIN,
        ["--k2-edge" as string]: primary ? "var(--color-accent-fill)" : "var(--color-control-edge)",
        borderColor: primary ? "var(--color-accent-fill)" : "var(--color-control-edge)",
        background: primary ? "var(--color-accent-fill)" : "transparent",
        color: primary ? "var(--color-on-accent)" : "var(--color-text-primary)",
        opacity: disabled ? 0.5 : 1,
      }}
      data-testid={testId}
    >
      {label}
    </button>
  );
}

/**
 * The Postal friend card's code box, in place of Allow (postalCard.ts):
 * this side's code to read out, the other side's to type, then Accept →
 * a confirm → Face ID or the passcode → `POST /cli/postal/decide`. The
 * daemon closes the card itself; `onWritten` re-reads it. Deny stays the
 * card's own button, beside this.
 */
export function PostalCodeBox({
  scope,
  workspace,
  id,
  whatChanges,
  enabled,
  onWritten,
}: {
  scope: ServerScope;
  workspace: string;
  id: string;
  whatChanges: string;
  enabled: boolean;
  onWritten: () => void;
}) {
  const [mine, setMine] = useState<Mine>({ state: "loading" });
  const [theirs, setTheirs] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const load = useCallback(async () => {
    setMine({ state: "loading" });
    try {
      const r = await scopedFetch(scope, POSTAL_CODE_ROUTE, { query: { workspace, id }, timeoutMs: 15000 });
      if (r.ok) {
        let parsed = null;
        try {
          parsed = parsePostalCode(JSON.parse(r.text));
        } catch {
          parsed = null;
        }
        setMine(parsed ? { state: "ok", ...parsed } : { state: "retry", text: CODE_LOAD_FAILED });
        return;
      }
      const why = codeReadRefusal(r.text);
      setMine({ state: why.kind, text: why.text });
    } catch {
      setMine({ state: "retry", text: CODE_LOAD_FAILED });
    }
  }, [scope, workspace, id]);

  useEffect(() => {
    void load();
  }, [load]);

  const accept = async () => {
    if (theirs.length !== CODE_LENGTH) return;
    setBusy(true);
    setError(null);
    // After the confirm, before anything is sent: the device owner.
    const check = await confirmWithDevice(acceptReason(workspace));
    if (check !== "ok") {
      setBusy(false);
      setConfirming(false);
      setError(check === "unavailable" ? DEVICE_UNAVAILABLE_TEXT : deviceCheckText(check));
      return;
    }
    try {
      const r = await scopedFetch(scope, POSTAL_DECIDE_ROUTE, {
        method: "POST",
        body: JSON.stringify({ workspace, id, decision: "accept", code: theirs }),
        headers: { "Content-Type": "application/json" },
        timeoutMs: 20000,
      });
      setBusy(false);
      setConfirming(false);
      if (r.ok) {
        let hint: string | null = null;
        try {
          const b = JSON.parse(r.text) as { hint?: unknown };
          hint = typeof b?.hint === "string" && b.hint.trim() ? b.hint.trim() : null;
        } catch {
          hint = null;
        }
        setDone(hint ?? "");
        // The daemon closed the card as Approved: no Allow after this.
        onWritten();
        return;
      }
      const why = decideRefusal(r.text);
      setError(why.text);
      if (why.closed) onWritten();
    } catch {
      setBusy(false);
      setConfirming(false);
      setError("Couldn't reach the server. Try again.");
    }
  };

  if (mine.state === "people" || mine.state === "gone") {
    return (
      <p className="text-[13px] leading-snug" style={{ color: MUTED }} data-testid={`postal-${mine.state}`}>
        {mine.text}
      </p>
    );
  }

  return (
    <div className="flex flex-col" style={{ gap: 8 }} data-testid="postal-code-box">
      {mine.state === "ok" ? (
        <div className="flex flex-col" style={{ gap: 2 }}>
          <span className="text-[12px]" style={{ color: MUTED }}>
            Your code
          </span>
          <span
            className="text-[28px] font-semibold"
            style={{ letterSpacing: "0.12em", fontVariantNumeric: "tabular-nums" }}
            data-testid="postal-your-code"
          >
            {spacedCode(mine.code)}
          </span>
          <span className="text-[12px] leading-snug" style={{ color: MUTED }} data-testid="postal-your-code-hint">
            {mine.hint || YOUR_CODE_LINE}
          </span>
        </div>
      ) : mine.state === "retry" ? (
        <div className="flex items-center" style={{ gap: 8 }}>
          <span className="text-[13px]" style={{ color: MUTED }} data-testid="postal-code-failed">
            {mine.text}
          </span>
          <Btn label="Try again" onClick={() => void load()} testId="postal-code-retry" />
        </div>
      ) : (
        <span className="text-[13px]" style={{ color: MUTED }}>
          Loading your code…
        </span>
      )}

      <label className="flex flex-col" style={{ gap: 4 }}>
        <span className="text-[13px]">Type the code shown on their screen</span>
        <input
          value={theirs}
          onChange={(e) => {
            setTheirs(cleanCode(e.target.value));
            setError(null);
          }}
          inputMode="numeric"
          autoComplete="off"
          maxLength={CODE_LENGTH + 2}
          placeholder="000000"
          className="rounded-chip px-2.5 py-1.5 text-[20px]"
          style={{
            background: "var(--color-bg-elevated)",
            color: "var(--color-text-primary)",
            border: "1px solid var(--color-border-strong)",
            letterSpacing: "0.12em",
            fontVariantNumeric: "tabular-nums",
          }}
          disabled={busy}
          data-testid="postal-their-code"
        />
      </label>

      {confirming ? (
        <div className="flex flex-col" style={{ gap: 6 }} data-testid="postal-confirm">
          <p className="text-[14px] font-semibold leading-snug" data-testid="postal-confirm-title">
            {acceptTitle(whatChanges)}
          </p>
          <div className="flex flex-wrap" style={{ gap: 6 }}>
            <Btn label={busy ? "Accepting…" : "Accept"} primary onClick={() => void accept()} disabled={!enabled || busy} testId="postal-confirm-accept" />
            <Btn label="Cancel" onClick={() => setConfirming(false)} disabled={busy} testId="postal-confirm-cancel" />
          </div>
        </div>
      ) : (
        <div>
          <Btn
            label="Accept"
            primary
            onClick={() => setConfirming(true)}
            disabled={!enabled || busy || theirs.length !== CODE_LENGTH}
            testId="postal-accept"
          />
        </div>
      )}

      {error ? (
        <p className="text-[12px] leading-snug" role="alert" style={{ color: "var(--color-status-error-bright)" }} data-testid="postal-error">
          {error}
        </p>
      ) : null}
      {done ? (
        <p className="text-[12px] leading-snug" style={{ color: MUTED }} data-testid="postal-done-hint">
          {done}
        </p>
      ) : null}
    </div>
  );
}
