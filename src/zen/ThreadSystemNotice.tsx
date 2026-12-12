// A K2 notice in an agent's Thread, drawn as a system row so it is plain it
// comes from K2 and not the agent (`parseSystemNotice` decides which posts
// are notices: the daemon's system stamp, never the words). The desktop's
// row, on the phone:
//
//   - A row, not a bubble: centred across the column, no picture, no
//     speaker name. A quiet chip says "K2 · system" between hairline
//     rules; the words sit under it in the secondary colour, a step
//     smaller than a message.
//   - Its kind sets one tone: info is muted; delivery (a message that
//     didn't arrive) is the status warning colour with a warning mark,
//     never the error red; action is the accent.
//   - Its buttons are the notice's own actions, each at least 44pt tall.
//     Send again posts its body to the Thread's server (busy while it
//     goes, then a quiet "Sent again" with a tick, "by <name>" when
//     someone else pressed it, from the notice's `doneAt` so a reload says
//     so too; a refusal says why in muted words). Open its terminal opens
//     this chat's agent's terminal through the header's own path. A step
//     only the desktop has (link a calendar, add a login) says so in one
//     muted line instead of a dead button.
//   - The words select like a message's (Copy and Save to stash, from the
//     words without the "K2: " lead); there is no Reply on a notice.

import { memo, useState, type CSSProperties } from "react";
import { postNoticeAction } from "../api/client";
import { ChatMessageBody } from "../components/ChatMessage";
import { CheckIcon } from "./icons";
import { MESSAGE_HOLD_ATTR } from "./stash/useMessageHold";
import {
  RESEND_ACTION_ID,
  RESEND_REFUSAL_WORDS,
  systemNoticeLabel,
  terminalElsewhereWords,
  desktopOnlyWords,
  postWords,
  resendDoneText,
  type SystemNotice,
  type SystemNoticeAction,
  type SystemNoticeCall,
  type SystemNoticeKind,
} from "./systemNotice";
import { cardAuthorLabel } from "./threadModel";
import { useZenStore } from "./zenStore";
import { useZenScope } from "./zenScope";
import { productNameOf } from "../lib/serverBrand";
import { zenTextPx } from "./zenFont";

/** Each kind's tone: the chip's words, its edge, its fill and the rules. */
export const SYSTEM_NOTICE_TONE: Record<SystemNoticeKind, { ink: string; edge: string; fill: string; rule: string }> = {
  info: {
    ink: "var(--color-text-muted)",
    edge: "var(--color-border)",
    fill: "var(--color-wash-1)",
    rule: "var(--color-border)",
  },
  delivery: {
    ink: "var(--color-status-warn-text)",
    edge: "color-mix(in srgb, var(--color-status-warn-text) 35%, transparent)",
    // A wash of the warning colour, not the opaque `-soft` tint: that one is
    // pale on every palette, so warning-coloured words on it vanish on dark.
    fill: "color-mix(in srgb, var(--color-status-warn-text) 16%, transparent)",
    rule: "color-mix(in srgb, var(--color-status-warn-text) 45%, transparent)",
  },
  action: {
    ink: "var(--color-accent-text)",
    edge: "color-mix(in srgb, var(--color-accent) 35%, transparent)",
    // A wash of the accent, not `--color-accent-soft` (an opaque pale
    // tint: accent words on it were unreadable on the dark palettes).
    fill: "color-mix(in srgb, var(--color-accent) 16%, transparent)",
    rule: "color-mix(in srgb, var(--color-accent) 45%, transparent)",
  },
};

/** Apple's smallest hit area. */
const HIT_PX = 44;

const SELECTABLE: CSSProperties = { userSelect: "text", WebkitUserSelect: "text", WebkitTouchCallout: "default" };
const MUTED: CSSProperties = { color: "var(--color-text-muted)" };

const fold = (s: string): string => s.trim().toLowerCase();

