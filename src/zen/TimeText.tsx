// A time that follows the phone's 12 or 24-hour clock while it is on
// screen. Only these words draw again, not the (memoized) row around them.

import { useSyncExternalStore } from "react";
import { onPhoneClock } from "../lib/phoneClock";
import { mountainTime, phoneClock24 } from "./threadModel";

/** True on a 24-hour phone. Draws the component again when that changes,
 *  and only then. For lists that hand a time's words down to their rows. */
export function usePhoneClock24(): boolean {
  return useSyncExternalStore(onPhoneClock, phoneClock24, phoneClock24);
}

/** `mountainTime(at)`, kept in the phone's clock. */
export function TimeText({ at }: { at: number | null }) {
  usePhoneClock24();
  return <>{mountainTime(at)}</>;
}
