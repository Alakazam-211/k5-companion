// The launch side of the "Share to K2 from any app?" card: once, on iOS,
// after the first screen settles, never over a call, another sheet or a
// sign-in screen. The card itself is ShareIntroSheet.tsx; who sees it is
// src/lib/shareIntro.ts.

import { useEffect, useRef, useState } from "react";
import { noteShareIntroShown, shouldShowShareIntro } from "../lib/shareIntro";
import { useServersStore } from "../stores/servers";
import { pushOnboardBlocked } from "./PushOnboardPrompt";
import { ShareIntroSheet } from "./ShareIntroSheet";

/** Later than the push prompt's first look, so the two never race. */
export const SHARE_INTRO_DELAY_MS = 3200;
/** While the screen is busy, look again this often. */
export const SHARE_INTRO_RETRY_MS = 1000;

/** Signed in to at least one saved server (sharing needs one). */
function signedIn(): boolean {
  const s = useServersStore.getState();
  if (!s.hydrated) return false;
  return s.servers.some((e) => (s.tokens[e.id] ?? "").length > 0);
}

/** What the push prompt waits for, plus the sign-in and pairing screens,
 *  and no signed-in server yet. */
export function shareIntroBlocked(doc: Document = document): boolean {
  if (pushOnboardBlocked(doc)) return true;
  if (doc.querySelector('[data-testid="overlay-add-server"], [data-testid="pair-form"]')) return true;
  return !signedIn();
}

/** Mount once in the app shell. */
export function ShareIntroHost({
  delayMs = SHARE_INTRO_DELAY_MS,
  retryMs = SHARE_INTRO_RETRY_MS,
  blocked = shareIntroBlocked,
  ios,
  version,
}: {
  delayMs?: number;
  retryMs?: number;
  blocked?: () => boolean;
  /** Tests: the platform and app version (default: this app's). */
  ios?: boolean;
  version?: string;
}) {
  const [open, setOpen] = useState(false);
  const blockedRef = useRef(blocked);
  blockedRef.current = blocked;

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const wait = (ms: number) =>
      new Promise<void>((r) => {
        timer = setTimeout(r, ms);
      });
    void (async () => {
      if (!shouldShowShareIntro({ ios, version })) return;
      await wait(delayMs);
      while (alive && blockedRef.current()) await wait(retryMs);
      if (!alive || !shouldShowShareIntro({ ios, version })) return;
      noteShareIntroShown();
      setOpen(true);
    })();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [delayMs, retryMs, ios, version]);

  if (!open) return null;
  return <ShareIntroSheet onClose={() => setOpen(false)} />;
}
