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
// The Connect service is one global service the app's makers run; its name
// is one value here (CONNECT_NAME), not any server's productName, and it
// flips in one line once its new name is cleared. The UI reads it from here,
// never a copy. Native code doesn't say it today; if it ever does, keep its
// string in step with this one.

/** This phone app's name (iOS display name, About → App). */
export const APP_NAME = "K5";

/** The global tunnel / sign-in service. Its new name isn't cleared yet:
 *  it stays the old one until then (one line to flip). */
export const CONNECT_NAME = "K2 Connect";

/** The iOS Settings path to this app's switches: `Settings › K5`, plus
 *  any sub-pages (`appSettingsPath("Camera")` → `Settings › K5 › Camera`). */
export function appSettingsPath(...sub: string[]): string {
  return ["Settings", APP_NAME, ...sub].join(" › ");
}

/** The desktop Settings page that pairs a phone, as the pairing steps name
 *  it. Keep in step with the desktop's own label. */
export const DESKTOP_COMPANION_PAGE = `${APP_NAME} Companion`;

/** Where that page is in the desktop's Settings (its Network group). Every
 *  step that sends a person there says this. */
export const DESKTOP_PAIRING_PATH = `Settings → Network → ${DESKTOP_COMPANION_PAGE}`;