/** Where Open its terminal can go from this chat. */
export type NoticeTerminal = {
  /** This chat's agent address (its Thread). */
  addr: string;
  /** Opens this chat's agent's terminal; null when this chat has none
   *  (a Voice & Chat only login, a project chat). */
  open: (() => void) | null;
  /** A Voice & Chat only login: no terminals at all, so no button and no
   *  words about one. */
  none: boolean;
};

function WarnMark() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="1.05em"
      height="1.05em"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      data-notice-icon="warn"
      style={{ flex: "0 0 auto", marginTop: "0.2em", color: SYSTEM_NOTICE_TONE.delivery.ink }}
    >
      <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" />
      <path d="M12 9v4" />
      <path d="M12 17h.01" />
    </svg>
  );
}

function NoticeButton({
  label,
  testId,
  primary,
  busy = false,
  onClick,
}: {
  label: string;
  testId: string;
  primary: boolean;
  busy?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      data-notice-action=""
      data-primary={primary ? "" : undefined}
      disabled={busy}
      aria-busy={busy || undefined}
      onClick={onClick}
      className="k2-edge rounded-pill px-4 text-[14px] font-medium leading-none whitespace-nowrap border disabled:opacity-70"
      style={{
        minHeight: HIT_PX,
        minWidth: HIT_PX,
        ["--k2-edge" as string]: primary ? "transparent" : "var(--color-control-edge)",
        borderColor: primary ? "transparent" : "var(--color-control-edge)",
        background: primary ? "var(--color-accent-fill)" : "transparent",
        color: primary ? "var(--color-on-accent)" : "var(--color-text-primary)",
      }}
    >
      {label}
    </button>
  );
}

/** A post button (Send again, Switch, Turn back on): once, on the Thread's
 *  server. Done (the notice's `doneAt`, on reload too) draws the quiet
 *  line; a 409 draws why. */
function NoticePostButton({
  action,
  call,
  primary,
}: {
  action: SystemNoticeAction;
  call: Extract<SystemNoticeCall, { kind: "post" }>;
  primary: boolean;
}) {
  const scope = useZenScope();
  const [busy, setBusy] = useState(false);
  // This press went through: drawn done until the Thread's copy of the
  // notice says so (its frame carries `doneAt`).
  const [pressed, setPressed] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const words = postWords(action.id);
  const resend = action.id === RESEND_ACTION_ID;
  const run = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await postNoticeAction(scope, call.route, call.body);
      if (r.ok) {
        setPressed(true);
        void useZenStore.getState().refreshOpenThread();
        return;
      }
      const why = resend && r.status === 409 ? RESEND_REFUSAL_WORDS[r.code ?? ""] : undefined;
      if (why) setRefused(why);
      else setError(r.error || "That didn’t work. Try again.");
    } finally {
      setBusy(false);
    }
  };
  if (action.done || pressed) {
    const who = (a: Parameters<typeof cardAuthorLabel>[0]) => cardAuthorLabel(a, scope.username());
    return (
      <span
        className="inline-flex items-center gap-1 text-[13px]"
        style={MUTED}
        data-testid="notice-done"
        role="status"
      >
        {resend ? resendDoneText(action.done ?? "you", who) : words.done}
        <CheckIcon size={13} strokeWidth={2.5} style={{ color: "var(--color-status-ok)" }} aria-hidden />
      </span>
    );
  }
  if (refused) {
    return (
      <span className="text-[13px]" style={MUTED} data-testid="notice-refused" role="status">
        {refused}
      </span>
    );
  }
  return (
    <>
      <NoticeButton
        label={busy ? words.busy : action.label}
        testId={`notice-action-${action.id}`}
        primary={primary}
        busy={busy}
        onClick={() => void run()}
      />
      {error ? (
        <span className="basis-full text-[12px]" style={MUTED} data-testid="notice-error" role="alert">
          {error}
        </span>
      ) : null}
    </>
  );
}

function DesktopOnly({ words }: { words: string }) {
  return (
    <span className="text-[13px]" style={MUTED} data-testid="notice-desktop-only" role="note">
      {words}
    </span>
  );
}

