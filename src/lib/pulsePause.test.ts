// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetListScrollForTests, noteListScroll, settleListScroll } from "./listScroll";
import { __resetPulsePauseForTests, createPulsePause, initPulsePause, PULSE_ANIMATION } from "./pulsePause";

/** A stand-in CSSAnimation: pause / play move its playState. */
function anim(name: string, playState = "running") {
  const a = {
    animationName: name,
    playState,
    pause: vi.fn(() => {
      a.playState = "paused";
    }),
    play: vi.fn(() => {
      a.playState = "running";
    }),
  };
  return a;
}

beforeEach(() => {
  __resetListScrollForTests();
  __resetPulsePauseForTests();
});

afterEach(() => {
  __resetPulsePauseForTests();
  __resetListScrollForTests();
  setGetAnimations(undefined);
});

/** An own property, so it shadows whatever the DOM build has. */
function setGetAnimations(fn: (() => unknown[]) | undefined): void {
  Object.defineProperty(document, "getAnimations", { value: fn, configurable: true, writable: true });
}

describe("pulse pause", () => {
  it("pauses running pulses only, and plays the same ones again", () => {
    const pulse = anim(PULSE_ANIMATION);
    const other = anim("k2-spin");
    const already = anim(PULSE_ANIMATION, "paused");
    const p = createPulsePause({ getAnimations: () => [pulse, other, already] });
    p.scrolling(true);
    expect(pulse.pause).toHaveBeenCalledTimes(1);
    expect(other.pause).not.toHaveBeenCalled();
    expect(already.pause).not.toHaveBeenCalled();
    p.scrolling(false);
    expect(pulse.play).toHaveBeenCalledTimes(1);
    expect(pulse.playState).toBe("running");
    expect(already.play).not.toHaveBeenCalled();
    // A second settle plays nothing.
    p.scrolling(false);
    expect(pulse.play).toHaveBeenCalledTimes(1);
  });

  it("never restarts a pulse that went away meanwhile (left the page, or Reduce Motion)", () => {
    const pulse = anim(PULSE_ANIMATION);
    const p = createPulsePause({ getAnimations: () => [pulse] });
    p.scrolling(true);
    pulse.playState = "idle"; // its element unmounted / animation: none
    p.scrolling(false);
    expect(pulse.play).not.toHaveBeenCalled();
  });

  it("does nothing without getAnimations, or when it throws", () => {
    expect(() => createPulsePause({}).scrolling(true)).not.toThrow();
    const p = createPulsePause({
      getAnimations: () => {
        throw new Error("no");
      },
    });
    expect(() => p.scrolling(true)).not.toThrow();
    expect(() => p.scrolling(false)).not.toThrow();
  });

  it("follows the list's scroll once wired", () => {
    const pulse = anim(PULSE_ANIMATION);
    setGetAnimations(() => [pulse]);
    initPulsePause();
    noteListScroll();
    expect(pulse.playState).toBe("paused");
    settleListScroll();
    expect(pulse.playState).toBe("running");
  });

  it("is a no-op in a WebView without getAnimations", () => {
    setGetAnimations(undefined);
    initPulsePause();
    expect(() => {
      noteListScroll();
      settleListScroll();
    }).not.toThrow();
  });
});
