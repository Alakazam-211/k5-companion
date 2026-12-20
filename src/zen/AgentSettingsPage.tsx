import { createPortal } from "react-dom";
import { notifySoundOn, type ServerScope } from "../api/scope";
import { useBackHandler } from "../lib/androidBack";
import { useSwipeBack } from "../lib/useSwipeBack";
import { useSessionIdentity } from "../lib/useSessionIdentity";
import { BackArrowButton } from "./BackArrowButton";
import { AgentAccessPanel, InfoGroup, useProjectRow } from "./AgentAccessPanel";
import { agentPermissionRows, agentSettingRows } from "./agentSettings";
import { AgentSoundGroup } from "./ComputerSounds";
import { AdminAgentSwitch, showAdminAgentSwitch } from "./AdminAgentSwitch";

const MUTED = "var(--color-text-muted)";

/** An agent's settings and permissions body: the Settings rows, this
 *  person's own sound switch for it (K5 0.47.7, ComputerSounds), its K5
 *  Admin Agent switch for the Owner (AdminAgentSwitch: the drawer's top
 *  row of Permissions, `compact`, or its own group here), the twelve
 *  switches (AgentAccessPanel) and the permissions beyond them. Shared by
 *  this page and the agent drawer's Agent tab. */
export function AgentSettingsBody({
  scope,
  row,
  name,
  identity,
  onChanged,
  compact = false,
}: {
  scope: ServerScope;
  row: Record<string, unknown>;
  name: string;
  identity: { owner?: boolean; role?: string | null; unverified?: boolean } | null;
  onChanged: () => Promise<unknown> | void;
  /** The agent drawer (labels as the desktop's drawer). */
  compact?: boolean;
}) {
  const projectId = typeof row.id === "string" ? row.id : "";
  const admin = !!projectId && showAdminAgentSwitch(scope, identity) ? (
    <AdminAgentSwitch key={`${scope.id}:${projectId}`} scope={scope} projectId={projectId} agentName={name} compact={compact} />
  ) : null;
  return (
    <>
      <InfoGroup label="Settings" rows={agentSettingRows(row, notifySoundOn(scope))} testId="agent-settings-group" />
      <AgentSoundGroup scope={scope} projectId={projectId} />
      {compact ? null : admin}
      <AgentAccessPanel scope={scope} row={row} agentName={name} identity={identity} onChanged={onChanged} topRow={compact ? admin : null} />
      <InfoGroup label="More permissions" rows={agentPermissionRows(row)} testId="agent-more-permissions-group" />
    </>
  );
}

/** An agent's settings and permissions (owner 2026-11-09), opened from
 *  its profile picture. On a server that takes phone writes
 *  (`agent-access-write-v1`) an Owner or Admin turns a switch on or off
 *  here with one tap. */
export function AgentSettingsPage({
  scope,
  projectId,
  name,
  onBack,
}: {
  scope: ServerScope;
  projectId: string;
  name: string;
  onBack: () => void;
}) {
  // Android Back and the left-edge swipe: back to the agent's sheet.
  const onTop = useBackHandler(true, onBack);
  const swipeRef = useSwipeBack(onBack, { enabled: onTop });
  const identity = useSessionIdentity(scope);
  const { row, failed, reload } = useProjectRow(scope, projectId);

  return createPortal(
    <div
      ref={swipeRef}
      className="fixed inset-0 flex flex-col zen-font"
      style={{ background: "var(--color-bg)", color: "var(--color-text-primary)", zIndex: 76, paddingTop: "env(safe-area-inset-top)" }}
      data-testid="agent-settings-page"
    >
      <div
        className="grid items-center shrink-0"
        style={{ gridTemplateColumns: "1fr minmax(0, auto) 1fr", minHeight: 44, padding: "12px 12px 8px", columnGap: 8 }}
      >
        <BackArrowButton onClick={onBack} testId="agent-settings-back" />
        <h1 className="text-[17px] font-semibold truncate pointer-events-none" data-testid="agent-settings-title">
          {name}
        </h1>
        <span />
      </div>
      <div
        className="flex-1 min-h-0 overflow-y-auto"
        style={{ padding: "0 16px calc(24px + var(--safe-bottom))", WebkitOverflowScrolling: "touch" }}
      >
        {row ? (
          <AgentSettingsBody scope={scope} row={row} name={name} identity={identity} onChanged={reload} />
        ) : failed ? (
          <p className="text-[15px] text-center" style={{ color: MUTED, marginTop: 32 }} data-testid="agent-settings-failed">
            Couldn't load this agent's settings.
          </p>
        ) : null}
      </div>
    </div>,
    document.body
  );
}
