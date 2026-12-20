import { useState } from "react";
import type { ServerScope } from "../api/scope";
import { useBackHandler } from "../lib/androidBack";
import { useSessionIdentity } from "../lib/useSessionIdentity";
import { useProjectRow } from "./AgentAccessPanel";
import { AgentSettingsBody } from "./AgentSettingsPage";
import { AgentWorkspaceTab } from "./AgentWorkspaceTab";
import { GlassCloseButton } from "./GlassCloseButton";
import type { StubAgent } from "./stubData";
import { WorkspaceAvatar } from "./WorkspaceAvatar";
import type { IconTarget } from "./workspaceIcon";

const MUTED = "var(--color-text-muted)";
const PICTURE_PX = 72;

export type DrawerTab = "workspace" | "agent";

const TABS: { id: DrawerTab; label: string }[] = [
  { id: "workspace", label: "Workspace" },
  { id: "agent", label: "Agent" },
];

/**
 * The chat header's picture or name bubble → this agent's drawer, two
 * tabs like the desktop's: Workspace (the WorkspacePanel's sections, to
 * read) and Agent (picture, colour, name and handle, settings and the
 * twelve switches). The picture on the Agent tab opens Change icon
 * (`onChangeIcon`, AgentIconSheet), as the header picture used to.
 */
export function AgentDrawerSheet({
  scope,
  agent,
  target,
  onChangeIcon,
  onClose,
  initialTab = "agent",
}: {
  scope: ServerScope;
  agent: StubAgent;
  target: IconTarget;
  /** Null: this login can't change the picture (it's shown, not a button). */
  onChangeIcon: (() => void) | null;
  onClose: () => void;
  initialTab?: DrawerTab;
}) {
  const [tab, setTab] = useState<DrawerTab>(initialTab);
  const identity = useSessionIdentity(scope);
  const { row, failed, reload } = useProjectRow(scope, target.projectId);
  // Android Back closes the drawer (a sheet over it takes Back first).
  useBackHandler(true, onClose);

  const name = target.name || agent.name;
  const handle = row && typeof row.handle === "string" ? row.handle : agent.addr && !agent.addr.includes("/") ? agent.addr : "";
  const color = (row && typeof row.color === "string" && row.color) || agent.color || null;
  const initial = (name || "?").slice(0, 1).toUpperCase();
  const picture = (
    <WorkspaceAvatar initial={initial} color={agent.color} iconUrl={agent.iconUrl} size={PICTURE_PX} fontSize={30} fallback="var(--color-bg-elevated)" />
  );

  return (
    <div
      className="absolute inset-0 flex items-end justify-center"
      style={{ background: "var(--color-scrim)", zIndex: 30 }}
      data-testid="agent-drawer"
      onClick={(e) => {
        e.stopPropagation();
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-label={`${name}: workspace and agent`}
        className="w-full k2-tile k2-tile-sheet flex flex-col zen-font"
        data-radius="sheet"
        style={{
          borderTopLeftRadius: "var(--radius-sheet)",
          borderTopRightRadius: "var(--radius-sheet)",
          height: "88%",
          color: "var(--color-text-primary)",
        }}
      >
        <div className="flex items-center shrink-0" style={{ padding: "10px 12px 6px 16px", gap: 8 }}>
          <div role="tablist" aria-label="Workspace or Agent" className="flex flex-1 justify-center" style={{ gap: 6 }}>
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={tab === t.id}
                className="text-[15px] font-semibold"
                data-radius="pill"
                style={{
                  minHeight: 34,
                  padding: "0 16px",
                  borderRadius: "var(--radius-pill)",
                  background: tab === t.id ? "var(--color-accent-fill)" : "transparent",
                  color: tab === t.id ? "var(--color-on-accent)" : MUTED,
                }}
                onClick={() => setTab(t.id)}
                data-testid={`agent-drawer-tab-${t.id}`}
              >
                {t.label}
              </button>
            ))}
          </div>
          <GlassCloseButton onClick={onClose} label="Close" testId="agent-drawer-close" />
        </div>
        <div
          className="flex-1 min-h-0 overflow-y-auto"
          style={{ padding: "0 16px calc(24px + var(--safe-bottom))", WebkitOverflowScrolling: "touch" }}
          role="tabpanel"
          data-testid={`agent-drawer-panel-${tab}`}
        >
          {tab === "agent" ? (
            <>
              <div className="flex flex-col items-center" style={{ gap: 6, paddingTop: 12 }} data-testid="agent-drawer-profile">
                {onChangeIcon ? (
                  <button
                    type="button"
                    className="flex bg-transparent border-0 p-0"
                    data-radius="avatar"
                    style={{ borderRadius: "var(--radius-avatar)" }}
                    aria-label={`Change icon for ${name}`}
                    onClick={onChangeIcon}
                    data-testid="agent-drawer-picture"
                    data-corner-bare=""
                  >
                    {picture}
                  </button>
                ) : (
                  <span className="flex" data-testid="agent-drawer-picture">
                    {picture}
                  </span>
                )}
                <div className="text-[19px] font-semibold text-center" data-testid="agent-drawer-name">
                  {name}
                </div>
                {handle ? (
                  <div className="text-[14px]" style={{ color: MUTED }} data-testid="agent-drawer-handle">
                    @{handle}
                  </div>
                ) : null}
                {color ? (
                  <div className="flex items-center text-[13px]" style={{ gap: 6, color: MUTED }} data-testid="agent-drawer-color">
                    <span aria-hidden data-radius="circle" style={{ width: 12, height: 12, borderRadius: "var(--radius-circle)", background: color }} />
                    <span>Color {color}</span>
                  </div>
                ) : null}
              </div>
              {row ? (
                <AgentSettingsBody scope={scope} row={row} name={name} identity={identity} onChanged={reload} compact />
              ) : failed ? (
                <Failed />
              ) : null}
            </>
          ) : row ? (
            <AgentWorkspaceTab scope={scope} row={row} identity={identity} />
          ) : failed ? (
            <Failed />
          ) : null}
        </div>
      </div>
    </div>
  );
}

function Failed() {
  return (
    <p className="text-[15px] text-center" style={{ color: MUTED, marginTop: 32 }} data-testid="agent-drawer-failed">
      Couldn't load this agent's settings.
    </p>
  );
}
