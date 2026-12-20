import { useEffect, useState, type ReactNode } from "react";
import { ABOUT } from "../lib/about";
import { usePushToggle } from "../lib/usePushToggle";
import { ZEN_FONTS, ZEN_TEXT_SIZES, useZenFontStore } from "./zenFont";
import { ThemesPage, themeSummary } from "./ThemesPage";
import { useThemeStore } from "../theme/themeStore";
import { useMultiServerPrefs } from "./multi/prefs";
import { useRecentFirstStore } from "./recentFirst";
import { useJumpOnSendStore } from "./jumpOnSend";
import { useStashStore } from "./stash/stashStore";
import { noiseRemovalAvailable, useNoiseRemovalStore } from "./voice/noiseRemoval";
import { useCallRingStore } from "./calls/callRing";
import { useBackHandler } from "../lib/androidBack";
import { useSwipeBack } from "../lib/useSwipeBack";
import { AcknowledgementsPage } from "./AcknowledgementsPage";
import { RowChevron } from "./RowChevron";
import { BackArrowButton } from "./BackArrowButton";
import { approverKeyStatus, openApproverKeys } from "./approvals";
import { isIosWebView } from "../lib/nativePicker";
import { ShareIntroSheet } from "./ShareIntroSheet";
import { useZenScope } from "./zenScope";
import { productNameOf } from "../lib/serverBrand";
import { useBadgeTicketsStore } from "./badgeTickets";

const MUTED = "var(--color-text-muted)";
const HAIRLINE = "0.5px solid var(--color-wash-2)";
/** A switch that is on: the accent, as the desktop's switches. */
const SWITCH_ON = "var(--color-accent)";

/** Zen Settings sheet (opened by the Chats header cog). iOS grouped list
 *  of `.k2-tile` cards: Notifications (the same push toggle as the old
 *  Settings page), Appearance (Themes, Zen font, text size), Chats, Calls
 *  (Ring for incoming calls and Noise removal, where this build has
 *  calls), Lists (Recent
 *  agents first, this phone only), Experimental, and About (the old
 *  page's values plus Terminal: Kessel). The pre-Zen UI (and its
 *  "Leave Zen Mode" door) was removed in 4.1.0. */
