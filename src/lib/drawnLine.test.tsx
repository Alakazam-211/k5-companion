// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";

const invoke = vi.fn(async (_cmd: string, _args: { action: string; label?: string }) => "");
vi.mock("@tauri-apps/api/core", () => ({ invoke: (cmd: string, args: { action: string }) => invoke(cmd, args) }));

import { drawnLine, noteScreen } from "./drawnLine";
import { initKbDiag } from "./kbDiag";
import { __resetViewportForTests, useViewport } from "./useViewportHeight";

function Chat() {
  useViewport();
  return (
    <div data-testid="thread-home" style={{ transform: "translateX(120px)" }}>
      <div data-testid="thread-column">
        <div data-testid="thread-composer-dock" style={{ transform: "translate3d(0, -336px, 0)" }}>
          <textarea aria-label="Message Aspen" defaultValue="a private line" data-testid="field" />
        </div>
      </div>
    </div>
  );
}

beforeEach(() => {
  invoke.mockClear();
  __resetViewportForTests();
  window.history.pushState({}, "", "/zen/terminal/secret-id?addr=aspen");
  (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
});
afterEach(() => {
  cleanup();
  noteScreen(null);
  __resetViewportForTests();
  window.history.pushState({}, "", "/");
  delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
});

const ping = (detail: unknown) =>
  act(() => {
    window.dispatchEvent(new CustomEvent("k2-viewport-ping", { detail }));
  });

describe("drawnLine", () => {
  it("says what is open, where the box is drawn and what the shell said", () => {
    const { getByTestId } = render(<Chat />);
    noteScreen({ screen: "list", chat: true, homeChat: false });
    act(() => getByTestId("field").focus());
    ping({ why: "shown", active: true, overlap: 336.4, held: false });
    const line = drawnLine();
    for (const part of [
      "drawn: zen/terminal screen=list chat=yes home-chat=no",
      "on top=chat peek=no slid=120",
      "hold=no dragging=no motion=no stand-in=no moved=-336",
      "focus=textarea",
      "shell: active=yes covers=336 held=no ping=yes",
    ]) {
      expect(line).toContain(part);
    }
  });

  it("carries no text, name or address", () => {
    const { getByTestId } = render(<Chat />);
    act(() => getByTestId("field").focus());
    expect(drawnLine()).not.toMatch(/aspen|private|secret/i);
  });

  it("is marked in the shell's log at each return and a moment later", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      render(<Chat />);
      initKbDiag();
      ping({ why: "active", active: true, overlap: 0, held: false });
      ping({ why: "shown", active: true, overlap: 336, held: false });
      ping({ why: "settled", active: true, overlap: 0, held: false });
      act(() => {
        vi.advanceTimersByTime(100);
      });
    } finally {
      vi.useRealTimers();
    }
    const marks = () => invoke.mock.calls.map((c) => c[1].label ?? "").filter((l) => l.startsWith("back"));
    await vi.waitFor(() => expect(marks()).toHaveLength(2));
    expect(marks()[0]).toMatch(/^back · drawn: /);
    expect(marks()[1]).toMatch(/^back 1s · drawn: /);
    // What the shell keeps of one mark (DIAG_MARK_MAX in lib.rs).
    expect(Math.max(...marks().map((m) => m.length))).toBeLessThan(480);
  });
});
