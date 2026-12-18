import { useEffect, useLayoutEffect, useReducer, useRef, useState, type ReactNode } from "react";
import { prefersReducedMotion } from "../kit/mobileChat";
import { DELIVERY_WORDS, deliveryNews, deliverySnapshot, type DeliveryLine, type DeliverySnapshot } from "./deliveryState";
import { OPEN_TERMINAL, openTerminalLabel } from "./terminalJump";
import type { ThreadMessage } from "./threadModel";

/** The receipt's own motion (chatBubbles.css). */
const SLIDE_MS = 240;
const SLIDE_EASING = "cubic-bezier(0.22, 1, 0.36, 1)";
/** The line's height (`h-4`). */
const LINE_PX = 16;

/**
 * The status line under a Thread message: the time, Sending… or the receipt
 * (`children`, with the receipt drawn over them by chatBubbles.css) and, in
 * the same place, where the message is on its way to the agent (`line`).
 *
 * `steady`: the line's box is there anyway (the last of this person's run),
 * so the words only crossfade in it. Anywhere else (someone else's message,
 * one mid-run) the box slides open for the words and shut after them; a
 * list at the newest follows it (ThreadPane's ResizeObserver).
 */
export function DeliveryStatus({
  mine,
  steady,
  line,
  reason,
  onResend,
  onOpenTerminal,
  agentName,
  status,
  receipt,
  children,
}: {
  mine: boolean;
  steady: boolean;
  line: DeliveryLine | null;
  /** Why, in the server's words (a final state's only). */
  reason?: string;
  /** "Not delivered" can be sent again. Absent: the words alone. */
  onResend?: () => void;
  /** Opens the agent's terminal, where its question is: a link after
   *  "…has a question open", and on no other line. Absent: the words alone. */
  onOpenTerminal?: (() => void) | null;
  /** The agent's name, for that link's spoken label. */
  agentName?: string;
  status?: string;
  receipt?: string;
  children?: ReactNode;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  /** The last commit (null before the first: nothing animates as a chat opens). */
  const last = useRef<{ line: DeliveryLine | null; steady: boolean } | null>(null);
  const before = last.current;
  const [closing, setClosing] = useState<DeliveryLine | null>(null);
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const slide = useRef<Animation | null>(null);
  const height = useRef(LINE_PX);
  // The words that came in while this row was on screen fade in.
  const arrived = useRef<DeliveryLine | null>(null);
  if (before && before.line !== line) arrived.current = line;
  const leaving = line || steady ? null : closing ?? (before && !before.steady ? before.line : null);
  const shown = line ?? leaving;
  // Words on their way out keep the reason they had.
  const why = useRef(reason);
  if (line) why.current = reason;

  useLayoutEffect(() => {
    const el = ref.current;
    last.current = { line, steady };
    if (before && before.line === line && before.steady === steady) return;
    if (line || steady) {
      const now = closing && el ? el.getBoundingClientRect().height : 0;
      slide.current?.cancel();
      slide.current = null;
      setClosing(null);
      // One line tall but for the words, which may wrap.
      const from = height.current;
      const to = line && el ? el.offsetHeight : LINE_PX;
      height.current = to;
      if (!before || !el) return;
      // Open for words that came to a row with no box; else only a wrap.
      if (line && !before.line && !before.steady) slide.current = slideHeight(el, now, to);
      else if ((line || before.line) && from !== to) slide.current = slideHeight(el, from, to);
      return;
    }
    if (!before) return;
    // Both gone with nothing to slide shut: drawn as nothing already.
    if (!before.line || before.steady) return;
    slide.current = el ? slideHeight(el, el.offsetHeight, 0) : null;
    // No motion: gone now (this render still drew it).
    if (slide.current) setClosing(before.line);
    else redraw();
  }, [line, steady]);

  useEffect(() => {
    if (!closing) return;
    const t = setTimeout(() => setClosing(null), SLIDE_MS);
    return () => clearTimeout(t);
  }, [closing]);

  if (!steady && !shown) return null;
  return (
    <span
      ref={ref}
      className={`zen-receipt flex items-center gap-2 h-4 leading-4 whitespace-nowrap text-[11px] text-[var(--color-text-muted)] ${mine ? "px-2" : "px-3"} mt-0.5`}
      data-testid={mine ? "thread-msg-time" : "thread-delivery-theirs"}
      data-status={status}
      data-receipt={shown ? "delivery" : receipt}
      aria-hidden={leaving ? true : undefined}
    >
      {children}
      {shown ? (
        <DeliveryWords key={shown} line={shown} reason={why.current} mine={mine} fresh={arrived.current === shown} leaving={leaving != null} onResend={leaving ? undefined : onResend} onOpenTerminal={onOpenTerminal} agentName={agentName} />
      ) : null}
    </span>
  );
}

function DeliveryWords({
  line,
  reason,
  mine,
  fresh,
  leaving,
  onResend,
  onOpenTerminal,
  agentName,
}: {
  line: DeliveryLine;
  reason?: string;
  mine: boolean;
  fresh: boolean;
  /** Sliding shut: drawn, but nothing to press. */
  leaving: boolean;
  onResend?: () => void;
  onOpenTerminal?: (() => void) | null;
  agentName?: string;
}) {
  const failed = line === "failed";
  return (
    <span
      className={`zen-delivery${fresh ? " zen-delivery-in" : ""}${failed ? " text-[var(--color-status-warn-text)]" : ""}`}
      style={{ textAlign: mine ? "right" : "left" }}
      data-testid="thread-delivery"
      data-delivery={line}
    >
      {failed && onResend ? (
        <button
          type="button"
          className="zen-delivery-retry"
          data-testid="thread-delivery-retry"
          aria-label="Not delivered. Retry: sends it again as a new message"
          onClick={onResend}
        >
          {DELIVERY_WORDS.failed} · Retry
        </button>
      ) : (
        DELIVERY_WORDS[line]
      )}
      {line === "held_at_prompt" && onOpenTerminal ? (
        <>
          {" · "}
          <button
            type="button"
            className="zen-delivery-link"
            data-testid="thread-delivery-open-terminal"
            aria-label={openTerminalLabel(agentName)}
            disabled={leaving}
            // The tap leaves focus, and the keyboard, alone.
            onPointerDown={(e) => e.preventDefault()}
            onMouseDown={(e) => e.preventDefault()}
            onClick={onOpenTerminal}
          >
            {OPEN_TERMINAL}
          </button>
        </>
      ) : null}
      {reason ? <DeliveryReason text={reason} /> : null}
    </span>
  );
}

/** Why, on its own line under the words, so Retry stays where it is. Plain
 *  text, two lines of it; a tap shows the rest (VoiceOver reads all of it
 *  either way). */
function DeliveryReason({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <span
      className={`zen-delivery-reason${open ? "" : " zen-delivery-reason-short"}`}
      data-testid="thread-delivery-reason"
      onClick={() => setOpen((v) => !v)}
    >
      {text}
    </span>
  );
}

/** Play the line's height (and its 2px gap). Null: no motion. */
function slideHeight(el: HTMLElement, from: number, to: number): Animation | null {
  if (prefersReducedMotion() || typeof el.animate !== "function") return null;
  const at = (px: number) => ({
    height: `${px}px`,
    minHeight: "0px",
    marginTop: px > 0 ? "2px" : "0px",
    overflow: "hidden",
  });
  return el.animate([at(from), at(to)], { duration: SLIDE_MS, easing: SLIDE_EASING, fill: to === 0 ? "forwards" : "none" });
}

/** How long the spoken words stay in the page (read once, then gone). */
const SAID_MS = 4000;

/** VoiceOver: an own message coming into a state is said once, politely.
 *  Nothing as a chat opens (`ready` false: loading, or a cached copy), and
 *  nothing when a state goes away. */
export function DeliveryAnnouncer({ chat, ready, thread }: { chat: string; ready: boolean; thread: ThreadMessage[] }) {
  const prev = useRef<{ chat: string; snap: DeliverySnapshot } | null>(null);
  const [said, setSaid] = useState<{ n: number; words: string }>({ n: 0, words: "" });
  useEffect(() => {
    const p = prev.current;
    prev.current = ready ? { chat, snap: deliverySnapshot(thread) } : null;
    if (!ready || !p || p.chat !== chat) return;
    const words = deliveryNews(p.snap, thread);
    if (words) setSaid((s) => ({ n: s.n + 1, words }));
  }, [chat, ready, thread]);
  useEffect(() => {
    if (!said.words) return;
    const t = setTimeout(() => setSaid((s) => ({ ...s, words: "" })), SAID_MS);
    return () => clearTimeout(t);
  }, [said]);
  return (
    <div className="sr-only" role="status" aria-live="polite" data-testid="thread-delivery-said">
      {said.words ? <span key={said.n}>{said.words}</span> : null}
    </div>
  );
}
