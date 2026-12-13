import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./styles/index.css";
import { initZenFont } from "./zen/zenFont";
import { initTheme } from "./theme/palettes";
import { initCorners } from "./theme/corners";
import { watchSystemScheme } from "./theme/themeStore";
import { wireHomeChatCalls } from "./zen/homeChat/wireCalls";
import { wireAccessLive } from "./zen/accessLive";
import { installAndroidBack } from "./lib/androidBack";
import { initKbDragRecorder } from "./lib/kbDragRecorder";
import { initKbDiag, kbMark } from "./lib/kbDiag";
import { initScrollHitch } from "./lib/scrollHitch";
import { initPulsePause } from "./lib/pulsePause";
import { useZenStore } from "./zen/zenStore";
import { useTurnMarks } from "./zen/turnMarks";
import { useUnreadStore } from "./zen/unreadStore";
import { pool } from "./zen/multi/pool";
import { useServersStore } from "./stores/servers";
import { useHomesStore } from "./zen/homes";
import { useHomeChatRowsStore } from "./zen/homeChat/homeChatRowsStore";
import { useRemoteRows } from "./zen/multi/remoteRows";
import { useAgentPictures } from "./zen/agentPictureStore";
import { healthStore } from "./zen/multi/serverHealth";
import { initLightBlur } from "./lib/lightBlur";
import { phoneVoiceEngine } from "./zen/voice/sewVoice";
import { setPhoneVoiceEngine } from "./zen/voice/voiceCall";
import { resyncVoiceCall } from "./zen/voice/VoiceRooms";
import { HIDDEN, placeTile } from "./zen/voice/videoTile";
import { onForegroundLater } from "./lib/foreground";
import { installAndroidSystemBars } from "./lib/androidSystemBars";
import { loadAgentPictures } from "./zen/agentPictures";

// Android's WebView reports env(safe-area-inset-bottom) as 0 while the
// app draws edge-to-edge behind the system nav — bottom bars need an
// explicit lift there (--android-nav-lift, 0 on iOS). Class on <html>
// so plain CSS can branch per-OS.
if (/android/i.test(navigator.userAgent)) {
  document.documentElement.classList.add("platform-android");
  // System Back closes the topmost Zen sheet/drawer/thread first
  // (MainActivity.kt → window.__k2Back; src/lib/androidBack.ts).
  installAndroidBack();

  // Zen surfaces pad with var(--safe-bottom) instead of the zero env()
  // value: MainActivity.kt exposes the real nav-bar inset (CSS px) via
  // the K2Insets bridge and fires `k2-insets` whenever it changes.
  const setSafeBottom = (px: number) =>
    document.documentElement.style.setProperty("--safe-bottom", `${px}px`);
  // 0 here means "not measured yet" — keep the CSS fallback. Events are
  // always real (0 while the on-screen keyboard is up).
  const bridge = (window as unknown as { K2Insets?: { safeBottom(): number } }).K2Insets;
  const initial = bridge?.safeBottom() ?? 0;
  if (initial > 0) setSafeBottom(initial);
  window.addEventListener("k2-insets", (e) =>
    setSafeBottom((e as CustomEvent<{ bottom: number }>).detail.bottom),
  );

  // Status bar / nav icons dark on a light palette (src/lib/androidSystemBars.ts).
  installAndroidSystemBars();
}

// Agent and group pictures saved on this device: read back now, so the
// first lists paint them before any server answers.
void loadAgentPictures();

// Zen UI font + text size prefs (Settings → Appearance): stamp them on
// <html> before the first render so Meslo users never see a system-font
// flash and text never jumps size.
initZenFont();
// Settings → Appearance → Palette and Accent, before the first paint.
initTheme();
// Settings → Themes → Corner shape (Round or Squircle), before the first paint.
initCorners();
// Auto: follow the iPhone's light/dark as it changes.
watchSystemScheme();
// Home (4.3.0): DM calls joined to the rows and the chat view.
wireHomeChatCalls();
// K2 0.46.17 `access_changed`: re-read this login's access on that server.
wireAccessLive();

// Diagnostics → Keyboard drag recorder (off by default: one pref read).
initKbDragRecorder();
initKbDiag();
// The working pulse rests while an agent list scrolls (its ring under
// the glass chips repaints their blur every frame).
initPulsePause();
// Diagnostics: what ran during a hitch while an agent list scrolls, in
// the same keyboard log (temporary; lib/scrollHitch.ts).
initScrollHitch({
  mark: kbMark,
  stores: {
    zen: useZenStore,
    turnMarks: useTurnMarks,
    unread: useUnreadStore,
    // The other stores the lists read: shown on a hitch line when they wrote.
    pool: pool.store,
    servers: useServersStore,
    homes: useHomesStore,
    homeChat: useHomeChatRowsStore,
    remoteRows: useRemoteRows,
    pictures: useAgentPictures,
    health: healthStore,
  },
});

// Diagnostics → Light blur (A/B, off by default: one pref read).
initLightBlur();

// Voice rooms: this build's call engine (Sew's native plugin on iOS).
const voiceEngine = phoneVoiceEngine();
if (voiceEngine) {
  setPhoneVoiceEngine(voiceEngine);
  // The webview misses the engine's events while it sleeps, and loses the
  // call store if it reloads: catch up now and on every return.
  // Not staggered: the call bar is what the person looks at first.
  void resyncVoiceCall();
  onForegroundLater("voice-call", () => void resyncVoiceCall(), 0);
  // After a reload mid-call the video layer may still sit over a tile this
  // page no longer has: back under the webview until one shows.
  placeTile(HIDDEN);
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
