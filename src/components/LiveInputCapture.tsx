import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import {
  LiveTextCommitPipeline,
  type LiveLocalEdit,
} from "../lib/liveInputText";
import { altAccessoryBytes, getLiveSpecialKeyBytes } from "../lib/terminalKeys";

// T4 — the Direct-mode hidden capture: an invisible 1px text input that
// turns the iOS keyboard into LIVE PTY keystrokes. It never shows its
// own text — every commit goes straight to the terminal (whose own
// cursor is the echo) and the field is cleared. All text flows through
// lib/liveInputText.ts (composition-aware IME handling, smart-dash
// reversal, flush-before-control ordering); specials flow through
// keydown (Enter → \r exactly ONCE — keydown is preventDefaulted so no
// input event follows; Backspace → \x7f only when nothing is pending
// and no IME session owns it; Tab → \t; arrows/Esc/etc. for hardware
// keyboards via lib/terminalKeys.ts, which deliberately excludes Enter).
// While the accessory bar's sticky Alt is armed those specials go out as
// their Alt chords (Alt+Return = ESC CR); Alt+Backspace deletes a word in
// the terminal, so it never edits pending text here.
//
// The input sits IN-FLOW near the bottom of the input bar (opacity 0,
// 1×1px) — absolute-positioning it off-screen is what makes iOS
// scroll-jump the page to the focused field.

interface Props {
  /** Deliver bytes to the PTY (ChatSession wires the grid-WS seam). */
  send: (bytes: string) => void;
  /** Populated with a focus() trigger — tapping the terminal in Direct
   *  mode opens the keyboard through this (never auto-focused: Orca's
   *  no-auto-open rule). Cleared to null on unmount. */
  focusRef?: { current: (() => void) | null };
  /** Populated with the pipeline's control-byte entry so the accessory
   *  bar's chords share the flush-pending-first ordering. Cleared to
   *  null on unmount. */
  sendKeyRef?: { current: ((bytes: string, localEdit?: LiveLocalEdit) => void) | null };
  /** Populated with the pipeline's typed-character entry: the accessory
   *  bar's `/` and symbols, which take an armed Ctrl or Alt. Cleared to
   *  null on unmount. */
  typeKeyRef?: { current: ((ch: string) => void) | null };
  /** Populated with the pipeline's paste entry (encoded chunks, sent
   *  after any pending text). Cleared to null on unmount. */
  pasteRef?: { current: ((chunks: readonly string[]) => void) | null };
  /** A paste event on the field (a hardware keyboard's Cmd+V, iPad's
   *  shortcut bar): its plain text, the field's own insert prevented.
   *  The owner encodes and sends it (through `pasteRef`). */
  onPasteText?: (text: string) => void;
  /** The accessory bar's sticky Ctrl is armed: the next typed character
   *  goes out as its control byte (the pipeline does it, so it is one
   *  byte and the letter never lands). */
  ctrlArmed?: boolean;
  /** The pipeline used the armed Ctrl up (a typed key, or a control
   *  byte went out) — the owner un-presses the key. */
  onCtrlDisarm?: () => void;
  /** The sticky Alt is armed: the next typed character goes out after an
   *  ESC. */
  altArmed?: boolean;
  /** The pipeline used the armed Alt up. */
  onAltDisarm?: () => void;
  /** The field lost focus (the keyboard went down). */
  onBlur?: () => void;
  /** The field took focus (the keyboard came up). */
  onFocus?: () => void;
}

