import { RowChevron } from "./RowChevron";
import { ActivityMark, MARK_RING_PX, ROW_MARK_PX } from "./ActivityMark";
import type { TurnMark } from "./turnMarks";
import { isValidElement, memo, type ReactNode } from "react";
import type { RowActivity } from "./agentActivity";
import { StubMark } from "./StubMark";
import type { RowUnread } from "./unread";
import { MutedGlyph, RowUnreadCount, UnreadDot } from "./UnreadMarks";
import { WorkspaceAvatar } from "./WorkspaceAvatar";
import { zenTextPx } from "./zenFont";

export function sameUnread(a: RowUnread | null | undefined, b: RowUnread | null | undefined): boolean {
  if (a === b || (!a && !b)) return true;
  return (
    !!a && !!b && a.tone === b.tone && a.count === b.count && a.emphasis === b.emphasis && a.muted === b.muted
  );
}

/** Same line two: the same node, or the same element with the same props
 *  (the lists build `<RowSnippet preview={…} />` afresh every render). */
function sameNode(a: ReactNode, b: ReactNode): boolean {
  if (Object.is(a, b)) return true;
  if (!isValidElement(a) || !isValidElement(b) || a.type !== b.type || a.key !== b.key) return false;
  const pa = a.props as Record<string, unknown>;
  const pb = b.props as Record<string, unknown>;
  const ka = Object.keys(pa);
  return ka.length === Object.keys(pb).length && ka.every((k) => Object.is(pa[k], pb[k]));
}

/** Same activity by value: the lists derive `busy` afresh on every
 *  activity frame (a rollup, a newly parsed snapshot), equal or not. The
 *  row draws only its display and counts. */
export function sameBusy(a: RowActivity | null | undefined, b: RowActivity | null | undefined): boolean {
  if (a === b || (!a && !b)) return true;
  return (
    !!a &&
    !!b &&
    a.display === b.display &&
    a.counts.subagents === b.counts.subagents &&
    a.counts.tools === b.counts.tools &&
    a.counts.commands === b.counts.commands
  );
}

type RowProps = Parameters<typeof AgentRowContentInner>[0];
function sameRow(a: RowProps, b: RowProps): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)] as (keyof RowProps)[]);
  for (const k of keys) {
    if (k === "unread") {
      if (!sameUnread(a.unread, b.unread)) return false;
    } else if (k === "busy") {
      if (!sameBusy(a.busy, b.busy)) return false;
    } else if (k === "preview" || k === "avatar") {
      if (!sameNode(a[k], b[k])) return false;
    } else if (!Object.is(a[k], b[k])) return false;
  }
  return true;
}

/**
 * The inside of one Agents-list row: glass-edged avatar with its activity
 * dot, the name over the status line (activity, else preview), and the
 * time + chevron. Shared by the Agents list and the Home list so both
 * look the same. `serverChip` names the row's server (Home rows with several
 * servers); it sits right after the name, not by the time. In a search,
 * `groupTag` names the agent's focus group and `homeTag` the other Home a
 * hit is on: tinted tags after the chip, each its own colour so they never
 * read as a server.
 *
 * Memoized: the lists re-render on activity polls, search keystrokes,
 * unread and preview changes; a row only when what it draws changed
 * (`unread` and `busy` by value, `preview` by element props).
 */
export const AgentRowContent = memo(AgentRowContentInner, sameRow);

const TAG_LOOK = {
  // Focus group: indigo; Home: green with a house. The server chip is the
  // neutral glass pill.
  group: { background: "rgba(94,92,230,0.24)", color: "var(--color-text-secondary)" },
  home: { background: "rgba(48,209,88,0.2)", color: "var(--color-status-ok-soft)" },
} as const;

/** A search tag after the name. A focus group with its own colour
 *  (`#rrggbb`) tints the tag with it. */
export function RowTag({ kind, label, color }: { kind: keyof typeof TAG_LOOK; label: string; color?: string | null }) {
  const own = color && /^#[0-9a-f]{6}$/i.test(color) ? { background: `${color}40`, color: "var(--color-text-primary)" } : null;
  return (
    <span
      className="k2-pill-line shrink-0 truncate rounded-pill inline-flex items-center"
      style={{ maxWidth: 110, padding: "1px 8px", gap: 3, fontSize: zenTextPx(12), fontWeight: 400, ...TAG_LOOK[kind], ...own }}
      data-testid={`row-${kind}-tag`}
    >
      {kind === "home" ? (
        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden style={{ flexShrink: 0 }}>
          <path d="M3 11l9-7 9 7" />
          <path d="M5 10v10h14V10" />
        </svg>
      ) : null}
      <span className="truncate">{label}</span>
    </span>
  );
}

