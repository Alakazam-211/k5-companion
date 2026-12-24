// What the terminal key row's two hold panels offer
// (components/TerminalKeyPanel.tsx): the characters behind `/`, and the
// Ctrl shortcuts and tmux commands behind `Ctrl`. Bytes come from
// lib/terminalKeys.ts's builder.

import { buildTerminalShortcutKey } from "./terminalKeys.ts";

/** Behind `/`: characters iOS keeps two taps away. */
export const SYMBOL_KEYS: readonly { ch: string; name: string }[] = [
  { ch: "@", name: "At sign" },
  { ch: "!", name: "Exclamation mark" },
  { ch: "|", name: "Pipe" },
  { ch: "~", name: "Tilde" },
  { ch: "\\", name: "Backslash" },
  { ch: "_", name: "Underscore" },
  { ch: "-", name: "Hyphen" },
  { ch: "$", name: "Dollar sign" },
  { ch: "&", name: "Ampersand" },
  { ch: "[", name: "Left bracket" },
  { ch: "]", name: "Right bracket" },
  { ch: "{", name: "Left brace" },
  { ch: "}", name: "Right brace" },
  { ch: "`", name: "Backtick" },
];

export type CtrlShortcut = {
  letter: string;
  bytes: string;
  /** What it does: in Claude Code, and in Codex unless `codex` differs. */
  label: string;
  codex?: string;
};

function ctrlBytes(key: string): string {
  return buildTerminalShortcutKey({ key, modifiers: ["ctrl"] })!.bytes;
}

/** Behind `Ctrl`: shortcuts with no key of their own in the row. The words
 *  are each agent's default: Claude Code's documentation (Interactive
 *  mode, "Keyboard shortcuts") and Codex's built-in keymap
 *  (codex-rs/tui/src/keymap.rs). People can rebind them. */
export const CTRL_SHORTCUTS: readonly CtrlShortcut[] = [
  { letter: "O", label: "Transcript", codex: "copy reply" },
  { letter: "T", label: "Task list", codex: "transcript" },
  { letter: "B", label: "Run in background", codex: "cursor left" },
  { letter: "G", label: "Open editor" },
  { letter: "J", label: "New line" },
  { letter: "K", label: "Cut to line end" },
  { letter: "Y", label: "Paste cut text" },
].map((s) => ({ ...s, bytes: ctrlBytes(s.letter) }));

export type TmuxPrefix = "ctrl-b" | "ctrl-a";

export const TMUX_PREFIXES: readonly { id: TmuxPrefix; label: string; bytes: string }[] = [
  { id: "ctrl-b", label: "Ctrl+B", bytes: ctrlBytes("b") },
  { id: "ctrl-a", label: "Ctrl+A", bytes: ctrlBytes("a") },
];

/** tmux's own default bindings (tmux(1), "Default key bindings"). */
export const TMUX_COMMANDS: readonly { id: string; label: string; key: string }[] = [
  { id: "new", label: "New window", key: "c" },
  { id: "zoom", label: "Zoom pane", key: "z" },
  { id: "next", label: "Next window", key: "n" },
  { id: "previous", label: "Previous window", key: "p" },
  { id: "split-right", label: "Split right", key: "%" },
  { id: "split-below", label: "Split below", key: '"' },
  { id: "scroll", label: "Scroll mode", key: "[" },
  { id: "detach", label: "Detach", key: "d" },
];

/** A tmux command's bytes: the prefix and its key, in one send. */
export function tmuxBytes(prefix: TmuxPrefix, key: string): string {
  const p = TMUX_PREFIXES.find((x) => x.id === prefix) ?? TMUX_PREFIXES[0];
  return p.bytes + key;
}

/** This device's tmux prefix. */
export const TMUX_PREFIX_KEY = "k2.terminal.tmuxPrefix.v1";

/** The saved prefix; Ctrl+B when there is none, or it can't be read. */
export function readTmuxPrefix(): TmuxPrefix {
  try {
    const saved = localStorage.getItem(TMUX_PREFIX_KEY);
    return TMUX_PREFIXES.find((p) => p.id === saved)?.id ?? "ctrl-b";
  } catch {
    return "ctrl-b";
  }
}

export function writeTmuxPrefix(prefix: TmuxPrefix): void {
  try {
    localStorage.setItem(TMUX_PREFIX_KEY, prefix);
  } catch {
    // Storage off: it holds until the terminal closes.
  }
}