export function LiveInputCapture({
  send,
  focusRef,
  sendKeyRef,
  typeKeyRef,
  pasteRef,
  onPasteText,
  ctrlArmed = false,
  onCtrlDisarm,
  altArmed = false,
  onAltDisarm,
  onBlur,
  onFocus,
}: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const sendRef = useRef(send);
  sendRef.current = send;
  const onCtrlDisarmRef = useRef(onCtrlDisarm);
  onCtrlDisarmRef.current = onCtrlDisarm;
  const onAltDisarmRef = useRef(onAltDisarm);
  onAltDisarmRef.current = onAltDisarm;

  // One pipeline per mount; the sink reads through refs so the latest
  // send prop and the live DOM node are always the targets.
  const pipeline = useMemo(
    () =>
      new LiveTextCommitPipeline({
        sendBytes: (bytes) => sendRef.current(bytes),
        setFieldValue: (value) => {
          if (inputRef.current) inputRef.current.value = value;
        },
        onCtrlDisarm: () => onCtrlDisarmRef.current?.(),
        onAltDisarm: () => onAltDisarmRef.current?.(),
      }),
    []
  );

  // Layout effects: a modifier tap's commit lands before the next key event.
  useLayoutEffect(() => {
    pipeline.setCtrlArmed(ctrlArmed);
  }, [pipeline, ctrlArmed]);
  useLayoutEffect(() => {
    pipeline.setAltArmed(altArmed);
  }, [pipeline, altArmed]);

  useEffect(() => {
    if (focusRef) {
      focusRef.current = () => inputRef.current?.focus({ preventScroll: true });
    }
    if (sendKeyRef) {
      sendKeyRef.current = (bytes, localEdit) => pipeline.controlBytes(bytes, localEdit);
    }
    if (typeKeyRef) {
      typeKeyRef.current = (ch) => pipeline.typeKey(ch);
    }
    if (pasteRef) {
      pasteRef.current = (chunks) => pipeline.pasteChunks(chunks);
    }
    return () => {
      if (focusRef) focusRef.current = null;
      if (sendKeyRef) sendKeyRef.current = null;
      if (typeKeyRef) typeKeyRef.current = null;
      if (pasteRef) pasteRef.current = null;
      pipeline.dispose();
    };
  }, [focusRef, sendKeyRef, typeKeyRef, pasteRef, pipeline]);

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    // 229 / isComposing = the IME owns this key (including its Enter-
    // to-confirm and backspace-inside-composition) — never intercept.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    const alt = pipeline.isAltArmed;
    if (e.key === "Enter") {
      e.preventDefault(); // no input event follows → \r exactly once
      pipeline.controlBytes((alt && altAccessoryBytes("return")) || "\r");
      return;
    }
    if (e.key === "Backspace") {
      e.preventDefault();
      const word = alt ? altAccessoryBytes("backspace") : null;
      if (word) pipeline.controlBytes(word);
      else pipeline.controlBytes("\x7f", "backspace");
      return;
    }
    if (e.key === "Tab") {
      e.preventDefault();
      pipeline.controlBytes((alt && altAccessoryBytes("tab")) || "\t");
      return;
    }
    // Hardware-keyboard specials (arrows, Esc, Home/End, F-keys…).
    // Esc stays one Esc with Alt armed, as on the accessory bar.
    const modified = alt && e.key !== "Escape" && e.key !== "Esc";
    const special = getLiveSpecialKeyBytes(e.key, modified ? ["alt"] : []);
    if (special) {
      e.preventDefault();
      pipeline.controlBytes(special, e.key === "Delete" && !modified ? "delete" : undefined);
    }
  };

  return (
    <input
      ref={inputRef}
      type="text"
      data-k2="live-capture"
      aria-label="Terminal keyboard input"
      autoCapitalize="off"
      autoCorrect="off"
      autoComplete="off"
      spellCheck={false}
      enterKeyHint="enter"
      onKeyDown={onKeyDown}
      onBlur={onBlur}
      onFocus={onFocus}
      onInput={(e) => pipeline.fieldInput(e.currentTarget.value)}
      onPaste={
        onPasteText
          ? (e) => {
              // Never let the field insert it: fieldInput would drop the
              // line breaks. The owner pastes it the terminal way.
              e.preventDefault();
              const text =
                e.clipboardData?.getData("text/plain") || e.clipboardData?.getData("text") || "";
              onPasteText(text);
            }
          : undefined
      }
      onCompositionStart={() => pipeline.compositionStart()}
      onCompositionEnd={(e) =>
        pipeline.compositionEnd(e.data ?? e.currentTarget.value)
      }
      style={{
        // In-flow + visually nothing: opacity 0 (not display:none — iOS
        // won't keyboard a hidden field), 1×1px, no caret, no highlight.
        opacity: 0,
        width: 1,
        height: 1,
        padding: 0,
        border: "none",
        outline: "none",
        background: "transparent",
        color: "transparent",
        caretColor: "transparent",
        display: "block",
      }}
    />
  );
}
