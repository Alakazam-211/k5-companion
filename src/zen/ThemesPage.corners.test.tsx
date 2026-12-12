// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { CornerMaskRow } from "./CornerMaskDiagnostics";
import { ThemesPage } from "./ThemesPage";
import { useCornerStore } from "../theme/cornerStore";
import { CORNER_SHAPE_KEY } from "../theme/corners";

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
  useCornerStore.setState({ shape: "round", maskOn: false, saveFailed: false });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Diagnostics → Squircle by mask (temporary)", () => {
  it("switches the drawn Squircle between Plain and the mask; not on the Themes page", () => {
    vi.stubGlobal("CSS", { supports: (p: string) => p === "-webkit-mask-box-image" });
    useCornerStore.getState().setShape("squircle");
    render(<CornerMaskRow />);
    fireEvent.click(screen.getByRole("switch"));
    expect(document.documentElement.getAttribute("data-corner-engine")).toBe("mask");
    fireEvent.click(screen.getByRole("switch"));
    expect(document.documentElement.getAttribute("data-corner-engine")).toBe("plain");
    cleanup();
    render(<ThemesPage onBack={() => {}} />);
    expect(screen.queryByTestId("server-settings-corner-mask")).toBeNull();
  });

  it("hidden where the engine draws squircles itself", () => {
    vi.stubGlobal("CSS", { supports: () => true });
    render(<CornerMaskRow />);
    expect(screen.queryByTestId("server-settings-corner-mask")).toBeNull();
  });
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
    expect(document.documentElement.getAttribute("data-corner-engine")).toBe("plain");
  });

  it("says so when the pick couldn't be saved", () => {
    useCornerStore.setState({ saveFailed: true });
    render(<ThemesPage onBack={() => {}} />);
    expect(screen.getByTestId("themes-corners").textContent).toContain("Couldn't save");
  });
});
