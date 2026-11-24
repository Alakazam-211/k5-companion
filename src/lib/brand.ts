// This phone app's own brand. The one place its name lives, so the rename
// (K2 → K5) flips this file and nothing else.
//
// Two names, never mixed:
//   - THIS app (the About screen, "Update K2", "Settings › K2", "K2 can't
//     use your microphone") → APP_NAME here;
//   - the SERVER's product (its version, "Set this up in K2 on your
//     computer", "K2 · system") → `productNameOf(scope)` in api/scope, read
//     from that server's own `/boot-status` `productName` (K2 0.46.15+).
//     A K2 phone on a K5 server says K5 for the server's things.
//
// "K2 Connect" is one global service the app's makers run; it follows the
// app's brand (K5 Connect with the rename), not any server's productName.

/** This phone app's name (iOS display name, About → App). */
export const APP_NAME = "K5";

/** The global tunnel / sign-in service. Follows APP_NAME. */
export const CONNECT_NAME = `${APP_NAME} Connect`;

/** The iOS Settings path to this app's switches: `Settings › K2`, plus
 *  any sub-pages (`appSettingsPath("Camera")` → `Settings › K2 › Camera`). */
export function appSettingsPath(...sub: string[]): string {
  return ["Settings", APP_NAME, ...sub].join(" › ");
}
