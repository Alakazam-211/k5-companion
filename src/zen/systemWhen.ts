// The times on K2's system lines (notices, groups of notices, settled
// cards), worded like every other time in a Thread (`mountainTime`): "1:04
// PM" today, "Yesterday 1:04 PM", "Dec 10 1:04 PM" before that, in the
// phone's own time zone and 12 or 24-hour clock. Empty when the server sent no time.

import { realTime } from "./cardTime";
import { mountainParts, mountainTime } from "./threadModel";

export function systemWhen(at: number | null | undefined): string {
  return mountainTime(realTime(at));
}

/** A folded group's time: from its oldest notice to its newest. `day` is
 *  "" today. Within one day: `from` and `to` are clocks ("9:10", "10:45
 *  AM"); over more days they are the days ("Dec 16", "Today"). `to` is ""
 *  when one time says it all. */
export type SystemSpan = { day: string; from: string; to: string };

const MERIDIEM = /\s?(AM|PM)$/i;

export function systemSpan(times: readonly (number | null | undefined)[]): SystemSpan | null {
  const known = times.map(realTime).filter((t): t is number => t != null);
  const a = known.length ? mountainParts(known[0]) : null;
  const b = known.length ? mountainParts(known[known.length - 1]) : null;
  if (!a || !b) return null;
  if (a.day !== b.day) return { day: "", from: a.day || "Today", to: b.day || "Today" };
  if (a.clock === b.clock) return { day: b.day, from: b.clock, to: "" };
  // "9:10 – 10:45 AM": AM or PM once when both share it.
  const half = MERIDIEM.exec(a.clock)?.[1];
  const shared = half != null && half === MERIDIEM.exec(b.clock)?.[1];
  return { day: b.day, from: shared ? a.clock.replace(MERIDIEM, "") : a.clock, to: b.clock };
}

/** The span in one line; `to` joins it (spoken: " to "). */
export function spanText(s: SystemSpan | null, joint = " – "): string {
  if (!s) return "";
  const range = s.to ? `${s.from}${joint}${s.to}` : s.from;
  return s.day ? `${s.day} ${range}` : range;
}
