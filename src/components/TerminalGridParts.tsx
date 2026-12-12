// Presentational chrome over the Kessel DOM painter — NO sockets,
// stores or effects, so both render headlessly
// (scripts/test-terminal-render.mjs) and TerminalView stays the only
// stateful piece. Live rows are `TerminalRow` (`src/kessel/rowRender`).
//
//   TerminalCursor — the terminal's own cursor painted at its true
//                    cell (T4: Direct typing echoes THROUGH the PTY,
//                    so this cursor is the only caret the user sees).
//   TerminalChrome — the badge/pill strip above the grid (pinned
//                    badge, "Viewing at C×R" pill, view-only pill).
//                    T0 "Claim session" is not v1 — Drive is the size
//                    control.
//   ScrollIndicator — desktop Kessel's right-edge overlay scrollbar,
//                    as a passive iOS-style indicator (no drag: the
//                    pane's touch layer owns every gesture).
//   SelectionOverlay / CopyAffordance / ToastPill /
//   ClipboardFallbackPill — the T6 touch-selection + clipboard UX
//                    (highlight rects, the post-release Copy button,
//                    the transient "Copied" pill, and the WKWebView
//                    manual-copy fallback).

import type { CSSProperties, ReactNode } from "react";
import {
  pinnedByOther,
  type ClaimState,
} from "../lib/claimState";
import type { RowSegment } from "../lib/touchSelect";

// ── Shared paint constants (TerminalView imports these) ──

export const DEFAULT_FG = 0xe0e0e0;
export const DEFAULT_BG = 0x0a0a0a;

export function colorToCSS(c: number): string {
  return `rgb(${(c >> 16) & 0xff},${(c >> 8) & 0xff},${c & 0xff})`;
}

export interface StyleSpan {
  s: number;
  e: number;
  fg?: number;
  bg?: number;
  fl?: number;
}

// ── Cursor: the PTY's own cursor at its true grid cell ──

export interface TerminalCursorProps {
  /** Absolute row (scrollback + viewport-relative, the snapshot's
   *  cursor position as TerminalView tracks it). */
  row: number;
  col: number;
  cellW: number;
  lineHeight: number;
  /** Snapshot cursor shape (`block` | `bar`/`beam` | `underline`). */
  shape: string;
  visible: boolean;
}

/** The terminal session's cursor, absolutely positioned over the fixed
 *  grid at exactly its cell rect. Static (no blink) V1: a translucent
 *  fg-colored block so the glyph underneath stays legible — always on
 *  while the stream reports it visible, which is what makes Direct
 *  typing read as "I am typing IN the terminal". */
export function TerminalCursor({
  row,
  col,
  cellW,
  lineHeight,
  shape,
  visible,
}: TerminalCursorProps) {
  if (!visible || cellW <= 0 || row < 0 || col < 0) return null;
  const base: CSSProperties = {
    position: "absolute",
    left: col * cellW,
    top: row * lineHeight,
    pointerEvents: "none",
    background: colorToCSS(DEFAULT_FG),
  };
  if (shape === "bar" || shape === "beam") {
    return (
      <div
        data-k2="cursor"
        data-k2-cursor-shape="bar"
        style={{ ...base, width: 2, height: lineHeight }}
      />
    );
  }
  if (shape === "underline") {
    return (
      <div
        data-k2="cursor"
        data-k2-cursor-shape="underline"
        style={{ ...base, top: row * lineHeight + lineHeight - 2, width: cellW, height: 2 }}
      />
    );
  }
  return (
    <div
      data-k2="cursor"
      data-k2-cursor-shape="block"
      style={{ ...base, width: cellW, height: lineHeight, opacity: 0.55 }}
    />
  );
}

// ── Scroll indicator: desktop's overlay scrollbar thumb ──

/** Desktop Kessel's overlay-scrollbar fade timings. */
export const SCROLL_INDICATOR_HIDE_MS = 1000;
export const SCROLL_INDICATOR_FADE_MS = 250;

export interface ScrollIndicatorProps {
  /** `computeScrollbarThumb` output; null renders nothing (nothing to
   *  scroll — a fresh shell or an alt-screen TUI). */
  thumb: { topFrac: number; heightFrac: number } | null;
  /** True while the scroll position is changing (and ~1s after). */
  active: boolean;
}

