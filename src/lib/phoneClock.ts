// The phone's own 12 or 24-hour clock. The web view only knows the language
// and region, not the phone's 24-Hour Time switch, so the native side is
// asked (k2-push `phone_clock`): at startup and on each return to the app.
// The last answer stays on this device, so the next launch paints the right
// times at once. No answer (a browser, an older native build): null, and
// threadModel's `phoneClock24` goes by the language and region.

import { invoke } from "@tauri-apps/api/core";
import { onForegroundLater } from "./foreground";

export const PHONE_CLOCK_KEY = "k2.phone.clock.v1";

function remembered(): boolean | null {
  try {
    const v = localStorage.getItem(PHONE_CLOCK_KEY);
    return v === "24" ? true : v === "12" ? false : null;
  } catch {
    return null;
  }
}

let told = remembered();
const listeners = new Set<() => void>();

/** True: 24-hour. False: AM and PM. Null: the phone hasn't said. */
export function toldClock24(): boolean | null {
  return told;
}

/** `fn` runs when the phone's answer changes, never for the same one. */
export function onPhoneClock(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** Ask the phone. No answer at all keeps the last one; "unknown" (null)
 *  forgets it. */
export async function askPhoneClock(): Promise<void> {
  let answer: unknown;
  try {
    answer = (await invoke<{ hour24?: unknown } | null>("plugin:k2-push|phone_clock"))?.hour24;
  } catch {
    return;
  }
  if ((typeof answer !== "boolean" && answer !== null) || answer === told) return;
  told = answer;
  try {
    if (answer === null) localStorage.removeItem(PHONE_CLOCK_KEY);
    else localStorage.setItem(PHONE_CLOCK_KEY, answer ? "24" : "12");
  } catch {
    // Storage off: it holds until the app closes.
  }
  for (const fn of [...listeners]) fn();
}

/** Ask now and on every return to the app: at once, and again a moment
 *  later, in case the system hands the app its new settings late. */
export function initPhoneClock(): () => void {
  void askPhoneClock();
  const stops = [
    onForegroundLater("phone-clock", () => void askPhoneClock(), 0),
    onForegroundLater("phone-clock-again", () => void askPhoneClock()),
  ];
  return () => stops.forEach((stop) => stop());
}

/** Tests only: as after a launch (the remembered answer, nobody listening). */
export function __relaunchPhoneClockForTests(): void {
  told = remembered();
}
