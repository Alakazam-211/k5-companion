import { useEffect, useState, type ReactNode } from "react";
import { FEATURE_COMPANION_PAIRING } from "../api/pairing";
import { HOME_CHAT_PUSH_FEATURE, HOME_CHAT_READ_RECEIPTS_FEATURE } from "../api/homeChatPure";
import { scopeFor } from "../api/scope";
import { useBackHandler } from "../lib/androidBack";
import { readBackPreviews, setServerPreviews } from "../lib/push";
import { useSwipeBack } from "../lib/useSwipeBack";
import { useSessionIdentity } from "../lib/useSessionIdentity";
import type { DeviceLogin } from "../lib/partnerSignIn";
import { serverBellStatus, useNotifyPrefsStore } from "../stores/notifyPrefs";
import { usePushPreviewsStore } from "../stores/pushPreviews";
import { hostLabel, isPairedServer, signOutServer, useServersStore, type RecoveryState } from "../stores/servers";
import { BadgeDiagnosticsRow } from "./BadgeDiagnostics";
import { ServerSoundsGroup } from "./ComputerSounds";
import { AdminAgentsGroup, showAdminAgentsSwitch } from "./AdminAgentSwitch";
import { ChatTimingRow } from "./ChatTimingDiagnostics";
import { NetRow } from "./NetDiagnostics";
import { KeyboardDragRow } from "./KeyboardDragDiagnostics";
import { KeyboardEventsRow } from "./KeyboardEventsDiagnostics";
import { HomeSyncSection } from "./HomeSyncSection";
import { RECOVERY_DOT, stateLabelOf } from "./serverList";
import { ServerUpdateSection } from "./ServerUpdateSection";
import { useProductName } from "./useProductName";
import { productNameOf } from "../lib/serverBrand";
import { switchToPairing, type PairStep } from "./pairFlow";
import { useThreadFilesOn } from "./ThreadFiles";
import { Switch } from "./ZenSettings";
import { refreshHomeChatPushPrefs, setHomeChatTextPref, useHomeChatNotify } from "./homeChat/homeChatNotify";
import {
  READ_RECEIPTS_HINT,
  READ_RECEIPTS_INSTALL_OFF,
  READ_RECEIPTS_LABEL,
  refreshHomeChatReceiptSettings,
  setHomeChatShareReceipts,
  useHomeChatReceipts,
} from "./homeChat/homeChatReceipts";
import { underHeaderPadding, useMeasuredHeight, ZenHeaderBlur } from "./ZenHeaderBlur";

const MUTED = "var(--color-text-muted)";
const HAIRLINE = "0.5px solid var(--color-wash-2)";
/** Destructive and error words. */
const RED = "var(--color-status-error-text)";
const PILL_H = 36;
/** Resting header content height (below the safe area): title + subtitle. */
export const SERVER_SETTINGS_HEADER_PX = 60;

const ROLE_LABEL: Record<string, string> = { owner: "Owner", admin: "Admin", member: "Member" };

/** whoami role, else "owner" for the host token on a daemon without roles. */
export function identityRole(
  identity: { owner: boolean; role?: string | null } | null
): string | null {
  if (!identity) return null;
  if (identity.role) return identity.role;
  return identity.owner ? "owner" : null;
}

/** Server settings (Servers card → gear): one saved server's nickname,
 *  address, who this phone is signed in as and with which role, its
 *  connection state, its K2 version and remote update (`ServerUpdateSection`,
 *  Owner / Admin), its K5 Admin Agents switch (`AdminAgentsGroup`, the
 *  Owner only), shortcuts to its notifications and Usage, this person's
 *  computer sounds there (`ServerSoundsGroup`, K5 0.47.7), Home sync
 *  (`HomeSyncSection`, K2 0.46.1 `homes-sync-v1`), and
 *  sign out / remove. A full page over the Servers sheet like Usage: the
 *  glass back chevron, Android Back and the left-edge swipe all go back. */
