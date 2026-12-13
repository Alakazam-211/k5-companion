import { afterEach, describe, expect, it, vi } from "vitest";
import { mountainListWhen, mountainTime } from "./threadModel";

// The list times use cached formatters; these are the original versions
// (a new formatter per call), kept here to prove the text is unchanged.
const TZ = "America/Denver";
const asDate = (at: number) => new Date(at > 1e12 ? at : at * 1000);
const dayKey = (d: Date) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);

function refListWhen(at: number | null): string {
  if (at == null || !Number.isFinite(at)) return "";
  const d = asDate(at);
  if (Number.isNaN(d.getTime())) return "";
  const key = dayKey(d);
  if (key === dayKey(new Date())) {
    return d.toLocaleTimeString("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" });
  }
  if (key === dayKey(new Date(Date.now() - 86400000))) return "Yesterday";
  for (let i = 2; i <= 6; i++) {
    if (key === dayKey(new Date(Date.now() - i * 86400000))) {
      return d.toLocaleDateString("en-US", { timeZone: TZ, weekday: "short" });
    }
  }
  return d.toLocaleDateString("en-US", { timeZone: TZ, month: "numeric", day: "numeric", year: "2-digit" });
}

function refTime(at: number | null): string {
  if (at == null || !Number.isFinite(at)) return "";
  const d = asDate(at);
  if (Number.isNaN(d.getTime())) return "";
  const time = d.toLocaleTimeString("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" });
  const key = dayKey(d);
  if (key === dayKey(new Date())) return time;
  if (key === dayKey(new Date(Date.now() - 86400000))) return `Yesterday ${time}`;
  const date = d.toLocaleDateString("en-US", { timeZone: TZ, month: "short", day: "numeric" });
  return `${date} ${time}`;
}

const HOUR = 3_600_000;

/** "Now" values: an ordinary day, around midnight Mountain, both DST
 *  changes (2026-03-08, 2026-11-01), New Year. */
const NOWS = [
  "2026-12-12T19:30:00Z",
  "2026-12-13T06:59:30Z", // 23:59:30 MST
  "2026-12-13T07:00:30Z", // 00:00:30 MST
  "2026-03-08T08:30:00Z", // 01:30 MST, before the spring change
  "2026-03-08T09:30:00Z", // 03:30 MDT, after it
  "2026-03-09T12:00:00Z",
  "2026-11-01T07:30:00Z", // 01:30 MDT, the first one
  "2026-11-01T08:30:00Z", // 01:30 MST, the second one
  "2026-11-02T06:30:00Z",
  "2027-01-01T07:05:00Z", // 00:05 MST on New Year's Day
  "2027-01-01T06:55:00Z", // 23:55 on New Year's Eve
].map((s) => Date.parse(s));

/** Offsets back from now: minutes, hours, days, weeks, a year and more. */
const BACK = [
  0, 60_000, 30 * 60_000, HOUR, 5 * HOUR, 11 * HOUR, 23 * HOUR, 24 * HOUR, 25 * HOUR, 47 * HOUR, 49 * HOUR,
  3 * 24 * HOUR, 5 * 24 * HOUR, 6 * 24 * HOUR, 6.5 * 24 * HOUR, 7 * 24 * HOUR, 8 * 24 * HOUR, 30 * 24 * HOUR,
  200 * 24 * HOUR, 365 * 24 * HOUR, 800 * 24 * HOUR,
];

afterEach(() => {
  vi.useRealTimers();
});

describe("list times with cached formatters", () => {
  it("mountainListWhen and mountainTime read exactly as before", () => {
    vi.useFakeTimers();
    let checked = 0;
    for (const now of NOWS) {
      vi.setSystemTime(now);
      for (const back of BACK) {
        for (const at of [now - back, Math.floor((now - back) / 1000)]) {
          expect(mountainListWhen(at)).toBe(refListWhen(at));
          expect(mountainTime(at)).toBe(refTime(at));
          checked++;
        }
      }
      // A time a little in the future (clock skew) and the DST hours themselves.
      for (const at of [now + 5 * 60_000, Date.parse("2026-03-08T09:00:00Z"), Date.parse("2026-11-01T08:00:00Z")]) {
        expect(mountainListWhen(at)).toBe(refListWhen(at));
        expect(mountainTime(at)).toBe(refTime(at));
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(400);
  });

  it("covers every shape: time, Yesterday, weekday, numeric date", () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse("2026-12-12T19:30:00Z")); // Sat 12:30 MST
    expect(mountainListWhen(Date.parse("2026-12-12T16:05:00Z"))).toBe("9:05 AM");
    expect(mountainListWhen(Date.parse("2026-12-11T16:05:00Z"))).toBe("Yesterday");
    expect(mountainListWhen(Date.parse("2026-12-08T16:05:00Z"))).toBe("Tue");
    expect(mountainListWhen(Date.parse("2026-12-01T16:05:00Z"))).toBe("12/1/26");
    expect(mountainListWhen(Date.parse("2025-07-04T16:05:00Z"))).toBe("7/4/25");
    expect(mountainTime(Date.parse("2026-12-11T16:05:00Z"))).toBe("Yesterday 9:05 AM");
    expect(mountainTime(Date.parse("2026-12-01T16:05:00Z"))).toBe("Dec 1 9:05 AM");
  });

  it("empty for no time or a bad one", () => {
    expect(mountainListWhen(null)).toBe("");
    expect(mountainListWhen(Number.NaN)).toBe("");
    expect(mountainListWhen(Number.POSITIVE_INFINITY)).toBe("");
    expect(mountainTime(null)).toBe("");
    expect(mountainListWhen(9e15)).toBe("");
  });
});
