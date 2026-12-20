// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";

vi.mock("../lib/push", () => ({
  pushAvailability: vi.fn(async () => ({ available: true, platform: "apns" })),
  getPushEnabled: vi.fn(async () => false),
  setPushEnabled: vi.fn(async () => undefined),
  registerAllSignedIn: vi.fn(async () => undefined),
  unregisterAll: vi.fn(async () => undefined),
}));

vi.mock("../lib/about", () => ({
  ABOUT: { app: "K5", version: "9.8.7", engine: "Tauri v2", terminal: "Kessel" },
}));

import {
  registerAllSignedIn,
  getPushEnabled,
  pushAvailability,
  setPushEnabled,
  unregisterAll,
} from "../lib/push";
import { handleAndroidBack, pushBackLayer } from "../lib/androidBack";
import { edgeSwipe, settleSwipe, swipeTakesTouch } from "../test/edgeSwipe";
import { useServersStore } from "../stores/servers";
import { Switch, ZenSettings } from "./ZenSettings";
import { MULTI_SERVER_KEY, readMultiServer, useMultiServerPrefs } from "./multi/prefs";
import { RECENT_FIRST_KEY, useRecentFirstStore } from "./recentFirst";
import { BADGE_TICKETS_KEY, useBadgeTicketsStore } from "./badgeTickets";
import {
  ZEN_FONT_ATTR,
  ZEN_FONT_STORAGE_KEY,
  ZEN_TEXT_SCALE_VAR,
  ZEN_TEXT_SIZE_STORAGE_KEY,
  initZenFont,
  useZenFontStore,
} from "./zenFont";

const SERVER = {
  id: "s1",
  nickname: "test",
  url: "https://example.k2.dev",
  username: "u",
  rememberPassword: false,
};

function Where() {
  return <span data-testid="where">{useLocation().pathname}</span>;
}

function mount(onClose = vi.fn()) {
  render(
    <MemoryRouter initialEntries={["/zen"]}>
      <Routes>
        <Route path="/zen" element={<ZenSettings onClose={onClose} />} />
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>
  );
  return onClose;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(pushAvailability).mockResolvedValue({ available: true, platform: "apns" });
  vi.mocked(getPushEnabled).mockResolvedValue(false);
  useServersStore.setState({
    servers: [SERVER],
    activeServerId: "s1",
    hydrated: true,
    tokens: { s1: "t" },
  });
  localStorage.clear();
  useZenFontStore.setState({ font: "system", textSize: "default" });
  document.documentElement.removeAttribute(ZEN_FONT_ATTR);
  document.documentElement.style.removeProperty(ZEN_TEXT_SCALE_VAR);
});

afterEach(cleanup);