export function ServerSettingsPage({
  serverId,
  onBack,
  onOpenUsage,
}: {
  serverId: string;
  onBack: () => void;
  onOpenUsage: () => void;
}) {
  const scope = scopeFor(serverId);
  const entry = useServersStore((s) => s.servers.find((x) => x.id === serverId));
  const token = useServersStore((s) => s.tokens[serverId] ?? "");
  const state: RecoveryState = useServersStore((s) => s.recovery[serverId] ?? "signin-required");
  const identity = useSessionIdentity(scope);
  const role = token ? identityRole(identity) : null;
  const product = useProductName(scope);
  const [headerRef, headerPx] = useMeasuredHeight(SERVER_SETTINGS_HEADER_PX);
  const [confirmingRemove, setConfirmingRemove] = useState(false);

  // Android Back = the back chevron; the left-edge swipe too, while
  // nothing (Usage) sits over the page. The Servers sheet shows underneath.
  const onTop = useBackHandler(true, onBack);
  const swipeRef = useSwipeBack(onBack, { enabled: onTop });

  // Removed elsewhere while open: nothing left to show.
  const gone = !entry;
  useEffect(() => {
    if (gone) onBack();
  }, [gone, onBack]);
  if (!entry) return null;

  const label = entry.nickname || hostLabel(entry.url);
  const dot = RECOVERY_DOT[state];
  const stateText = state === "connected" ? "Connected" : stateLabelOf(state, isPairedServer(entry));

  return (
    <div
      ref={swipeRef}
      className="absolute inset-0 flex flex-col min-w-0 overflow-x-hidden"
      style={{ background: "var(--color-bg)", color: "var(--color-text-primary)", zIndex: 7, fontFamily: "var(--zen-font)" }}
      data-testid="server-settings-page"
    >
      <header
        className="absolute top-0 left-0 right-0 w-full min-w-0"
        data-testid="server-settings-header"
        style={{ zIndex: 3, paddingTop: "env(safe-area-inset-top)", pointerEvents: "none" }}
      >
        <ZenHeaderBlur testId="server-settings-header-blur" />
        <div
          ref={headerRef}
          className="relative w-full min-w-0 grid items-center"
          style={{ gridTemplateColumns: "1fr auto 1fr", padding: "12px 12px 10px", columnGap: 8 }}
        >
          <button
            type="button"
            onClick={onBack}
            data-testid="server-settings-back"
            className="flex items-center justify-center shrink-0 justify-self-start zen-glass zen-glass-pill"
            style={{ width: PILL_H, height: PILL_H, color: "var(--color-text-primary)", pointerEvents: "auto" }}
            aria-label="Back to servers"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <polyline points="15 18 9 12 15 6" />
            </svg>
          </button>
          <div className="min-w-0 flex flex-col items-center zen-header-text pointer-events-none">
            <h1
              className="text-[17px] font-semibold leading-tight truncate max-w-[60vw]"
              data-testid="server-settings-title"
            >
              {label}
            </h1>
            <span className="text-[12px]" style={{ color: MUTED }}>
              Server settings
            </span>
          </div>
          <span />
        </div>
      </header>

      <div
        className="flex-1 min-h-0 overflow-y-auto"
        style={{
          paddingTop: underHeaderPadding(headerPx, 4),
          paddingLeft: 16,
          paddingRight: 16,
          paddingBottom: "calc(24px + var(--safe-bottom))",
          WebkitOverflowScrolling: "touch",
        }}
        data-testid="server-settings-scroll"
      >
        <Group label="Server" testId="server-settings-server">
          <NicknameRow serverId={serverId} hostFallback={hostLabel(entry.url)} />
          <ValueRow label="Address" value={hostLabel(entry.url)} testId="server-settings-address" divider />
          {token ? (
            <>
              <ValueRow
                label="Signed in as"
                value={identity?.username ?? entry.username}
                testId="server-settings-username"
                divider
              />
              <ValueRow
                label="Role"
                value={role ? ROLE_LABEL[role] ?? role : identity ? "Unknown" : "…"}
                testId="server-settings-role"
                divider
              />
            </>
          ) : (
            <ValueRow label="Signed in as" value="Signed out" testId="server-settings-username" divider />
          )}
          <ValueRow
            label="Status"
            divider
            testId="server-settings-status"
            value={
              <span className="inline-flex items-center" style={{ gap: 8, color: dot }}>
                <span
                  className="shrink-0"
                  data-radius="circle"
                  style={{ width: 8, height: 8, borderRadius: "var(--radius-circle)", background: dot }}
                  aria-hidden
                />
                {stateText}
              </span>
            }
          />
        </Group>

        {token ? <PairingGroup serverId={serverId} paired={isPairedServer(entry)} deviceLogin={entry.deviceLogin ?? null} /> : null}

        <Group label={`${product} version`} testId="server-settings-version">
          <ServerUpdateSection serverId={serverId} scope={scope} role={role} />
        </Group>

        {token && showAdminAgentsSwitch(scope, identity) ? <AdminAgentsGroup key={`${serverId}:${identity?.username ?? ""}`} scope={scope} /> : null}

        <ShortcutsGroup serverId={serverId} label={label} hasToken={!!token} onOpenUsage={onOpenUsage} />

        {token ? <ServerSoundsGroup serverId={serverId} /> : null}

        <HomeSyncSection serverId={serverId} label={label} />

        <Group label="Diagnostics" testId="server-settings-diagnostics">
          <ChatTimingRow serverId={serverId} />
          <NetRow serverUrl={entry.url} />
          <KeyboardDragRow />
          <KeyboardEventsRow />
        </Group>

        <Group label="Danger zone" testId="server-settings-danger">
          {token ? (
            <button
              type="button"
              className="w-full text-left text-[17px]"
              style={{ minHeight: 44, padding: "11px 16px", color: RED }}
              data-testid="server-settings-signout"
              onClick={() => {
                signOutServer(serverId);
                onBack();
              }}
            >
              Sign out
            </button>
          ) : null}
          {confirmingRemove ? (
            <div
              style={{ padding: "12px 16px", borderTop: token ? HAIRLINE : undefined }}
              data-testid="server-settings-remove-confirm"
            >
              <p className="text-[13px]" style={{ color: MUTED, lineHeight: 1.35 }}>
                Remove {label} from this phone? You will need to sign in again to add it back.
              </p>
              <div className="flex" style={{ gap: 10, marginTop: 10 }}>
                <button
                  type="button"
                  className="flex-1 text-[17px] k2-tile"
                  data-radius="pill"
                  style={{ minHeight: 40, borderRadius: "var(--radius-pill)", color: "var(--color-text-primary)" }}
                  data-testid="server-settings-remove-cancel"
                  onClick={() => setConfirmingRemove(false)}
                >
                  Keep server
                </button>
                <button
                  type="button"
                  className="flex-1 text-[17px] font-semibold k2-filled-button k2-danger"
                  data-radius="pill"
                  style={{ minHeight: 40, borderRadius: "var(--radius-pill)" }}
                  data-testid="server-settings-remove-confirm-button"
                  onClick={() => {
                    useServersStore.getState().removeServer(serverId);
                    onBack();
                  }}
                >
                  Remove
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              className="w-full text-left text-[17px]"
              style={{
                minHeight: 44,
                padding: "11px 16px",
                color: RED,
                borderTop: token ? HAIRLINE : undefined,
              }}
              data-testid="server-settings-remove"
              onClick={() => setConfirmingRemove(true)}
            >
              Remove server
            </button>
          )}
        </Group>
      </div>
    </div>
  );
}