/** Desktop's right-edge thumb: same inset, same fill (`--scroll-thumb`
 *  is desktop's rgba(255,255,255,0.25)), same 1s hide and 250ms fade.
 *  Pointer-transparent and 4px wide — on the phone it only shows
 *  where you are; desktop's 8px track exists for mouse dragging. */
export function ScrollIndicator({ thumb, active }: ScrollIndicatorProps) {
  if (!thumb) return null;
  return (
    <div
      data-k2="scroll-indicator"
      aria-hidden="true"
      style={{
        position: "absolute",
        top: 4,
        bottom: 4,
        right: 2,
        width: 4,
        zIndex: 20,
        pointerEvents: "none",
        opacity: active ? 1 : 0,
        transition: `opacity ${SCROLL_INDICATOR_FADE_MS}ms ease`,
      }}
    >
      <div
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: `${thumb.topFrac * 100}%`,
          height: `${thumb.heightFrac * 100}%`,
          borderRadius: 2,
          backgroundColor: "var(--scroll-thumb)",
        }}
      />
    </div>
  );
}

// ── Chrome: badges / pills / the "Claim session" affordance ──

const PILL_BASE: CSSProperties = {
  pointerEvents: "auto",
  fontFamily: "inherit",
  fontSize: 10,
  lineHeight: "16px",
  padding: "3px 8px",
  borderRadius: "var(--term-pill-radius)",
  whiteSpace: "nowrap",
};

export interface TerminalChromeProps {
  claim: ClaimState;
  /** Scale layout says we're viewing someone else's dims (unpinned). */
  passive: boolean;
  /** Current grid dims (the pill's C×R). */
  gridCols: number;
  gridRows: number;
  onRelease: () => void;
}

/** The compact status strip rendered over the grid's top edge inside
 *  TerminalView. The container ignores pointer events (scroll/touch
 *  pass through to the terminal); only the buttons are targets. */
export function TerminalChrome({
  claim,
  passive,
  gridCols,
  gridRows,
  onRelease,
}: TerminalChromeProps) {
  const bits: ReactNode[] = [];

  if (claim.claimedByMe) {
    // Loud: this phone owns the size; tap = release (POST clear).
    bits.push(
      <button
        key="claimed"
        data-k2="claimed-badge"
        onClick={onRelease}
        style={{
          ...PILL_BASE,
          background: "var(--accent)",
          color: "var(--background)",
          fontWeight: 700,
          border: "none",
        }}
      >
        ● Claimed — this phone owns the size
      </button>
    );
  } else if (pinnedByOther(claim) && claim.pin) {
    bits.push(
      <span
        key="pinned"
        data-k2="pin-badge"
        style={{
          ...PILL_BASE,
          background: "var(--warning-15)",
          color: "var(--accent)",
          border: "1px solid var(--accent-dim)",
        }}
      >
        ⌖ Pinned {claim.pin.cols}×{claim.pin.rows}
        {claim.pin.setBy ? ` by ${claim.pin.setBy}` : ""}
      </span>
    );
  } else if (claim.mode === "viewer") {
    bits.push(
      <span
        key="viewer"
        data-k2="viewer-pill"
        style={{
          ...PILL_BASE,
          background: "var(--wash-08)",
          color: "var(--term-muted)",
          border: "1px solid var(--wash-15)",
        }}
      >
        View only
      </span>
    );
  }

  // Someone else's dims, scaled to fit (never shown while pinned —
  // the pin badge is that state's affordance).
  if (passive && gridCols > 0 && gridRows > 0) {
    bits.push(
      <span
        key="viewing"
        data-k2="viewing-pill"
        style={{
          ...PILL_BASE,
          background: "var(--root-75)",
          color: "var(--term-muted)",
          border: "1px solid var(--wash-15)",
        }}
      >
        Viewing at {gridCols}×{gridRows}
      </span>
    );
  }

  if (bits.length === 0) return null;
  return (
    <div
      data-k2="terminal-chrome"
      style={{
        position: "absolute",
        top: 4,
        right: 8,
        zIndex: 5,
        display: "flex",
        gap: 6,
        alignItems: "center",
        pointerEvents: "none",
      }}
    >
      {bits}
    </div>
  );
}

// ── T6: touch selection + clipboard UX ──────────────────────────────

export interface SelectionOverlayProps {
  /** Per-row highlight column ranges (touchSelect.selectionRowSegments). */
  segments: RowSegment[];
  cellW: number;
  lineHeight: number;
}

