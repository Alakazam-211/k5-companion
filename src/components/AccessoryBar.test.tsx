// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { AccessoryBar, ZEN_HIDE_PILL_WIDTH, ZEN_STRIP_END_PAD } from "./AccessoryBar";
import { TERMINAL_ACCESSORY_KEYS } from "../lib/terminalKeys";
import { NO_SWIPE_BACK_SELECTOR } from "../lib/useSwipeBack";

afterEach(cleanup);

const keyIds = (bar: HTMLElement) =>
  Array.from(bar.querySelectorAll("button")).map((b) => b.getAttribute("data-k2-key"));

describe("AccessoryBar zen variant", () => {
  it("renders every key as a glass pill", () => {
    render(<AccessoryBar variant="zen" onKey={() => {}} />);
    const bar = screen.getByRole("toolbar", { name: "Terminal keys" });
    const keys = Array.from(bar.querySelectorAll("button"));
    expect(keys.length).toBe(TERMINAL_ACCESSORY_KEYS.length);
    for (const k of keys) {
      expect(k.className).toMatch(/\bzen-glass\b/);
      expect(k.className).toMatch(/\bzen-glass-pill\b/);
      expect(k.style.height).toBe("32px");
    }
  });

  it("has no outline, border, fill or glass casing around the row", () => {
    render(<AccessoryBar variant="zen" onKey={() => {}} />);
    const bar = screen.getByRole("toolbar", { name: "Terminal keys" });
    const row = bar.parentElement as HTMLElement;
    expect(row.getAttribute("data-k2")).toBe("accessory-row");
    for (const el of [row, bar]) {
      expect(el.className).not.toMatch(/zen-glass|k2-tile|border|outline|shadow|bg-|ring/);
      expect(el.style.border).toBe("");
      expect(el.style.boxShadow).toBe("");
      expect(el.style.background).toBe("");
    }
    // The strip still scrolls horizontally rather than dropping keys.
    expect(bar.style.overflowX).toBe("auto");
  });

  it("starts with Esc, Up, Down, Return: what an agent's menu needs, with nothing to scroll", () => {
    render(<AccessoryBar variant="zen" onKey={vi.fn()} onPaste={vi.fn()} ctrlArmed={false} onCtrlArmedChange={vi.fn()} />);
    const bar = screen.getByRole("toolbar", { name: "Terminal keys" });
    expect(keyIds(bar).slice(0, 7)).toEqual(["paste", "escape", "arrowUp", "arrowDown", "return", "ctrl", "tab"]);
  });

  it("has a Return key with the glyph of Shift+Return; each sends its own bytes", () => {
    const onKey = vi.fn();
    render(
      <>
        <input data-testid="capture" />
        <AccessoryBar variant="zen" onKey={onKey} />
      </>
    );
    const capture = screen.getByTestId("capture") as HTMLInputElement;
    capture.focus();
    const bar = screen.getByRole("toolbar", { name: "Terminal keys" });
    expect(keyIds(bar)).toEqual(TERMINAL_ACCESSORY_KEYS.map((k) => k.id));
    const shift = screen.getByRole("button", { name: "Shift Enter — newline" });
    const ret = screen.getByRole("button", { name: "Return" });
    expect(ret.querySelector(".key-symbol")?.textContent).toBe("⏎");
    expect(shift.querySelector(".key-symbol")?.textContent).toBe("⇧⏎");
    // On the click, never on the press: a strip scroll sends nothing.
    fireEvent.pointerDown(ret);
    expect(onKey).not.toHaveBeenCalled();
    fireEvent.click(ret);
    expect(onKey).toHaveBeenCalledTimes(1);
    expect(onKey).toHaveBeenLastCalledWith("\r", undefined);
    expect(document.activeElement).toBe(capture);
    fireEvent.click(shift);
    expect(onKey).toHaveBeenLastCalledWith("\x1b\r", undefined);
  });

  it("pads the strip's right end so the last key scrolls clear of the pill", () => {
    render(<AccessoryBar variant="zen" onKey={() => {}} />);
    const bar = screen.getByRole("toolbar", { name: "Terminal keys" });
    expect(ZEN_STRIP_END_PAD).toBeGreaterThan(ZEN_HIDE_PILL_WIDTH);
    expect(bar.style.paddingRight).toBe(`${ZEN_STRIP_END_PAD}px`);
    expect(bar.className).not.toMatch(/\bpr-/);
  });

  it("puts a right-to-left progressive blur behind the pill that never takes touches", () => {
    render(<AccessoryBar variant="zen" onKey={() => {}} />);
    const row = screen.getByRole("toolbar", { name: "Terminal keys" }).parentElement as HTMLElement;
    const blur = row.querySelector('[data-k2="hide-keyboard-blur"]') as HTMLElement;
    expect(blur).not.toBeNull();
    expect(blur.className).toMatch(/\bzen-edge-blur\b/);
    expect(blur.className).toMatch(/\bzen-edge-blur--to-left\b/);
    expect(blur.getAttribute("aria-hidden")).toBe("true");
    expect(blur.style.pointerEvents).toBe("none");
    // Covers the pill and reaches over the keys to its left.
    const width = parseFloat(blur.style.width);
    expect(width - ZEN_HIDE_PILL_WIDTH).toBeGreaterThanOrEqual(40);
    expect(width - ZEN_HIDE_PILL_WIDTH).toBeLessThanOrEqual(56);
    for (const n of [1, 2, 3, 4]) expect(blur.querySelector(`.zen-edge-blur-${n}`)).not.toBeNull();
    expect(blur.querySelector(".zen-edge-blur-tint")).not.toBeNull();
    // Stacked between the strip and the pill.
    const hide = screen.getByRole("button", { name: "Hide keyboard" });
    expect(blur.nextElementSibling).toBe(hide);
    expect(hide.style.position).toBe("absolute");
    expect(hide.style.right).toBe("0px");
    expect(hide.style.width).toBe(`${ZEN_HIDE_PILL_WIDTH}px`);
  });

  it("pins a hide-keyboard pill at the right end that blurs the focused input", () => {
    render(
      <>
        <input data-testid="capture" />
        <AccessoryBar variant="zen" onKey={() => {}} />
      </>
    );
    const capture = screen.getByTestId("capture") as HTMLInputElement;
    capture.focus();
    expect(document.activeElement).toBe(capture);
    const hide = screen.getByRole("button", { name: "Hide keyboard" });
    const row = screen.getByRole("toolbar", { name: "Terminal keys" }).parentElement as HTMLElement;
    expect(row.lastElementChild).toBe(hide);
    expect(hide.className).toMatch(/\bzen-glass\b/);
    expect(hide.querySelector("svg")).not.toBeNull();
    fireEvent.click(hide);
    expect(document.activeElement).not.toBe(capture);
  });

  it("with onShowKeyboard, the pill shows the keyboard while it is down", () => {
    const onShow = vi.fn();
    const { rerender } = render(
      <AccessoryBar variant="zen" onKey={() => {}} keyboardOpen={false} onShowKeyboard={onShow} />
    );
    expect(screen.queryByRole("button", { name: "Hide keyboard" })).toBeNull();
    const show = screen.getByRole("button", { name: "Show keyboard" });
    expect(show.querySelector("svg")).not.toBeNull();
    fireEvent.click(show);
    expect(onShow).toHaveBeenCalledTimes(1);
    rerender(<AccessoryBar variant="zen" onKey={() => {}} keyboardOpen onShowKeyboard={onShow} />);
    expect(screen.queryByRole("button", { name: "Show keyboard" })).toBeNull();
    expect(screen.getByRole("button", { name: "Hide keyboard" })).not.toBeNull();
  });
});