/** Nickname, edited in place (`upsertServer` with the same id and URL).
 *  Saved on Return or when the field loses focus; blank falls back to the
 *  host, as on the Add server form. */
function NicknameRow({ serverId, hostFallback }: { serverId: string; hostFallback: string }) {
  const nickname = useServersStore(
    (s) => s.servers.find((x) => x.id === serverId)?.nickname ?? ""
  );
  const [draft, setDraft] = useState(nickname);
  useEffect(() => setDraft(nickname), [nickname]);

  const commit = () => {
    const next = draft.trim();
    const store = useServersStore.getState();
    const current = store.servers.find((x) => x.id === serverId);
    if (!current || next === current.nickname) {
      setDraft(current?.nickname ?? "");
      return;
    }
    store.upsertServer({ ...current, nickname: next });
  };

  return (
    <label
      className="flex items-center justify-between text-[17px]"
      style={{ minHeight: 44, padding: "6px 16px", gap: 16 }}
    >
      <span className="shrink-0">Nickname</span>
      <input
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
        }}
        placeholder={hostFallback}
        autoCapitalize="off"
        autoCorrect="off"
        enterKeyHint="done"
        className="flex-1 min-w-0 text-right bg-transparent outline-none"
        style={{ color: MUTED, fontSize: 17 }}
        aria-label="Nickname"
        data-testid="server-settings-nickname"
      />
    </label>
  );
}

