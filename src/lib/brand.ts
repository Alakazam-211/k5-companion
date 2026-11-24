// This phone app's own brand. The one place its name lives, so the rename
// (K2 → K5) flips this file and nothing else.
//
// Two names, never mixed:
//   - THIS app (the About screen, "Update K5", "Settings › K5", "K5 can't
//     use your microphone") → APP_NAME here;
//   - the SERVER's product (its version, "Set this up in K5 on your
//     computer", "K5 · system") → `productNameOf(scope)` in api/scope, read
//     from that server's own `/boot-status` `productName` (K2 0.46.15+).
//     A K5 phone on an older K2 server says K2 for that server's things.
//
// "K5 Connect" is one global service the app's makers run; it follows the
// app's brand, not any server's productName. It may change after trademark
// review: the UI reads it from here, never a copy. Native code doesn't say
// it today; if it ever does, keep its string in step with this one.

/** This phone app's name (iOS display name, About → App). */
export const APP_NAME = "K5";

/** The global tunnel / sign-in service. Follows APP_NAME. */
export const CONNECT_NAME = `${APP_NAME} Connect`;

/** The iOS Settings path to this app's switches: `Settings › K5`, plus
 *  any sub-pages (`appSettingsPath("Camera")` → `Settings › K5 › Camera`). */
export function appSettingsPath(...sub: string[]): string {
  return ["Settings", APP_NAME, ...sub].join(" › ");
}

/** The desktop Settings page that pairs a phone, as the pairing steps name
 *  it: the server's desktop app labels it with its own product name
 *  (`productNameOf(scope)`), "K5 Companion" on a K5 desktop and "K2
 *  Companion" on an older one. Keep in step with the desktop's label. */
export function desktopCompanionPage(product: string): string {
  return `${product} Companion`;
}
