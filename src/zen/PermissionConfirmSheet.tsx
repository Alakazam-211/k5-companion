// The fresh confirm a few permission cards need (K2 0.46.3, contract DRAFT
// §Q1): the same proof Settings asks for, as a one-use token. The sheet
// asks for this login's password (or the vault password when that is the
// only method), turns it into a token (`api/permissionConfirm`) and hands
// the token to `onConfirmed`, which answers the card with it. The password
// never leaves this sheet except to `/cli/vault/confirm/finish` (no
// redirect followed), is cleared from the field the moment it is sent, and
// is never kept. Face ID is not a method K2 accepts. Also the Owner's
// "confirm it's you" for the K5 Admin Agent switches (`loginOnly`: their
// own sign-in password, never the vault password).

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import type { ServerScope } from "../api/scope";
import {
  CONFIRM_METHOD_LOGIN,
  confirmErrorText,
  confirmFinish,
  confirmStart,
  pickConfirmMethod,
} from "../api/permissionConfirm";
import { useBackHandler } from "../lib/androidBack";
import { useViewport } from "../lib/useViewportHeight";

const MUTED = "var(--color-text-muted)";

export type PermissionConfirmProps = {
  scope: ServerScope;
  /** The catalog action (e.g. `app-approve`) and the request id (`pr_…`). */
  action: string;
  requestId: string;
  /** What is being allowed, in K2's words (the card's headline). */
  headline: string;
  /** Answer the card with the token. Resolves to an error text, or null. */
  onConfirmed: (token: string) => Promise<string | null>;
  onCancel: () => void;
  /** The sheet's title and button (a card's "Confirm to allow" / "Allow"). */
  title?: string;
  allowLabel?: string;
  busyLabel?: string;
  /** Only this login's own password (the vault password never confirms
   *  the step). */
  loginOnly?: boolean;
  /** This login's name, so the password manager fills its password for
   *  this server (never sent from here). */
  login?: string;
  /** What to say when this login has no way to confirm here. */
  unavailableText?: string;
  /** Over a full page (the agent's settings) as well as a sheet. */
  zIndex?: number;
};

type Phase =
  | { kind: "starting" }
  | { kind: "ready"; method: string }
  | { kind: "busy"; method: string }
  | { kind: "unavailable"; text: string };