/** Highlight rects painted in GRID space — rendered inside the same
 *  relative box as the rows + cursor, so the scale transform and the
 *  cursor's coordinate math apply unchanged. Pointer-transparent: the
 *  gesture layer (TerminalView's touch effect) owns all input. */
export function SelectionOverlay({
  segments,
  cellW,
  lineHeight,
}: SelectionOverlayProps) {
  if (cellW <= 0 || segments.length === 0) return null;
  return (
    <div data-k2="selection-overlay" style={{ pointerEvents: "none" }}>
      {segments.map((seg) => (
        <div
          key={seg.abs}
          data-k2="selection-rect"
          style={{
            position: "absolute",
            left: seg.startCol * cellW,
            top: seg.abs * lineHeight,
            width: (seg.endCol - seg.startCol) * cellW,
            height: lineHeight,
            background: "var(--selection)",
            pointerEvents: "none",
          }}
        />
      ))}
    </div>
  );
}

export interface CopyAffordanceProps {
  /** Scaled strip coordinates (TerminalView computes them from the
   *  selection tail + scale layout) — px within the sizing shell. */
  left: number;
  top: number;
  onCopy: () => void;
}

/** The post-release "Copy" button, floated near the selection's tail.
 *  Unscaled (rendered OUTSIDE the transformed strip) so it stays
 *  finger-sized however far the grid is shrunk. Marked
 *  `data-k2-copy-ui` so the gesture layer ignores touches on it. */
export function CopyAffordance({ left, top, onCopy }: CopyAffordanceProps) {
  return (
    <button
      data-k2="copy-button"
      data-k2-copy-ui="true"
      onClick={onCopy}
      style={{
        ...PILL_BASE,
        position: "absolute",
        left,
        top,
        zIndex: 6,
        fontSize: 12,
        padding: "6px 14px",
        background: "var(--accent)",
        color: "var(--background)",
        fontWeight: 700,
        border: "none",
        boxShadow: "0 2px 8px var(--shadow-50)",
      }}
    >
      Copy
    </button>
  );
}

/** Transient confirmation pill ("Copied") — bottom-centered over the
 *  grid; TerminalView owns the timeout. */
export function ToastPill({ text }: { text: string }) {
  return (
    <div
      data-k2="toast"
      style={{
        position: "absolute",
        bottom: 16,
        left: "50%",
        transform: "translateX(-50%)",
        zIndex: 7,
        pointerEvents: "none",
        ...PILL_BASE,
        fontSize: 11,
        background: "var(--root-85)",
        color: "var(--text)",
        border: "1px solid var(--wash-20)",
      }}
    >
      {text}
    </div>
  );
}

export interface ClipboardFallbackPillProps {
  /** The text that failed to reach the OS clipboard. */
  text: string;
  /** Manual retry — a button tap is a fresh user gesture, so the
   *  WKWebView writeText that just rejected usually succeeds here. */
  onCopy: () => void;
  onDismiss: () => void;
}

/** WKWebView clipboard fallback: writeText can reject outside a
 *  user-gesture-adjacent context (OSC 52 arrives on the wire, not from
 *  a tap). Surface the text with a manual Copy instead of failing
 *  silently. */
export function ClipboardFallbackPill({
  text,
  onCopy,
  onDismiss,
}: ClipboardFallbackPillProps) {
  return (
    <div
      data-k2="clipboard-fallback"
      style={{
        position: "absolute",
        bottom: 12,
        left: 8,
        right: 8,
        zIndex: 7,
        display: "flex",
        alignItems: "center",
        gap: 8,
        padding: "8px 10px",
        background: "var(--root-92)",
        border: "1px solid var(--accent-dim)",
        borderRadius: "var(--term-pill-radius)",
      }}
    >
      <span
        style={{
          flex: 1,
          minWidth: 0,
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
          fontSize: 11,
          color: "var(--text)",
        }}
      >
        {text}
      </span>
      <button
        data-k2="clipboard-fallback-copy"
        onClick={onCopy}
        style={{
          ...PILL_BASE,
          background: "var(--accent)",
          color: "var(--background)",
          fontWeight: 700,
          border: "none",
        }}
      >
        Copy
      </button>
      <button
        data-k2="clipboard-fallback-dismiss"
        aria-label="Dismiss"
        onClick={onDismiss}
        style={{
          ...PILL_BASE,
          background: "transparent",
          color: "var(--term-muted)",
          border: "1px solid var(--wash-15)",
        }}
      >
        ✕
      </button>
    </div>
  );
}
