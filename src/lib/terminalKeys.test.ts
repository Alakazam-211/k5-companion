import { describe, expect, it } from "vitest";
import {
  altAccessoryBytes,
  getLiveSpecialKeyBytes,
  stickyModifierBytes,
  TERMINAL_ACCESSORY_KEYS,
} from "./terminalKeys";

describe("stickyModifierBytes", () => {
  const alt = { ctrl: false, alt: true };
  const both = { ctrl: true, alt: true };

  it("Alt is ESC and the character, its case kept", () => {
    expect(stickyModifierBytes("b", alt)).toBe("\x1bb");
    expect(stickyModifierBytes("B", alt)).toBe("\x1bB");
    expect(stickyModifierBytes(".", alt)).toBe("\x1b.");
    expect(stickyModifierBytes(" ", alt)).toBe("\x1b ");
  });

  it("Alt means nothing for a character outside ASCII", () => {
    for (const ch of ["é", "—", "한", "🙂"]) expect(stickyModifierBytes(ch, alt)).toBeNull();
  });

  it("Ctrl and Alt: ESC and the control byte, or ESC and the character when it has none", () => {
    expect(stickyModifierBytes("b", both)).toBe("\x1b\x02");
    expect(stickyModifierBytes("B", both)).toBe("\x1b\x02");
    expect(stickyModifierBytes("/", both)).toBe("\x1b/");
  });

  it("Ctrl alone is what it was, and nothing armed changes nothing", () => {
    expect(stickyModifierBytes("b", { ctrl: true, alt: false })).toBe("\x02");
    expect(stickyModifierBytes("1", { ctrl: true, alt: false })).toBeNull();
    expect(stickyModifierBytes("b", { ctrl: false, alt: false })).toBeNull();
  });
});

describe("altAccessoryBytes", () => {
  it("covers the row's own keys where Alt means something", () => {
    const table: Record<string, string | null> = {};
    for (const k of TERMINAL_ACCESSORY_KEYS) {
      const bytes = altAccessoryBytes(k.id);
      if (bytes !== null) table[k.id] = bytes;
    }
    expect(table).toEqual({
      arrowUp: "\x1b[1;3A",
      arrowDown: "\x1b[1;3B",
      arrowRight: "\x1b[1;3C",
      arrowLeft: "\x1b[1;3D",
      pageUp: "\x1b[5;3~",
      pageDown: "\x1b[6;3~",
      return: "\x1b\r",
      tab: "\x1b\t",
      backspace: "\x1b\x7f",
    });
  });

  it("a hardware key takes Alt the same way", () => {
    expect(getLiveSpecialKeyBytes("ArrowUp", ["alt"])).toBe("\x1b[1;3A");
    expect(getLiveSpecialKeyBytes("ArrowUp")).toBe("\x1b[A");
  });
});
