// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, createEvent, fireEvent, render, screen, within } from "@testing-library/react";
import { TerminalDirectInput } from "./TerminalDirectInput";
import { keyPanelPlacement } from "./TerminalKeyPanel";
import { HOLD_MENU_MS, HOLD_SLOP_PX } from "../zen/useHoldMenu";
import { handleAndroidBack } from "../lib/androidBack";
import { TMUX_PREFIX_KEY } from "../lib/terminalPanelKeys";

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function setup() {
  const send = vi.fn();
  const focusRef: { current: (() => void) | null } = { current: null };
  const ui = (sessionKey: string) => (
    <>
      <p data-testid="outside">grid</p>
      <TerminalDirectInput send={send} focusRef={focusRef} sessionKey={sessionKey} />
    </>
  );
  const utils = render(ui("t1"));
  const capture = screen.getByLabelText("Terminal keyboard input") as HTMLInputElement;
  act(() => capture.focus());
  return {
    ...utils,
    capture,
    sent: () => send.mock.calls.map((c) => c[0] as string),
    type: (ch: string) => fireEvent.input(capture, { target: { value: ch } }),
    another: () => utils.rerender(ui("t2")),
  };
}

const ctrl = () => screen.getByRole("button", { name: "Control" });
const alt = () => screen.getByRole("button", { name: "Alt" });
const slash = () => screen.getByRole("button", { name: "Slash" });
const strip = () => screen.getByRole("toolbar", { name: "Terminal keys" });
const panel = () => screen.queryByRole("menu");
const item = (name: string | RegExp) => within(screen.getByRole("menu")).getByRole("menuitem", { name });
const armed = (b: HTMLElement) => b.getAttribute("aria-pressed") === "true";
const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

const down = (el: HTMLElement, x = 100) => fireEvent.pointerDown(el, { pointerId: 1, clientX: x, clientY: 10 });
/** The release, with the click the browser may still send. */
function release(el: HTMLElement) {
  fireEvent.pointerUp(el, { pointerId: 1 });
  fireEvent.mouseDown(el);
  fireEvent.click(el);
}
function hold(el: HTMLElement) {
  down(el);
  wait(HOLD_MENU_MS);
  release(el);
}
function tap(el: HTMLElement) {
  down(el);
  release(el);
}

const KEYS: [string, () => HTMLElement, string][] = [
  ["Ctrl", ctrl, "Ctrl shortcuts"],
  ["/", slash, "Symbols"],
];

