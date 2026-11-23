// @vitest-environment jsdom
// The Thread's reply bar, as K2 desktop's (570a5a2ea0): on the activity
// ear's own edges, the message box's own glass, "Replying to <name>:"
// and the quoted first line in whole words (in the working strip's
// main-line colour), and a named × whose tap target is finger-sized though
// it looks 24px.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  REPLY_CANCEL_HIT_PX,
  REPLY_CANCEL_PX,
  THREAD_REPLY_BAR_GAP,
  THREAD_REPLY_BAR_H,
  ThreadReplyBar,
  fitReplyWords,
} from "./ThreadReplyBar";
import { COMPOSER_DRAWER_INSET_PX, GlassComposer } from "./GlassComposer";
import { STRIP_STEP_INK } from "./ThreadWorkingStrip";
import { PALETTES, themeVars } from "../theme/palettes";
import type { ThreadReplyTarget } from "./threadReply";

afterEach(cleanup);

const TARGET: ThreadReplyTarget = {
  id: "m42",
  seq: 42,
  from: "sales",
  text: "Ship the release notes today\nand the rest tomorrow.",
  part: false,
};

function mount(target: ThreadReplyTarget = TARGET) {
  const onCancel = vi.fn();
  render(<ThreadReplyBar target={target} onCancel={onCancel} />);
  const bar = screen.getByTestId("reply-chip");
  return { bar, onCancel, row: screen.getByTestId("reply-row") };
}

describe("reply bar: words", () => {
  it('"Replying to <name>:" in bold, the first line, and a named ×', () => {
    const { bar } = mount();
    const who = bar.querySelector("[data-reply-chip-who]")!;
    expect(who.textContent).toBe("Replying to sales:");
    expect(who.className).toContain("font-semibold");
    expect(bar.querySelector("[data-reply-chip-text]")!.textContent).toBe("Ship the release notes today");
    expect(bar.getAttribute("role")).toBe("note");
    expect(bar.getAttribute("aria-label")).toBe("Replying to sales: Ship the release notes today");
    const x = screen.getByRole("button", { name: "Cancel the reply" });
    expect(x).toBe(bar.querySelector("[data-testid=reply-chip-cancel]"));
    // The reply glyph leads.
    expect(bar.firstElementChild!.tagName.toLowerCase()).toBe("svg");
  });

  it("a reply to a selection says so; a nameless one says someone", () => {
    mount({ ...TARGET, part: true, text: "the rest tomorrow" });
    expect(screen.getByTestId("reply-chip").querySelector("[data-reply-chip-who]")!.textContent).toBe(
      "Replying to part of sales:"
    );
    cleanup();
    mount({ ...TARGET, from: "  " });
    expect(screen.getByTestId("reply-chip").querySelector("[data-reply-chip-who]")!.textContent).toBe(
      "Replying to someone:"
    );
  });

  it("the first line fits in whole words: the tail goes as a whole phrase, then …", () => {
    const w = (s: string): number => s.length * 7;
    const line = "Ship the release notes today and the rest tomorrow";
    expect(fitReplyWords(line, w(line), w)).toBe(line);
    expect(fitReplyWords(line, 23 * 7 + 3, w)).toBe("Ship the release notes…");
    // Never a cut word, even with room for half of the next one.
    expect(fitReplyWords(line, 26 * 7, w)).toBe("Ship the release notes…");
    // A trailing comma goes with the cut.
    expect(fitReplyWords("Yes, ship it today", 5 * 7, w)).toBe("Yes…");
    // Not even the first word: the ellipsis alone.
    expect(fitReplyWords(line, 3 * 7, w)).toBe("…");
    // Unmeasured (no room known yet): the whole line.
    expect(fitReplyWords(line, 0, w)).toBe(line);
  });
});

