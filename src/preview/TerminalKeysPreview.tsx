// Theme preview only: the terminal's key row over a grid of made-up text,
// with a stand-in for the keyboard under it (`sheet=terminal-keys…`,
// sheets.tsx).

import { useRef } from "react";
import { TerminalDirectInput } from "../components/TerminalDirectInput";

const LINES = [
  "$ npm test",
  "",
  " ✓ src/lib/terminalKeys.test.ts (8 tests)",
  " ✓ src/lib/liveInputText.test.ts (9 tests)",
  " ✓ src/components/AccessoryBar.test.tsx",
  "",
  " Test Files  3 passed (3)",
  "      Tests  34 passed (34)",
  "",
  "> Which file should I change next?",
  "  1. src/components/TerminalView.tsx",
  "  2. src/lib/terminalPaste.ts",
];

/** An iPhone keyboard's height with its home-indicator strip. */
const KEYBOARD_PX = 291;

export function TerminalKeysPreview() {
  const focusRef = useRef<(() => void) | null>(null);
  return (
    <div className="flex flex-col" style={{ height: "100%", background: "var(--color-bg)" }}>
      <pre
        className="flex-1 min-h-0 overflow-hidden text-[12px]"
        style={{ margin: 0, padding: "64px 12px 0", color: "var(--color-text-primary)", fontFamily: "monospace" }}
      >
        {[...LINES, ...LINES, ...LINES].join("\n")}
      </pre>
      <div className="px-3 pt-2 zen-composer-bar shrink-0" style={{ paddingBottom: 8 }}>
        <TerminalDirectInput send={() => undefined} focusRef={focusRef} sessionKey="preview" />
      </div>
      <div aria-hidden className="shrink-0" style={{ height: KEYBOARD_PX, background: "var(--color-wash-3)" }} />
    </div>
  );
}
