// @vitest-environment jsdom
// The merged layer must find its header on the first mount: a parent's
// ref is not attached yet when a child's layout effect runs (the bug that
// kept 4.1.0 build 202610221908 from merging).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { useRef } from "react";

vi.mock("./glassMerge", async (orig) => ({
  ...(await orig<typeof import("./glassMerge")>()),
  renderGlassMasks: vi.fn(() => ({ fill: "data:fill", rim: "data:rim" })),
}));

import { GLASS_MERGED_ATTR, HeaderGlass, __clearGlassMaskCacheForTests } from "./HeaderGlass";
import { renderGlassMasks, type GlassShape } from "./glassMerge";
import { applyCorners } from "../theme/corners";

function Header() {
  const ref = useRef<HTMLDivElement>(null);
  return (
    <div ref={ref} data-testid="host">
      <HeaderGlass />
      <button data-glass-shape="button">b</button>
      <span data-glass-shape="pill">name</span>
    </div>
  );
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "setTimeout", "clearTimeout"] });
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
  // jsdom lays nothing out: give every box a size.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
    left: 0, top: 0, width: 100, height: 40, right: 100, bottom: 40, x: 0, y: 0, toJSON() {},
  } as DOMRect);
});
afterEach(() => {
  cleanup();
  applyCorners("round");
  vi.mocked(renderGlassMasks).mockClear();
  __clearGlassMaskCacheForTests();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("HeaderGlass", () => {
  it("merges on the first mount: the host is its own parent", () => {
    render(<Header />);
    act(() => {
      vi.advanceTimersByTime(32);
    });
    expect(screen.getByTestId("host").hasAttribute(GLASS_MERGED_ATTR)).toBe(true);
    expect(screen.getByTestId("header-glass-fill").style.webkitMaskImage).toContain("data:fill");
  });

  const frame = () =>
    act(() => {
      vi.advanceTimersByTime(32);
    });
  /** The pieces of the last drawing: the buttons, then the pill. */
  const drawn = (): (GlassShape | null)[] => {
    const call = vi.mocked(renderGlassMasks).mock.lastCall!;
    return [...call[3], call[4]];
  };

  it("Round: plain round pieces, and nothing written on them", () => {
    applyCorners("round");
    render(<Header />);
    frame();
    for (const s of drawn()) expect(s).toEqual({ cx: 50, cy: 20, hx: 50, hy: 20, r: 20 });
    expect(screen.getByText("b").getAttribute("style")).toBeNull();
    expect(screen.getByText("name").getAttribute("style")).toBeNull();
  });

  it.each([
    ["curve", 1.6],
    ["plain", 1.6],
    ["native", 1.6],
  ] as const)("Squircle (%s): every piece has the true curve, and its height for its own corner", (engine, strength) => {
    applyCorners("squircle", undefined, engine);
    render(<Header />);
    frame();
    for (const s of drawn()) expect(s?.strength).toBe(strength);
    expect(screen.getByText("b").style.getPropertyValue("--k2-glass-h")).toBe("40px");
    expect(screen.getByText("name").style.getPropertyValue("--k2-glass-h")).toBe("40px");
  });

  it("draws again when Corner shape changes, and only then", async () => {
    render(<Header />);
    frame();
    expect(renderGlassMasks).toHaveBeenCalledTimes(1);
    await act(async () => applyCorners("squircle", undefined, "curve"));
    frame();
    expect(renderGlassMasks).toHaveBeenCalledTimes(2);
    expect(drawn()[0]?.strength).toBe(1.6);
    // Its own writes on the pieces ask for nothing more.
    await act(async () => undefined);
    frame();
    expect(renderGlassMasks).toHaveBeenCalledTimes(2);
  });

  const sized = (width: number) =>
    vi.mocked(Element.prototype.getBoundingClientRect).mockReturnValue({
      left: 0, top: 0, width, height: 40, right: width, bottom: 40, x: 0, y: 0, toJSON() {},
    } as DOMRect);

  it("a chat opened again reuses its masks: nothing drawn, the same images", () => {
    const first = render(<Header />);
    frame();
    const fill = screen.getByTestId("header-glass-fill").style.webkitMaskImage;
    const rim = screen.getByTestId("header-glass-rim").style.webkitMaskImage;
    first.unmount();
    render(<Header />);
    frame();
    expect(renderGlassMasks).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("header-glass-fill").style.webkitMaskImage).toBe(fill);
    expect(screen.getByTestId("header-glass-rim").style.webkitMaskImage).toBe(rim);
  });

  it("keeps the last 4 drawings; a fifth pushes out the least recently used", () => {
    const open = (width: number) => {
      sized(width);
      const r = render(<Header />);
      frame();
      r.unmount();
    };
    for (const w of [100, 101, 102, 103]) open(w);
    expect(renderGlassMasks).toHaveBeenCalledTimes(4);
    // 100 used again: now the most recent, so 101 is the one to go.
    open(100);
    expect(renderGlassMasks).toHaveBeenCalledTimes(4);
    open(104);
    expect(renderGlassMasks).toHaveBeenCalledTimes(5);
    open(100);
    expect(renderGlassMasks).toHaveBeenCalledTimes(5);
    open(101);
    expect(renderGlassMasks).toHaveBeenCalledTimes(6);
  });

  it("another palette is another drawing", () => {
    const first = render(<Header />);
    frame();
    first.unmount();
    document.documentElement.setAttribute("data-scheme", "light");
    try {
      render(<Header />);
      frame();
      expect(renderGlassMasks).toHaveBeenCalledTimes(2);
      expect(vi.mocked(renderGlassMasks).mock.lastCall![6]).toBe("light");
    } finally {
      document.documentElement.removeAttribute("data-scheme");
    }
  });

  it("guard: the pieces' own corners change only under a Squircle engine", async () => {
    // @ts-expect-error Node fs — vitest runtime, not in app tsconfig libs
    const { readFileSync } = await import("fs");
    const indexCss = readFileSync("src/styles/index.css", "utf8") as string;
    const rules = [...indexCss.matchAll(/([^{}]*\[data-glass-shape\][^{}]*)\{([^}]*)\}/g)];
    const corners = rules.filter(([, , body]) => /corner-shape|--radius-/.test(body));
    expect(corners).toHaveLength(2);
    for (const [, selector] of corners) expect(selector).toContain("data-corner-engine=");
  });
});
