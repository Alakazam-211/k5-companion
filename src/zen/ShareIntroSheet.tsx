// The "Share to K2 from any app?" card: the app's bottom-sheet confirm look
// (as PushOnboardPrompt). Shown once at launch (ShareIntroPrompt.tsx) and
// again from Settings → About → "Share from other apps". Who sees it:
// src/lib/shareIntro.ts.

import { createPortal } from "react-dom";
import { Share } from "lucide-react";
import { useBackHandler } from "../lib/androidBack";
import { markShareIntroDone, openAppSettings } from "../lib/shareIntro";
import { APP_NAME } from "../lib/brand";

export const SHARE_INTRO_COPY = {
  title: `Share to ${APP_NAME} from any app?`,
  body: `Tap Share in Photos, Safari or Files to send something to an agent, a DM or a channel. Your recent ${APP_NAME} conversations can appear in the top row.`,
  steps: [
    "Send a message in a few chats so iOS learns them.",
    `If ${APP_NAME} isn't in the app row, scroll to the end, tap More, and turn ${APP_NAME} on.`,
    "In Settings, under Siri, turn on 'Learn from this App'.",
  ],
  yes: "Yes, open Settings",
  no: "Not now",
} as const;

/** Either answer sets the per-device flag, so the launch card never comes
 *  back on its own. */
export function ShareIntroSheet({ onClose }: { onClose: () => void }) {
  const onNo = () => {
    markShareIntroDone("notNow");
    onClose();
  };
  const onYes = () => {
    markShareIntroDone("settings");
    onClose();
    void openAppSettings();
  };
  // Android Back = Not now.
  useBackHandler(true, onNo);
  return createPortal(
    <div
      className="fixed inset-0 flex items-end justify-center"
      style={{ background: "var(--color-scrim)", zIndex: 60, fontFamily: "var(--zen-font)" }}
      data-testid="share-intro"
      onClick={(e) => {
        if (e.target === e.currentTarget) onNo();
      }}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="share-intro-title"
        className="w-full k2-tile k2-tile-sheet flex flex-col items-center"
        style={{
          borderTopLeftRadius: "var(--radius-sheet)",
          borderTopRightRadius: "var(--radius-sheet)",
          padding: "20px 16px max(12px, var(--safe-bottom))",
          gap: 12,
          color: "var(--color-text-primary)",
        }}
      >
        <Share size={28} strokeWidth={1.75} aria-hidden="true" style={{ color: "var(--color-accent-text)" }} />
        <h2 id="share-intro-title" className="text-[17px] font-semibold text-center" style={{ lineHeight: 1.3 }}>
          {SHARE_INTRO_COPY.title}
        </h2>
        <p
          className="text-[14px] text-center"
          style={{ color: "var(--color-text-secondary)", lineHeight: 1.4 }}
          data-testid="share-intro-body"
        >
          {SHARE_INTRO_COPY.body}
        </p>
        <ol
          className="w-full text-[13px] list-decimal"
          style={{ color: "var(--color-text-muted)", lineHeight: 1.4, paddingLeft: 20, margin: 0 }}
          data-testid="share-intro-steps"
        >
          {SHARE_INTRO_COPY.steps.map((s) => (
            <li key={s} style={{ marginTop: 4 }}>
              {s}
            </li>
          ))}
        </ol>
        <div className="flex flex-col w-full" style={{ gap: 8, marginTop: 2 }}>
          <button
            type="button"
            className="w-full text-[17px] font-semibold"
            style={{
              minHeight: 48,
              borderRadius: "var(--radius-button)",
              border: 0,
              background: "var(--color-accent-fill)",
              color: "var(--color-on-accent)",
            }}
            data-testid="share-intro-yes"
            onClick={onYes}
          >
            {SHARE_INTRO_COPY.yes}
          </button>
          <button
            type="button"
            className="w-full text-[17px] bg-transparent"
            style={{ minHeight: 44, border: 0, color: "var(--color-accent-text)" }}
            data-testid="share-intro-no"
            onClick={onNo}
          >
            {SHARE_INTRO_COPY.no}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
