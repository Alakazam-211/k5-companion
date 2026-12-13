import { useState } from "react";
import { HOME_NAME_MAX, type Home } from "./homes";
import { CheckIcon } from "./icons";
import { GroupGlyph } from "./groups/GroupGlyph";
import { isPeopleGroup, PEOPLE_DELETE_TEXT } from "./groups/peopleGroup";
import { useBackHandler } from "../lib/androidBack";
import { HOME_GRID_CHOICES, HOME_GRID_DEFAULT, homeGridLabel, type HomeGridSize } from "./homeGrid";

const ITEM = {
  gap: 10,
  padding: "10px 12px",
  minHeight: 44,
  borderRadius: "var(--radius-row)",
  color: "var(--color-text-primary)",
} as const;

type Mode = { kind: "list" } | { kind: "new" } | { kind: "rename" } | { kind: "delete" };

/**
 * The Home tab's title dropdown (HM4): the groups (Homes) on this device
 * (check on the current one), then New group…, Rename… and Delete. Same glass menu
 * as the focus-group switcher. Delete is off on the last Home.
 */
export function HomeMenu({
  homes,
  currentId,
  syncedFrom = null,
  syncNotice = null,
  onDismissSyncNotice,
  onSelect,
  onCreate,
  onRename,
  onDelete,
  onClose,
  gridSize = HOME_GRID_DEFAULT,
  onGridSize,
  onEditGroups,
}: {
  /** Home groups (K2 0.46.13): open the Groups sheet on its list. */
  onEditGroups?: () => void;
  homes: Home[];
  currentId: string;
  /** The server Home syncs from (K2 0.46.1), or null when not syncing. */
  syncedFrom?: string | null;
  /** "This phone was removed from Home sync on {server}." (one-time). */
  syncNotice?: string | null;
  onDismissSyncNotice?: () => void;
  onSelect: (id: string) => void;
  onCreate: (name: string) => void;
  onRename: (name: string) => void;
  onDelete: () => void;
  onClose: () => void;
  /** The current Home's top grid size (this phone). */
  gridSize?: number;
  onGridSize?: (size: HomeGridSize) => void;
}) {
  const current = homes.find((h) => h.id === currentId) ?? homes[0];
  const [mode, setMode] = useState<Mode>({ kind: "list" });
  const [name, setName] = useState("");
  const lastHome = homes.length <= 1;
  // The People group (K2 0.46.16) is never deleted, like the last group.
  const people = isPeopleGroup(current);
  const noDelete = lastHome || people;
  const noDeleteWhy = people ? PEOPLE_DELETE_TEXT : lastHome ? "The last group can’t be deleted." : undefined;
  // Android Back: the name form's Cancel (back to the list), else the
  // backdrop tap that closes the menu.
  useBackHandler(true, () => {
    if (mode.kind === "new" || mode.kind === "rename") setMode({ kind: "list" });
    else onClose();
  });

  const submitName = () => {
    const clean = name.trim();
    if (!clean) return;
    if (mode.kind === "new") onCreate(clean);
    else onRename(clean);
    onClose();
  };

  return (
    <>
      <button
        type="button"
        aria-label="Close groups"
        className="fixed inset-0 bg-transparent border-0 p-0"
        style={{ zIndex: 29 }}
        data-no-pin="1"
        onClick={onClose}
        data-testid="home-title-backdrop"
      />
      <div
        role="menu"
        aria-label="Groups"
        className="zen-glass absolute flex flex-col"
        data-no-pin="1"
        data-testid="home-title-menu"
        data-radius="box"
        style={{
          zIndex: 30,
          top: "calc(env(safe-area-inset-top) + 52px)",
          left: "50%",
          transform: "translateX(-50%)",
          width: "min(260px, calc(100vw - 32px))",
          maxHeight: "60vh",
          borderRadius: "var(--radius-box)",
          color: "var(--color-text-primary)",
        }}
      >
        {/* The scroll is inside: the glass is drawn on layers of the menu. */}
        <div className="min-h-0 overflow-y-auto" style={{ padding: 6 }}>
        {mode.kind === "new" || mode.kind === "rename" ? (
          <form
            className="flex flex-col"
            style={{ gap: 8, padding: 6 }}
            onSubmit={(e) => {
              e.preventDefault();
              submitName();
            }}
          >
            <span className="text-[13px] font-semibold" style={{ color: "var(--color-text-muted)" }}>
              {mode.kind === "new" ? "New group" : `Rename ${current.name}`}
            </span>
            <input
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Group name"
              aria-label="Group name"
              maxLength={HOME_NAME_MAX}
              className="k2-tile k2-tile-raised outline-none text-[16px]"
              data-radius="pill"
              style={{ height: 40, borderRadius: "var(--radius-pill)", padding: "0 16px", color: "var(--color-text-primary)" }}
              data-testid="home-name-input"
            />
            <span className="flex" style={{ gap: 8 }}>
              <button
                type="button"
                className="flex-1 bg-transparent border-0 text-[16px]"
                data-radius="pill"
                style={{ height: 40, borderRadius: "var(--radius-pill)", color: "var(--color-text-muted)" }}
                onClick={() => setMode({ kind: "list" })}
                data-testid="home-name-cancel"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="flex-1 border-0 text-[16px] font-semibold disabled:opacity-40 k2-filled-button"
                data-radius="pill"
                style={{ height: 40, borderRadius: "var(--radius-pill)" }}
                disabled={!name.trim()}
                data-testid="home-name-save"
              >
                {mode.kind === "new" ? "Create" : "Save"}
              </button>
            </span>
          </form>
        ) : (
          <>
            {syncNotice ? (
              <div
                className="flex items-start text-[13px]"
                style={{ gap: 8, padding: "8px 12px", color: "var(--color-status-warn-text)", lineHeight: 1.35 }}
                data-testid="home-menu-sync-notice"
              >
                <span className="flex-1 min-w-0">This phone was removed from Home sync on {syncNotice}.</span>
                {onDismissSyncNotice ? (
                  <button
                    type="button"
                    className="shrink-0 bg-transparent border-0 p-0 font-semibold"
                    style={{ color: "var(--color-accent-text)" }}
                    onClick={onDismissSyncNotice}
                    data-testid="home-menu-sync-notice-ok"
                  >
                    OK
                  </button>
                ) : null}
              </div>
            ) : syncedFrom ? (
              <div
                className="text-[13px] truncate"
                style={{ padding: "6px 12px 4px", color: "var(--color-text-muted)" }}
                data-testid="home-menu-synced-from"
              >
                Synced from {syncedFrom}
              </div>
            ) : null}
            {homes.map((h, i) => {
              const on = h.id === current.id;
              return (
                <button
                  key={h.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={on}
                  className="w-full flex items-center text-left bg-transparent border-0"
                  data-radius="row"
                  style={ITEM}
                  onClick={() => {
                    onSelect(h.id);
                    onClose();
                  }}
                  data-testid={`home-option-${h.id}`}
                >
                  <span
                    aria-hidden
                    className="shrink-0 flex items-center justify-center"
                    style={{ width: 20, color: on ? "var(--color-accent-text)" : "var(--color-text-muted)" }}
                  >
                    <GroupGlyph icon={h.icon} n={i + 1} size={18} />
                  </span>
                  <span className="flex-1 min-w-0 truncate text-[16px]">{h.name}</span>
                  <span className="shrink-0 text-[13px]" style={{ color: "var(--color-text-muted)" }}>
                    {h.rows.length}
                  </span>
                  <span aria-hidden className="shrink-0" style={{ width: 16, color: "var(--color-accent-text)" }}>
                    {on ? (
                      <CheckIcon size={16} strokeWidth={2.6} testId="home-check" />
                    ) : null}
                  </span>
                </button>
              );
            })}
            <div aria-hidden style={{ height: 1, margin: "4px 8px", background: "var(--color-wash-2)" }} />
            {onEditGroups ? (
              <button
                type="button"
                role="menuitem"
                className="w-full flex items-center text-left bg-transparent border-0 text-[16px]"
                data-radius="row"
                style={ITEM}
                onClick={onEditGroups}
                data-testid="home-menu-groups"
              >
                Edit groups…
              </button>
            ) : null}
            <button
              type="button"
              role="menuitem"
              className="w-full flex items-center text-left bg-transparent border-0 text-[16px]"
              data-radius="row"
              style={ITEM}
              onClick={() => {
                setName("");
                setMode({ kind: "new" });
              }}
              data-testid="home-menu-new"
            >
              New group…
            </button>
            <button
              type="button"
              role="menuitem"
              className="w-full flex items-center text-left bg-transparent border-0 text-[16px]"
              data-radius="row"
              style={ITEM}
              onClick={() => {
                setName(current.name);
                setMode({ kind: "rename" });
              }}
              data-testid="home-menu-rename"
            >
              Rename…
            </button>
            {onGridSize ? (
              <div className="flex items-center" data-radius="row" style={{ ...ITEM, gap: 8 }} data-testid="home-menu-grid">
                <span className="flex-1 min-w-0 truncate text-[16px]">Top grid</span>
                <span
                  role="radiogroup"
                  aria-label="Top grid size"
                  className="shrink-0 flex rounded-pill"
                  style={{ background: "var(--color-wash-2)", padding: 2, ["--k2-pill-h" as string]: "32px" }}
                >
                  {HOME_GRID_CHOICES.map((n) => {
                    const on = n === gridSize;
                    return (
                      <button
                        key={n}
                        type="button"
                        role="radio"
                        aria-checked={on}
                        className="border-0 rounded-pill k2-pill-in text-[14px]"
                        style={{
                          minWidth: 34,
                          height: 28,
                          ["--k2-gap" as string]: "2px",
                          padding: "0 8px",
                          background: on ? "var(--color-accent-fill)" : "transparent",
                          color: on ? "var(--color-on-accent)" : "var(--color-text-primary)",
                        }}
                        onClick={() => onGridSize(n)}
                        data-testid={`home-grid-${n}`}
                      >
                        {homeGridLabel(n)}
                      </button>
                    );
                  })}
                </span>
              </div>
            ) : null}
            {mode.kind === "delete" ? (
              <button
                type="button"
                role="menuitem"
                className="w-full flex items-center text-left bg-transparent border-0 text-[16px] font-semibold"
                data-radius="row"
                style={{ ...ITEM, color: "var(--color-status-error)" }}
                onClick={() => {
                  onDelete();
                  onClose();
                }}
                data-testid="home-menu-delete-confirm"
              >
                <span className="truncate">Delete “{current.name}”?</span>
              </button>
            ) : (
              <button
                type="button"
                role="menuitem"
                aria-disabled={noDelete || undefined}
                disabled={noDelete}
                title={noDeleteWhy}
                className="w-full flex items-center text-left bg-transparent border-0 text-[16px] disabled:opacity-40"
                data-radius="row"
                style={{ ...ITEM, color: "var(--color-status-error)" }}
                onClick={() => setMode({ kind: "delete" })}
                data-testid="home-menu-delete"
              >
                Delete
              </button>
            )}
          </>
        )}
        </div>
      </div>
    </>
  );
}
