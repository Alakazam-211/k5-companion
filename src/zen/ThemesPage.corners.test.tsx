// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ThemesPage } from "./ThemesPage";
import { useCornerStore } from "../theme/cornerStore";
import { CORNER_SHAPE_KEY } from "../theme/corners";

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
  useCornerStore.setState({ shape: "round", engine: "mask", saveFailed: false });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Settings → Themes → Corner shape", () => {
  it("Round | Squircle, Round picked by default, under the palettes", () => {
    render(<ThemesPage onBack={() => {}} />);
    const group = screen.getByTestId("themes-corners");
    expect(group.textContent).toContain("Corner shape");
    expect(screen.getByTestId("corner-shape-round").textContent).toBe("Round");
    expect(screen.getByTestId("corner-shape-squircle").textContent).toBe("Squircle");
    expect(screen.getByTestId("corner-shape-round").getAttribute("aria-checked")).toBe("true");
    // After the palette and accent groups.
    const order = Array.from(document.querySelectorAll("section[data-testid]")).map((s) => s.getAttribute("data-testid"));
    expect(order.indexOf("themes-corners")).toBeGreaterThan(order.indexOf("themes-dark"));
  });

  it("picking Squircle applies and saves it on this device", () => {
    render(<ThemesPage onBack={() => {}} />);
    fireEvent.click(screen.getByTestId("corner-shape-squircle"));
    expect(screen.getByTestId("corner-shape-squircle").getAttribute("aria-checked")).toBe("true");
    expect(localStorage.getItem(CORNER_SHAPE_KEY)).toBe("squircle");
    expect(document.documentElement.getAttribute("data-corners")).toBe("squircle");
    expect(document.documentElement.getAttribute("data-corner-engine")).toBe("mask");
  });

  it("hidden where this engine can't draw a squircle", () => {
    useCornerStore.setState({ engine: null });
    render(<ThemesPage onBack={() => {}} />);
    expect(screen.queryByTestId("themes-corners")).toBeNull();
  });

  it("says so when the pick couldn't be saved", () => {
    useCornerStore.setState({ saveFailed: true });
    render(<ThemesPage onBack={() => {}} />);
    expect(screen.getByTestId("themes-corners").textContent).toContain("Couldn't save");
  });
});