/** Notifications (the Servers card bell's toggle, hidden where the bell
 *  is) and Usage (the card's gauge, shown with a session token). */
function ShortcutsGroup({
  serverId,
  label,
  hasToken,
  onOpenUsage,
}: {
  serverId: string;
  label: string;
  hasToken: boolean;
  onOpenUsage: () => void;
}) {
  const pushOn = useNotifyPrefsStore((s) => s.threadPush[serverId] === true);
  const prefs = useNotifyPrefsStore((s) => s.prefs[serverId]);
  const error = useNotifyPrefsStore((s) => s.errors[serverId] ?? null);
  const previewsFeature = usePushPreviewsStore((s) => s.feature[serverId] === true);
  // K2 0.46.16: Home chat pushes (a Voice & Chat only login has no Thread
  // bell, but gets these).
  const homePush = useThreadFilesOn(scopeFor(serverId), HOME_CHAT_PUSH_FEATURE);
  // Read receipts in Home chat DMs (only where Sew has them).
  const homeReceipts = useThreadFilesOn(scopeFor(serverId), HOME_CHAT_READ_RECEIPTS_FEATURE);
  useEffect(() => {
    if (pushOn) void readBackPreviews(serverId);
  }, [serverId, pushOn]);
  const showBell = pushOn && !!prefs;
  if (!showBell && !hasToken) return null;
  const labelId = `server-settings-notify-label-${serverId}`;
  return (
    <Group label="Shortcuts" testId="server-settings-shortcuts">
      {showBell && prefs ? (
        <div
          className="flex items-center justify-between"
          style={{ minHeight: 44, padding: "6px 12px 6px 16px", gap: 12 }}
          data-testid="server-settings-notify"
        >
          <span className="min-w-0 flex flex-col">
            <span className="text-[17px]" id={labelId}>
              Notifications
            </span>
            <span
              className="text-[13px] truncate"
              style={{ color: error ? RED : MUTED }}
              data-testid="server-settings-notify-status"
            >
              {error ? `Could not save: ${error}` : serverBellStatus(prefs)}
            </span>
          </span>
          <Switch
            on={prefs.server.enabled}
            disabled={false}
            labelledBy={labelId}
            onToggle={() =>
              void useNotifyPrefsStore
                .getState()
                .setServerEnabled(serverId, !prefs.server.enabled)
            }
          />
        </div>
      ) : null}
      {showBell && prefs?.server.enabled && previewsFeature ? (
        <PreviewsRow serverId={serverId} />
      ) : null}
      {hasToken && homePush ? <HomeChatTextRow serverId={serverId} topRule={showBell} /> : null}
      {hasToken && homeReceipts ? <HomeChatReceiptsRow serverId={serverId} topRule={showBell || homePush} /> : null}
      {/* Badge-push delivery counts; renders only where badge totals work
          (push available on iOS) — see BadgeDiagnostics.tsx. */}
      {showBell ? <BadgeDiagnosticsRow serverId={serverId} /> : null}
      {hasToken ? (
        <button
          type="button"
          className="w-full flex items-center justify-between text-left text-[17px]"
          style={{
            minHeight: 44,
            padding: "11px 16px",
            borderTop: showBell || homePush || homeReceipts ? HAIRLINE : undefined,
          }}
          aria-label={`Usage on ${label}`}
          data-testid="server-settings-usage"
          onClick={onOpenUsage}
        >
          <span>Usage</span>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke={MUTED} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <polyline points="9 18 15 12 9 6" />
          </svg>
        </button>
      ) : null}
    </Group>
  );
}