export function ZenSettings({ onClose }: { onClose: () => void }) {
  // Android Back = the back chevron; the left-edge swipe too, while
  // nothing (Themes, Acknowledgements) sits over the page.
  const onTop = useBackHandler(true, onClose);
  const swipeRef = useSwipeBack(onClose, { enabled: onTop });
  const [notices, setNotices] = useState(false);
  const [themes, setThemes] = useState(false);
  const [shareIntro, setShareIntro] = useState(false);
  // The current server's product (an agent's release request is that
  // server's); K2 with no server.
  const product = productNameOf(useZenScope());
  return (
    <div
      ref={swipeRef}
      className="absolute inset-0 flex flex-col"
      style={{ background: "var(--color-bg)", color: "var(--color-text-primary)", zIndex: 6, paddingTop: "env(safe-area-inset-top)" }}
      data-testid="overlay-settings"
    >
      <div
        className="grid items-center shrink-0"
        style={{
          gridTemplateColumns: "1fr auto 1fr",
          minHeight: 44,
          padding: "12px 12px 8px",
          columnGap: 8,
        }}
      >
        <BackArrowButton onClick={onClose} />
        <h1 className="text-[17px] font-semibold pointer-events-none">Settings</h1>
        <span />
      </div>

      <div
        className="flex-1 min-h-0 overflow-y-auto"
        style={{
          padding: "0 16px calc(24px + var(--safe-bottom))",
          WebkitOverflowScrolling: "touch",
        }}
        data-testid="settings-scroll"
      >
        <Group
          label="Notifications"
          testId="settings-notifications"
          footnote={iconCountShown() ? BADGE_TICKETS_FOOTNOTE : undefined}
        >
          <PushRow />
          {iconCountShown() ? <BadgeTicketsRows /> : null}
        </Group>

        <Group label="Appearance" testId="settings-appearance">
          <ThemesRow onOpen={() => setThemes(true)} />
          <FontRow />
          <TextSizeRow />
        </Group>

        <Group
          label="Chats"
          testId="settings-chats"
          footnote="Jump to newest off: sending while you read earlier messages keeps your place. Remove from stash after use on: a saved message goes from your stash once you put it in a chat. Only this phone."
        >
          <JumpOnSendRow />
          <StashRemoveAfterUseRow />
        </Group>

        {noiseRemovalAvailable() ? (
          <Group
            label="Calls"
            testId="settings-calls"
            footnote={
              <>
                <span className="block">{CALL_RING_FOOTNOTE}</span>
                <span className="block" style={{ marginTop: 6 }}>
                  {NOISE_REMOVAL_FOOTNOTE}
                </span>
              </>
            }
          >
            <CallRingRow />
            <NoiseRemovalRow />
          </Group>
        ) : null}

        <Group
          label="Lists"
          testId="settings-lists"
          footnote="Below your pinned agents, the agents you last messaged from this phone come first, on Home and Agents. Only this phone."
        >
          <RecentFirstRow />
        </Group>

        <Group
          label="Experimental"
          testId="settings-experimental"
          footnote="Lists the agents of every saved server in one place. Opening an agent on another server switches to that server."
        >
          <MultiServerRow />
        </Group>

        {isIosWebView() ? (
          <Group
            label="Approvals"
            testId="settings-approvals"
            footnote={`Lets you approve an agent's request, such as a ${product} release, on this iPhone with Face ID or your passcode.`}
          >
            <ApproverKeysRow />
          </Group>
        ) : null}

        <Group label="About" testId="settings-about">
          <ValueRow label="App" value={ABOUT.app} />
          <ValueRow label="Version" value={ABOUT.version} divider />
          <ValueRow label="Engine" value={ABOUT.engine} divider />
          <ValueRow label="Terminal" value={ABOUT.terminal} divider />
          {isIosWebView() ? (
            <button
              type="button"
              className="w-full flex items-center justify-between text-[17px] text-left"
              style={{ minHeight: 44, padding: "11px 16px", borderTop: HAIRLINE }}
              data-testid="settings-share-intro"
              onClick={() => setShareIntro(true)}
            >
              <span>Share from other apps</span>
              <RowChevron />
            </button>
          ) : null}
          <button
            type="button"
            className="w-full flex items-center justify-between text-[17px] text-left"
            style={{ minHeight: 44, padding: "11px 16px", borderTop: HAIRLINE }}
            data-testid="settings-acknowledgements"
            onClick={() => setNotices(true)}
          >
            <span>Acknowledgments</span>
            <RowChevron />
          </button>
        </Group>
      </div>
      {notices ? <AcknowledgementsPage onBack={() => setNotices(false)} /> : null}
      {themes ? <ThemesPage onBack={() => setThemes(false)} /> : null}
      {shareIntro ? <ShareIntroSheet onClose={() => setShareIntro(false)} /> : null}
    </div>
  );
}

/** Opens the phone's native Approver keys screen (signed approvals S1):
 *  the keys, their six words, Share public keys. Shows how many keys this
 *  phone has. */
function ApproverKeysRow() {
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    void approverKeyStatus().then((k) => live && setCount(k.length));
    return () => {
      live = false;
    };
  }, []);
  return (
    <button
      type="button"
      className="w-full flex items-center justify-between text-[17px] text-left"
      style={{ minHeight: 44, padding: "11px 16px" }}
      data-testid="settings-approver-keys"
      onClick={() => void openApproverKeys().then((k) => setCount(k.length))}
    >
      <span>Approver keys</span>
      <span className="flex items-center" style={{ color: MUTED, gap: 6 }}>
        <span data-testid="approver-keys-value">{count === null ? "" : count === 0 ? "Not set up" : count === 1 ? "1 key" : `${count} keys`}</span>
        <RowChevron />
      </span>
    </button>
  );
}

/** Settings → Themes (ThemesPage.tsx): Light, Dark or Auto, the palettes and
 *  their accents, on a page of its own, as desktop's Settings → Themes. */
function ThemesRow({ onOpen }: { onOpen: () => void }) {
  const shown = useThemeStore((s) => s.shown);
  const mode = useThemeStore((s) => s.mode);
  return (
    <button
      type="button"
      className="w-full flex items-center justify-between text-[17px] text-left"
      style={{ minHeight: 44, padding: "11px 16px", gap: 12 }}
      data-testid="settings-themes"
      onClick={onOpen}
    >
      <span>Themes</span>
      <span className="flex items-center min-w-0" style={{ gap: 6, color: MUTED }}>
        <span className="truncate" data-testid="settings-themes-value">
          {themeSummary(shown, mode)}
        </span>
        <RowChevron />
      </span>
    </button>
  );
}

