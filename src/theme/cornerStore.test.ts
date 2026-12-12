// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CORNER_SHAPE_KEY } from "./corners";
import { useCornerStore } from "./cornerStore";

const html = () => document.documentElement;

beforeEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  html().removeAttribute("data-corners");
  useCornerStore.setState({ shape: "round", saveFailed: false });
});

describe("cornerStore", () => {
  it("starts Round; picking Squircle saves it and stamps <html>", () => {
    expect(useCornerStore.getState().shape).toBe("round");
    useCornerStore.getState().setShape("squircle");
    expect(useCornerStore.getState().shape).toBe("squircle");
    expect(localStorage.getItem(CORNER_SHAPE_KEY)).toBe("squircle");
    // jsdom draws neither path, so what's stamped is Round.
    expect(html().getAttribute("data-corners")).toBe(useCornerStore.getState().engine ? "squircle" : "round");
    useCornerStore.getState().setShape("round");
    expect(localStorage.getItem(CORNER_SHAPE_KEY)).toBeNull();
    expect(html().getAttribute("data-corners")).toBe("round");
  });

  it("a pick that can't be saved still applies, and says so", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    useCornerStore.getState().setShape("squircle");
    expect(useCornerStore.getState().shape).toBe("squircle");
    expect(useCornerStore.getState().saveFailed).toBe(true);
  });
});
