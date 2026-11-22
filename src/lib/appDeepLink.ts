import { PAIR_SCHEME, parsePairText } from "../api/pairing";
import { usePairLinkStore } from "./pairLinks";

// The app's own deep-link scheme (`k2companion://…`, Info.ios.plist) in chat
// links. iOS hands a launch on this scheme to the app (lib.rs `ios_links`).
// A link on it inside a message is already in the app, so a tap never goes
// back out through the OS: it opens here. A pair link opens the pairing
// confirm (as the OS hand-off does; it never pairs by itself); any other
// link fires `APP_DEEP_LINK_EVENT` on `window` for an in-app page that
// answers it.

/** The scheme, without its colon. */
export const APP_SCHEME = PAIR_SCHEME;

/** Fired on `window` with `{ url }` when a chat link on the app's own scheme
 *  is tapped and no built-in route takes it. */
export const APP_DEEP_LINK_EVENT = "app-deep-link";

/** Is `href` a link on the app's own scheme? */
export function isAppDeepLink(href: string): boolean {
  const raw = href.trim();
  if (!raw) return false;
  try {
    return new URL(raw).protocol === `${APP_SCHEME}:`;
  } catch {
    return false;
  }
}

/** Open a link on the app's own scheme inside the app, never through the
 *  OS. False (nothing done) for any other link. */
export function openAppDeepLink(href: string): boolean {
  if (!isAppDeepLink(href)) return false;
  const url = href.trim();
  const pair = parsePairText(url);
  if (pair) {
    usePairLinkStore.getState().set(pair);
    return true;
  }
  window.dispatchEvent(new CustomEvent(APP_DEEP_LINK_EVENT, { detail: { url } }));
  return true;
}