function NoticeActionView({
  action,
  primary,
  terminal,
}: {
  action: SystemNoticeAction;
  primary: boolean;
  terminal: NoticeTerminal;
}) {
  const call = action.call;
  const product = productNameOf(useZenScope());
  if (call.kind === "post") return <NoticePostButton action={action} call={call} primary={primary} />;
  if (call.kind === "open_terminal") {
    if (terminal.none) return null;
    const here = !call.workspace || fold(call.workspace) === fold(terminal.addr);
    if (here && terminal.open) {
      return (
        <NoticeButton label={action.label} testId={`notice-action-${action.id}`} primary={primary} onClick={terminal.open} />
      );
    }
    return <DesktopOnly words={terminalElsewhereWords(product)} />;
  }
  const words = desktopOnlyWords(call, product);
  return words ? <DesktopOnly words={words} /> : null;
}

/** The notice row, in the Thread's row for its post. `holdId`: the
 *  message id the hold menu opens for (Copy, Save to stash). */
export const ThreadSystemNoticeRow = memo(function ThreadSystemNoticeRow({
  notice,
  holdId,
  terminal,
  outlined = false,
}: {
  notice: SystemNotice;
  holdId: string;
  terminal: NoticeTerminal;
  /** Picked (its hold menu, a selection, a search or push landing). */
  outlined?: boolean;
}) {
  const tone = SYSTEM_NOTICE_TONE[notice.kind];
  const label = systemNoticeLabel(productNameOf(useZenScope()));
  const actions = notice.actions;
  // The first post still to run is the one to press.
  const primary = actions.findIndex((a) => a.call.kind === "post" && !a.done);
  return (
    <div
      data-testid="thread-system-notice"
      data-notice-kind={notice.kind}
      data-notice-code={notice.code || undefined}
      role="note"
      aria-label={`${label}: ${notice.text}`}
      className="flex flex-col items-center text-center w-full min-w-0 rounded-box"
      style={{
        gap: 6,
        padding: "4px 8px",
        color: "var(--color-text-secondary)",
        ...(outlined ? { boxShadow: "0 0 0 2px var(--color-accent)", ["--k2-ring-close" as string]: "var(--color-accent)", transition: "box-shadow .4s" } : null),
      }}
    >
      <div className="flex items-center w-full min-w-0" style={{ gap: 10 }} aria-hidden="true">
        <span className="flex-1 min-w-3 h-px" style={{ background: tone.rule }} />
        <span
          className="k2-pill-line shrink-0 rounded-pill px-2 text-[11px] font-medium leading-4 whitespace-nowrap select-none"
          style={{ color: tone.ink, border: `1px solid ${tone.edge}`, background: tone.fill, letterSpacing: "0.01em" }}
          data-notice-label=""
        >
          {label}
        </span>
        <span className="flex-1 min-w-3 h-px" style={{ background: tone.rule }} />
      </div>
      <div
        className="flex items-start justify-center gap-1.5 max-w-full min-w-0 px-1"
        {...{ [MESSAGE_HOLD_ATTR]: holdId || undefined }}
        aria-haspopup={holdId ? "menu" : undefined}
      >
        {notice.kind === "delivery" ? <WarnMark /> : null}
        <div
          className="min-w-0 text-center"
          data-bubble-body=""
          data-notice-text=""
          style={{ ...SELECTABLE, fontSize: zenTextPx(15), lineHeight: 1.4, overflowWrap: "anywhere" }}
        >
          <ChatMessageBody text={notice.text} className="!p-0" style={{ color: "inherit", fontSize: "inherit" }} />
        </div>
      </div>
      {actions.length ? (
        <div className="flex flex-wrap items-center justify-center" style={{ gap: 8 }} data-notice-actions="">
          {actions.map((a, i) => (
            <NoticeActionView key={`${a.id}-${i}`} action={a} primary={i === primary} terminal={terminal} />
          ))}
        </div>
      ) : null}
    </div>
  );
});