describe("ZenSettings", () => {
  it("Lists: 'Recent agents first' is off by default and saved on this phone only", () => {
    useRecentFirstStore.getState().reload();
    mount();
    const group = within(screen.getByTestId("settings-lists"));
    expect(group.getByText("Lists")).not.toBeNull();
    const sw = screen.getByRole("switch", { name: "Recent agents first" });
    expect(sw.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(sw);
    expect(sw.getAttribute("aria-checked")).toBe("true");
    expect(localStorage.getItem(RECENT_FIRST_KEY)).toBe("1");
    expect(useRecentFirstStore.getState().on).toBe(true);
    fireEvent.click(sw);
    expect(localStorage.getItem(RECENT_FIRST_KEY)).toBe("0");
  });

  it("Experimental: 'Show agents from all servers' is on by default (nothing stored)", () => {
    expect(localStorage.getItem(MULTI_SERVER_KEY)).toBe(null);
    expect(readMultiServer()).toBe(true);
    useMultiServerPrefs.setState({ multiServer: readMultiServer() });
    mount();
    const group = within(screen.getByTestId("settings-experimental"));
    expect(group.getByText("Experimental")).not.toBeNull();
    const sw = screen.getByRole("switch", { name: "Show agents from all servers" });
    expect(sw.getAttribute("aria-checked")).toBe("true");
  });

  it("Experimental: an explicit off persists as \"0\" and reads back off; on persists as \"1\"", () => {
    useMultiServerPrefs.setState({ multiServer: readMultiServer() });
    mount();
    const sw = screen.getByRole("switch", { name: "Show agents from all servers" });
    fireEvent.click(sw);
    expect(sw.getAttribute("aria-checked")).toBe("false");
    expect(localStorage.getItem(MULTI_SERVER_KEY)).toBe("0");
    expect(useMultiServerPrefs.getState().multiServer).toBe(false);
    // A relaunch reads the stored "0": still off, not the default.
    expect(readMultiServer()).toBe(false);
    fireEvent.click(sw);
    expect(sw.getAttribute("aria-checked")).toBe("true");
    expect(localStorage.getItem(MULTI_SERVER_KEY)).toBe("1");
    expect(readMultiServer()).toBe(true);
  });

  it("renders Notifications, Appearance and About in glass cards, no Leave Zen Mode", async () => {
    mount();
    expect(screen.getByTestId("overlay-settings")).not.toBeNull();
    expect(screen.getByRole("heading", { name: "Settings" })).not.toBeNull();
    for (const id of ["settings-notifications", "settings-appearance", "settings-about"]) {
      expect(screen.getByTestId(id).querySelector(".k2-tile")).not.toBeNull();
    }
    expect(within(screen.getByTestId("settings-notifications")).getByText("Notifications")).not.toBeNull();
    expect(screen.getByTestId("settings-scroll").className).toMatch(/overflow-y-auto/);
    expect(screen.getByRole("button", { name: "Back" }).className).toMatch(/zen-glass-pill/);
    // The pre-Zen UI is gone (4.1.0): nothing to leave to.
    expect(screen.queryByRole("button", { name: "Leave Zen Mode" })).toBeNull();
    expect(screen.queryByText(/Terminal view/)).toBeNull();
    await waitFor(() =>
      expect(screen.getByRole("switch", { name: "Push Notifications" }).hasAttribute("disabled")).toBe(false)
    );
  });

  it("About shows App K5, the shared version and engine", () => {
    mount();
    const about = within(screen.getByTestId("settings-about"));
    expect(about.getByText("App").nextElementSibling?.textContent).toBe("K5");
    expect(about.getByText("Version").nextElementSibling?.textContent).toBe("9.8.7");
    expect(about.getByText("Engine").nextElementSibling?.textContent).toBe("Tauri v2");
    expect(about.getByText("Terminal").nextElementSibling?.textContent).toBe("Kessel");
    expect(screen.getByTestId("overlay-settings").textContent).not.toMatch(/K2SO/);
  });

  it("push switch reflects the stored state", async () => {
    vi.mocked(getPushEnabled).mockResolvedValue(true);
    mount();
    await waitFor(() =>
      expect(screen.getByRole("switch", { name: "Push Notifications" }).getAttribute("aria-checked")).toBe("true")
    );
  });

  it("toggle ON: setPushEnabled(true) then register on every signed-in server", async () => {
    let finish!: () => void;
    vi.mocked(registerAllSignedIn).mockImplementation(
      () => new Promise<void>((r) => (finish = r))
    );
    mount();
    const sw = screen.getByRole("switch", { name: "Push Notifications" });
    await waitFor(() => expect(sw.hasAttribute("disabled")).toBe(false));
    fireEvent.click(sw);
    expect(sw.getAttribute("aria-checked")).toBe("true");
    await waitFor(() => expect(registerAllSignedIn).toHaveBeenCalled());
    expect(setPushEnabled).toHaveBeenCalledWith(true);
    // In flight: disabled with a spinner.
    expect(sw.hasAttribute("disabled")).toBe(true);
    expect(screen.getByTestId("push-pending")).not.toBeNull();
    await act(async () => finish());
    await waitFor(() => expect(sw.hasAttribute("disabled")).toBe(false));
    expect(screen.queryByTestId("push-pending")).toBeNull();
    expect(unregisterAll).not.toHaveBeenCalled();
  });

  it("toggle OFF runs setPushEnabled(false) then unregisterAll", async () => {
    vi.mocked(getPushEnabled).mockResolvedValue(true);
    mount();
    const sw = screen.getByRole("switch", { name: "Push Notifications" });
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("true"));
    fireEvent.click(sw);
    await waitFor(() => expect(unregisterAll).toHaveBeenCalled());
    expect(setPushEnabled).toHaveBeenCalledWith(false);
    expect(sw.getAttribute("aria-checked")).toBe("false");
    expect(registerAllSignedIn).not.toHaveBeenCalled();
  });

  it("dormant build: switch disabled with the old page's Unavailable text", async () => {
    vi.mocked(pushAvailability).mockResolvedValue({
      available: false,
      platform: "ios",
      reason: "no aps-environment",
    });
    mount();
    await waitFor(() =>
      expect(screen.getByTestId("push-unavailable").textContent).toBe("Unavailable: no aps-environment")
    );
    const sw = screen.getByRole("switch", { name: "Push Notifications" });
    expect(sw.hasAttribute("disabled")).toBe(true);
    fireEvent.click(sw);
    expect(setPushEnabled).not.toHaveBeenCalled();
  });

  it("dormant build without a reason says Not available in this build", async () => {
    vi.mocked(pushAvailability).mockResolvedValue({ available: false, platform: "ios" });
    mount();
    await waitFor(() =>
      expect(screen.getByTestId("push-unavailable").textContent).toBe("Not available in this build")
    );
  });

  it("Done closes the sheet without navigating", () => {
    const onClose = mount();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("where")).toBeNull();
  });

  it("font control persists the choice and stamps <html>", () => {
    mount();
    const system = screen.getByRole("radio", { name: "System" });
    const meslo = screen.getByRole("radio", { name: "Meslo Nerd Font" });
    expect(system.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(meslo);
    expect(meslo.getAttribute("aria-checked")).toBe("true");
    expect(localStorage.getItem(ZEN_FONT_STORAGE_KEY)).toBe("meslo");
    expect(document.documentElement.getAttribute(ZEN_FONT_ATTR)).toBe("meslo");
    fireEvent.click(system);
    expect(localStorage.getItem(ZEN_FONT_STORAGE_KEY)).toBe("system");
    expect(document.documentElement.hasAttribute(ZEN_FONT_ATTR)).toBe(false);
  });

  it("Text Size slider sits under Font with 3 stops: Small / Default / Large", () => {
    mount();
    const appearance = screen.getByTestId("settings-appearance");
    const fontRow = screen.getByTestId("font-segments");
    const row = within(appearance).getByTestId("text-size-row");
    // Below the Font control.
    expect(fontRow.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const slider = screen.getByRole("slider", { name: "Text Size" }) as HTMLInputElement;
    expect(slider.type).toBe("range");
    expect(slider.min).toBe("0");
    expect(slider.max).toBe("2");
    expect(slider.step).toBe("1");
    expect(slider.value).toBe("1");
    expect(slider.getAttribute("aria-valuetext")).toBe("Default");
    expect(within(row).getAllByTestId("text-size-tick")).toHaveLength(3);
    expect(within(row).getByTestId("text-size-track").className).toMatch(/zen-glass/);
    expect(within(row).getByTestId("text-size-value").textContent).toBe("Default");
  });

  it("Text Size persists and sets --zen-text-scale to 0.9 / 1 / 1.15", () => {
    mount();
    const slider = screen.getByRole("slider", { name: "Text Size" });
    const root = document.documentElement;
    for (const [v, size, label, scale] of [
      ["0", "small", "Small", "0.9"],
      ["2", "large", "Large", "1.15"],
      ["1", "default", "Default", "1"],
    ] as const) {
      fireEvent.change(slider, { target: { value: v } });
      expect(localStorage.getItem(ZEN_TEXT_SIZE_STORAGE_KEY)).toBe(size);
      expect(root.style.getPropertyValue(ZEN_TEXT_SCALE_VAR)).toBe(scale);
      expect(slider.getAttribute("aria-valuetext")).toBe(label);
      expect(screen.getByTestId("text-size-value").textContent).toBe(label);
    }
  });

  it("Text Size restores on load", () => {
    localStorage.setItem(ZEN_TEXT_SIZE_STORAGE_KEY, "large");
    initZenFont();
    expect(document.documentElement.style.getPropertyValue(ZEN_TEXT_SCALE_VAR)).toBe("1.15");
    mount();
    const slider = screen.getByRole("slider", { name: "Text Size" }) as HTMLInputElement;
    expect(slider.value).toBe("2");
    expect(slider.getAttribute("aria-valuetext")).toBe("Large");
  });
});

describe("Switch", () => {
  it("guard: the knob is placed from the track's middle, 2px from every side on and off, whatever the border", () => {
    const { rerender } = render(<Switch on={false} disabled={false} onToggle={() => {}} labelledBy="x" testId="s" />);
    const track = () => screen.getByTestId("push-switch-track");
    const knob = () => track().firstElementChild as HTMLElement;
    const at = (edge: number, x: number) => edge / 2 - 13.5 + x;
    for (const [on, x] of [[false, -10], [true, 10]] as const) {
      rerender(<Switch on={on} disabled={false} onToggle={() => {}} labelledBy="x" testId="s" />);
      expect([track().style.width, track().style.height, knob().style.width, knob().style.height]).toEqual(["51px", "31px", "27px", "27px"]);
      expect([knob().style.left, knob().style.top, knob().style.margin]).toEqual(["50%", "50%", "-13.5px 0px 0px -13.5px"]);
      expect(knob().style.transform).toBe(`translateX(${x}px)`);
      // Only off, and only on a light palette (index.css), has it a rim.
      expect(knob().style.border).toBe(on ? "1px solid transparent" : "1px solid var(--switch-knob-edge)");
      expect(track().classList.contains("k2-switch-off")).toBe(!on);
      expect(at(31, 0)).toBe(2);
      expect(on ? 51 - at(51, x) - 27 : at(51, x)).toBe(2);
    }
  });
});

describe("ZenSettings — Android Back", () => {
  it("Back is Done while open; nothing is claimed once it closes", () => {
    const onClose = mount();
    act(() => {
      expect(handleAndroidBack()).toBe(true);
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    cleanup();
    expect(handleAndroidBack()).toBe(false);
  });

  it("About opens the Acknowledgements, and Back returns", async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, text: async () => "Meslo notice" }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      render(<ZenSettings onClose={() => {}} />);
      fireEvent.click(screen.getByTestId("settings-acknowledgements"));
      await waitFor(() => expect(screen.getByTestId("acknowledgements-text").textContent).toBe("Meslo notice"));
      expect(fetchMock).toHaveBeenCalledWith("/acknowledgements.txt");
      fireEvent.click(within(screen.getByTestId("acknowledgements-page")).getByRole("button", { name: "Back" }));
      expect(screen.queryByTestId("acknowledgements-page")).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("Settings left-edge swipe", () => {
  it("goes back like the back chevron", async () => {
    const onClose = vi.fn();
    render(<ZenSettings onClose={onClose} />);
    edgeSwipe(screen.getByTestId("overlay-settings"));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it("arms only at the left edge", async () => {
    const onClose = vi.fn();
    render(<ZenSettings onClose={onClose} />);
    expect(swipeTakesTouch(screen.getByTestId("overlay-settings"), 120)).toBe(false);
    edgeSwipe(screen.getByTestId("overlay-settings"), 120);
    await settleSwipe();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("the text-size slider keeps its drag, even from the edge", async () => {
    const onClose = vi.fn();
    render(<ZenSettings onClose={onClose} />);
    const slider = screen.getByTestId("text-size-slider");
    expect(swipeTakesTouch(slider, 5)).toBe(false);
    edgeSwipe(slider, 5);
    await settleSwipe();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId("overlay-settings").style.transform).toBe("");
    // The page itself still swipes.
    expect(swipeTakesTouch(screen.getByTestId("settings-scroll"), 5)).toBe(true);
  });

  it("Themes swipes back to Settings only (one level); Settings stays still", async () => {
    const onClose = vi.fn();
    render(<ZenSettings onClose={onClose} />);
    fireEvent.click(screen.getByTestId("settings-themes"));
    edgeSwipe(screen.getByTestId("themes-page"));
    await waitFor(() => expect(screen.queryByTestId("themes-page")).toBeNull());
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId("overlay-settings").style.transform).toBe("");
    // Settings is on top again: its own swipe works.
    edgeSwipe(screen.getByTestId("overlay-settings"));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it("Acknowledgements swipes back to Settings only", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, text: async () => "Meslo notice" })));
    try {
      const onClose = vi.fn();
      render(<ZenSettings onClose={onClose} />);
      fireEvent.click(screen.getByTestId("settings-acknowledgements"));
      await waitFor(() => expect(screen.getByTestId("acknowledgements-text").textContent).toBe("Meslo notice"));
      edgeSwipe(screen.getByTestId("acknowledgements-text"));
      await waitFor(() => expect(screen.queryByTestId("acknowledgements-page")).toBeNull());
      await settleSwipe();
      expect(onClose).not.toHaveBeenCalled();
      expect(screen.getByTestId("overlay-settings")).not.toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("does nothing while another layer is on top", async () => {
    const onClose = vi.fn();
    render(<ZenSettings onClose={onClose} />);
    const layer = pushBackLayer(() => {});
    try {
      expect(swipeTakesTouch(screen.getByTestId("overlay-settings"))).toBe(false);
      edgeSwipe(screen.getByTestId("overlay-settings"));
      await settleSwipe();
      expect(onClose).not.toHaveBeenCalled();
    } finally {
      layer.remove();
    }
  });
});

describe("tickets on the app icon's count (Notifications)", () => {
  beforeEach(() => {
    useBadgeTicketsStore.setState({ include: false, onlyMine: false });
  });

  it("is off by default, and the second switch shows only while it is on", () => {
    mount();
    const group = screen.getByTestId("settings-notifications");
    const include = within(group).getByRole("switch", { name: "Include tickets in the app icon's count" });
    expect(include.getAttribute("aria-checked")).toBe("false");
    expect(within(group).queryByRole("switch", { name: "Only tickets assigned to me" })).toBeNull();
    expect(within(group).getByText(/Tickets waiting on an answer are left out unless you include them/)).not.toBeNull();

    fireEvent.click(include);
    expect(include.getAttribute("aria-checked")).toBe("true");
    const mine = within(group).getByRole("switch", { name: "Only tickets assigned to me" });
    expect(mine.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(mine);
    expect(mine.getAttribute("aria-checked")).toBe("true");
    expect(JSON.parse(localStorage.getItem(BADGE_TICKETS_KEY)!)).toEqual({ include: true, onlyMine: true });

    // Off again: the second switch goes, and keeps its choice for next time.
    fireEvent.click(include);
    expect(within(group).queryByRole("switch", { name: "Only tickets assigned to me" })).toBeNull();
    expect(JSON.parse(localStorage.getItem(BADGE_TICKETS_KEY)!)).toEqual({ include: false, onlyMine: true });
  });
});
