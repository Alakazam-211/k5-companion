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

describe("A1: covered while typing (Control Center, Notification Center, a call)", () => {
  // The page stays visible: no visibilitychange, so only the shell's
  // "active again" says the app is back.
  function coverAndUncover() {
    ping({ why: "leaving", active: false, overlap: KEYBOARD });
    will({ show: false, active: false });
    vv.height = FULL;
    ping({ why: "active", active: true, overlap: 0 });
  }

  it("no keyboard back: the box goes down after the return window", () => {
    render(<Probe />);
    keyboardUp();
    coverAndUncover();
    expect(seen.height).toBe(UP); // still the return window: as left
    wait(700);
    expect(seen.height).toBe(FULL);
    expect(seen.motion).toMatchObject({ from: UP, to: FULL });
    wait(400);
    expect(seen).toMatchObject({ height: FULL, motion: null });
  });

  it("with the switch off: stuck up, as before", () => {
    rememberReturnFix(false);
    render(<Probe />);
    keyboardUp();
    coverAndUncover();
    wait(5000);
    expect(seen.height).toBe(UP);
  });

  it("the keyboard comes back by itself: it stays up, nothing moves", () => {
    render(<Probe />);
    keyboardUp();
    ping({ why: "leaving", active: false, overlap: KEYBOARD });
    will({ show: false, active: false });
    ping({ why: "active", active: true, overlap: 0, held: true });
    vv.height = UP;
    will({ show: true });
    wait(2000);
    expect(seen).toMatchObject({ height: UP, motion: null });
  });

  it("covered while the keyboard was still rising: the motion does not stay behind", () => {
    render(<Probe />);
    will({ show: true }); // rising: the screen holds its column at `from`
    expect(seen.motion).toMatchObject({ from: FULL, to: UP });
    ping({ why: "leaving", active: false, overlap: KEYBOARD });
    will({ show: false, active: false });
    expect(seen.motion).toBeNull();
  });

  it("the motion stays behind with the switch off (the old way)", () => {
    rememberReturnFix(false);
    render(<Probe />);
    will({ show: true });
    will({ show: false, active: false });
    wait(5000);
    expect(seen.motion).toMatchObject({ from: FULL, to: UP });
  });

  it("covered again before the window ran out: no hide while away", () => {
    render(<Probe />);
    keyboardUp();
    coverAndUncover();
    wait(300);
    ping({ why: "leaving", active: false, overlap: 0 });
    wait(2000);
    expect(seen.height).toBe(UP);
    ping({ why: "active", active: true, overlap: 0 });
    wait(700);
    expect(seen.height).toBe(FULL);
  });

  it("a keyboard iOS put back without a WillShow: the shell says so and the box stays", () => {
    render(<Probe />);
    keyboardUp();
    coverAndUncover();
    vv.height = UP;
    ping({ why: "shown", active: true, overlap: KEYBOARD });
    wait(700);
    expect(seen.height).toBe(UP);
    ping({ why: "settled", active: true, overlap: KEYBOARD });
    wait(2000);
    expect(seen).toMatchObject({ height: UP, motion: null });
  });
});

describe("a normal return (Home and back with the keyboard up)", () => {
  it("as it was: held while away, the returning keyboard finds it there", () => {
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
    keyboardUp();
    const before = renders.length;
    // Home: resign active (hold on), the keyboard goes with the app.
    ping({ why: "leaving", active: false, overlap: KEYBOARD });
    will({ show: false, active: false });
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    // Back: visible, active, iOS restores the keyboard, a second later the hold goes.
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    ping({ why: "active", active: true, overlap: 0, held: true });
    will({ show: true });
    ping({ why: "shown", active: true, overlap: KEYBOARD, held: true });
    wait(1000);
    ping({ why: "settled", active: true, overlap: KEYBOARD });
    wait(2000);
    expect(seen).toEqual({ height: UP, offsetTop: 0, motion: null, interactive: false });
    // Never a frame without the keyboard's height, never a motion.
    expect(renders.slice(before).every((r) => r.height === UP && r.motion === null)).toBe(true);
  });
});