describe.each(KEYS)("holding %s", (_name, key, title) => {
  it("opens its named panel, sends nothing, arms nothing and keeps focus", () => {
    const { capture, sent } = setup();
    const blur = vi.spyOn(capture, "blur");
    expect(key().getAttribute("aria-haspopup")).toBe("menu");
    expect(key().getAttribute("aria-expanded")).toBe("false");
    expect(document.getElementById(key().getAttribute("aria-describedby")!)?.textContent).toMatch(/hold/);
    expect(down(key())).toBe(false);
    wait(HOLD_MENU_MS - 1);
    expect(panel()).toBeNull();
    wait(1);
    expect(panel()!.getAttribute("aria-label")).toBe(title);
    expect(key().getAttribute("aria-expanded")).toBe("true");
    release(key());
    expect(panel()).not.toBeNull();
    expect(sent()).toEqual([]);
    expect(armed(ctrl())).toBe(false);
    expect(document.activeElement).toBe(capture);
    expect(blur).not.toHaveBeenCalled();
  });

  it("a short press is the key's own tap, with no panel later", () => {
    const { sent } = setup();
    tap(key());
    wait(2000);
    expect(panel()).toBeNull();
    if (key === ctrl) expect(armed(ctrl())).toBe(true);
    else expect(sent()).toEqual(["/"]);
  });

  it("a scroll that starts on it opens nothing and sends nothing", () => {
    const { sent, capture } = setup();
    // The browser takes the touch for its pan.
    down(key());
    fireEvent.pointerCancel(key(), { pointerId: 1 });
    wait(2000);
    expect(panel()).toBeNull();
    // The finger moved, before the browser took it.
    down(key());
    fireEvent.pointerMove(key(), { pointerId: 1, clientX: 100 - HOLD_SLOP_PX - 1, clientY: 10 });
    wait(2000);
    expect(panel()).toBeNull();
    fireEvent.pointerCancel(key(), { pointerId: 1 });
    // The strip scrolled under a finger that hardly moved.
    down(key());
    fireEvent.scroll(strip());
    wait(2000);
    fireEvent.pointerCancel(key(), { pointerId: 1 });
    expect(panel()).toBeNull();
    expect(sent()).toEqual([]);
    expect(armed(ctrl())).toBe(false);
    expect(document.activeElement).toBe(capture);
  });

  it("keeps the strip's native scroll, and no selection or callout", () => {
    setup();
    expect(key().style.touchAction).toBe("pan-x");
    expect(key().style.userSelect).toBe("none");
    const menu = createEvent.contextMenu(key());
    fireEvent(key(), menu);
    expect(menu.defaultPrevented).toBe(true);
  });

  it("a tap on the key again only closes it; the next tap is the key's own", () => {
    const { sent } = setup();
    hold(key());
    tap(key());
    expect(panel()).toBeNull();
    expect(sent()).toEqual([]);
    expect(armed(ctrl())).toBe(false);
    tap(key());
    if (key === ctrl) expect(armed(ctrl())).toBe(true);
    else expect(sent()).toEqual(["/"]);
  });

  it("closes on a tap outside, Escape, Back, typing, a key of the strip, blur and another terminal", () => {
    const { capture, sent, type, another } = setup();
    const ways: [string, () => void][] = [
      ["outside", () => fireEvent.pointerDown(screen.getByTestId("outside"))],
      ["Escape", () => fireEvent.keyDown(capture, { key: "Escape" })],
      ["Back", () => act(() => void handleAndroidBack())],
      ["typing", () => type("x")],
      ["a key", () => fireEvent.click(screen.getByRole("button", { name: "Tab" }))],
      ["blur", () => act(() => capture.blur())],
      ["terminal", another],
    ];
    for (const [name, close] of ways) {
      hold(key());
      expect(panel(), name).not.toBeNull();
      close();
      expect(panel(), name).toBeNull();
    }
    // Escape was the panel's, not the terminal's.
    expect(sent()).toEqual(["x", "\t"]);
  });

  it("another terminal, or the keyboard going down, mid-hold: nothing opens", () => {
    const { capture, another } = setup();
    down(key());
    another();
    wait(2000);
    expect(panel()).toBeNull();
    down(key());
    act(() => capture.blur());
    wait(2000);
    expect(panel()).toBeNull();
  });

  it("nothing in it takes focus, and its keys are at least 40px", () => {
    const { capture } = setup();
    hold(key());
    const buttons = Array.from(panel()!.querySelectorAll("button"));
    for (const el of [panel()!, ...buttons]) {
      expect(fireEvent.pointerDown(el)).toBe(false);
      expect(fireEvent.mouseDown(el)).toBe(false);
    }
    for (const b of buttons) expect(parseFloat(b.style.minHeight || b.style.height)).toBeGreaterThanOrEqual(40);
    expect(document.activeElement).toBe(capture);
    // Above the row, never over it.
    expect(panel()!.style.bottom).toBe("calc(100% + 8px)");
  });
});

