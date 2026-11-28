import { version } from "../../package.json";
import { APP_NAME } from "./brand";

/** Settings → About values, shared by the old Settings page and Zen
 *  Settings. Terminal is the Zen terminal renderer. Version is package.json's marketing version, which
 *  scripts/release.sh bumps together with tauri.conf.json and Info.plist.
 *  `app` is THIS phone app's name (lib/brand); a server's product name is
 *  `productNameOf(scope)`, never this. */
export const ABOUT = {
  app: APP_NAME,
  version,
  engine: "Tauri v2",
  /** The Zen terminal renderer (src/kessel). */
  terminal: "Kessel",
} as const;