/** Notifications sub-row (K2 0.46.1 `push-previews-v1`): this phone's
 *  "Show message previews" pref for the server. Toggling re-registers
 *  with the server (`setServerPreviews`). The owner's master switch
 *  (`previewsAllowed` false) locks it off. */
function PreviewsRow({ serverId }: { serverId: string }) {
  const pref = usePushPreviewsStore((s) => s.previews[serverId] ?? true);
  const allowed = usePushPreviewsStore((s) => s.allowed[serverId] !== false);
  const error = usePushPreviewsStore((s) => s.errors[serverId] ?? null);
  const labelId = `server-settings-previews-label-${serverId}`;
  const status =
    error ??
    (allowed
      ? "Show the first lines of new messages in notifications."
      : "Turned off by the server owner");
  return (
    <div
      className="flex items-center justify-between"
      style={{ minHeight: 44, padding: "6px 12px 6px 16px", gap: 12, borderTop: HAIRLINE }}
      data-testid="server-settings-previews"
    >
      <span className="min-w-0 flex flex-col">
        <span className="text-[17px]" id={labelId}>
          Show message previews
        </span>
        <span
          className="text-[13px]"
          style={{ color: error ? RED : MUTED, lineHeight: 1.35 }}
          data-testid="server-settings-previews-status"
        >
          {status}
        </span>
      </span>
      <Switch
        on={allowed && pref}
        disabled={!allowed}
        labelledBy={labelId}
        onToggle={() => void setServerPreviews(serverId, !pref)}
      />
    </div>
  );
}

/** Home chat's "Show message text" (K2 0.46.16 `home-chat-push-v1`,
 *  `/cli/home-chat/push-prefs`): this person's choice on the server, for
 *  every phone of theirs. The owner's switch (`serverPreviews` false)
 *  locks it off. This phone's own "Show message previews" still keeps the
 *  words off its lock screen. */
export function HomeChatTextRow({ serverId, topRule }: { serverId: string; topRule: boolean }) {
  const prefs = useHomeChatNotify((s) => s.prefs[serverId] ?? null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void refreshHomeChatPushPrefs(scopeFor(serverId)).then((e) => {
      if (live && e) setError(e);
    });
    return () => {
      live = false;
    };
  }, [serverId]);
  if (!prefs) return null;
  const allowed = prefs.serverPreviews;
  const labelId = `server-settings-chat-text-label-${serverId}`;
  const status = error ?? (allowed ? "Show the words of chat messages in notifications." : "Turned off by the server owner");
  return (
    <div
      className="flex items-center justify-between"
      style={{ minHeight: 44, padding: "6px 12px 6px 16px", gap: 12, borderTop: topRule ? HAIRLINE : undefined }}
      data-testid="server-settings-chat-text"
    >
      <span className="min-w-0 flex flex-col">
        <span className="text-[17px]" id={labelId}>
          Show chat message text
        </span>
        <span className="text-[13px]" style={{ color: error ? RED : MUTED, lineHeight: 1.35 }} data-testid="server-settings-chat-text-status">
          {status}
        </span>
      </span>
      <Switch
        on={allowed && prefs.previews}
        disabled={!allowed}
        labelledBy={labelId}
        onToggle={() => {
          setError(null);
          void setHomeChatTextPref(scopeFor(serverId), !prefs.previews).then((e) => e && setError(e));
        }}
      />
    </div>
  );
}