function Group({
  label,
  testId,
  footnote,
  children,
}: {
  label: string;
  testId: string;
  footnote?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section style={{ marginTop: 20 }} data-testid={testId}>
      <h2
        className="text-[12px] uppercase tracking-wide font-normal"
        style={{ color: MUTED, padding: "0 16px 6px" }}
      >
        {label}
      </h2>
      <div className="k2-tile" data-radius="group" style={{ borderRadius: "var(--radius-group)" }}>
        {children}
      </div>
      {footnote ? (
        <p className="text-[13px]" style={{ color: MUTED, padding: "6px 16px 0", lineHeight: 1.35 }}>
          {footnote}
        </p>
      ) : null}
    </section>
  );
}

function ValueRow({
  label,
  value,
  divider,
}: {
  label: string;
  value: ReactNode;
  divider?: boolean;
}) {
  return (
    <div
      className="flex items-center justify-between text-[17px]"
      style={{ minHeight: 44, padding: "11px 16px", borderTop: divider ? HAIRLINE : undefined }}
    >
      <span>{label}</span>
      <span className="truncate text-right" style={{ color: MUTED, marginLeft: 16, maxWidth: "60%" }}>
        {value}
      </span>
    </div>
  );
}

/** Same state and calls as the old Settings page's PushRow
 *  (`usePushToggle`). While the probe runs, or a toggle is in flight, the
 *  switch is disabled with a spinner beside it. Dormant builds show a
 *  disabled switch and the old page's "Unavailable…" text underneath. */
function PushRow() {
  const { available, reason, enabled, busy, toggle } = usePushToggle();
  const pending = available === null || busy;
  const unavailable = available === false;
  const note = unavailable
    ? reason
      ? `Unavailable: ${reason}`
      : "Not available in this build"
    : null;

  return (
    <>
      <div
        className="flex items-center justify-between text-[17px]"
        style={{ minHeight: 44, padding: "6px 12px 6px 16px", gap: 12 }}
      >
        <span id="zen-push-label">Push Notifications</span>
        <span className="flex items-center shrink-0" style={{ gap: 10 }}>
          {pending ? <Spinner /> : null}
          <Switch
            on={enabled}
            disabled={pending || unavailable}
            onToggle={() => void toggle()}
            labelledBy="zen-push-label"
          />
        </span>
      </div>
      {note ? (
        <p
          className="text-[13px] break-words"
          style={{ color: MUTED, padding: "0 16px 10px", lineHeight: 1.35 }}
          data-testid="push-unavailable"
        >
          {note}
        </p>
      ) : null}
    </>
  );
}

/** The app icon's count is drawn on iPhone (and in the preview), never
 *  on Android, where these rows would change nothing. */
function iconCountShown(): boolean {
  try {
    return !/Android/i.test(navigator.userAgent || "");
  } catch {
    return true;
  }
}

export const BADGE_TICKETS_FOOTNOTE =
  "The app icon counts your Home chats with something new. Tickets waiting on an answer are left out unless you include them. Only this phone.";

/** "Include tickets in the app icon's count" (`badgeTickets.ts`): this
 *  phone only, default off (the owner, 12-19). On, "Only tickets assigned
 *  to me" shows under it. The badge follows either switch at once. */
function BadgeTicketsRows() {
  const include = useBadgeTicketsStore((s) => s.include);
  const onlyMine = useBadgeTicketsStore((s) => s.onlyMine);
  const setInclude = useBadgeTicketsStore((s) => s.setInclude);
  const setOnlyMine = useBadgeTicketsStore((s) => s.setOnlyMine);
  return (
    <>
      <div
        className="flex items-center justify-between text-[17px]"
        style={{ minHeight: 44, padding: "6px 12px 6px 16px", gap: 12, borderTop: HAIRLINE }}
      >
        <span id="zen-badge-tickets-label">Include tickets in the app icon's count</span>
        <span className="flex items-center shrink-0" data-testid="badge-tickets-switch">
          <Switch
            on={include}
            disabled={false}
            onToggle={() => setInclude(!include)}
            labelledBy="zen-badge-tickets-label"
          />
        </span>
      </div>
      {include ? (
        <div
          className="flex items-center justify-between text-[17px]"
          style={{ minHeight: 44, padding: "6px 12px 6px 16px", gap: 12, borderTop: HAIRLINE }}
          data-testid="badge-tickets-mine-row"
        >
          <span id="zen-badge-tickets-mine-label">Only tickets assigned to me</span>
          <span className="flex items-center shrink-0" data-testid="badge-tickets-mine-switch">
            <Switch
              on={onlyMine}
              disabled={false}
              onToggle={() => setOnlyMine(!onlyMine)}
              labelledBy="zen-badge-tickets-mine-label"
            />
          </span>
        </div>
      ) : null}
    </>
  );
}

