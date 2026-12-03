// This phone app's own brand: the one place its name lives (now K5; it
// was K2 before the rename).
//
// Two names, never mixed:
//   - THIS app (the About screen, "Update K5", "Settings › K5", "K5 can't
//     use your microphone") → APP_NAME here;
//   - the SERVER's product (its version, "Set this up in K5 on your
//     computer", "K5 · system") → `productNameOf(scope)` (lib/serverBrand),
//     the server's own `/boot-status` `productName` (K2 0.46.15+). A server
//     that never said one reads as APP_NAME, except next to a version
//     below 0.47.0, which shipped as K2 (`productForVersion`).
//
// The Connect service is one global service the app's makers run; its name
// is one value here (CONNECT_NAME), not any server's productName. It keeps
// its old name until the new one is cleared (one line to flip). The UI
// reads it from here, never a copy; native code doesn't say it today.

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