describe("AccessoryBar: scrolling the strip keeps the keyboard up", () => {
  const setup = () => {
    const onKey = vi.fn();
    render(
      <>
        <input data-testid="capture" />
        <AccessoryBar variant="zen" onKey={onKey} />
      </>
    );
    const capture = screen.getByTestId("capture") as HTMLInputElement;
    capture.focus();
    const bar = screen.getByRole("toolbar", { name: "Terminal keys" });
    return { onKey, capture, bar, row: bar.parentElement as HTMLElement };
  };

  it("a press in a gap, the padding or under the blur never takes focus", () => {
    const { capture, bar, row } = setup();
    for (const el of [bar, row]) {
      // false = default prevented: WebKit moves no focus for it.
      expect(fireEvent.pointerDown(el)).toBe(false);
      expect(fireEvent.mouseDown(el)).toBe(false);
    }
    expect(document.activeElement).toBe(capture);
    // Native horizontal scrolling stays on (touch-action decides it).
    expect(bar.style.overflowX).toBe("auto");
    expect(bar.style.touchAction).not.toBe("none");
    for (const key of Array.from(bar.querySelectorAll("button"))) {
      expect(key.style.touchAction).toBe("pan-x");
    }
  });

  it("never arms the left-edge swipe-back: a sideways control keeps its drag", () => {
    const { bar } = setup();
    for (const key of Array.from(bar.querySelectorAll("button"))) {
      expect(key.closest(NO_SWIPE_BACK_SELECTOR)).toBe(bar);
    }
  });

  it("a pan across keys sends nothing and keeps focus; a tap still sends", () => {
    const { onKey, capture, bar } = setup();
    const blur = vi.spyOn(capture, "blur");
    const esc = bar.querySelector('[data-k2-key="escape"]') as HTMLElement;
    const at = (x: number) => ({ touches: [{ clientX: x, clientY: 10 }], changedTouches: [{ clientX: x, clientY: 10 }] });
    // WebKit cancels the pointer when the scroll starts; no click follows.
    expect(fireEvent.pointerDown(esc, { pointerId: 1, clientX: 200, clientY: 10 })).toBe(false);
    fireEvent.touchStart(esc, at(200));
    fireEvent.pointerMove(esc, { pointerId: 1, clientX: 180, clientY: 12 });
    fireEvent.touchMove(esc, at(180));
    fireEvent.pointerCancel(esc, { pointerId: 1 });
    fireEvent.touchMove(esc, at(60));
    fireEvent.touchEnd(esc, { touches: [], changedTouches: [{ clientX: 60, clientY: 14 }] });
    expect(onKey).not.toHaveBeenCalled();
    expect(blur).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(capture);
    // A quick tap on the same key sends it, focus unmoved.
    expect(fireEvent.pointerDown(esc)).toBe(false);
    expect(fireEvent.mouseDown(esc)).toBe(false);
    fireEvent.click(esc);
    expect(onKey).toHaveBeenCalledWith("\x1b", undefined);
    expect(blur).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(capture);
  });
});