/** Multi-server S2 (MS40): the device setting `zen.multiServer`, default
 *  ON for now when never set (an explicit off is kept). Off, the Agents
 *  list shows the active server only, as before. */
function MultiServerRow() {
  const on = useMultiServerPrefs((s) => s.multiServer);
  const setOn = useMultiServerPrefs((s) => s.setMultiServer);
  return (
    <div
      className="flex items-center justify-between text-[17px]"
      style={{ minHeight: 44, padding: "6px 12px 6px 16px", gap: 12 }}
    >
      <span id="zen-multi-server-label">Show agents from all servers</span>
      <span className="flex items-center shrink-0" data-testid="multi-server-switch">
        <Switch
          on={on}
          disabled={false}
          onToggle={() => setOn(!on)}
          labelledBy="zen-multi-server-label"
        />
      </span>
    </div>
  );
}

/** "Jump to newest when I send" (`jumpOnSend.ts`): phone-only, default on. */
function JumpOnSendRow() {
  const on = useJumpOnSendStore((s) => s.on);
  const setOn = useJumpOnSendStore((s) => s.setOn);
  return (
    <div
      className="flex items-center justify-between text-[17px]"
      style={{ minHeight: 44, padding: "6px 12px 6px 16px", gap: 12 }}
    >
      <span id="zen-jump-on-send-label">Jump to newest when I send</span>
      <span className="flex items-center shrink-0" data-testid="jump-on-send-switch">
        <Switch on={on} disabled={false} onToggle={() => setOn(!on)} labelledBy="zen-jump-on-send-label" />
      </span>
    </div>
  );
}

/** "Remove from stash after use" (stash/stashStore): a phone-only
 *  setting, default off (a used stash stays, a template). */
function StashRemoveAfterUseRow() {
  const on = useStashStore((s) => s.removeAfterUse);
  const setOn = useStashStore((s) => s.setRemoveAfterUse);
  return (
    <div
      className="flex items-center justify-between text-[17px]"
      style={{ minHeight: 44, padding: "6px 12px 6px 16px", gap: 12, borderTop: HAIRLINE }}
    >
      <span id="zen-stash-remove-label">Remove from stash after use</span>
      <span className="flex items-center shrink-0" data-testid="stash-remove-after-use-switch">
        <Switch on={on} disabled={false} onToggle={() => setOn(!on)} labelledBy="zen-stash-remove-label" />
      </span>
    </div>
  );
}

const CALL_RING_FOOTNOTE =
  "Ring for incoming calls plays a ringtone when someone calls you. Off: calls arrive as a quiet notification.";

/** "Ring for incoming calls" (calls/callRing.ts): phone-only, default on.
 *  Off, the in-app ring and the call push's sound go (the card and the
 *  notification stay). */
function CallRingRow() {
  const on = useCallRingStore((s) => s.on);
  const setOn = useCallRingStore((s) => s.setOn);
  return (
    <div
      className="flex items-center justify-between text-[17px]"
      style={{ minHeight: 44, padding: "6px 12px 6px 16px", gap: 12 }}
    >
      <span id="zen-call-ring-label">Ring for incoming calls</span>
      <span className="flex items-center shrink-0" data-testid="call-ring-switch">
        <Switch on={on} disabled={false} onToggle={() => setOn(!on)} labelledBy="zen-call-ring-label" />
      </span>
    </div>
  );
}

const NOISE_REMOVAL_FOOTNOTE =
  "Removes background noise from your microphone in calls. Off sends the full sound, with echo cancellation still on. Only this phone.";

/** "Noise removal" (voice/noiseRemoval.ts): phone-only for now, default
 *  on. Takes effect at once, in a call too. */
function NoiseRemovalRow() {
  const on = useNoiseRemovalStore((s) => s.on);
  const setOn = useNoiseRemovalStore((s) => s.setOn);
  return (
    <div
      className="flex items-center justify-between text-[17px]"
      style={{ minHeight: 44, padding: "6px 12px 6px 16px", gap: 12, borderTop: HAIRLINE }}
    >
      <span id="zen-noise-removal-label">Noise removal</span>
      <span className="flex items-center shrink-0" data-testid="noise-removal-switch">
        <Switch on={on} disabled={false} onToggle={() => setOn(!on)} labelledBy="zen-noise-removal-label" />
      </span>
    </div>
  );
}

