// Keyboard event diagnostics (iOS; Server settings → Diagnostics →
// "Keyboard events"). The native shell keeps a short, content-free log of
// the app / keyboard lifecycle and WebKit's focus-hold state
// (src-tauri/src/lib.rs `ios_keyboard_diag`); the page adds marks (a
// swipe's start and release, DOM focus changes) so one log shows both
// sides. Also the switch for the native "keep the keyboard on return"
// hold (on by default, remembered on this device).
//
// The log's first line names the return fix this build carries and its own
// switch (returnFix.ts); the next says what the page draws now
// (drawnLine.ts), which is also marked at every return.
//
// Everything is best effort: off iOS (or in tests) the calls do nothing.

import { drawnLine } from "./drawnLine";
import { readPing } from "./keyboardTruth";
import { rememberReturnFix, returnFixHeader, returnFixOn } from "./returnFix";

const HOLD_KEY = "k2.kb.returnHold";

function inShell(): boolean {
  return typeof window !== "undefined" && !!(window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
}

async function call(args: { action: string; label?: string; on?: boolean }): Promise<string> {
  if (!inShell()) return "";
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    return (await invoke<string>("ios_keyboard_diag", args)) ?? "";
  } catch {
    return "";
  }
}

/** Add a line to the native log (fire and forget). */
export function kbMark(label: string): void {
  void call({ action: "mark", label });
}

/** The log with the current state on top: the return fix, what the page
 *  draws, then the shell's own (off iOS: without that). */
export async function kbReport(): Promise<string> {
  const drawn = drawnLine();
  const native = await call({ action: "report" });
  return [returnFixHeader(), drawn, native || "No log (iOS only)."].join("\n");
}

export function kbClear(): Promise<string> {
  return call({ action: "clear" });
}

/** The return hold switch as remembered here (default on). */
export function returnHoldOn(): boolean {
  try {
    return typeof localStorage === "undefined" || localStorage.getItem(HOLD_KEY) !== "0";
  } catch {
    return true;
  }
}

export function setReturnHoldOn(on: boolean): void {
  try {
    localStorage.setItem(HOLD_KEY, on ? "1" : "0");
  } catch {
    /* session only */
  }
  void call({ action: "hold", on });
}

/** The return fix's switch, remembered on this device. */
export function setReturnFixOn(on: boolean): void {
  rememberReturnFix(on);
  void call({ action: "fix", on });
}

function describe(t: EventTarget | null): string {
  if (!(t instanceof Element)) return "none";
  const id = t.getAttribute("data-testid");
  return `${t.tagName.toLowerCase()}${id ? `[${id}]` : ""}`;
}

let installed = false;
/** After the shell's second: once the return fix's check has run. */
const SETTLED_MARK_MS = 50;

/** Once at startup: push the remembered switches to native and mark DOM
 *  focus changes and page visibility in the log. */
export function initKbDiag(): void {
  if (installed || !inShell() || typeof document === "undefined") return;
  installed = true;
  if (!returnHoldOn()) void call({ action: "hold", on: false });
  if (!returnFixOn()) void call({ action: "fix", on: false });
  document.addEventListener("focusin", (e) => kbMark(`focusin ${describe(e.target)}`), true);
  document.addEventListener("focusout", (e) => kbMark(`focusout ${describe(e.target)}`), true);
  document.addEventListener("visibilitychange", () => kbMark(`visibility ${document.visibilityState}`));
  // What the page draws at each return, and a second later (the same
  // moment the shell's word on the keyboard is final).
  window.addEventListener("k2-viewport-ping", (e) => {
    const why = readPing((e as CustomEvent).detail)?.why;
    if (why === "active") kbMark(`back · ${drawnLine()}`);
    else if (why === "settled") setTimeout(() => kbMark(`back 1s · ${drawnLine()}`), SETTLED_MARK_MS);
  });
  // What the return fix's check set right (only when it did).
  window.addEventListener("k2-viewport-checked", (e) => {
    const fixed = (e as CustomEvent<{ fixed?: string[] }>).detail?.fixed ?? [];
    if (fixed.length) kbMark(`tidied ${fixed.join(", ")} · ${drawnLine()}`);
  });
}
