import { useRef, useState, type ChangeEvent } from "react";
import { WORKSPACE_COLORS } from "./newWorkspace";
import type { StubAgent } from "./stubData";
import { WorkspaceAvatar } from "./WorkspaceAvatar";
import { iconFromFile, workspaceLookOf, type IconTarget, type WorkspaceLook } from "./workspaceIcon";
import { saveWorkspaceLook } from "./workspaceLookSave";
import { useZenStore } from "./zenStore";
import { useBackHandler } from "../lib/androidBack";
import { AgentSettingsPage } from "./AgentSettingsPage";
import { RowChevron } from "./RowChevron";
import { useZenScope } from "./zenScope";

const PREVIEW_PX = 96;

/**
 * Zen chat header avatar → "Change icon". Edits the workspace's icon and
 * colour (sidecar chats share their workspace's), the way desktop's
 * Settings → Workspaces does: photo (centre-cropped square, resized here),
 * Remove (back to the coloured initial), colour swatches. Save writes
 * `POST /cli/projects/update` and patches every avatar optimistically.
 * Also the door to the agent's settings and permissions (AgentSettingsPage),
 * unless it was opened from the agent drawer, whose Agent tab shows them.
 */
export function AgentIconSheet({
  agent,
  target,
  onClose,
  settingsDoor = true,
}: {
  agent: StubAgent;
  target: IconTarget;
  onClose: () => void;
  settingsDoor?: boolean;
}) {
  const [before] = useState<WorkspaceLook>(() =>
    workspaceLookOf(useZenStore.getState().agents, target.path, agent)
  );
  const [draft, setDraft] = useState<WorkspaceLook>(before);
  const [reading, setReading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [details, setDetails] = useState(false);
  const scope = useZenScope();
  const fileRef = useRef<HTMLInputElement>(null);
  const busy = reading || saving;
  const dirty = draft.iconUrl !== before.iconUrl || draft.color !== before.color;
  const initial = (target.name || agent.name || "?").slice(0, 1).toUpperCase();
  // Android Back = Cancel (held while a save is in flight).
  useBackHandler(!details, () => {
    if (!saving) onClose();
  });

  const onFile = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setReading(true);
    setError(null);
    iconFromFile(file)
      .then((iconUrl) => setDraft((d) => ({ ...d, iconUrl })))
      .catch((err: unknown) =>
        setError(err instanceof Error && err.message ? err.message : "Could not use that image")
      )
      .finally(() => setReading(false));
  };

  const save = async () => {
    if (busy || !dirty) return;
    setSaving(true);
    setError(null);
    const r = await saveWorkspaceLook(target, before, draft);
    setSaving(false);
    if (r.ok) onClose();
    else setError(r.error);
  };

  const pill = "text-[15px] k2-tile k2-tile-raised";
  const pillStyle = { minHeight: 36, padding: "0 14px", borderRadius: "var(--radius-pill)", color: "var(--color-text-primary)" };

  return (
    <div
      className="absolute inset-0 flex items-end justify-center"
      style={{ background: "var(--color-scrim)", zIndex: 30 }}
      data-testid="agent-icon-sheet"
      onClick={(e) => {
        e.stopPropagation();
        if (e.target === e.currentTarget && !saving) onClose();
      }}
    >
      <div
        role="dialog"
        aria-label="Change icon"
        className="w-full k2-tile k2-tile-sheet flex flex-col items-center overflow-y-auto"
        data-radius="sheet"
        style={{
          borderTopLeftRadius: "var(--radius-sheet)",
          borderTopRightRadius: "var(--radius-sheet)",
          padding: "16px 16px max(12px, var(--safe-bottom))",
          maxHeight: "90%",
          gap: 14,
          color: "var(--color-text-primary)",
        }}
      >
        <div className="flex flex-col items-center" style={{ gap: 2 }}>
          <h2 className="text-[17px] font-semibold text-center">Change icon</h2>
          <p className="text-[12px] text-center" style={{ color: "var(--color-text-muted)" }} data-testid="agent-icon-subtitle">
            Icon for {target.name}
          </p>
        </div>

        <span data-testid="agent-icon-preview" data-icon={draft.iconUrl ?? ""} className="flex">
          <WorkspaceAvatar
            initial={initial}
            color={draft.color}
            iconUrl={draft.iconUrl}
            size={PREVIEW_PX}
            fontSize={38}
            fallback="var(--color-bg-elevated)"
          />
        </span>

        <div className="flex flex-wrap justify-center" style={{ gap: 8 }}>
          <button
            type="button"
            className={pill}
            data-radius="pill"
            style={pillStyle}
            disabled={busy}
            onClick={() => fileRef.current?.click()}
            data-testid="agent-icon-choose"
          >
            {reading ? "Reading…" : "Choose Photo"}
          </button>
          {draft.iconUrl ? (
            <button
              type="button"
              className={pill}
              data-radius="pill"
              style={{ ...pillStyle, color: "var(--color-status-error)" }}
              disabled={busy}
              onClick={() => setDraft((d) => ({ ...d, iconUrl: null }))}
              data-testid="agent-icon-remove"
            >
              Remove icon
            </button>
          ) : null}
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            hidden
            onChange={onFile}
            data-testid="agent-icon-file"
          />
        </div>

        <div className="flex flex-col items-center w-full" style={{ gap: 6 }}>
          <span className="text-[13px]" style={{ color: "var(--color-text-muted)" }}>
            Color (shown without a photo)
          </span>
          <div className="flex flex-wrap justify-center" style={{ gap: 10 }} role="radiogroup" aria-label="Color">
            {WORKSPACE_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                role="radio"
                aria-checked={draft.color === c}
                aria-label={c}
                disabled={busy}
                onClick={() => setDraft((d) => ({ ...d, color: c }))}
                data-radius="circle"
                style={{
                  width: 30,
                  height: 30,
                  borderRadius: "var(--radius-circle)",
                  background: c,
                  boxShadow: draft.color === c ? "0 0 0 2px var(--color-bg), 0 0 0 4px var(--color-text-primary)" : undefined,
                }}
                data-testid={`agent-icon-color-${c.slice(1)}`}
              />
            ))}
          </div>
        </div>

        {error ? (
          <p role="alert" className="text-[13px] text-center" style={{ color: "var(--color-status-error-text)" }} data-testid="agent-icon-error">
            {error}
          </p>
        ) : null}

        {settingsDoor ? (
          <button
            type="button"
            className="w-full flex items-center justify-between text-[15px] k2-tile k2-tile-raised shrink-0"
            data-radius="base"
            style={{ minHeight: 44, padding: "0 12px 0 14px", borderRadius: "calc(var(--radius-base) * 0.75 * var(--corner-fit))", ["--k2-r" as string]: "calc(var(--radius-base) * 0.75 * var(--corner-fit))", color: "var(--color-text-primary)" }}
            onClick={() => setDetails(true)}
            data-testid="agent-icon-settings"
          >
            <span>Settings and Permissions</span>
            <RowChevron />
          </button>
        ) : null}

        <button
          type="button"
          className="w-full font-semibold text-[17px] shrink-0 k2-filled-button"
          data-radius="pill"
          style={{
            minHeight: 44,
            borderRadius: "var(--radius-pill)",
            opacity: busy || !dirty ? 0.4 : 1,
          }}
          disabled={busy || !dirty}
          onClick={() => void save()}
          data-testid="agent-icon-save"
        >
          {saving ? "Saving…" : "Save"}
        </button>
        <button
          type="button"
          className="w-full text-[17px] bg-transparent border-0 shrink-0"
          style={{ minHeight: 40, color: "var(--color-text-muted)" }}
          disabled={saving}
          onClick={onClose}
          data-testid="agent-icon-cancel"
        >
          Cancel
        </button>
      </div>
      {details ? (
        <AgentSettingsPage scope={scope} projectId={target.projectId} name={target.name} onBack={() => setDetails(false)} />
      ) : null}
    </div>
  );
}
