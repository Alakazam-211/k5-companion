// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { useRef } from "react";

const kb = vi.hoisted(() => ({ top: null as number | null, held: false }));
vi.mock("../../lib/useViewportHeight", () => ({
  keyboardTopNow: () => kb.top,
  keyboardHeldNow: () => kb.held,
  keyboardMotionMs: () => 250,
}));

import {
  COMPOSER_FOCUSED_ATTR,
  FRESH_FOCUS_MS,
  RETURN_BLUR_MS,
  useComposerFocusGap,
} from "./useComposerFocusGap";
import { forgetKeyboardTruth, notePing, readPing } from "../../lib/keyboardTruth";
import { rememberReturnFix } from "../../lib/returnFix";

function Screen() {
  const root = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  useComposerFocusGap({ root: () => root.current, bar: () => bar.current });
  return (
    <div ref={root} data-testid="root">
      <div ref={bar}>
        <textarea data-testid="field" />
      </div>
    </div>
  );
}

function will(detail: { show: boolean; active?: boolean }) {
  act(() => {
    window.dispatchEvent(new CustomEvent("k2-keyboard-will", { detail }));
  });
}

/** Focus the composer and raise the keyboard, long enough ago that a hide
 *  is not "fresh". */
function typing() {
  const f = screen.getByTestId("field") as HTMLTextAreaElement;
  act(() => f.focus());
  kb.top = 500;
  will({ show: true, active: true });
  act(() => {
    vi.advanceTimersByTime(FRESH_FOCUS_MS + 50);
  });
  return f;
}

let visibility: DocumentVisibilityState = "visible";

// The store is mocked here; it is what notes the shell's word on the app.
const notePings = (e: Event) => {
  const p = readPing((e as CustomEvent).detail);
  if (p) notePing(p);
};

beforeEach(() => {
  forgetKeyboardTruth();
  window.addEventListener("k2-viewport-ping", notePings, true);
  vi.useFakeTimers();
  kb.top = null;
  kb.held = false;
  visibility = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
});

afterEach(() => {
  window.removeEventListener("k2-viewport-ping", notePings, true);
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("useComposerFocusGap: blur on the keyboard's own hide", () => {
  it("a hide in the foreground blurs the composer and drops the typing gap", () => {
    render(<Screen />);
    const f = typing();
    expect(screen.getByTestId("root").hasAttribute(COMPOSER_FOCUSED_ATTR)).toBe(true);
    kb.top = null;
    will({ show: false, active: true });
    expect(document.activeElement).not.toBe(f);
    expect(screen.getByTestId("root").hasAttribute(COMPOSER_FOCUSED_ATTR)).toBe(false);
  });

  it("a hide from older native code (no `active`) still blurs", () => {
    render(<Screen />);
    const f = typing();
    kb.top = null;
    will({ show: false });
    expect(document.activeElement).not.toBe(f);
  });

  it("a hide while the app leaves the screen does not blur until the app is back", () => {
    render(<Screen />);
    const f = typing();
    kb.top = null;
    visibility = "hidden";
    will({ show: false, active: false });
    expect(document.activeElement).toBe(f);
    // The typing gap stays while away (the app comes back as it was left).
    expect(screen.getByTestId("root").hasAttribute(COMPOSER_FOCUSED_ATTR)).toBe(true);
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
      vi.advanceTimersByTime(RETURN_BLUR_MS * 3);
    });
    expect(document.activeElement).toBe(f); // still away
    visibility = "visible";
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
      vi.advanceTimersByTime(RETURN_BLUR_MS - 1);
    });
    expect(document.activeElement).toBe(f);
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(document.activeElement).not.toBe(f);
    expect(screen.getByTestId("root").hasAttribute(COMPOSER_FOCUSED_ATTR)).toBe(false);
  });

  it("the keyboard's height still held at the return deadline: no keyboard came back, blur", () => {
    render(<Screen />);
    const f = typing();
    will({ show: false, active: false });
    kb.held = true; // useViewportHeight keeps the keyboard's top while away
    act(() => {
      window.dispatchEvent(new Event("k2-viewport-resync"));
      vi.advanceTimersByTime(RETURN_BLUR_MS);
    });
    expect(document.activeElement).not.toBe(f);
  });

  it("back in the foreground with the keyboard restored by iOS: no blur, typing gap back", () => {
    render(<Screen />);
    const f = typing();
    kb.top = null;
    will({ show: false, active: false });
    act(() => {
      window.dispatchEvent(new Event("k2-viewport-resync"));
    });
    kb.top = 500;
    will({ show: true, active: true });
    act(() => {
      vi.advanceTimersByTime(RETURN_BLUR_MS * 2);
    });
    expect(document.activeElement).toBe(f);
    expect(screen.getByTestId("root").hasAttribute(COMPOSER_FOCUSED_ATTR)).toBe(true);
  });
});

