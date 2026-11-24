import { invoke, isTauri } from "@tauri-apps/api/core";
import { ABOUT } from "./about";
import { isIosWebView } from "./nativePicker";
import { PUSH_PLUGIN } from "./pushAvailability";

// The one-time "Share to K2 from any app?" card (the iOS Share extension,
// docs/ios-share-extension.md). The UI is zen/ShareIntroSheet.tsx; the
// launch host is zen/ShareIntroPrompt.tsx; Settings → About → "Share from
// other apps" opens the same card again.
//
// Who sees it, once: iOS only, from the first version with the Share
// extension on, once a server is signed in and the screen is free. iOS
// doesn't let an app read or change "Show When Sharing" or "Learn from this
// App", so the card only explains and offers K2's own page in iOS Settings.

/** Set once the card was answered. Per device. */
export const SHARE_INTRO_KEY = "k2.shareIntro.v1";
/** The first version with the Share extension. */
export const SHARE_INTRO_SINCE = "4.3.2";

export type ShareIntroOutcome = "settings" | "notNow";

// Shown or answered in this session: it never shows twice in one session,
// which is the whole limit when storage is unavailable.
let seenThisSession = false;

/** `a >= b` for dotted versions. Unparseable → false. */
export function appVersionAtLeast(a: string, b: string): boolean {
  const parse = (v: string) => {
    const m = /(\d+)\.(\d+)\.(\d+)/.exec(v);
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
  };
  const x = parse(a);
  const y = parse(b);
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) {
    if (x[i] !== y[i]) return x[i] > y[i];
  }
  return true;
}

/** The iOS app (not Android, desktop or a browser). */
export function isIosApp(): boolean {
  try {
    return isTauri() && isIosWebView();
  } catch {
    return false;
  }
}

export function shareIntroDone(): boolean {
  if (seenThisSession) return true;
  try {
    return !!localStorage.getItem(SHARE_INTRO_KEY);
  } catch {
    return false;
  }
}

/** The card went up at launch. */
export function noteShareIntroShown(): void {
  seenThisSession = true;
}

export function markShareIntroDone(outcome: ShareIntroOutcome): void {
  seenThisSession = true;
  try {
    localStorage.setItem(SHARE_INTRO_KEY, JSON.stringify({ outcome, at: Date.now() }));
  } catch {
    // Storage gone: the session flag above keeps it to once.
  }
}

/** Whether the card shows on its own at launch. */
export function shouldShowShareIntro(opts: { ios?: boolean; version?: string } = {}): boolean {
  const ios = opts.ios ?? isIosApp();
  const version = opts.version ?? ABOUT.version;
  if (!ios) return false;
  if (!appVersionAtLeast(version, SHARE_INTRO_SINCE)) return false;
  return !shareIntroDone();
}

/** K2's own page in iOS Settings (UIApplication.openSettingsURLString).
 *  False when it couldn't. Never throws. */
export async function openAppSettings(): Promise<boolean> {
  try {
    const r = await invoke<{ ok?: boolean }>(`plugin:${PUSH_PLUGIN}|notification_op`, { op: "openAppSettings" });
    return r?.ok !== false;
  } catch {
    return false;
  }
}

/** Test hook: forget the session flag. */
export function resetShareIntroSessionForTests(): void {
  seenThisSession = false;
}
