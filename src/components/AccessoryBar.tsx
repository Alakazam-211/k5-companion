import { useEffect, useId, useRef } from "react";
import {
  altAccessoryBytes,
  TERMINAL_ACCESSORY_KEYS,
  type TerminalAccessoryKey,
} from "../lib/terminalKeys";
import type { LiveLocalEdit } from "../lib/liveInputText";
import type { useHoldMenu } from "../zen/useHoldMenu";
import type { KeyPanelId } from "./TerminalKeyPanel";

// T4 — the Direct-mode accessory key strip (Orca's default set, ported
// byte tables in lib/terminalKeys.ts, plus our own): Esc, arrows, Return,
// Tab/Shift+Tab, ⇧⏎, `/`, PgUp/PgDn, Ctrl chords, Backspace. A horizontal scrollable row of 44pt keys
// that sits directly above the iOS keyboard inside ChatSession's
// input bar — it rides the existing keyboard-height flow, so it never
// changes the terminal frame's row math beyond what K4 already does.
//
// Press model:
//   • repeatable keys (arrows, PgUp/PgDn, backspace) fire on POINTER DOWN and
//     hold-repeat: first repeat after 350ms, then every 80ms — the
//     interval IS the rate cap (≤12.5 keys/s), and pointerup/leave/
//     cancel (including the strip starting a horizontal scroll, which
//     cancels the pointer) stops it;
//   • the other keys (Esc, `/`, Ctrl+C…) fire on CLICK — the browser suppresses
//     click after a scroll gesture, so brushing past ^C while
//     scrolling the strip can never interrupt the PTY.
// pointerdown/mousedown are preventDefaulted so a key tap never steals
// focus from the hidden capture (the keyboard must stay up). The strip
// itself does the same (`keepFocus`), so a touch in a gap between keys,
// in its padding or under the blur by the pill doesn't blur the capture
// either. That never stops the native scroll: only touch-action decides
// scrolling, and the keys have done this since T4.
//
// Scrolling the strip sideways keeps the keyboard up:
//   • it never arms the left-edge swipe-back (`data-no-swipe-back`): a
//     sideways control keeps its own drag, even from the screen's edge,
//     and that swipe would blur the capture as the page started to move;
//   • the iOS shell leaves a sideways-only scroller out of interactive
//     keyboard dismiss (src-tauri lib.rs, `kb_link::sideways_only`), so
//     a pan along the strip, right over the keyboard, can't drag it shut.
//
// Sticky Ctrl (when the owner passes onCtrlArmedChange): a `Ctrl` key
// after Return. A tap arms it (accent fill, aria-pressed) — no holding on a
// touchscreen — and the next key typed on the iOS keyboard goes out as
// its control byte (LiveInputCapture's pipeline does that part). A
// second tap disarms. Any other key here sends its own bytes as always
// and disarms Ctrl (no Ctrl+arrow). The owner holds the armed state.
//
// Sticky Alt (when the owner passes onAltArmedChange): right after Ctrl,
// the same behavior; the next typed key goes out after an ESC. It also
// applies to this strip's arrows, PgUp/PgDn, Return, Tab and Backspace
// (terminalKeys' altAccessoryBytes); the others send their own bytes.
// One press uses Alt up, and a held key keeps the bytes it started with:
// holding ↑ with Alt armed repeats Alt+↑ until the finger lifts, and the
// next press is a plain ↑. With Ctrl and Alt both armed a typed letter is
// ESC and its control byte; a key of this strip takes Alt only.
//
// `/` is a character, not a control key: it goes through the owner's
// onTypeKey, as if typed, so an armed Ctrl or Alt applies to it.
//
// Holding `Ctrl` or `/` (when the owner passes `hold`) opens its panel
// (TerminalKeyPanel.tsx, which the owner shows): the app's press-and-hold
// (useHoldMenu), so it needs a finger that stays still; a scroll of the
// strip drops it, and the click after a hold is eaten. A tap is still the
// key's own. While its panel is open, a tap on the key closes it and does
// nothing else. VoiceOver reads the hold as a hint on the key; its
// double-tap-and-hold is the same press.
//
// Paste (when the owner passes onPaste): the FIRST key in the strip, a
// plain "Paste" pill. It fires on CLICK like the chords, and the owner
// reads the clipboard inside that click (WebKit's user-gesture rule). It
// never moves focus, so it works with the keyboard up or down. Armed
// Ctrl and Alt disarm; the paste itself goes out as is.