describe("reply bar: cancel", () => {
  it("× cancels, and keeps the keyboard up (no blur on press)", () => {
    const { onCancel } = mount();
    const x = screen.getByRole("button", { name: "Cancel the reply" });
    const down = new Event("pointerdown", { bubbles: true, cancelable: true });
    x.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    fireEvent.click(x);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("Esc cancels (a hardware keyboard)", () => {
    const { onCancel } = mount();
    const x = screen.getByRole("button", { name: "Cancel the reply" });
    x.focus();
    fireEvent.keyDown(x, { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("× looks 24px but its tap target is 44 × 44, without growing the 32px bar", () => {
    mount();
    const x = screen.getByRole("button", { name: "Cancel the reply" });
    expect(REPLY_CANCEL_PX).toBe(24);
    expect(REPLY_CANCEL_HIT_PX).toBe(44);
    expect(x.style.width).toBe("44px");
    expect(x.style.height).toBe("44px");
    // 44 − 2·10 = 24 wide in the row; 44 − 2·6 = 32 tall, the bar's height.
    expect(x.style.margin).toBe("-6px -10px");
    const glyph = x.querySelector(".zen-reply-cancel-x") as HTMLElement;
    expect(glyph.getAttribute("aria-hidden")).toBe("true");
    expect(glyph.style.width).toBe("24px");
    expect(glyph.textContent).toBe("×");
  });
});

describe("reply bar: on the ear", () => {
  it("stands on the activity ear's edges, the pill's gap above it", () => {
    const { row } = mount();
    expect(COMPOSER_DRAWER_INSET_PX).toBe(10);
    expect(THREAD_REPLY_BAR_GAP).toBe(8);
    expect(row.style.margin).toBe(`0px ${COMPOSER_DRAWER_INSET_PX}px ${THREAD_REPLY_BAR_GAP}px`);
  });
});

describe("reply bar: the message box's glass", () => {
  it("the box's own tile (no frost), at the pill's height, padding, radius and type", () => {
    const { bar } = mount();
    for (const c of ["k2-tile", "zen-reply-bar", "rounded-full", "text-[13px]"]) {
      expect(bar.classList.contains(c), c).toBe(true);
    }
    // The composer's field wears the same tile class.
    render(<GlassComposer value="" onChange={() => {}} onSubmit={() => {}} canSend sendReady={false} />);
    expect(screen.getByTestId("composer-field").classList.contains("k2-tile")).toBe(true);
    // No Jump pill frost, scrim or blur of its own.
    for (const c of ["zen-glass", "zen-glass-pill", "zen-jump-pill"]) {
      expect(bar.classList.contains(c), c).toBe(false);
    }
    expect(bar.style.backgroundColor).toBe("");
    expect(bar.style.backgroundImage).toBe("");
    expect(THREAD_REPLY_BAR_H).toBe(32);
    expect(bar.style.minHeight).toBe("32px");
    expect(bar.style.padding).toBe("0px 4px 0px 14px");
  });

  it("every word in the working strip's main-line colour: the name in 600, the quote in 400", () => {
    const { bar } = mount();
    expect(STRIP_STEP_INK).toBe("var(--color-text-primary)");
    expect(bar.style.color).toBe(STRIP_STEP_INK);
    const who = bar.querySelector<HTMLElement>("[data-reply-chip-who]")!;
    const text = bar.querySelector<HTMLElement>("[data-reply-chip-text]")!;
    expect(who.className).toContain("font-semibold");
    expect(text.className).toContain("font-normal");
    // Nothing inside picks another colour: the words and × inherit.
    for (const el of Array.from(bar.querySelectorAll<HTMLElement>("*"))) {
      expect(el.getAttribute("style") ?? "").not.toMatch(/color:\s*var\(--(color-text-muted|jump-pill-ink)/);
      expect(el.className.toString()).not.toContain("text-muted");
    }
    expect(screen.getByRole("button", { name: "Cancel the reply" }).style.color).toBe("inherit");
  });

  it("the strip's token resolves to the measured colour in every palette", () => {
    const want: Record<string, string> = {
      obsidian: "rgb(255,255,255)",
      yellow: "rgb(234,230,222)",
      veil: "rgb(0,0,0)",
    };
    const name = /^var\((--[\w-]+)\)$/.exec(STRIP_STEP_INK)![1];
    for (const p of PALETTES) {
      const v = themeVars(p.id, null)[name];
      expect(rgb(v), p.id).toBe(want[p.id]);
    }
  });

  it("index.css: no reduced-transparency or frost rule of its own (the tile is opaque)", async () => {
    // @ts-expect-error Node fs — vitest runtime, not in app tsconfig libs
    const { readFileSync } = await import("fs");
    const css = readFileSync("src/styles/index.css", "utf8") as string;
    expect(css).not.toContain(".zen-glass.zen-reply-bar");
    expect(css).not.toMatch(/\.zen-reply-bar\s*\{[^}]*backdrop-filter/);
  });
});

/** `#rrggbb` → `rgb(r,g,b)`. */
function rgb(hex: string): string {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim());
  if (!m) return hex;
  return `rgb(${m.slice(1).map((h) => parseInt(h, 16)).join(",")})`;
}
