import { invoke } from "@tauri-apps/api/core";

// The device owner check before the phone turns an agent's permission off
// (owner's call): Face ID, Touch ID or Optic ID, with the passcode as the
// fallback, through the k2-push plugin's `local_auth`; on Android the
// fingerprint or face with the screen lock as the fallback. Only a yes or
// no comes back. Anywhere it can't run (desktop, no passcode set, an older
// native build without the command) it is `unavailable`, and the caller
// writes nothing.

export type DeviceCheck = "ok" | "cancelled" | "unavailable" | "failed";

const CODES: readonly DeviceCheck[] = ["ok", "cancelled", "unavailable", "failed"];

/** Ask the device owner to confirm. `ok` only when the check passed. */
export async function confirmWithDevice(reason: string): Promise<DeviceCheck> {
  try {
    const r = await invoke<{ ok?: unknown; code?: unknown }>("plugin:k2-push|local_auth", { reason });
    const code = CODES.find((c) => c === r?.code);
    if (r?.ok === true && code === "ok") return "ok";
    return code && code !== "ok" ? code : "failed";
  } catch {
    return "unavailable";
  }
}

function isAndroid(): boolean {
  return typeof document !== "undefined" && document.documentElement.classList.contains("platform-android");
}

/** No screen lock to check against: what this phone needs, and for what. */
export function deviceUnavailableText(action: string): string {
  return `This phone needs ${isAndroid() ? "a screen lock" : "Face ID or a passcode"} to ${action}.`;
}

/** The plain line when the check didn't pass (nothing was sent). */
export function deviceCheckText(r: Exclude<DeviceCheck, "ok">): string {
  if (r === "unavailable") return deviceUnavailableText("change permissions");
  if (isAndroid()) return r === "cancelled" ? "Not changed: you canceled the check." : "Not changed: the phone couldn't confirm it's you.";
  if (r === "cancelled") return "Not changed: Face ID was canceled.";
  return "Not changed: Face ID didn't confirm it's you.";
}
