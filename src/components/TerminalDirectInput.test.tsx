// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { PASTE_NOTE_MS, TerminalDirectInput } from "./TerminalDirectInput";
import { stickyCtrlBytes, TERMINAL_ACCESSORY_KEYS } from "../lib/terminalKeys";
import { LiveTextCommitPipeline } from "../lib/liveInputText";
import { MAX_PASTE_CHARS, PASTE_CHUNK_CHARS } from "../lib/terminalPaste";

afterEach(cleanup);

function setup(sessionKey = "t1") {
  const send = vi.fn();
  const focusRef: { current: (() => void) | null } = { current: null };
  const utils = render(<TerminalDirectInput send={send} focusRef={focusRef} sessionKey={sessionKey} />);
  const ctrl = () => screen.getByRole("button", { name: "Control" });
  const capture = screen.getByLabelText("Terminal keyboard input") as HTMLInputElement;
  /** One key from the iOS keyboard: the field gets the character, then `input`. */
  const type = (ch: string) => fireEvent.input(capture, { target: { value: ch } });
  const sent = () => send.mock.calls.map((c) => c[0] as string);
  return { ...utils, send, sent, ctrl, capture, type, focusRef };
}

describe("sticky Ctrl key", () => {
  it("sits after Return as a Control toggle, unpressed, styled like its neighbours", () => {
    const { ctrl } = setup();
    const bar = screen.getByRole("toolbar", { name: "Terminal keys" });
    const ids = Array.from(bar.querySelectorAll("button")).map((b) => b.getAttribute("data-k2-key"));
    expect(ids).toEqual([
      "paste",
      ...TERMINAL_ACCESSORY_KEYS.slice(0, 4).map((k) => k.id),
      "ctrl",
      "alt",
      ...TERMINAL_ACCESSORY_KEYS.slice(4).map((k) => k.id),
    ]);
    expect(ctrl().textContent).toBe("Ctrl");
    expect(ctrl().getAttribute("aria-pressed")).toBe("false");
    expect(ctrl().className).toMatch(/zen-glass zen-glass-pill/);
    expect(ctrl().style.height).toBe("32px");
    // The Ctrl+C-style chords are still there; no separate Ctrl+B key.
    expect(screen.getByRole("button", { name: "Interrupt terminal" })).not.toBeNull();
    expect(bar.querySelector('[data-k2-key="ctrlB"]')).toBeNull();
  });

  it("a tap arms it in the accent and keeps focus; a tap that arms raises the keyboard", () => {
    const { ctrl, capture } = setup();
    expect(fireEvent.pointerDown(ctrl())).toBe(false);
    expect(fireEvent.mouseDown(ctrl())).toBe(false);
    fireEvent.click(ctrl());
    expect(ctrl().getAttribute("aria-pressed")).toBe("true");
    expect(ctrl().classList.contains("k2-accent-tile")).toBe(true);
    expect(document.activeElement).toBe(capture);
  });

  it("arm → type b → exactly \\x02, nothing else, and Ctrl disarms", () => {
    const { ctrl, capture, type, sent } = setup();
    fireEvent.click(ctrl());
    type("b");
    expect(sent()).toEqual(["\x02"]);
    expect(capture.value).toBe("");
    expect(ctrl().getAttribute("aria-pressed")).toBe("false");
    // One key only: the next b is a b.
    type("b");
    expect(sent()).toEqual(["\x02", "b"]);
  });

  it("arm → type C → \\x03 (case-insensitive)", () => {
    const { ctrl, type, sent } = setup();
    fireEvent.click(ctrl());
    type("C");
    expect(sent()).toEqual(["\x03"]);
    expect(ctrl().getAttribute("aria-pressed")).toBe("false");
  });

  it("arm → tap Ctrl again → disarmed, and b sends b", () => {
    const { ctrl, type, sent } = setup();
    fireEvent.click(ctrl());
    fireEvent.click(ctrl());
    expect(ctrl().getAttribute("aria-pressed")).toBe("false");
    type("b");
    expect(sent()).toEqual(["b"]);
  });

  it("arm → tap Esc → \\x1b and disarmed", () => {
    const { ctrl, type, sent } = setup();
    fireEvent.click(ctrl());
    fireEvent.click(screen.getByRole("button", { name: "Escape" }));
    expect(sent()).toEqual(["\x1b"]);
    expect(ctrl().getAttribute("aria-pressed")).toBe("false");
    type("b");
    expect(sent()).toEqual(["\x1b", "b"]);
  });

  it("arm → an arrow (fires on pointer down) sends its own bytes and disarms", () => {
    const { ctrl, sent } = setup();
    fireEvent.click(ctrl());
    const up = screen.getByRole("button", { name: "Arrow Up" });
    fireEvent.pointerDown(up);
    fireEvent.pointerUp(up);
    expect(sent()).toEqual(["\x1b[A"]);
    expect(ctrl().getAttribute("aria-pressed")).toBe("false");
  });

  it("a character Ctrl means nothing for disarms and goes plainly", () => {
    const { ctrl, type, sent } = setup();
    fireEvent.click(ctrl());
    type("1");
    expect(sent()).toEqual(["1"]);
    expect(ctrl().getAttribute("aria-pressed")).toBe("false");
  });

  it("Enter from the keyboard while armed sends \\r and disarms", () => {
    const { ctrl, capture, sent } = setup();
    fireEvent.click(ctrl());
    fireEvent.keyDown(capture, { key: "Enter" });
    expect(sent()).toEqual(["\r"]);
    expect(ctrl().getAttribute("aria-pressed")).toBe("false");
  });

  it("an IME composition while armed sends one control byte, not the letter", () => {
    const { ctrl, capture, sent } = setup();
    fireEvent.click(ctrl());
    fireEvent.compositionStart(capture);
    fireEvent.input(capture, { target: { value: "b" } });
    expect(sent()).toEqual([]);
    fireEvent.compositionEnd(capture, { data: "b" });
    expect(sent()).toEqual(["\x02"]);
    expect(ctrl().getAttribute("aria-pressed")).toBe("false");
  });

  it("keyboard dismiss (Hide keyboard) disarms", () => {
    const { ctrl, capture, type, sent } = setup();
    fireEvent.click(ctrl());
    expect(document.activeElement).toBe(capture);
    fireEvent.click(screen.getByRole("button", { name: "Hide keyboard" }));
    expect(document.activeElement).not.toBe(capture);
    expect(ctrl().getAttribute("aria-pressed")).toBe("false");
    act(() => capture.focus());
    type("b");
    expect(sent()).toEqual(["b"]);
  });

  it("another terminal disarms", () => {
    const { ctrl, rerender, send, focusRef } = setup("t1");
    fireEvent.click(ctrl());
    expect(ctrl().getAttribute("aria-pressed")).toBe("true");
    rerender(<TerminalDirectInput send={send} focusRef={focusRef} sessionKey="t2" />);
    expect(ctrl().getAttribute("aria-pressed")).toBe("false");
  });
});