const REPEAT_DELAY_MS = 350;
const REPEAT_INTERVAL_MS = 80;

// Symbol glyphs (⌫ ↑ ↓ ← → and the ⇧/⌘ class — U+2190–21FF arrows,
// U+2300–23FF technical) render poorly in the app's mono font; wrap
// runs of them in `.key-symbol` (system font stack, the desktop K2
// idiom) while text labels (Esc, Tab, Ctrl+C) stay mono.
const KEY_SYMBOL_RUN = /([\u2190-\u21FF\u2300-\u23FF]+)/;

function renderKeyLabel(label: string) {
  const parts = label.split(KEY_SYMBOL_RUN);
  if (parts.length === 1) return label;
  return parts.map((part, i) =>
    KEY_SYMBOL_RUN.test(part) ? (
      <span key={i} className="key-symbol">
        {part}
      </span>
    ) : (
      part
    )
  );
}

interface Props {
  /** Deliver a key's bytes — ChatSession routes this through the
   *  capture pipeline so pending IME text flushes first and backspace
   *  local-edits pending text instead of sending \x7f. */
  onKey: (bytes: string, localEdit?: LiveLocalEdit) => void;
  /** `"zen"` = each key a frosted `.zen-glass` pill on the bare page
   *  background (no casing around the group), and a pinned hide-keyboard
   *  pill at the right end over a right-to-left progressive blur. Same
   *  press model; the default look is untouched. */
  variant?: "default" | "zen";
  /** Sticky Ctrl is armed (the Ctrl key shows pressed). */
  ctrlArmed?: boolean;
  /** Show the sticky Ctrl key; called with the new armed state on a
   *  Ctrl tap, and with false when another key fires while armed. */
  onCtrlArmedChange?: (armed: boolean) => void;
  /** Sticky Alt is armed. */
  altArmed?: boolean;
  /** Show the sticky Alt key; called like onCtrlArmedChange. */
  onAltArmedChange?: (armed: boolean) => void;
  /** A key that is a character (`/`): the owner sends it as if typed.
   *  Without it the character goes through onKey. */
  onTypeKey?: (ch: string) => void;
  /** The hold panels' state (useHoldMenu); the owner shows the panel. */
  hold?: ReturnType<typeof useHoldMenu<KeyPanelId>>;
  /** Zen: the keyboard is up. With `onShowKeyboard`, the right-end pill
   *  is a Show keyboard button while this is false and Hide keyboard
   *  while true. Without `onShowKeyboard` the pill always hides. */
  keyboardOpen?: boolean;
  /** Zen: raise the keyboard (focus the capture, inside the tap). */
  onShowKeyboard?: () => void;
  /** Show the Paste key first in the strip; called inside its click so
   *  the owner can read the clipboard there. */
  onPaste?: () => void;
}

// Zen hide-keyboard pill geometry. The pill floats over the right end
// of the key strip; the strip's right padding (pill + gap) lets the last
// key scroll fully clear of it.
export const ZEN_HIDE_PILL_WIDTH = 44;
const ZEN_HIDE_PILL_GAP = 6;
export const ZEN_STRIP_END_PAD = ZEN_HIDE_PILL_WIDTH + ZEN_HIDE_PILL_GAP;
// The blur zone covers the pill and reaches this far left over the keys.
const ZEN_BLUR_REACH = 48;