/** Home chat's "Send read receipts" (`home-chat-read-receipts-v1`,
 *  `/cli/home-chat/read-receipts`): this person's choice on the server.
 *  It is reciprocal: off, no one's Seen shows here either. The server's
 *  own policy off shows it off and locked. Optimistic; a refusal puts it
 *  back. */
export function HomeChatReceiptsRow({ serverId, topRule }: { serverId: string; topRule: boolean }) {
  const settings = useHomeChatReceipts((s) => s.settings[serverId] ?? null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void refreshHomeChatReceiptSettings(scopeFor(serverId)).then((e) => {
      if (live && e) setError(e);
    });
    return () => {
      live = false;
    };
  }, [serverId]);
  if (!settings) return null;
  const allowed = settings.installEnabled;
  const labelId = `server-settings-receipts-label-${serverId}`;
  const status = error ?? (allowed ? READ_RECEIPTS_HINT : READ_RECEIPTS_INSTALL_OFF);
  return (
    <div
      className="flex items-center justify-between"
      style={{ minHeight: 44, padding: "6px 12px 6px 16px", gap: 12, borderTop: topRule ? HAIRLINE : undefined }}
      data-testid="server-settings-receipts"
    >
      <span className="min-w-0 flex flex-col">
        <span className="text-[17px]" id={labelId}>
          {READ_RECEIPTS_LABEL}
        </span>
        <span className="text-[13px]" style={{ color: error ? RED : MUTED, lineHeight: 1.35 }} data-testid="server-settings-receipts-status">
          {status}
        </span>
      </span>
      <Switch
        on={allowed && settings.share}
        disabled={!allowed}
        labelledBy={labelId}
        onToggle={() => {
          setError(null);
          void setHomeChatShareReceipts(scopeFor(serverId), !settings.share).then((e) => e && setError(e));
        }}
      />
    </div>
  );
}

/** The end of a password sign-in that named this phone, however much it is
 *  used ("Jun 15, 2027"), or null when the server didn't say. */
function lastDay(iso: string | null): string | null {
  const at = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(at)
    ? new Date(at).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" })
    : null;
}

/** How this phone signs in (K2 0.46.4 `companion-pairing-v1`): paired; a
 *  password sign-in that named this phone (`login-as-device-v1`), which
 *  lasts as a pairing does, so it offers no switch; or a plain password
 *  session with "Switch to pairing" where the server offers it. The switch asks for the password once (never stored): a code for
 *  this login, the pairing, then the old session is logged out. */
/** The Switch-to-pairing progress line, per pairing step. */
const SWITCH_STEPS: Record<PairStep | "code", string> = {
  code: "Checking your password…",
  pair: "Pairing this phone…",
  leave: "Signing out the password sign-in…",
  save: "Saving this phone…",
};

