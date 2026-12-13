// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";

import * as mod from "./scrollHitch";

let queued: FrameRequestCallback[] = [];
function runFrame(t: number) {
  const run = queued;
  queued = [];
  for (const cb of run) cb(t);
}

function fresh(): { lines: string[]; storeSubs: (() => void)[] } {
  mod.__resetScrollHitchForTests();
  const lines: string[] = [];
  const storeSubs: (() => void)[] = [];
  mod.initScrollHitch({
    mark: (l) => lines.push(l),
    stores: {
      zen: {
        subscribe: (fn) => {
          storeSubs.push(fn);
          return () => {};
        },
      },
    },
  });
  return { lines, storeSubs };
}

beforeEach(() => {
  queued = [];
  (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    queued.push(cb);
    return queued.length;
  });
});

afterEach(() => {
  cleanup();
  mod.__resetScrollHitchForTests();
  vi.unstubAllGlobals();
  delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
});

describe("scroll hitch wiring", () => {
  it("a scroll under a list starts it; probes, stores, frames and the fix count", () => {
    const { lines, storeSubs } = fresh();
    function List({ n }: { n: number }) {
      mod.useHitchProbe("ChatsList");
      return (
        <div data-hitch-list="agents" data-n={n}>
          <div data-testid="inner" />
        </div>
      );
    }
    const view = render(<List n={0} />);
    // Outside any list: nothing starts.
    document.body.dispatchEvent(new Event("scroll"));
    expect(queued).toHaveLength(0);

    view.getByTestId("inner").dispatchEvent(new Event("scroll"));
    expect(queued).toHaveLength(1);
    runFrame(1_000);

    act(() => view.rerender(<List n={1} />));
    storeSubs.forEach((fn) => fn());
    mod.noteHitchFrame({ kind: "activity_changed" });
    mod.noteHitchFix("check");
    runFrame(1_090);

    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^hitch 90ms · list=agents · /);
    expect(lines[0]).toMatch(/react: ChatsList 1 \(\d+ms\), HomeList 0/);
    expect(lines[0]).toContain("store: zen 1, turnMarks 0, unread 0");
    expect(lines[0]).toContain("frames: activity 1");
    expect(lines[0]).toContain("fix: check 1, soon 0, vp 0");
    // The page's load, counts only.
    expect(lines[0]).toMatch(/ · load: dom \d+, anims (\d+|n\/a), running (\d+|n\/a), imgs \d+$/);
  });

  it("stays off outside the app shell", () => {
    delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    const { lines } = fresh();
    function List() {
      mod.useHitchProbe("HomeList");
      return <div data-hitch-list="home" data-testid="list" />;
    }
    const view = render(<List />);
    view.getByTestId("list").dispatchEvent(new Event("scroll"));
    expect(queued).toHaveLength(0);
    expect(lines).toHaveLength(0);
  });
});
