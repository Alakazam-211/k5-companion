// @vitest-environment jsdom
// Times follow the phone's own 12 or 24-hour clock (its 24-Hour Time
// switch), asked natively; the language and region only when the phone
// doesn't say. The last answer is kept, so a launch paints right at once.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { memo } from "react";

const phone = vi.hoisted(() => ({ ask: async (): Promise<unknown> => undefined }));
vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  invoke: vi.fn(() => phone.ask()),
}));

import { invoke } from "@tauri-apps/api/core";
import { __resetForegroundForTests } from "../lib/foreground";
import { __relaunchPhoneClockForTests, askPhoneClock, initPhoneClock, onPhoneClock, PHONE_CLOCK_KEY, toldClock24 } from "../lib/phoneClock";
import { formatLastReceived } from "./BadgeDiagnostics";
import { spanText, systemSpan, systemWhen } from "./systemWhen";
import { __resetTimeFormattersForTests, mountainListWhen, mountainTime, timeLookKey } from "./threadModel";
import { TimeText, usePhoneClock24 } from "./TimeText";

const at = (h: number, m: number, back = 0) => new Date(2026, 11, 18 - back, h, m).getTime();
/** A phone set to `hour24` (null: it can't say). */
const says = (hour24: boolean | null) => {
  phone.ask = async () => ({ hour24 });
};
const noCommand = () => {
  phone.ask = async () => {
    throw new Error("Command phone_clock not found");
  };
};
/** The web view's language and region: AM/PM or 24-hour. */
function locale(cycle: "h12" | "h23") {
  const real = Intl.DateTimeFormat.prototype.resolvedOptions;
  vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockImplementation(function (this: Intl.DateTimeFormat) {
    return { ...real.call(this), hourCycle: cycle };
  });
  __resetTimeFormattersForTests();
}
const back = () =>
  act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
  });

beforeEach(() => {
  // Not Intl: `locale` above patches the real one.
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(new Date(2026, 11, 18, 18, 0));
  localStorage.clear();
  __relaunchPhoneClockForTests();
  __resetTimeFormattersForTests();
  noCommand();
  vi.mocked(invoke).mockClear();
});
afterEach(() => {
  cleanup();
  __resetForegroundForTests();
  vi.restoreAllMocks();
  vi.useRealTimers();
  localStorage.clear();
  __relaunchPhoneClockForTests();
  __resetTimeFormattersForTests();
});

describe("which clock", () => {
  it("the phone says 24-hour, its language AM/PM: 24-hour", async () => {
    locale("h12");
    expect(mountainTime(at(13, 4))).toBe("1:04 PM");
    says(true);
    await askPhoneClock();
    expect(invoke).toHaveBeenCalledWith("plugin:k2-push|phone_clock");
    expect(mountainTime(at(13, 4))).toBe("13:04");
    expect(mountainTime(at(9, 5, 1))).toBe("Yesterday 09:05");
    expect(mountainListWhen(at(13, 4))).toBe("13:04");
    expect(systemWhen(at(0, 10))).toBe("00:10");
    expect(spanText(systemSpan([at(9, 10), at(10, 45)]))).toBe("09:10 – 10:45");
    expect(formatLastReceived(at(13, 4, 8))).toBe("Dec 10 13:04");
  });

  it("the phone says 12-hour, its language 24-hour: AM and PM", async () => {
    locale("h23");
    expect(mountainTime(at(13, 4))).toBe("13:04");
    says(false);
    await askPhoneClock();
    expect(mountainTime(at(13, 4))).toBe("1:04 PM");
    expect(mountainListWhen(at(9, 5))).toBe("9:05 AM");
    expect(formatLastReceived(at(13, 4, 8))).toBe("Dec 10 1:04 PM");
  });

  it("no answer: the language and region decide, as before", async () => {
    for (const ask of [noCommand, () => says(null), () => void (phone.ask = async () => undefined), () => void (phone.ask = async () => ({ hour24: "yes" }))]) {
      ask();
      await expect(askPhoneClock()).resolves.toBeUndefined();
      expect(toldClock24()).toBeNull();
      expect(localStorage.getItem(PHONE_CLOCK_KEY)).toBeNull();
      locale("h12");
      expect(mountainTime(at(13, 4))).toBe("1:04 PM");
      vi.restoreAllMocks();
      locale("h23");
      expect(mountainTime(at(13, 4))).toBe("13:04");
      vi.restoreAllMocks();
    }
  });
});

describe("the last answer is kept", () => {
  it("the first paint after a launch is right, before the phone answers", async () => {
    locale("h12");
    says(true);
    await askPhoneClock();
    expect(localStorage.getItem(PHONE_CLOCK_KEY)).toBe("24");
    // The next launch: nothing asked yet.
    vi.mocked(invoke).mockClear();
    __relaunchPhoneClockForTests();
    __resetTimeFormattersForTests();
    render(<TimeText at={at(13, 4)} />);
    expect(document.body.textContent).toBe("13:04");
    expect(invoke).not.toHaveBeenCalled();
    // The same answer again: nothing to draw.
    const heard = vi.fn();
    const off = onPhoneClock(heard);
    await act(() => askPhoneClock());
    expect(heard).not.toHaveBeenCalled();
    off();
  });

  it("a failed ask keeps it; a phone that can't say forgets it", async () => {
    locale("h12");
    says(true);
    await askPhoneClock();
    noCommand();
    await askPhoneClock();
    expect(mountainTime(at(13, 4))).toBe("13:04");
    says(null);
    await askPhoneClock();
    expect(mountainTime(at(13, 4))).toBe("1:04 PM");
    expect(localStorage.getItem(PHONE_CLOCK_KEY)).toBeNull();
  });
});

describe("the switch changes while the app is away", () => {
  it("times on screen follow on return; a memoized row around one doesn't draw", async () => {
    locale("h12");
    says(false);
    const rowDrawn = vi.fn();
    const listDrawn = vi.fn();
    const Row = memo(function Row() {
      rowDrawn();
      return (
        <p data-testid="row">
          <TimeText at={at(13, 4)} />
        </p>
      );
    });
    function List() {
      listDrawn(usePhoneClock24());
      return <Row />;
    }
    const stop = initPhoneClock();
    render(<List />);
    await act(async () => void (await vi.advanceTimersByTimeAsync(0)));
    expect(screen.getByTestId("row").textContent).toBe("1:04 PM");
    const key = timeLookKey();
    // Back with nothing changed: nothing draws.
    await back();
    expect(listDrawn).toHaveBeenCalledTimes(1);
    expect(timeLookKey()).toBe(key);

    says(true);
    await back();
    expect(screen.getByTestId("row").textContent).toBe("13:04");
    expect(listDrawn.mock.calls).toEqual([[false], [true]]);
    expect(rowDrawn).toHaveBeenCalledTimes(1);
    expect(timeLookKey()).not.toBe(key);

    // Stopped: no more questions.
    stop();
    vi.mocked(invoke).mockClear();
    await back();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("asked again a moment after the return, when the system is late", async () => {
    locale("h12");
    says(false);
    const stop = initPhoneClock();
    render(<TimeText at={at(13, 4)} />);
    await back();
    says(true);
    await act(async () => void (await vi.advanceTimersByTimeAsync(2000)));
    expect(document.body.textContent).toBe("13:04");
    stop();
  });
});