function PairingGroup({
  serverId,
  paired,
  deviceLogin,
}: {
  serverId: string;
  paired: boolean;
  deviceLogin: DeviceLogin | null;
}) {
  const scope = scopeFor(serverId);
  const supported = useThreadFilesOn(scope, FEATURE_COMPANION_PAIRING);
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [justPaired, setJustPaired] = useState(false);
  const [stepText, setStepText] = useState("");
  if (!paired && !deviceLogin && !supported) return null;
  const ends = lastDay(deviceLogin?.maxExpiresAt ?? null);

  const onSwitch = async () => {
    if (!password || busy) return;
    setBusy(true);
    setError(null);
    const r = await switchToPairing(serverId, password, (step) => setStepText(SWITCH_STEPS[step]));
    setBusy(false);
    setStepText("");
    if (!r.ok) {
      setError(r.error);
      return;
    }
    setPassword("");
    setOpen(false);
    setJustPaired(true);
  };

  return (
    <Group label="Sign-in" testId="server-settings-pairing">
      <ValueRow
        label="Signed in with"
        value={paired ? "Pairing" : "Password"}
        testId="server-settings-signin-kind"
      />
      {paired ? (
        <>
          {justPaired ? (
            <p
              className="text-[15px] font-semibold flex items-center"
              style={{ color: "var(--color-status-ok)", padding: "4px 16px 4px", gap: 6 }}
              data-testid="server-settings-pair-success"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d="M5 12.5l4.5 4.5L19 7.5" />
              </svg>
              Paired
            </p>
          ) : null}
          <p className="text-[13px]" style={{ color: MUTED, padding: "0 16px 12px", lineHeight: 1.35 }}>
            This phone stays signed in without a password while you use it. Signing out ends the pairing.
          </p>
        </>
      ) : deviceLogin ? (
        <p className="text-[13px]" style={{ color: MUTED, padding: "0 16px 12px", lineHeight: 1.35 }} data-testid="server-settings-device-login">
          This phone stays signed in while you use it. After 30 days without use{ends ? `, and on ${ends} at the latest` : ""}, sign in
          with your password again.
        </p>
      ) : open ? (
        <div style={{ padding: "4px 16px 14px", borderTop: HAIRLINE }} data-testid="server-settings-pair-switch">
          <p className="text-[13px]" style={{ color: MUTED, lineHeight: 1.35, marginTop: 8 }}>
            Pairing keeps this phone signed in without your password, even when web access is off. Enter your
            password once to switch. {productNameOf(scope)} doesn't keep it.
          </p>
          <input
            type="password"
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
              setError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") void onSwitch();
            }}
            placeholder="Password"
            autoCapitalize="off"
            autoCorrect="off"
            autoComplete="current-password"
            spellCheck={false}
            disabled={busy}
            className="k2-tile w-full"
            data-radius="pill"
            style={{ minHeight: 40, padding: "0 16px", borderRadius: "var(--radius-pill)", color: "var(--color-text-primary)", fontSize: 16, marginTop: 10 }}
            data-testid="server-settings-pair-password"
          />
          {busy && stepText ? (
            <p className="text-[13px]" style={{ color: "var(--color-text-primary)", marginTop: 8 }} aria-live="polite" data-testid="server-settings-pair-step">
              {stepText}
            </p>
          ) : null}
          {error ? (
            <p className="text-[13px]" style={{ color: RED, marginTop: 8 }} data-testid="server-settings-pair-error">
              {error}
            </p>
          ) : null}
          <div className="flex" style={{ gap: 10, marginTop: 10 }}>
            <button
              type="button"
              className="flex-1 text-[17px] k2-tile"
              data-radius="pill"
              style={{ minHeight: 40, borderRadius: "var(--radius-pill)", color: "var(--color-text-primary)" }}
              disabled={busy}
              onClick={() => {
                setOpen(false);
                setPassword("");
                setError(null);
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              className="flex-1 text-[17px] font-semibold k2-filled-button"
              data-radius="pill"
              style={{ minHeight: 40, borderRadius: "var(--radius-pill)", opacity: !password || busy ? 0.4 : 1 }}
              disabled={!password || busy}
              onClick={() => void onSwitch()}
              data-testid="server-settings-pair-confirm"
            >
              {busy ? "Switching…" : "Switch"}
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          className="w-full text-left text-[17px]"
          style={{ minHeight: 44, padding: "11px 16px", color: "var(--color-accent-text)", borderTop: HAIRLINE }}
          onClick={() => setOpen(true)}
          data-testid="server-settings-pair-open"
        >
          Switch to pairing
        </button>
      )}
    </Group>
  );
}

function Group({ label, testId, children }: { label: string; testId: string; children: ReactNode }) {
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
    </section>
  );
}

function ValueRow({
  label,
  value,
  divider,
  testId,
}: {
  label: string;
  value: ReactNode;
  divider?: boolean;
  testId?: string;
}) {
  return (
    <div
      className="flex items-center justify-between text-[17px]"
      style={{ minHeight: 44, padding: "11px 16px", borderTop: divider ? HAIRLINE : undefined, gap: 16 }}
    >
      <span className="shrink-0">{label}</span>
      <span className="truncate text-right" style={{ color: MUTED }} data-testid={testId}>
        {value}
      </span>
    </div>
  );
}
