import { useEffect, useRef, useState } from "react";
import { AccessoryBar } from "./AccessoryBar";
import { LiveInputCapture } from "./LiveInputCapture";
import type { LiveLocalEdit } from "../lib/liveInputText";
import { planTerminalPaste, readClipboardText } from "../lib/terminalPaste";

// Direct typing's input pair: the zen accessory key strip over the hidden
// live capture. It owns the sticky Ctrl state — the strip shows it, the
// capture's pipeline uses it (the next typed character becomes its
// control byte) — and disarms it when the keyboard goes down, when
// `sessionKey` changes (another terminal), or with the strip unmounting
// (leaving the terminal or switching to safe send).
//
// Paste: the strip's Paste key reads the clipboard inside the tap
// (navigator.clipboard.readText — iOS shows its Paste prompt), and a
// paste event on the capture (a hardware keyboard's Cmd+V) gives its
// text directly. Both encode the way desktop K2 pastes
// (lib/terminalPaste.ts) and go through the capture's pipeline, so text
// still pending from the keyboard lands first. Nothing to paste, a
// refused read or a paste that is too long shows a short note above the
// strip for a moment.

/** How long a paste note stays up. */
export const PASTE_NOTE_MS = 2500;

interface Props {
  /** Deliver bytes to the PTY (the terminal's input seam). */
  send: (bytes: string) => void;
  /** Populated with the capture's focus() trigger (raises the keyboard). */
  focusRef: { current: (() => void) | null };
  /** The terminal this input types into; a change disarms Ctrl. */
  sessionKey?: string;
}

export function TerminalDirectInput({ send, focusRef, sessionKey }: Props) {
  const sendKeyRef = useRef<((bytes: string, localEdit?: LiveLocalEdit) => void) | null>(null);
  const pasteRef = useRef<((chunks: readonly string[]) => void) | null>(null);
  const [ctrlArmed, setCtrlArmed] = useState(false);
  // The capture holds focus = the keyboard is up. The strip's right-end
  // pill shows/hides the keyboard to match.
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const noteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sendRef = useRef(send);
  sendRef.current = send;
  const mounted = useRef(true);

  useEffect(() => {
    setCtrlArmed(false);
  }, [sessionKey]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (noteTimer.current) clearTimeout(noteTimer.current);
    };
  }, []);

  const showNote = (text: string) => {
    if (!mounted.current) return;
    if (noteTimer.current) clearTimeout(noteTimer.current);
    setNote(text);
    noteTimer.current = setTimeout(() => {
      noteTimer.current = null;
      setNote(null);
    }, PASTE_NOTE_MS);
  };

  // The phone can't see the app's bracketed-paste mode (K2's k1 frame
  // doesn't carry it), so this pastes plain, as desktop K2 does.
  const pasteText = (text: string) => {
    const plan = planTerminalPaste(text, { bracketed: false });
    if (plan.kind === "empty") {
      showNote("Clipboard is empty");
      return;
    }
    if (plan.kind === "too-long") {
      showNote("Too long to paste");
      return;
    }
    if (pasteRef.current) pasteRef.current(plan.chunks);
    else for (const chunk of plan.chunks) sendRef.current(chunk);
  };

  const onPasteKey = () => {
    // readText starts here, synchronously inside the click.
    void readClipboardText().then((result) => {
      if (!mounted.current) return;
      if (result.ok) pasteText(result.text);
      else if (result.reason === "empty") showNote("Clipboard is empty");
      else showNote("Couldn't read the clipboard");
    });
  };

  return (
    <div className="relative">
      {note ? (
        <div
          role="status"
          data-k2="paste-note"
          className="k2-pill-line zen-glass zen-glass-pill text-[var(--color-text-muted)] text-[12px]"
          style={{
            position: "absolute",
            left: 0,
            bottom: "100%",
            marginBottom: 6,
            padding: "4px 10px",
            ["--k2-pill-pad" as string]: "9px",
            pointerEvents: "none",
            whiteSpace: "nowrap",
            zIndex: 3,
          }}
        >
          {note}
        </div>
      ) : null}
      <AccessoryBar
        variant="zen"
        onKey={(bytes, localEdit) => {
          if (sendKeyRef.current) sendKeyRef.current(bytes, localEdit);
          else send(bytes);
        }}
        onPaste={onPasteKey}
        keyboardOpen={keyboardOpen}
        onShowKeyboard={() => focusRef.current?.()}
        ctrlArmed={ctrlArmed}
        onCtrlArmedChange={(armed) => {
          setCtrlArmed(armed);
          // Arming means "the next key I type": bring the keyboard up if
          // it is down (same tap, so iOS allows it).
          if (armed) focusRef.current?.();
        }}
      />
      <LiveInputCapture
        send={send}
        focusRef={focusRef}
        sendKeyRef={sendKeyRef}
        pasteRef={pasteRef}
        onPasteText={pasteText}
        ctrlArmed={ctrlArmed}
        onCtrlDisarm={() => setCtrlArmed(false)}
        onBlur={() => {
          setCtrlArmed(false);
          setKeyboardOpen(false);
        }}
        onFocus={() => setKeyboardOpen(true)}
      />
    </div>
  );
}
