// How the keyboard and the app really stand, as the iOS shell last said
// (the ping, src-tauri/src/kb_ping.rs; UIKeyboardWill* keep it current in
// between). The page draws from events, and iOS can drop, merge or reorder
// those around a trip away from the app; this is what the drawing is
// compared with on a return (useViewportHeight's `checkDrawn`). Nothing is
// known off iOS: everything here then answers "unknown" / "active".

import { returnFixOn } from "./returnFix";

/** Why the shell pings: the app is being left; it is active again; a
 *  second after that (the focus hold given back, iOS done with the
 *  keyboard); the keyboard did show / did hide. */
export type PingWhy = "leaving" | "active" | "settled" | "shown" | "hidden";

export type KeyboardPing = {
  why: PingWhy;
  /** The app is active (UIApplicationStateActive). */
  active: boolean;
  /** How much the keyboard covers now (px); null = the shell can't tell. */
  overlap: number | null;
  /** The shell holds WebKit's focus (see lib.rs `hold_focus`). */
  held: boolean;
};

/** A smaller cover is no keyboard: a hardware keyboard's bar (px). */
export const KEYBOARD_SLOP = 100;

type Truth = { active: boolean; overlap: number | null; held: boolean };
let truth: Truth | null = null;

/** A ping's detail, checked (null = not one). */
export function readPing(d: unknown): KeyboardPing | null {
  if (!d || typeof d !== "object") return null;
  const p = d as Partial<KeyboardPing>;
  if (typeof p.why !== "string" || typeof p.active !== "boolean") return null;
  const overlap = typeof p.overlap === "number" && Number.isFinite(p.overlap) ? Math.max(0, p.overlap) : null;
  return { why: p.why, active: p.active, overlap, held: p.held === true };
}

export function notePing(p: KeyboardPing): void {
  truth = { active: p.active, overlap: p.overlap, held: p.held };
}

/** A UIKeyboardWill*: where the keyboard is heading. Whether the app is
 *  active is the ping's to say (a Will* tells only its own moment). */
export function noteKeyboardWill(will: { show?: boolean; height?: number }): void {
  const overlap =
    will.show === false ? 0 : typeof will.height === "number" && Number.isFinite(will.height) ? will.height : null;
  truth = { active: truth?.active ?? true, overlap, held: truth?.held ?? false };
}

/** The last word (null: none, e.g. off iOS). */
export function keyboardTruth(): Readonly<Truth> | null {
  return truth;
}

/** Is a keyboard on screen? "unknown" with the return fix off. */
export function nativeKeyboard(): "up" | "none" | "unknown" {
  if (!returnFixOn() || truth?.overlap == null) return "unknown";
  return truth.overlap > KEYBOARD_SLOP ? "up" : "none";
}

/** The app is known to be away or covered (Control Center, a call, the
 *  switcher), also while the page still counts as visible: no focus change
 *  now (it can hang UIKit's keyboard queue, 0x8BADF00D). */
export function appInactive(): boolean {
  return returnFixOn() && truth?.active === false;
}

export function forgetKeyboardTruth(): void {
  truth = null;
}
