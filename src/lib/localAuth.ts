import { invoke } from "@tauri-apps/api/core";

// The device owner check before the phone turns an agent's permission off
// (owner's call): Face ID, Touch ID or Optic ID, with the passcode as the
// fallback, through the k2-push plugin's `local_auth` (iOS). Only a yes or
// no comes back. Anywhere it can't run (not iOS, no passcode set, an older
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

/** The plain line when the check didn't pass (nothing was sent). */
export function deviceCheckText(r: Exclude<DeviceCheck, "ok">): string {
  if (r === "unavailable") return "This phone needs Face ID or a passcode to change permissions.";
  if (r === "cancelled") return "Not changed: Face ID was cancelled.";
  return "Not changed: Face ID didn't confirm it's you.";
}