/** A press here never moves focus (the keyboard stays up); scrolling
 *  is untouched (touch-action decides it, not pointerdown). */
const keepFocus = {
  onMouseDown: (e: React.MouseEvent) => e.preventDefault(),
  onPointerDown: (e: React.PointerEvent) => e.preventDefault(),
};

/** Dismiss the iOS keyboard: blur whatever owns focus (the hidden
 *  live capture in Direct mode). */
export function hideKeyboard() {
  const el = document.activeElement;
  if (el instanceof HTMLElement) el.blur();
}

function HideKeyboardGlyph() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <rect x="2.5" y="3.5" width="19" height="11" rx="2" />
      <path d="M6 7h.01M9 7h.01M12 7h.01M15 7h.01M18 7h.01M6 10.5h.01M18 10.5h.01M9 10.5h6" />
      <path d="M9 18l3 3 3-3" />
    </svg>
  );
}

function ShowKeyboardGlyph() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M9 6l3-3 3 3" />
      <rect x="2.5" y="9.5" width="19" height="11" rx="2" />
      <path d="M6 13h.01M9 13h.01M12 13h.01M15 13h.01M18 13h.01M6 16.5h.01M18 16.5h.01M9 16.5h6" />
    </svg>
  );
}

function localEditFor(k: TerminalAccessoryKey): LiveLocalEdit | undefined {
  if (k.id === "backspace") return "backspace";
  if (k.id === "delete") return "delete";
  return undefined;
}

