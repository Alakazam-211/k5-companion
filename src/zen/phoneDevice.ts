// This install's device for a pairing body and a partner login that names
// the phone (`login-as-device-v1`): the push deviceId (stable per install;
// the same device signing in or pairing again replaces its earlier session)
// and what the phone calls itself.

import { phoneName } from "../api/pairing";
import { getDeviceId } from "../lib/push";

export async function phoneDevice(): Promise<{ id: string; name: string }> {
  let id = "";
  try {
    id = await getDeviceId();
  } catch {
    id = globalThis.crypto?.randomUUID?.() ?? `d-${Date.now().toString(36)}`;
  }
  return { id, name: phoneName() };
}