export function PermissionConfirmSheet({
  scope,
  action,
  requestId,
  headline,
  onConfirmed,
  onCancel,
  title = "Confirm to allow",
  allowLabel = "Allow",
  busyLabel = "Allowing…",
  loginOnly = false,
  login,
  unavailableText,
  zIndex = 60,
}: PermissionConfirmProps) {
  useBackHandler(true, onCancel);
  const vp = useViewport();
  const [phase, setPhase] = useState<Phase>({ kind: "starting" });
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [confirmText, setConfirmText] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let live = true;
    void confirmStart(scope, action, requestId).then((r) => {
      if (!live) return;
      if (!r.ok) {
        setPhase({ kind: "unavailable", text: r.code === "unavailable" && unavailableText ? unavailableText : r.text });
        return;
      }
      setConfirmText(r.data.confirmText);
      const method = pickConfirmMethod(r.data.methods, loginOnly);
      setPhase(method ? { kind: "ready", method } : { kind: "unavailable", text: unavailableText ?? confirmErrorText("unavailable") });
    });
    return () => {
      live = false;
    };
  }, [scope, action, requestId, loginOnly, unavailableText]);

  useEffect(() => {
    if (phase.kind === "ready") input.current?.focus({ preventScroll: true });
  }, [phase.kind]);

  async function submit() {
    if (phase.kind !== "ready" || !password) return;
    const method = phase.method;
    // Sent once, then gone from the field (and this sheet) at once.
    const typed = password;
    setPassword("");
    setPhase({ kind: "busy", method });
    setError(null);
    const r = await confirmFinish(scope, action, requestId, typed, method);
    if (!r.ok) {
      setError(r.text);
      setPhase({ kind: "ready", method });
      return;
    }
    const failed = await onConfirmed(r.data.token);
    if (failed) {
      setError(failed);
      setPhase({ kind: "ready", method });
    }
  }

  const field: CSSProperties = { width: "100%", minHeight: 44, padding: "0 16px", borderRadius: "var(--radius-pill)", color: "var(--color-text-primary)", fontSize: 16 };
  const busy = phase.kind === "busy";
  const label =
    phase.kind === "ready" || phase.kind === "busy"
      ? phase.method === CONFIRM_METHOD_LOGIN
        ? "Your login password"
        : "Vault password"
      : "";

  return createPortal(
    <div
      // Sized to the visible viewport (as GitAccessSetupSheet), so the
      // sheet sits on the keyboard's top edge and the password field and
      // buttons stay in view while typing.
      className="fixed inset-x-0 flex items-end justify-center"
      style={{ top: vp.offsetTop, height: vp.height, background: "var(--color-scrim)", zIndex, fontFamily: "var(--zen-font)" }}
      data-testid="permission-confirm"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onCancel();
      }}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="w-full k2-tile k2-tile-sheet flex flex-col"
        data-radius="sheet"
        style={{
          borderTopLeftRadius: "var(--radius-sheet)",
          borderTopRightRadius: "var(--radius-sheet)",
          padding: "16px 16px max(12px, var(--safe-bottom))",
          gap: 12,
          color: "var(--color-text-primary)",
        }}
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <h2 className="text-[17px] font-semibold text-center">{title}</h2>
        <p className="text-[14px] text-center" style={{ color: MUTED, lineHeight: 1.4 }} data-testid="permission-confirm-headline">
          {confirmText ?? headline}
        </p>
        {phase.kind === "starting" ? (
          <p className="text-[14px] text-center" style={{ color: MUTED }}>
            Checking…
          </p>
        ) : phase.kind === "unavailable" ? (
          <p className="text-[14px] text-center" role="alert" data-testid="permission-confirm-unavailable">
            {phase.text}
          </p>
        ) : (
          <label className="flex flex-col gap-1.5">
            {login && phase.method === CONFIRM_METHOD_LOGIN ? (
              // So the password manager offers this login's saved password
              // for this server. Not focusable, not read out, not sent.
              <input type="text" value={login} readOnly autoComplete="username" tabIndex={-1} aria-hidden="true" className="sr-only" />
            ) : null}
            <span className="text-[11px] uppercase tracking-wide" style={{ color: MUTED }}>
              {label}
            </span>
            <input
              ref={input}
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoCapitalize="off"
              autoCorrect="off"
              autoComplete="current-password"
              spellCheck={false}
              disabled={busy}
              className="k2-tile"
              data-radius="pill"
              style={field}
              data-testid="permission-confirm-password"
            />
          </label>
        )}
        {error ? (
          <p className="text-[13px] text-center" role="alert" style={{ color: "var(--color-status-error-text)" }} data-testid="permission-confirm-error">
            {error}
          </p>
        ) : null}
        <div className="flex" style={{ gap: 10 }}>
          <button
            type="button"
            className="flex-1 text-[17px] k2-tile"
            data-radius="pill"
            style={{ minHeight: 44, borderRadius: "var(--radius-pill)", color: "var(--color-text-primary)" }}
            disabled={busy}
            onClick={onCancel}
            data-testid="permission-confirm-cancel"
          >
            Cancel
          </button>
          {phase.kind === "ready" || phase.kind === "busy" ? (
            <button
              type="submit"
              className="flex-1 text-[17px] font-semibold k2-filled-button"
              data-radius="pill"
              style={{ minHeight: 44, borderRadius: "var(--radius-pill)", opacity: password && !busy ? 1 : 0.5 }}
              disabled={!password || busy}
              data-testid="permission-confirm-allow"
            >
              {busy ? busyLabel : allowLabel}
            </button>
          ) : null}
        </div>
      </form>
    </div>,
    document.body
  );
}
