// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { AppleNativeCornersRow, CornerCurveRow, CornerMaskRow } from "./CornerMaskDiagnostics";
import { ThemesPage } from "./ThemesPage";
import { useCornerStore } from "../theme/cornerStore";
import { CORNER_SHAPE_KEY } from "../theme/corners";

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
  useCornerStore.setState({ shape: "round", maskOn: false, appleNativeOn: false, curve: "curve", engine: "plain", saveFailed: false });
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

  it("Apple's own squircles: only on an iPhone that has them; the switch draws with them and back", () => {
    const { rerender } = render(<AppleNativeCornersRow />);
    expect(screen.queryByTestId("server-settings-corner-apple-native")).toBeNull();
    vi.stubGlobal("CSS", { supports: () => true });
    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 27_3 like Mac OS X)", maxTouchPoints: 5 });
    act(() => useCornerStore.getState().setShape("squircle"));
    expect(useCornerStore.getState().engine).not.toBe("native");
    rerender(<AppleNativeCornersRow />);
    act(() => useCornerStore.getState().setAppleNativeOn(true));
    expect(screen.getByTestId("server-settings-corner-apple-native")).toBeTruthy();
    expect(document.documentElement.getAttribute("data-corner-engine")).toBe("native");
    act(() => useCornerStore.getState().setAppleNativeOn(false));
    expect(document.documentElement.getAttribute("data-corner-engine")).toBe("plain");
  });

  it("hidden where the engine draws squircles itself", () => {
    vi.stubGlobal("CSS", { supports: () => true });
    render(<CornerMaskRow />);
    expect(screen.queryByTestId("server-settings-corner-mask")).toBeNull();
  });
});

describe("Diagnostics → Squircle corners (temporary)", () => {
  const root = document.documentElement;
  const now = () => screen.getByTestId("corner-curve-now").textContent ?? "";
  const shapes = () => vi.stubGlobal("CSS", { supports: (p: string) => p === "clip-path" });

  it("Simple, True curve, In between, Stronger: changes it live and says which is on", () => {
    shapes();
    act(() => useCornerStore.getState().setShape("squircle"));
    render(<CornerCurveRow />);
    expect(now()).toContain("On now: True curve (1.6).");
    expect(root.getAttribute("data-corner-curve")).toBe("1.6");
    fireEvent.click(screen.getByTestId("corner-curve-between"));
    expect(now()).toContain("On now: In between (1.8).");
    expect(root.getAttribute("data-corner-curve")).toBe("1.8");
    fireEvent.click(screen.getByTestId("corner-curve-stronger"));
    expect(now()).toContain("On now: Stronger (2).");
    expect(root.getAttribute("data-corner-curve")).toBe("2");
    expect(now()).toContain("Big pictures stay at True curve.");
    fireEvent.click(screen.getByTestId("corner-curve-simple"));
    expect(now()).toContain("On now: Simple.");
    expect(root.hasAttribute("data-corner-curve")).toBe(false);
    expect(root.getAttribute("data-corner-engine")).toBe("plain");
    expect(screen.getByTestId("corner-curve-simple").getAttribute("aria-checked")).toBe("true");
  });

  it("on Round it says to pick Squircle first, and does nothing", () => {
    shapes();
    act(() => useCornerStore.getState().setShape("round"));
    render(<CornerCurveRow />);
    expect(now()).toBe("Pick Squircle first.");
    fireEvent.click(screen.getByTestId("corner-curve-stronger"));
    expect(useCornerStore.getState().curve).toBe("curve");
    expect(root.hasAttribute("data-corner-curve")).toBe(false);
  });

  it("without clip-path: shape() only Simple is there; with corner-shape the row isn't", () => {
    vi.stubGlobal("CSS", { supports: () => false });
    act(() => useCornerStore.getState().setShape("squircle"));
    render(<CornerCurveRow />);
    expect(now()).toContain("On now: Simple. The other two need iOS 18.4.");
    expect(screen.getByTestId("corner-curve-simple").getAttribute("aria-checked")).toBe("true");
    cleanup();
    vi.stubGlobal("CSS", { supports: () => true });
    render(<CornerCurveRow />);
    expect(screen.queryByTestId("server-settings-corner-curve")).toBeNull();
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
