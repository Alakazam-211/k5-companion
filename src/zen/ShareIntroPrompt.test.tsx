// @vitest-environment jsdom
// The one-time "Share to K5 from any app?" card: who sees it, once, what its
// buttons do, and the Settings row that opens it again (lib/shareIntro.ts,
// zen/ShareIntroPrompt.tsx, zen/ShareIntroSheet.tsx). The native call is
// mocked at @tauri-apps/api/core.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

const core = vi.hoisted(() => ({
  invoke: vi.fn(async (..._args: unknown[]) => ({ ok: true }) as unknown),
  isTauri: vi.fn(() => true),
}));
vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  invoke: core.invoke,
  isTauri: core.isTauri,
}));

vi.mock("../lib/push", () => ({
  pushAvailability: vi.fn(async () => ({ available: true, platform: "apns" })),
  getPushEnabled: vi.fn(async () => false),
  setPushEnabled: vi.fn(async () => undefined),
  registerAllSignedIn: vi.fn(async () => undefined),
  unregisterAll: vi.fn(async () => undefined),
}));

const calls = vi.hoisted(() => ({
  voice: { phase: "idle" as string },
  dm: { rings: [] as unknown[], active: null as unknown },
}));
vi.mock("./voice/voiceCall", () => ({ useVoiceCall: { getState: () => calls.voice } }));
vi.mock("./calls/dmCall", () => ({ useDmCalls: { getState: () => calls.dm } }));

import {
  SHARE_INTRO_KEY,
  appVersionAtLeast,
  isIosApp,
  resetShareIntroSessionForTests,
  shouldShowShareIntro,
} from "../lib/shareIntro";
import { useServersStore } from "../stores/servers";
import { ShareIntroHost, shareIntroBlocked } from "./ShareIntroPrompt";
import { SHARE_INTRO_COPY } from "./ShareIntroSheet";
import { ZenSettings } from "./ZenSettings";
import { useCallScreen } from "./voice/callScreen";

const IPHONE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";
const ANDROID_UA =
  "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36";

const SERVER = { id: "s1", nickname: "test", url: "https://example.k2.dev", username: "u", rememberPassword: false };

const mount = (props: { ios?: boolean; version?: string } = {}) =>
  render(<ShareIntroHost delayMs={0} retryMs={10} ios={props.ios ?? true} version={props.version ?? "4.3.2"} />);
const flag = () => {
  const raw = localStorage.getItem(SHARE_INTRO_KEY);
  return raw ? (JSON.parse(raw) as { outcome: string }) : null;
};
const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 80)));
const settingsCalls = () => core.invoke.mock.calls.filter((c) => (c[1] as { op?: string } | undefined)?.op === "openAppSettings");