describe("AccessoryBar: `/`, PgUp and PgDn", () => {
  it("sit where they belong", () => {
    render(<AccessoryBar variant="zen" onKey={vi.fn()} onPaste={vi.fn()} onCtrlArmedChange={vi.fn()} onAltArmedChange={vi.fn()} />);
    expect(keyIds(screen.getByRole("toolbar", { name: "Terminal keys" }))).toEqual([
      "paste", "escape", "arrowUp", "arrowDown", "return", "ctrl", "alt", "tab", "shiftTab", "newline", "slash",
      "arrowLeft", "arrowRight", "pageUp", "pageDown", "ctrlC", "ctrlD", "ctrlZ", "ctrlL", "ctrlR", "ctrlA",
      "ctrlE", "ctrlW", "ctrlU", "backspace",
    ]);
  });

  it("PgUp and PgDn send on the press and repeat while held", () => {
    vi.useFakeTimers();
    try {
      const onKey = vi.fn();
      render(<AccessoryBar variant="zen" onKey={onKey} />);
      const sent = () => onKey.mock.calls.map((c) => c[0] as string);
      const up = screen.getByRole("button", { name: "Page Up" });
      fireEvent.pointerDown(up);
      expect(sent()).toEqual(["\x1b[5~"]);
      vi.advanceTimersByTime(350 + 80 * 2);
      expect(sent()).toEqual(["\x1b[5~", "\x1b[5~", "\x1b[5~"]);
      fireEvent.pointerUp(up);
      vi.advanceTimersByTime(1000);
      expect(sent()).toHaveLength(3);
      const down = screen.getByRole("button", { name: "Page Down" });
      fireEvent.pointerDown(down);
      fireEvent.pointerCancel(down);
      vi.advanceTimersByTime(1000);
      expect(sent().slice(3)).toEqual(["\x1b[6~"]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("AccessoryBar default variant is unchanged", () => {
  it("keeps the classic keys, chrome and sizes", () => {
    const onKey = vi.fn();
    const { container } = render(<AccessoryBar onKey={onKey} />);
    const bar = screen.getByRole("toolbar", { name: "Terminal keys" });
    expect(container.firstElementChild).toBe(bar);
    expect(bar.className).toBe("flex gap-1.5 pb-2 -mx-4 px-4");
    expect(keyIds(bar)).toEqual(TERMINAL_ACCESSORY_KEYS.map((k) => k.id));
    expect(screen.queryByRole("button", { name: "Hide keyboard" })).toBeNull();
    for (const k of Array.from(bar.querySelectorAll("button"))) {
      expect(k.className).toBe(
        "border border-[var(--accent-dim)] bg-[var(--background)] text-[var(--text)] text-[12px] shrink-0"
      );
      expect(k.style.minWidth).toBe("44px");
      expect(k.style.height).toBe("44px");
    }
    fireEvent.click(screen.getByRole("button", { name: "Escape" }));
    expect(onKey).toHaveBeenCalledWith("\x1b", undefined);
  });
});