/** "Recent agents first" (`recentFirst.ts`): a phone-only setting,
 *  default off. Never sent to the server. */
function RecentFirstRow() {
  const on = useRecentFirstStore((s) => s.on);
  const setOn = useRecentFirstStore((s) => s.setOn);
  return (
    <div
      className="flex items-center justify-between text-[17px]"
      style={{ minHeight: 44, padding: "6px 12px 6px 16px", gap: 12 }}
    >
      <span id="zen-recent-first-label">Recent agents first</span>
      <span className="flex items-center shrink-0" data-testid="recent-first-switch">
        <Switch
          on={on}
          disabled={false}
          onToggle={() => setOn(!on)}
          labelledBy="zen-recent-first-label"
        />
      </span>
    </div>
  );
}

/** An iOS segmented control, as wide as its row. `value` may match no
 *  option (nothing is picked then). */
export function Segments<T extends string>({
  labelledBy,
  options,
  value,
  onPick,
  testId,
  optionTestId,
}: {
  labelledBy: string;
  options: readonly { value: T; label: string }[];
  value: T | null;
  onPick: (value: T) => void;
  testId: string;
  /** Each option's test id starts with it. */
  optionTestId: string;
}) {
  return (
    <div
      role="radiogroup"
      aria-labelledby={labelledBy}
      className="flex min-w-0 zen-glass zen-glass-pill"
      style={{ padding: 2, ["--k2-pill-h" as string]: "33px" }}
      data-testid={testId}
    >
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            data-testid={`${optionTestId}-${o.value}`}
            onClick={() => onPick(o.value)}
            className="flex-1 min-w-0 truncate text-[13px] font-medium border-0 rounded-pill k2-pill-in transition-colors duration-150 motion-reduce:transition-none"
            style={{
              height: 28,
              padding: "0 8px",
              color: on ? "var(--color-text-primary)" : "var(--color-text-muted)",
              background: on ? "var(--color-wash-3)" : "transparent",
            }}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/** Zen UI font: an iOS segmented control (System | Meslo Nerd Font).
 *  The control sits full-width under the label: in Meslo (wide mono) the
 *  "Meslo Nerd Font" segment does not fit beside the label at 375pt. */
function FontRow() {
  const font = useZenFontStore((s) => s.font);
  const setFont = useZenFontStore((s) => s.setFont);
  return (
    <div className="flex flex-col text-[17px]" style={{ padding: "11px 12px 12px 16px", gap: 10, borderTop: HAIRLINE }}>
      <span id="zen-font-label">Font</span>
      <Segments
        labelledBy="zen-font-label"
        options={ZEN_FONTS}
        value={font}
        onPick={setFont}
        testId="font-segments"
        optionTestId="font"
      />
    </div>
  );
}

/** Content text size: an iOS stepped slider (Small / Default / Large).
 *  A native range input (0–2, step 1) over a glass track with three
 *  ticks; the white knob is the input's own thumb (.zen-text-slider in
 *  index.css). The track is inset by half the knob so the ticks sit
 *  under the knob's centre at each stop. */
function TextSizeRow() {
  const textSize = useZenFontStore((s) => s.textSize);
  const setTextSize = useZenFontStore((s) => s.setTextSize);
  const index = Math.max(
    0,
    ZEN_TEXT_SIZES.findIndex((t) => t.value === textSize)
  );
  const current = ZEN_TEXT_SIZES[index];
  return (
    <div
      className="flex flex-col text-[17px]"
      style={{ padding: "11px 12px 4px 16px", borderTop: HAIRLINE }}
      data-testid="text-size-row"
    >
      <div className="flex items-center justify-between" style={{ gap: 12 }}>
        <span id="zen-text-size-label">Text Size</span>
        <span style={{ color: MUTED }} data-testid="text-size-value">
          {current.label}
        </span>
      </div>
      <div className="flex items-center" style={{ gap: 12 }}>
        <span aria-hidden className="shrink-0 text-[13px]" style={{ color: MUTED }}>
          A
        </span>
        <div className="relative flex-1 min-w-0" style={{ height: 44 }}>
          <div
            aria-hidden
            className="absolute pointer-events-none"
            style={{ left: SLIDER_KNOB / 2, right: SLIDER_KNOB / 2, top: 0, bottom: 0 }}
          >
            <span
              className="absolute zen-glass zen-glass-pill"
              style={{ left: 0, right: 0, top: "50%", height: 6, ["--k2-pill-h" as string]: "6px", transform: "translateY(-50%)" }}
              data-testid="text-size-track"
            />
            {ZEN_TEXT_SIZES.map((t, i) => (
              <span
                key={t.value}
                className="absolute"
                data-testid="text-size-tick"
                style={{
                  left: `${(i / (ZEN_TEXT_SIZES.length - 1)) * 100}%`,
                  top: "50%",
                  width: 2,
                  height: 12,
                  borderRadius: 1,
                  background: "var(--color-control-edge)",
                  transform: "translate(-50%, -50%)",
                }}
              />
            ))}
          </div>
          <input
            type="range"
            min={0}
            max={ZEN_TEXT_SIZES.length - 1}
            step={1}
            value={index}
            onChange={(e) => {
              const next = ZEN_TEXT_SIZES[Number(e.target.value)];
              if (next) setTextSize(next.value);
            }}
            aria-labelledby="zen-text-size-label"
            aria-valuetext={current.label}
            className="zen-text-slider absolute inset-0"
            data-testid="text-size-slider"
          />
        </div>
        <span aria-hidden className="shrink-0 text-[20px]" style={{ color: MUTED }}>
          A
        </span>
      </div>
    </div>
  );
}

/** Knob diameter; matches .zen-text-slider's thumb. */
const SLIDER_KNOB = 28;

export function Switch({
  on,
  disabled,
  onToggle,
  labelledBy,
  describedBy,
  readOnly = false,
  busy = false,
  onExplain,
  testId,
}: {
  on: boolean;
  disabled: boolean;
  onToggle: () => void;
  labelledBy: string;
  describedBy?: string;
  /** Shows its state at full strength but takes no tap (a switch only
   *  the desktop changes). */
  readOnly?: boolean;
  /** A tap on a read-only or disabled switch: say why it can't change.
   *  The switch still looks and reads as it does without it (dimmed when
   *  disabled, `aria-disabled` in place of `disabled` so the tap arrives). */
  onExplain?: () => void;
  /** Its change is on its way: dimmed, `aria-busy`, and a tap goes to
   *  `onExplain` (it waits), never `onToggle`. */
  busy?: boolean;
  testId?: string;
}) {
  const explains = !!onExplain && (readOnly || disabled || busy);
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      aria-readonly={readOnly || undefined}
      aria-disabled={explains && disabled ? true : undefined}
      aria-busy={busy || undefined}
      disabled={disabled && !explains}
      onClick={explains ? onExplain : readOnly || disabled || busy ? undefined : onToggle}
      // 51×31 iOS track inside a 44px-tall hit area.
      className="flex items-center justify-center"
      style={{ height: 44, opacity: disabled ? 0.5 : busy ? 0.6 : 1, cursor: readOnly || disabled ? "default" : busy ? "progress" : undefined }}
      data-testid={testId}
    >
      <span
        className={`relative block transition-colors duration-200 motion-reduce:transition-none ${
          on ? "k2-edge" : "zen-glass k2-switch-off"
        }`}
        data-radius="pill"
        style={{
          width: 51,
          height: 31,
          borderRadius: "var(--radius-pill)",
          background: on ? SWITCH_ON : undefined,
          border: on ? "0.5px solid transparent" : undefined,
          ["--k2-edge" as string]: on ? "transparent" : undefined,
        }}
        data-testid="push-switch-track"
      >
        <span
          className="k2-pill-in k2-switch-knob absolute transition-transform duration-200 ease-out motion-reduce:transition-none"
          data-radius="pill"
          style={{
            // From the track's middle, so its border's width can't move it:
            // 2px on every side, on and off.
            top: "50%",
            left: "50%",
            margin: "-13.5px 0 0 -13.5px",
            width: 27,
            height: 27,
            borderRadius: "var(--radius-pill)",
            ["--k2-gap" as string]: "2px",
            background: "#fff",
            // Off on a light palette: a rim, or white on the pale track
            // can't be seen (index.css).
            border: `1px solid ${on ? "transparent" : "var(--switch-knob-edge)"}`,
            boxShadow: "var(--knob-shadow)",
            transform: on ? "translateX(10px)" : "translateX(-10px)",
          }}
        />
      </span>
    </button>
  );
}

function Spinner() {
  return (
    <svg
      className="animate-spin"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke={MUTED}
      strokeWidth="2.5"
      strokeLinecap="round"
      aria-label="Working"
      role="status"
      data-testid="push-pending"
    >
      <path d="M12 3a9 9 0 1 0 9 9" />
    </svg>
  );
}
