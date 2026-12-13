import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __resetListScrollForTests,
  afterListScroll,
  dropHeldListWork,
  isListScrolling,
  LIST_SCROLL_IDLE_MS,
  noteListScroll,
  onListScroll,
  settleListScroll,
} from "./listScroll";

beforeEach(() => {
  vi.useFakeTimers();
  __resetListScrollForTests();
});

afterEach(() => {
  __resetListScrollForTests();
  vi.useRealTimers();
});

describe("list scroll", () => {
  it("runs work at once at rest", () => {
    const fn = vi.fn();
    afterListScroll("a", fn);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(isListScrolling()).toBe(false);
  });

  it("holds work while scrolling; the latest per key runs once the list is still", () => {
    const seen: string[] = [];
    noteListScroll();
    afterListScroll("a", () => seen.push("a1"));
    afterListScroll("b", () => seen.push("b1"));
    afterListScroll("a", () => seen.push("a2"));
    expect(seen).toEqual([]);
    // Still scrolling: each event pushes the settle out.
    vi.advanceTimersByTime(LIST_SCROLL_IDLE_MS - 50);
    noteListScroll();
    vi.advanceTimersByTime(LIST_SCROLL_IDLE_MS - 50);
    expect(isListScrolling()).toBe(true);
    expect(seen).toEqual([]);
    vi.advanceTimersByTime(60);
    expect(isListScrolling()).toBe(false);
    expect(seen).toEqual(["a2", "b1"]);
    // Nothing runs twice.
    settleListScroll();
    expect(seen).toEqual(["a2", "b1"]);
  });

  it("tells listeners when scrolling starts and settles, once each", () => {
    const states: boolean[] = [];
    const off = onListScroll((s) => states.push(s));
    noteListScroll();
    noteListScroll();
    noteListScroll();
    vi.advanceTimersByTime(LIST_SCROLL_IDLE_MS + 1);
    expect(states).toEqual([true, false]);
    off();
    noteListScroll();
    expect(states).toEqual([true, false]);
  });

  it("a forced settle (the list went away) flushes at once", () => {
    const fn = vi.fn();
    noteListScroll();
    afterListScroll("a", fn);
    settleListScroll();
    expect(fn).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(LIST_SCROLL_IDLE_MS * 2);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("dropped work never runs; one failing piece doesn't stop the rest", () => {
    const dropped = vi.fn();
    const after = vi.fn();
    noteListScroll();
    afterListScroll("x", dropped);
    afterListScroll("boom", () => {
      throw new Error("no");
    });
    afterListScroll("y", after);
    dropHeldListWork("x");
    settleListScroll();
    expect(dropped).not.toHaveBeenCalled();
    expect(after).toHaveBeenCalledTimes(1);
  });
});