/** A pinned row's mark: lucide "pin" at 12pt, in the meta's muted ink. */
export function RowPinMark() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      role="img"
      aria-label="Pinned"
      data-testid="row-pin-mark"
      style={{ flexShrink: 0 }}
    >
      <path d="M12 17v5" />
      <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
    </svg>
  );
}

function AgentRowContentInner({
  name,
  initial,
  color,
  iconUrl,
  busy,
  turn = null,
  when,
  preview,
  stub = false,
  serverChip,
  groupTag = null,
  groupColor = null,
  homeTag = null,
  unread = null,
  avatar = null,
  pinned = false,
}: {
  name: string;
  initial: string;
  color?: string | null;
  iconUrl?: string | null;
  busy: RowActivity | null;
  /** This phone's unseen turn end (✓ / ×, `turnMarks`). */
  turn?: TurnMark | null;
  when: string;
  /** Line two when idle (the list owns how a preview renders). */
  preview: ReactNode;
  stub?: boolean;
  serverChip?: string | null;
  /** Search hits: the agent's focus group. */
  groupTag?: string | null;
  /** That group's own colour, if any. */
  groupColor?: string | null;
  /** Search hits on Home: the other Home the row is on. */
  homeTag?: string | null;
  /** Unread marks (K2 0.46.1 `thread-read-v1`); null = none. */
  unread?: RowUnread | null;
  /** Draw this instead of the workspace avatar (a person's initials, a
   *  channel's glyph: Home chat rows). Keep it stable across renders. */
  avatar?: ReactNode;
  /** Pinned, shown as a row (past the grid, in a search, in Rearrange):
   *  a quiet pin in the trailing meta, no heading (K2 Design 4.3.0). */
  pinned?: boolean;
}) {
  const strong = !!unread?.emphasis;
  const line2 = (node: ReactNode) =>
    unread && unread.count > 1 ? (
      <span className="flex items-center min-w-0" style={{ gap: 8 }}>
        <span className="flex-1 min-w-0">{node}</span>
        <RowUnreadCount unread={unread} />
      </span>
    ) : (
      node
    );
  return (
    <>
      <span className="relative shrink-0">
        <UnreadDot unread={unread} />
        {avatar ?? <WorkspaceAvatar initial={initial} color={color} iconUrl={iconUrl} size={50} fontSize={18} />}
        <ActivityMark
          activity={busy}
          turn={turn}
          size={ROW_MARK_PX}
          ring={MARK_RING_PX}
          testId="row-activity-dot"
          className="absolute"
          style={{ right: -1, bottom: -1 }}
        />
      </span>
      <span className="flex-1 min-w-0">
        <span className="flex justify-between items-baseline gap-2">
          {/* Name group (owner 2026-10): the server chip sits right after
              the name, left-aligned; the time stays alone on the right. The
              name truncates first; the chip keeps its own width (capped,
              with its own ellipsis for long nicknames). */}
          <span className="flex items-baseline min-w-0" style={{ gap: 6 }} data-testid="row-name-group">
            <span
              className="min-w-0 truncate font-semibold"
              style={{
                fontSize: zenTextPx(16),
                letterSpacing: "-0.2px",
                ...(strong ? { fontWeight: 700 } : null),
              }}
              data-testid="row-name"
              data-unread={unread ? unread.tone : undefined}
            >
              {name}
            </span>
            {unread?.muted ? <MutedGlyph /> : null}
            {serverChip ? (
              <span
                className="k2-pill-line zen-glass zen-glass-pill shrink-0 truncate k2-server-chip"
                style={{
                  minWidth: 32,
                  maxWidth: 96,
                  padding: "1px 8px",
                  ["--k2-pill-pad" as string]: "3px",
                  fontSize: zenTextPx(12),
                  fontWeight: 400,
                }}
                data-testid="row-server-chip"
              >
                {serverChip}
              </span>
            ) : null}
            {groupTag ? <RowTag kind="group" label={groupTag} color={groupColor} /> : null}
            {homeTag ? <RowTag kind="home" label={homeTag} /> : null}
          </span>
          {stub ? (
            <StubMark />
          ) : (
            <span
              className="shrink-0 flex items-center gap-1"
              style={{ color: "var(--color-text-muted)", fontWeight: 400, fontSize: zenTextPx(14) }}
              data-testid="row-when"
            >
              {pinned ? <RowPinMark /> : null}
              {when}
              <RowChevron />
            </span>
          )}
        </span>
        {line2(
          // The mark on the picture says what the agent is doing (owner
          // 2026-12-12): the line keeps the last message, busy or not.
          (
            <span
              className="block truncate"
              style={{
                color: strong ? "var(--color-text-primary)" : "var(--color-text-muted)",
                lineHeight: 1.3,
                fontSize: zenTextPx(14),
                ...(strong ? { fontWeight: 600 } : null),
              }}
              data-testid="row-preview"
            >
              {preview}
            </span>
          )
        )}
      </span>
    </>
  );
}