describe("sticky Alt key", () => {
  const alt = () => screen.getByRole("button", { name: "Alt" });
  const pressed = (b: HTMLElement) => b.getAttribute("aria-pressed");
  /** A press on a key that fires on pointer down. */
  const press = (name: string) => {
    const key = screen.getByRole("button", { name });
    fireEvent.pointerDown(key);
    fireEvent.pointerUp(key);
  };

  it("a tap arms it in the accent, raises the keyboard; the next letter is ESC and the letter", () => {
    const { capture, type, sent } = setup();
    expect(fireEvent.pointerDown(alt())).toBe(false);
    fireEvent.click(alt());
    expect(pressed(alt())).toBe("true");
    expect(alt().classList.contains("k2-accent-tile")).toBe(true);
    expect(document.activeElement).toBe(capture);
    type("B");
    expect(sent()).toEqual(["\x1bB"]);
    expect(capture.value).toBe("");
    expect(pressed(alt())).toBe("false");
    type("b");
    expect(sent()).toEqual(["\x1bB", "b"]);
  });

  it("with Ctrl: ESC and the control byte, both disarmed", () => {
    const { ctrl, type, sent } = setup();
    fireEvent.click(ctrl());
    fireEvent.click(alt());
    expect([pressed(ctrl()), pressed(alt())]).toEqual(["true", "true"]);
    type("b");
    expect(sent()).toEqual(["\x1b\x02"]);
    expect([pressed(ctrl()), pressed(alt())]).toEqual(["false", "false"]);
  });

  it("applies to the strip's own keys where it means something, and disarms", () => {
    const { sent } = setup();
    for (const name of ["Arrow Up", "Arrow Down", "Arrow Left", "Arrow Right", "Page Up", "Page Down", "Backspace"]) {
      fireEvent.click(alt());
      press(name);
      expect(pressed(alt()), name).toBe("false");
    }
    for (const name of ["Return", "Tab", "Slash", "Escape", "Shift Tab", "Interrupt terminal"]) {
      fireEvent.click(alt());
      fireEvent.click(screen.getByRole("button", { name }));
      expect(pressed(alt()), name).toBe("false");
    }
    expect(sent()).toEqual([
      "\x1b[1;3A", "\x1b[1;3B", "\x1b[1;3D", "\x1b[1;3C", "\x1b[5;3~", "\x1b[6;3~", "\x1b\x7f",
      "\x1b\r", "\x1b\t", "\x1b/", "\x1b", "\x1b[Z", "\x03",
    ]);
  });

  it("with Ctrl armed too, a key of the strip takes Alt only", () => {
    const { ctrl, sent } = setup();
    fireEvent.click(ctrl());
    fireEvent.click(alt());
    press("Arrow Up");
    expect(sent()).toEqual(["\x1b[1;3A"]);
    expect([pressed(ctrl()), pressed(alt())]).toEqual(["false", "false"]);
  });

  it("a held arrow keeps Alt for the whole hold; the next press is plain", () => {
    vi.useFakeTimers();
    try {
      const { sent } = setup();
      fireEvent.click(alt());
      const up = screen.getByRole("button", { name: "Arrow Up" });
      fireEvent.pointerDown(up);
      expect(pressed(alt())).toBe("false");
      act(() => {
        vi.advanceTimersByTime(350 + 80 * 3);
      });
      fireEvent.pointerUp(up);
      expect(sent()).toEqual(Array(4).fill("\x1b[1;3A"));
      press("Arrow Up");
      expect(sent().slice(4)).toEqual(["\x1b[A"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("the keyboard's own Return, Backspace, Tab and arrows take it; Esc stays one Esc", () => {
    const { capture, sent } = setup();
    for (const key of ["Enter", "Backspace", "Tab", "ArrowUp", "Escape"]) {
      fireEvent.click(alt());
      fireEvent.keyDown(capture, { key });
      expect(pressed(alt()), key).toBe("false");
    }
    expect(sent()).toEqual(["\x1b\r", "\x1b\x7f", "\x1b\t", "\x1b[1;3A", "\x1b"]);
  });

  it("a second tap, the keyboard going down and another terminal disarm it", () => {
    const { capture, type, sent, rerender, send, focusRef } = setup("t1");
    fireEvent.click(alt());
    fireEvent.click(alt());
    expect(pressed(alt())).toBe("false");
    fireEvent.click(alt());
    fireEvent.click(screen.getByRole("button", { name: "Hide keyboard" }));
    expect(pressed(alt())).toBe("false");
    fireEvent.click(alt());
    rerender(<TerminalDirectInput send={send} focusRef={focusRef} sessionKey="t2" />);
    expect(pressed(alt())).toBe("false");
    act(() => capture.focus());
    type("b");
    expect(sent()).toEqual(["b"]);
  });

  it("Alt+Backspace deletes a word in the terminal: pending text goes first, not edited here", () => {
    const { type, capture, sent } = setup();
    type("é"); // non-ASCII without composition events: deferred
    fireEvent.click(alt());
    press("Backspace");
    type("é");
    fireEvent.click(alt());
    fireEvent.keyDown(capture, { key: "Backspace" });
    expect(sent()).toEqual(["é", "\x1b\x7f", "é", "\x1b\x7f"]);
  });

  it("a composition while armed sends the letter once, after the ESC", () => {
    const { capture, sent } = setup();
    fireEvent.click(alt());
    fireEvent.compositionStart(capture);
    fireEvent.input(capture, { target: { value: "b" } });
    fireEvent.compositionEnd(capture, { data: "b" });
    expect(sent()).toEqual(["\x1bb"]);
  });
});

describe("stickyCtrlBytes", () => {
  it("maps letters A..Z / a..z to 0x01..0x1A", () => {
    for (let i = 0; i < 26; i++) {
      const byte = String.fromCharCode(i + 1);
      expect(stickyCtrlBytes(String.fromCharCode(0x61 + i))).toBe(byte);
      expect(stickyCtrlBytes(String.fromCharCode(0x41 + i))).toBe(byte);
    }
    expect(stickyCtrlBytes("b")).toBe("\x02");
  });

  it("maps the standard extras", () => {
    const table: Array<[string, string]> = [
      ["@", "\x00"],
      [" ", "\x00"],
      ["[", "\x1b"],
      ["\\", "\x1c"],
      ["]", "\x1d"],
      ["^", "\x1e"],
      ["_", "\x1f"],
      ["-", "\x1f"],
      ["?", "\x7f"],
    ];
    for (const [ch, byte] of table) expect(stickyCtrlBytes(ch)).toBe(byte);
  });

  it("has nothing for other characters", () => {
    for (const ch of ["1", "!", ".", "/", "é", "", "ab"]) expect(stickyCtrlBytes(ch)).toBeNull();
  });
});

describe("LiveTextCommitPipeline sticky Ctrl", () => {
  const rig = () => {
    const sent: string[] = [];
    const onCtrlDisarm = vi.fn();
    const p = new LiveTextCommitPipeline({
      sendBytes: (b) => sent.push(b),
      setFieldValue: () => {},
      onCtrlDisarm,
    });
    return { p, sent, onCtrlDisarm };
  };

  it("each extra typed while armed sends only its byte", () => {
    for (const [ch, byte] of [
      [" ", "\x00"],
      ["[", "\x1b"],
      ["-", "\x1f"],
      ["?", "\x7f"],
    ]) {
      const { p, sent, onCtrlDisarm } = rig();
      p.setCtrlArmed(true);
      p.fieldInput(ch);
      expect(sent).toEqual([byte]);
      expect(p.isCtrlArmed).toBe(false);
      expect(onCtrlDisarm).toHaveBeenCalledTimes(1);
    }
  });

  it("text deferred before arming flushes first, in typed order", () => {
    vi.useFakeTimers();
    try {
      const { p, sent } = rig();
      p.fieldInput("é"); // non-ASCII without composition: deferred 150ms
      expect(sent).toEqual([]);
      p.setCtrlArmed(true);
      p.fieldInput("éb");
      expect(sent).toEqual(["é", "\x02"]);
      vi.runAllTimers();
      expect(sent).toEqual(["é", "\x02"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a control byte disarms; disarmed typing is untouched", () => {
    const { p, sent, onCtrlDisarm } = rig();
    p.setCtrlArmed(true);
    p.controlBytes("\t");
    expect(onCtrlDisarm).toHaveBeenCalledTimes(1);
    p.fieldInput("b");
    expect(sent).toEqual(["\t", "b"]);
  });
});

describe("show / hide keyboard pill", () => {
  it("opens the keyboard while it is down and hides it while it is up", () => {
    const { capture } = setup();
    expect(screen.queryByRole("button", { name: "Hide keyboard" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show keyboard" }));
    expect(document.activeElement).toBe(capture);
    expect(screen.queryByRole("button", { name: "Show keyboard" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Hide keyboard" }));
    expect(document.activeElement).not.toBe(capture);
    expect(screen.getByRole("button", { name: "Show keyboard" })).not.toBeNull();
  });

  it("follows the keyboard when it opens another way (tapping the terminal)", () => {
    const { capture } = setup();
    act(() => capture.focus());
    expect(screen.getByRole("button", { name: "Hide keyboard" })).not.toBeNull();
    act(() => capture.blur());
    expect(screen.getByRole("button", { name: "Show keyboard" })).not.toBeNull();
  });
});

describe("Paste key", () => {
  const readText = vi.fn<() => Promise<string>>();
  beforeEach(() => {
    readText.mockReset();
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { readText } });
  });
  afterEach(() => {
    delete (navigator as unknown as Record<string, unknown>).clipboard;
    vi.useRealTimers();
  });
  const paste = () => screen.getByRole("button", { name: "Paste" });
  /** Tap Paste and let the clipboard promise settle. */
  const tapPaste = async () => {
    await act(async () => {
      fireEvent.click(paste());
    });
  };

  it("is the first key, a glass pill like the rest, and keeps focus", () => {
    const { capture } = setup();
    const bar = screen.getByRole("toolbar", { name: "Terminal keys" });
    expect(bar.querySelector("button")).toBe(paste());
    expect(paste().textContent).toBe("Paste");
    expect(paste().className).toMatch(/zen-glass zen-glass-pill/);
    expect(paste().style.height).toBe("32px");
    act(() => capture.focus());
    expect(fireEvent.pointerDown(paste())).toBe(false);
    expect(fireEvent.mouseDown(paste())).toBe(false);
    expect(document.activeElement).toBe(capture);
  });

  it("reads the clipboard inside the tap and sends it with LF line breaks, no bracket", async () => {
    readText.mockResolvedValue("echo one\r\necho two\rthree\n");
    const { sent } = setup();
    await tapPaste();
    expect(readText).toHaveBeenCalledTimes(1);
    expect(sent()).toEqual(["echo one\necho two\nthree\n"]);
  });

  it("strips ESC so a paste can never type keys", async () => {
    readText.mockResolvedValue("a\x1b[201~b\x1b:q!");
    const { sent } = setup();
    await tapPaste();
    expect(sent()).toEqual(["a[201~b:q!"]);
  });

  it("works with the keyboard down and does not raise it", async () => {
    readText.mockResolvedValue("ls");
    const { sent, capture } = setup();
    expect(document.activeElement).not.toBe(capture);
    await tapPaste();
    expect(sent()).toEqual(["ls"]);
    expect(document.activeElement).not.toBe(capture);
  });

  it("text still pending from the keyboard goes first", async () => {
    readText.mockResolvedValue("PASTE");
    const { sent, type } = setup();
    type("é"); // non-ASCII without composition events: deferred
    expect(sent()).toEqual([]);
    await tapPaste();
    expect(sent()).toEqual(["é", "PASTE"]);
  });

  it("armed Ctrl: just pastes, and Ctrl disarms", async () => {
    readText.mockResolvedValue("b");
    const { ctrl, sent } = setup();
    fireEvent.click(ctrl());
    expect(ctrl().getAttribute("aria-pressed")).toBe("true");
    await tapPaste();
    expect(sent()).toEqual(["b"]);
    expect(ctrl().getAttribute("aria-pressed")).toBe("false");
  });

  it("empty clipboard: a short note, nothing sent, and it goes away", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    readText.mockResolvedValue("");
    const { sent } = setup();
    await tapPaste();
    expect(sent()).toEqual([]);
    expect(screen.getByRole("status").textContent).toBe("Clipboard is empty");
    act(() => {
      vi.advanceTimersByTime(PASTE_NOTE_MS);
    });
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("refused read: a short note, no crash", async () => {
    readText.mockRejectedValue(Object.assign(new Error("denied"), { name: "NotAllowedError" }));
    const { sent } = setup();
    await tapPaste();
    expect(sent()).toEqual([]);
    expect(screen.getByRole("status").textContent).toBe("Couldn't read the clipboard");
  });

  it("no clipboard API: the same note", async () => {
    delete (navigator as unknown as Record<string, unknown>).clipboard;
    const { sent } = setup();
    await tapPaste();
    expect(sent()).toEqual([]);
    expect(screen.getByRole("status").textContent).toBe("Couldn't read the clipboard");
  });

  it("a large paste goes out in order, in chunks", async () => {
    const text = "x".repeat(PASTE_CHUNK_CHARS * 2 + 5);
    readText.mockResolvedValue(text);
    const { sent } = setup();
    await tapPaste();
    expect(sent().length).toBe(3);
    expect(sent().join("")).toBe(text);
  });

  it("too long: a note, nothing sent", async () => {
    readText.mockResolvedValue("x".repeat(MAX_PASTE_CHARS + 1));
    const { sent } = setup();
    await tapPaste();
    expect(sent()).toEqual([]);
    expect(screen.getByRole("status").textContent).toBe("Too long to paste");
  });

  it("a paste event on the capture (Cmd+V) pastes the terminal way", () => {
    const { capture, sent } = setup();
    const ev = fireEvent.paste(capture, {
      clipboardData: { getData: (t: string) => (t === "text/plain" ? "one\ntwo" : "") },
    });
    expect(ev).toBe(false);
    expect(sent()).toEqual(["one\ntwo"]);
    expect(capture.value).toBe("");
  });
});