beforeEach(() => {
  localStorage.clear();
  resetShareIntroSessionForTests();
  vi.clearAllMocks();
  core.invoke.mockResolvedValue({ ok: true });
  core.isTauri.mockReturnValue(true);
  calls.voice.phase = "idle";
  calls.dm = { rings: [], active: null };
  useCallScreen.setState({ open: false });
  useServersStore.setState({ servers: [SERVER], activeServerId: "s1", hydrated: true, tokens: { s1: "t" } });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("share intro card", () => {
  it("shows once on iOS at 4.3.2 with the copy, steps and both buttons", async () => {
    mount();
    const sheet = await screen.findByTestId("share-intro");
    expect(sheet.textContent).toContain("Share to K5 from any app?");
    expect(screen.getByTestId("share-intro-body").textContent).toBe(SHARE_INTRO_COPY.body);
    const steps = screen.getByTestId("share-intro-steps").querySelectorAll("li");
    expect(Array.from(steps).map((li) => li.textContent)).toEqual([...SHARE_INTRO_COPY.steps]);
    expect(screen.getByTestId("share-intro-yes").textContent).toBe("Yes, open Settings");
    expect(screen.getByTestId("share-intro-no").textContent).toBe("Not now");
    expect(sheet.textContent).not.toMatch(/K2SO/);
    // Nothing opens until the yes.
    expect(settingsCalls()).toHaveLength(0);
    // Not twice in one session, even before an answer.
    cleanup();
    mount();
    await settle();
    expect(screen.queryByTestId("share-intro")).toBeNull();
  });

  it("shows on later versions too, not before 4.3.2", () => {
    expect(shouldShowShareIntro({ ios: true, version: "4.4.0" })).toBe(true);
    expect(shouldShowShareIntro({ ios: true, version: "4.3.1" })).toBe(false);
    expect(appVersionAtLeast("4.10.0", "4.3.2")).toBe(true);
    expect(appVersionAtLeast("junk", "4.3.2")).toBe(false);
  });

  it("never on Android", async () => {
    vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue(ANDROID_UA);
    expect(isIosApp()).toBe(false);
    expect(shouldShowShareIntro({ version: "4.3.2" })).toBe(false);
    mount({ ios: false });
    await settle();
    expect(screen.queryByTestId("share-intro")).toBeNull();
    expect(flag()).toBeNull();
  });

  it("never on desktop or in a browser (not the iOS app)", () => {
    vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue(IPHONE_UA);
    core.isTauri.mockReturnValue(false);
    expect(isIosApp()).toBe(false);
    core.isTauri.mockReturnValue(true);
    expect(isIosApp()).toBe(true);
  });

  it("Not now: closes, sets the flag, and never shows again", async () => {
    mount();
    fireEvent.click(await screen.findByTestId("share-intro-no"));
    expect(screen.queryByTestId("share-intro")).toBeNull();
    expect(flag()?.outcome).toBe("notNow");
    expect(settingsCalls()).toHaveLength(0);
    cleanup();
    resetShareIntroSessionForTests(); // a later launch
    mount();
    await settle();
    expect(screen.queryByTestId("share-intro")).toBeNull();
  });

  it("Yes, open Settings: opens K2's page in iOS Settings, sets the flag, never shows again", async () => {
    mount();
    fireEvent.click(await screen.findByTestId("share-intro-yes"));
    expect(screen.queryByTestId("share-intro")).toBeNull();
    await waitFor(() => expect(settingsCalls()).toHaveLength(1));
    expect(core.invoke).toHaveBeenCalledWith("plugin:k2-push|notification_op", { op: "openAppSettings" });
    expect(flag()?.outcome).toBe("settings");
    cleanup();
    resetShareIntroSessionForTests();
    mount();
    await settle();
    expect(screen.queryByTestId("share-intro")).toBeNull();
  });

  it("storage unavailable: shows once in the session, not again", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("no storage");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("no storage");
    });
    mount();
    fireEvent.click(await screen.findByTestId("share-intro-no"));
    cleanup();
    mount();
    await settle();
    expect(screen.queryByTestId("share-intro")).toBeNull();
  });

  it("waits while a call, another sheet or the sign-in screen is up", async () => {
    let busy = true;
    render(<ShareIntroHost delayMs={0} retryMs={10} ios version="4.3.2" blocked={() => busy} />);
    await settle();
    expect(screen.queryByTestId("share-intro")).toBeNull();
    busy = false;
    expect(await screen.findByTestId("share-intro")).not.toBeNull();
  });

  it("blocked: sign-in screen, no signed-in server, a call, another dialog", () => {
    expect(shareIntroBlocked()).toBe(false);
    const add = document.createElement("div");
    add.setAttribute("data-testid", "overlay-add-server");
    document.body.appendChild(add);
    expect(shareIntroBlocked()).toBe(true);
    add.remove();
    useServersStore.setState({ tokens: {} });
    expect(shareIntroBlocked()).toBe(true);
    useServersStore.setState({ tokens: { s1: "t" } });
    calls.voice.phase = "connected";
    expect(shareIntroBlocked()).toBe(true);
    calls.voice.phase = "idle";
    const dlg = document.createElement("div");
    dlg.setAttribute("role", "dialog");
    document.body.appendChild(dlg);
    expect(shareIntroBlocked()).toBe(true);
    dlg.remove();
    expect(shareIntroBlocked()).toBe(false);
  });
});

describe("Settings → Share from other apps", () => {
  const mountSettings = () =>
    render(
      <MemoryRouter initialEntries={["/zen"]}>
        <ZenSettings onClose={vi.fn()} />
      </MemoryRouter>
    );

  it("iOS: the row reopens the card after it was answered, and its yes opens Settings", async () => {
    vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue(IPHONE_UA);
    localStorage.setItem(SHARE_INTRO_KEY, JSON.stringify({ outcome: "notNow", at: 1 }));
    mountSettings();
    const row = screen.getByTestId("settings-share-intro");
    expect(row.textContent).toBe("Share from other apps");
    fireEvent.click(row);
    expect(screen.getByTestId("share-intro").textContent).toContain(SHARE_INTRO_COPY.title);
    fireEvent.click(screen.getByTestId("share-intro-yes"));
    expect(screen.queryByTestId("share-intro")).toBeNull();
    await waitFor(() => expect(settingsCalls()).toHaveLength(1));
    // Opens again as often as asked.
    fireEvent.click(screen.getByTestId("settings-share-intro"));
    fireEvent.click(screen.getByTestId("share-intro-no"));
    expect(screen.queryByTestId("share-intro")).toBeNull();
  });

  it("Android: no row", () => {
    vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue(ANDROID_UA);
    mountSettings();
    expect(screen.queryByTestId("settings-share-intro")).toBeNull();
  });
});
