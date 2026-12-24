// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CTRL_SHORTCUTS,
  readTmuxPrefix,
  SYMBOL_KEYS,
  TMUX_COMMANDS,
  TMUX_PREFIX_KEY,
  tmuxBytes,
  writeTmuxPrefix,
} from "./terminalPanelKeys";
import { TERMINAL_ACCESSORY_KEYS } from "./terminalKeys";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("terminal panel keys", () => {
  it("symbols: each once, single characters", () => {
    expect(SYMBOL_KEYS.map((s) => s.ch).join("")).toBe("@!|~\\_-$&[]{}`");
    expect(new Set(SYMBOL_KEYS.map((s) => s.name)).size).toBe(SYMBOL_KEYS.length);
  });

  it("Ctrl shortcuts: one control byte each, none already in the row", () => {
    expect(Object.fromEntries(CTRL_SHORTCUTS.map((s) => [s.letter, s.bytes]))).toEqual({
      O: "\x0f", T: "\x14", B: "\x02", G: "\x07", J: "\x0a", K: "\x0b", Y: "\x19",
    });
    const row = TERMINAL_ACCESSORY_KEYS.map((k) => k.bytes);
    for (const s of CTRL_SHORTCUTS) expect(row).not.toContain(s.bytes);
  });

  it("tmux: the prefix, then the command's default key", () => {
    const sent = (prefix: "ctrl-a" | "ctrl-b") => Object.fromEntries(TMUX_COMMANDS.map((c) => [c.id, tmuxBytes(prefix, c.key)]));
    expect(sent("ctrl-b")).toEqual({
      new: "\x02c", next: "\x02n", previous: "\x02p", "split-right": "\x02%", "split-below": '\x02"',
      zoom: "\x02z", detach: "\x02d", scroll: "\x02[",
    });
    expect(sent("ctrl-a").new).toBe("\x01c");
  });
});

describe("the tmux prefix setting", () => {
  it("is Ctrl+B until changed, and is kept", () => {
    expect(readTmuxPrefix()).toBe("ctrl-b");
    writeTmuxPrefix("ctrl-a");
    expect(readTmuxPrefix()).toBe("ctrl-a");
  });

  it("a broken value, or no storage, is Ctrl+B", () => {
    for (const bad of ["", "ctrl-x", "{", "null"]) {
      localStorage.setItem(TMUX_PREFIX_KEY, bad);
      expect(readTmuxPrefix()).toBe("ctrl-b");
    }
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("off");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("off");
    });
    expect(readTmuxPrefix()).toBe("ctrl-b");
    expect(() => writeTmuxPrefix("ctrl-a")).not.toThrow();
  });
});
