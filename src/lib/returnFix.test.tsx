// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { rememberReturnFix } from "./returnFix";
import { __resetViewportForTests, useViewport, type KeyboardWill, type ViewportState } from "./useViewportHeight";

// Coming back to the app with the events in a bad order (dropped, late,
// doubled). Each edge runs twice: with the return fix, and with its switch
// off, which must behave as the build before it did (the stuck box).

const FULL = 844;
const KEYBOARD = 336;
const UP = FULL - KEYBOARD;

class FakeVisualViewport extends EventTarget {
  height = FULL;
  offsetTop = 0;
}
let vv: FakeVisualViewport;
let seen: ViewportState;

function Probe() {
  seen = useViewport();
  return null;
}

type Ping = { why: string; active?: boolean; overlap?: number | null; held?: boolean };
/** The shell's ping, by the hook it calls (absent in a page without it). */
function ping(p: Ping) {
  act(() => {
    (window as unknown as { __k2ViewportPing?: (p: Ping) => void }).__k2ViewportPing?.({
      active: true,
      overlap: 0,
      held: false,
      ...p,
    });
  });
}
function will(d: Partial<KeyboardWill> & { show: boolean }) {
  act(() => {
    window.dispatchEvent(
      new CustomEvent("k2-keyboard-will", {
        detail: { height: d.show ? KEYBOARD : 0, duration: 250, curve: 7, active: true, ...d },
      })
    );
  });
}
function wait(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"],
  });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: FULL });
  vv = new FakeVisualViewport();
  Object.defineProperty(window, "visualViewport", { configurable: true, value: vv });
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
  localStorage.clear();
  rememberReturnFix(true);
  __resetViewportForTests();
});
afterEach(() => {
  cleanup();
  __resetViewportForTests();
  rememberReturnFix(true);
  vi.useRealTimers();
});

/** The keyboard came up and landed. */
function keyboardUp() {
  will({ show: true });
  vv.height = UP;
  wait(400);
  expect(seen).toMatchObject({ height: UP, motion: null });
}

describe("the shell's ping", () => {
  it("is there as soon as the page's code is (a reloaded page has it too)", () => {
    expect(typeof (window as unknown as { __k2ViewportPing?: unknown }).__k2ViewportPing).toBe("function");
  });

  it("moves nothing when all is well: keyboard up, or down", () => {
    const renders: ViewportState[] = [];
    function Count() {
      renders.push(useViewport());
      return null;
    }
    render(
      <>
        <Probe />
        <Count />
      </>
    );
    for (const why of ["leaving", "active", "settled", "shown", "hidden"]) ping({ why, active: why !== "leaving" });
    wait(2000);
    expect(seen).toEqual({ height: FULL, offsetTop: 0, motion: null, interactive: false });
    keyboardUp();
    const before = renders.length;
    for (const why of ["leaving", "active", "settled", "shown"]) {
      ping({ why, active: why !== "leaving", overlap: KEYBOARD, held: why === "active" });
    }
    wait(2000);
    expect(seen).toEqual({ height: UP, offsetTop: 0, motion: null, interactive: false });
    expect(renders.length).toBe(before);
  });

  it("anything else handed to it is ignored", () => {
    render(<Probe />);
    keyboardUp();
    act(() => {
      const w = window as unknown as { __k2ViewportPing?: (p?: unknown) => void };
      w.__k2ViewportPing?.();
      w.__k2ViewportPing?.({ why: 3 });
    });
    wait(2000);
    expect(seen.height).toBe(UP);
  });
});