export function AccessoryBar({
  onKey,
  variant = "default",
  ctrlArmed = false,
  onCtrlArmedChange,
  altArmed = false,
  onAltArmedChange,
  onTypeKey,
  hold,
  keyboardOpen = false,
  onShowKeyboard,
  onPaste,
}: Props) {
  const disarmRef = useRef(() => {});
  disarmRef.current = () => {
    if (ctrlArmed) onCtrlArmedChange?.(false);
    if (altArmed) onAltArmedChange?.(false);
  };
  // Every key's bytes go through here: a key fired while Ctrl or Alt is
  // armed disarms it.
  const onKeyRef = useRef(onKey);
  onKeyRef.current = (bytes, localEdit) => {
    onKey(bytes, localEdit);
    disarmRef.current();
  };
  /** A key's bytes as pressed now (Alt armed or not). Alt+Backspace
   *  deletes a word in the terminal: never a local edit. */
  const pressOf = (k: TerminalAccessoryKey): [bytes: string, localEdit?: LiveLocalEdit] => {
    const alt = altArmed ? altAccessoryBytes(k.id) : null;
    return alt ? [alt, undefined] : [k.bytes, localEditFor(k)];
  };
  const fire = (k: TerminalAccessoryKey) => {
    if (k.typed && onTypeKey) {
      onTypeKey(k.bytes);
      disarmRef.current();
    } else {
      onKeyRef.current(...pressOf(k));
    }
  };
  // At most one held key; both timers die on any stop.
  const repeatRef = useRef<{
    delay: ReturnType<typeof setTimeout> | null;
    interval: ReturnType<typeof setInterval> | null;
  }>({ delay: null, interval: null });

  const stopRepeat = () => {
    const r = repeatRef.current;
    if (r.delay) clearTimeout(r.delay);
    if (r.interval) clearInterval(r.interval);
    r.delay = null;
    r.interval = null;
  };
  useEffect(() => stopRepeat, []);

  const startRepeat = (k: TerminalAccessoryKey) => {
    stopRepeat();
    // Read once: the whole hold sends what it started with.
    const press = pressOf(k);
    onKeyRef.current(...press);
    repeatRef.current.delay = setTimeout(() => {
      repeatRef.current.delay = null;
      repeatRef.current.interval = setInterval(() => {
        onKeyRef.current(...press);
      }, REPEAT_INTERVAL_MS);
    }, REPEAT_DELAY_MS);
  };

  const zen = variant === "zen";
  const keys = TERMINAL_ACCESSORY_KEYS;
  const keyClass = zen
    ? "zen-glass zen-glass-pill text-[var(--text)] text-[13px] shrink-0 active:opacity-60"
    : "border border-[var(--accent-dim)] bg-[var(--background)] text-[var(--text)] text-[12px] shrink-0";
  const keyStyle: React.CSSProperties = {
    // Size-to-content: full chord labels (Ctrl+C) widen the key.
    // Classic: 44pt min is the touch-target floor. Zen: 32px pill.
    minWidth: zen ? 40 : 44,
    height: zen ? 32 : 44,
    padding: "0 12px",
    fontFamily: "inherit",
    touchAction: "pan-x", // horizontal strip scroll stays native
    userSelect: "none",
    WebkitUserSelect: "none",
    WebkitTouchCallout: "none", // no system callout under a held key
  };

  // Holding a key for its panel. `closing`: this press closed the panel, so
  // its click isn't the key's.
  const hintId = useId();
  const closing = useRef(false);
  const holdProps = (id: KeyPanelId, tap: () => void) => {
    if (!hold) return { onClick: tap };
    const open = hold.menu?.id === id;
    const press = hold.bind(id);
    return {
      ...press,
      "data-key-panel": id,
      "aria-haspopup": "menu" as const,
      "aria-expanded": open,
      "aria-describedby": hintId,
      onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
        e.preventDefault();
        closing.current = open;
        if (open) hold.close();
        press.onPointerDown?.(e);
      },
      onClick: () => {
        const eaten = hold.consumeSkipClick() || closing.current;
        closing.current = false;
        if (!eaten) tap();
      },
    };
  };

  // The sticky keys. They fire on CLICK like the chords (a strip scroll
  // never toggles one).
  const modifierKey = (
    id: "ctrl" | "alt",
    label: string,
    name: string,
    armed: boolean,
    change: ((armed: boolean) => void) | undefined
  ) => change ? (
    <button
      key={id}
      type="button"
      data-k2-key={id}
      aria-label={name}
      aria-pressed={armed}
      data-armed={armed || undefined}
      onMouseDown={(e) => e.preventDefault()}
      onPointerDown={(e) => e.preventDefault()}
      onContextMenu={(e) => e.preventDefault()}
      {...(id === "ctrl" ? holdProps("ctrl", () => change(!armed)) : { onClick: () => change(!armed) })}
      // The pressed modifier: an accent tile, as Send. Its border is half a
      // pixel wider than the glass keys', so its padding is that much less.
      className={armed ? "k2-tile k2-accent-tile rounded-pill text-[13px] shrink-0 active:opacity-60" : keyClass}
      style={armed && zen ? { ...keyStyle, padding: "0 11.5px" } : keyStyle}
    >
      {label}
    </button>
  ) : null;
  const ctrlKey = modifierKey("ctrl", "Ctrl", "Control", ctrlArmed, onCtrlArmedChange);
  const altKey = modifierKey("alt", "Alt", "Alt", altArmed, onAltArmedChange);

  // Fires on CLICK (a strip scroll never pastes).
  const pasteKey = onPaste ? (
    <button
      key="paste"
      type="button"
      data-k2-key="paste"
      aria-label="Paste"
      onMouseDown={(e) => e.preventDefault()}
      onPointerDown={(e) => e.preventDefault()}
      onContextMenu={(e) => e.preventDefault()}
      onClick={() => {
        onPaste();
        disarmRef.current();
      }}
      className={keyClass}
      style={keyStyle}
    >
      Paste
    </button>
  ) : null;

  const toolbar = (
    <div
      data-k2="accessory-bar"
      data-no-swipe-back=""
      role="toolbar"
      aria-label="Terminal keys"
      {...keepFocus}
      onScroll={hold?.cancel}
      className={
        zen ? "flex gap-1.5 py-0.5 -ml-3 pl-3 flex-1 min-w-0" : "flex gap-1.5 pb-2 -mx-4 px-4"
      }
      style={{
        ...(zen ? { paddingRight: ZEN_STRIP_END_PAD } : null),
        overflowX: "auto",
        WebkitOverflowScrolling: "touch",
        flexShrink: zen ? 1 : 0,
        scrollbarWidth: "none",
      }}
    >
      {pasteKey}
      {keys.flatMap((k) => [
        <button
          key={k.id}
          data-k2-key={k.id}
          aria-label={k.accessibilityLabel ?? k.label}
          onMouseDown={(e) => e.preventDefault()}
          onContextMenu={(e) => e.preventDefault()}
          {...(k.repeatable
            ? {
                onPointerDown: (e: React.PointerEvent) => {
                  e.preventDefault();
                  startRepeat(k);
                },
                onPointerUp: stopRepeat,
                onPointerLeave: stopRepeat,
                onPointerCancel: stopRepeat,
              }
            : {
                onPointerDown: (e: React.PointerEvent) => e.preventDefault(),
                ...(k.id === "slash" ? holdProps("symbols", () => fire(k)) : { onClick: () => fire(k) }),
              })}
          className={keyClass}
          style={keyStyle}
        >
          {renderKeyLabel(k.label)}
        </button>,
        ...(k.id === "return" ? [ctrlKey, altKey] : []),
      ])}
    </div>
  );

  if (!zen) return toolbar;

  // The pill raises the keyboard while it is down (when the owner can),
  // and hides it while it is up.
  const showMode = !!onShowKeyboard && !keyboardOpen;

  // Zen: the key strip scrolls the full row width; the hide-keyboard pill
  // floats pinned at the right end, outside the scroll, so it is always
  // reachable. Between them, a right-to-left progressive blur (the header
  // blur's stack turned sideways, `.zen-edge-blur--to-left` in index.css)
  // softens and dims keys as they slide under the pill. The blur never
  // takes touches. The row itself has no fill, border or shadow — only
  // the pills are glass.
  return (
    <div data-k2="accessory-row" className="relative flex items-center pb-1" {...keepFocus}>
      {toolbar}
      {hold ? (
        <span id={hintId} className="sr-only">
          Press and hold for more keys.
        </span>
      ) : null}
      <div
        data-k2="hide-keyboard-blur"
        className="zen-edge-blur zen-edge-blur--to-left"
        aria-hidden
        style={{ width: ZEN_HIDE_PILL_WIDTH + ZEN_BLUR_REACH, pointerEvents: "none" }}
      >
        <span className="zen-edge-blur-1" />
        <span className="zen-edge-blur-2" />
        <span className="zen-edge-blur-3" />
        <span className="zen-edge-blur-4" />
        <span className="zen-edge-blur-tint" />
      </div>
      <button
        type="button"
        data-k2="hide-keyboard"
        aria-label={showMode ? "Show keyboard" : "Hide keyboard"}
        onMouseDown={(e) => e.preventDefault()}
        onPointerDown={(e) => e.preventDefault()}
        onContextMenu={(e) => e.preventDefault()}
        onClick={showMode ? onShowKeyboard : hideKeyboard}
        className="zen-glass zen-glass-pill text-[var(--text)] shrink-0 flex items-center justify-center active:opacity-60"
        style={{
          // Centred on the 32px keys: the strip's py-0.5 puts them 2px down.
          position: "absolute",
          right: 0,
          top: 2,
          zIndex: 2,
          width: ZEN_HIDE_PILL_WIDTH,
          height: 32,
          padding: 0,
          userSelect: "none",
          WebkitUserSelect: "none",
        }}
      >
        {showMode ? <ShowKeyboardGlyph /> : <HideKeyboardGlyph />}
      </button>
    </div>
  );
}