describe("the symbols panel", () => {
  it("each key sends its character and closes the panel, the keyboard still up", () => {
    const { sent, capture } = setup();
    const names = ["At sign", "Exclamation mark", "Pipe", "Tilde", "Backslash", "Underscore", "Hyphen", "Dollar sign",
      "Ampersand", "Left bracket", "Right bracket", "Left brace", "Right brace", "Backtick"];
    for (const name of names) {
      hold(slash());
      tap(item(name));
      expect(panel(), name).toBeNull();
    }
    expect(sent().join("")).toBe("@!|~\\_-$&[]{}`");
    expect(sent()).toHaveLength(names.length);
    expect(document.activeElement).toBe(capture);
  });

  it("an armed Ctrl or Alt applies to `/` and to the characters, then disarms", () => {
    const { sent } = setup();
    tap(ctrl());
    hold(slash());
    expect(armed(ctrl())).toBe(true);
    tap(item("Backslash"));
    expect(armed(ctrl())).toBe(false);
    tap(alt());
    hold(slash());
    tap(item("Hyphen"));
    expect(armed(alt())).toBe(false);
    tap(ctrl());
    tap(alt());
    hold(slash());
    tap(item("Right bracket"));
    tap(alt());
    tap(slash());
    tap(ctrl());
    tap(slash());
    expect(sent()).toEqual(["\x1c", "\x1b-", "\x1b\x1d", "\x1b/", "/"]);
    expect([armed(ctrl()), armed(alt())]).toEqual([false, false]);
  });
});

describe("the Ctrl panel", () => {
  it("each shortcut sends its control byte, disarms and closes", () => {
    const { sent } = setup();
    for (const letter of ["O", "T", "B", "G", "J", "K", "Y"]) {
      tap(ctrl());
      hold(ctrl());
      tap(item(new RegExp(`^Control ${letter},`)));
      expect(panel(), letter).toBeNull();
      expect(armed(ctrl()), letter).toBe(false);
    }
    expect(sent()).toEqual(["\x0f", "\x14", "\x02", "\x07", "\x0a", "\x0b", "\x19"]);
  });

  it("tmux: the prefix and the key in one send; the prefix changes in the panel and is kept", () => {
    const { sent, unmount } = setup();
    hold(ctrl());
    const radio = (name: string) => screen.getByRole("menuitemradio", { name });
    expect(radio("Ctrl+B").getAttribute("aria-checked")).toBe("true");
    tap(item("tmux: New window"));
    hold(ctrl());
    tap(radio("Ctrl+A"));
    expect(panel()).not.toBeNull();
    expect(radio("Ctrl+A").getAttribute("aria-checked")).toBe("true");
    tap(item("tmux: Split right"));
    expect(sent()).toEqual(["\x02c", "\x01%"]);
    unmount();

    const again = setup();
    hold(ctrl());
    tap(item("tmux: Detach"));
    expect(again.sent()).toEqual(["\x01d"]);
    again.unmount();

    localStorage.setItem(TMUX_PREFIX_KEY, "garbage");
    const broken = setup();
    hold(ctrl());
    tap(item("tmux: Scroll mode"));
    expect(broken.sent()).toEqual(["\x02["]);
  });
});

describe("a panel taller than its room", () => {
  it("fades its last keys while there are more below, not at the end", () => {
    setup();
    const box = { scrollHeight: 480, clientHeight: 220 };
    for (const [name, value] of Object.entries(box)) {
      vi.spyOn(Element.prototype, name as "scrollHeight", "get").mockReturnValue(value);
    }
    try {
      hold(ctrl());
      const scroller = panel()!.firstElementChild as HTMLElement;
      expect(scroller.hasAttribute("data-more")).toBe(true);
      scroller.scrollTop = 260;
      fireEvent.scroll(scroller);
      expect(scroller.hasAttribute("data-more")).toBe(false);
    } finally {
      vi.restoreAllMocks();
    }
  });
});

describe("keyPanelPlacement", () => {
  const host = { left: 12, top: 300, width: 296 }; // a 320px screen
  it("is the row's width on a narrow screen, never past its sides", () => {
    for (const left of [12, 150, 290]) {
      const p = keyPanelPlacement({ left, width: 40 }, host, 340);
      expect([p.left, p.width]).toEqual([0, 296]);
    }
  });
  it("centers on the key where there is room, and stops at the sides", () => {
    const wide = { left: 12, top: 300, width: 700 };
    expect(keyPanelPlacement({ left: 332, width: 40 }, wide, 320)).toEqual({ left: 180, width: 320, origin: 160, room: 284 });
    expect(keyPanelPlacement({ left: 12, width: 40 }, wide, 320).left).toBe(0);
    expect(keyPanelPlacement({ left: 672, width: 40 }, wide, 320).left).toBe(380);
  });
});