describe("useComposerFocusGap: return fix", () => {
  const ping = (why: string, active: boolean) =>
    act(() => {
      window.dispatchEvent(new CustomEvent("k2-viewport-ping", { detail: { why, active, overlap: 0, held: false } }));
    });

  it("A1: covered while typing, the page never hidden; no keyboard back: blur after the return window", () => {
    render(<Screen />);
    const f = typing();
    kb.top = null;
    ping("leaving", false);
    will({ show: false, active: false });
    ping("active", true);
    act(() => {
      vi.advanceTimersByTime(RETURN_BLUR_MS);
    });
    expect(document.activeElement).not.toBe(f);
    expect(screen.getByTestId("root").hasAttribute(COMPOSER_FOCUSED_ATTR)).toBe(false);
  });

  it("A1 with the switch off: still focused, typing gap and all", () => {
    rememberReturnFix(false);
    try {
      render(<Screen />);
      const f = typing();
      kb.top = null;
      will({ show: false, active: false });
      ping("active", true);
      act(() => {
        vi.advanceTimersByTime(RETURN_BLUR_MS * 3);
      });
      expect(document.activeElement).toBe(f);
    } finally {
      rememberReturnFix(true);
    }
  });

  it("covered again before the blur: no focus change while not active", () => {
    render(<Screen />);
    const f = typing();
    kb.top = null;
    ping("leaving", false);
    will({ show: false, active: false });
    ping("active", true);
    act(() => {
      vi.advanceTimersByTime(RETURN_BLUR_MS - 100);
    });
    ping("leaving", false);
    act(() => {
      vi.advanceTimersByTime(RETURN_BLUR_MS * 3);
    });
    expect(document.activeElement).toBe(f);
    ping("active", true);
    act(() => {
      vi.advanceTimersByTime(RETURN_BLUR_MS);
    });
    expect(document.activeElement).not.toBe(f);
  });

  it("A8: left within moments of tapping the box: back with no keyboard, it is blurred", () => {
    render(<Screen />);
    const f = screen.getByTestId("field") as HTMLTextAreaElement;
    act(() => f.focus());
    kb.top = 500;
    will({ show: true, active: true });
    act(() => {
      vi.advanceTimersByTime(100); // well inside FRESH_FOCUS_MS
    });
    kb.top = null;
    ping("leaving", false);
    will({ show: false, active: false });
    ping("active", true);
    act(() => {
      vi.advanceTimersByTime(RETURN_BLUR_MS);
    });
    expect(document.activeElement).not.toBe(f);
  });

  it("A8 with the switch off: still focused with no keyboard, as before", () => {
    rememberReturnFix(false);
    try {
      render(<Screen />);
      const f = screen.getByTestId("field") as HTMLTextAreaElement;
      act(() => f.focus());
      kb.top = 500;
      will({ show: true, active: true });
      kb.top = null;
      will({ show: false, active: false });
      act(() => {
        window.dispatchEvent(new Event("k2-viewport-resync"));
        vi.advanceTimersByTime(RETURN_BLUR_MS * 3);
      });
      expect(document.activeElement).toBe(f);
    } finally {
      rememberReturnFix(true);
    }
  });

  it("A8: a fresh tap's own stale hide in the foreground still changes nothing", () => {
    render(<Screen />);
    const f = screen.getByTestId("field") as HTMLTextAreaElement;
    act(() => f.focus());
    will({ show: false, active: true });
    act(() => {
      window.dispatchEvent(new Event("k2-viewport-resync"));
      vi.advanceTimersByTime(RETURN_BLUR_MS * 3);
    });
    expect(document.activeElement).toBe(f);
  });
});
