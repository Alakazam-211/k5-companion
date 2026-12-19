import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import * as api from "../api/client";
import type { ServerScope } from "../api/scope";
import {
  GridSocket,
  type GridFrame,
  type TermGridSnapshot,
  type TermGridDelta,
  type PinInitialPayload,
  type PinChangedPayload,
  type ModePayload,
  type ColSpanRun,
} from "../api/gridSocket";
import { chooseGridDial, type GridDial } from "../kessel/gridUrl";
import {
  driveEnterFrames,
  driveLeaveFrames,
} from "../kessel/driveMode";
import { createFrameCoalescer, type FrameCoalescer } from "../lib/frameCoalescer";
import { computeScaleLayout } from "../kessel/scaleLayout";
import {
  applyFrameBatch,
  type CellRun as LiveRun,
  type PendingFrame,
  type TermGridSnapshot as LiveGrid,
} from "../kessel/gridState";
import { TerminalRow, hexToCss, type RenderRun } from "../kessel/rowRender";
import { pickSeamColor, seamRowsAtScroll } from "../kessel/seamColor";
import { createWebglPainter } from "../kessel/webgl/webglPainter";
import type {
  PainterFrame,
  TerminalPainter,
} from "../kessel/webgl/painterTypes";
import { nativeScrollToPx } from "../kessel/webgl/nativeScroll";
import { TERMINAL_FONT_FAMILY, loadTerminalFont } from "../kessel/terminalFont";
import { scaleTransitionCss } from "../kessel/scaleTransition";
import {
  PAINTER_THEME,
  resolvePainterSurface,
  shouldClearFatalOnForeground,
} from "../kessel/webgl/painterSession";
import {
  contentBoxSize,
  measurePaneFit,
  probeCellMetrics,
} from "../kessel/measurePaneFit";
import {
  initialClaimState,
  reduceClaim,
  pinnedByOther,
  type ClaimEvent,
  type ClaimState,
} from "../lib/claimState";
import {
  anchorScrollPx,
  clampScrollPx,
  computeScrollbarThumb,
  computeStripLayout,
} from "../kessel/scrollMath";
import { computeResyncScrollPx } from "../kessel/resyncAnchor";
import {
  accumulateWheelPx,
  canSendSgrWheel,
  cellFromPoint,
  flushWheelNotches,
  initialWheelPump,
} from "../kessel/sgrWheel";
import {
  movedBeyond,
  classifyRelease,
  LONG_PRESS_MS,
  type GestureKind,
} from "../lib/sgrMouse";
import {
  shouldApplyOsc52,
  clipboardTextFromPayload,
} from "../lib/oscClipboard";
import { copyPlainText } from "../lib/clipboard";
import {
  normalizeSelection,
  selectionRowSegments,
  absCellFromPoint,
  type Selection,
} from "../lib/touchSelect";
import { copySelectionText } from "../lib/copyText";
import { useTerminalMetaStore } from "../stores/terminalMeta";
import {
  TerminalChrome,
  TerminalCursor,
  SelectionOverlay,
  CopyAffordance,
  ToastPill,
  ClipboardFallbackPill,
  ScrollIndicator,
  SCROLL_INDICATOR_HIDE_MS,
  DEFAULT_BG,
  DEFAULT_FG,
  type StyleSpan,
} from "./TerminalGridParts";

// ─── Types ───

interface CompactLine {
  row: number;
  text: string;
  spans?: StyleSpan[];
  wrapped?: boolean;
  /** Per-run column spans (WS path via gridConvert; absent on the
   *  HTTP fallback). Drives the faithful fixed-grid painter. */
  runs?: ColSpanRun[];
}

// ─── Constants ───

// Desktop Kessel default is 13px. Phone Watch/Drive 1:1 at that size
// reads huge; 10px is ~4pt smaller and still probes on the same
// line-height / WebGL atlas path.
const FONT_SIZE = 10;
const LINE_HEIGHT_MULT = 1.2;
// Desktop Kessel's default face (bundled MesloLGM Nerd Font).
const FONT_FAMILY = TERMINAL_FONT_FAMILY;
const DEFAULT_FG_CSS = hexToCss(DEFAULT_FG);
const DEFAULT_BG_CSS = hexToCss(DEFAULT_BG);
const DEV_MODE: boolean = import.meta.env?.DEV ?? false;

/** One re-fit per keyboard/rotation transition: emit at the END of the
 *  container-resize burst, never per animation frame. */
const REFIT_DEBOUNCE_MS = 250;
/** Hold-and-scale timeout — desktop Kessel parity. */
const RESIZE_HOLD_TIMEOUT_MS = 500;
/** How long the first paint of an opened terminal may wait for output at
 *  this phone's size, from the first frame that came. */
const FIRST_PAINT_WAIT_MS = 1000;
/** Matches kessel `scaleLayout` (`container − 4`) and desktop pane
 *  padding (`4px 0 0 4px`). Do not mix with the old 8/4 strip. */
const PAINT_PAD = 4;

/** What a cell measurement depends on: how it is painted, and the font. */
const cellKeyOf = (painterFatal: string | null, fontEpoch: number) => `${painterFatal}:${fontEpoch}`;

function plainRun(text: string): RenderRun {
  return {
    text,
    fg: null,
    bg: null,
    bold: false,
    italic: false,
    underline: false,
    inverse: false,
    dim: false,
    strikeout: false,
  };
}

function toLiveSnapshot(p: TermGridSnapshot): LiveGrid {
  return {
    paneId: p.paneId ?? "",
    cols: p.cols,
    rows: p.rows,
    grid: p.grid as LiveGrid["grid"],
    scrollback: p.scrollback as LiveGrid["scrollback"],
    cursor: p.cursor,
    version: p.version,
    displayOffset: p.displayOffset,
    mouseReport: p.mouseReport,
    sgrMouse: p.sgrMouse,
    altScreen: p.altScreen,
  };
}

function toLiveDelta(p: TermGridDelta): PendingFrame {
  return {
    kind: "delta",
    payload: {
      paneId: p.paneId ?? "",
      cols: p.cols,
      rows: p.rows,
      damagedRows: p.damagedRows,
      scrollbackAppended: p.scrollbackAppended,
      cursor: p.cursor,
      version: p.version,
      displayOffset: p.displayOffset,
    },
  } as PendingFrame;
}

function syncLinesFromSnap(snap: LiveGrid, dest: Map<number, CompactLine>): void {
  dest.clear();
  const push = (abs: number, runs: LiveRun[]) => {
    dest.set(abs, {
      row: abs,
      text: runs.map((r) => r.text).join(""),
      runs: runs.map((r) =>
        r.cols !== undefined ? { text: r.text, cols: r.cols } : { text: r.text },
      ),
      wrapped: runs.some((r) => r.wrapped),
    });
  };
  for (let i = 0; i < snap.scrollback.length; i++) push(i, snap.scrollback[i]);
  const sb = snap.scrollback.length;
  for (let i = 0; i < snap.grid.length; i++) push(sb + i, snap.grid[i]);
}

// ─── Component ───

interface Props {
  /** A touch starting this close (px) to the screen's left edge is not the
   *  terminal's (no scroll, tap or selection): the page's swipe-back gets
   *  it (owner 2026-11-14). 0 / absent = the terminal takes every touch. */
  leaveLeftEdge?: number;
  /** The server this terminal lives on (MS6/MA5). The grid socket, the
   *  capabilities probe, the HTTP fallback and the pin release all use it,
   *  never the active server. */
  scope: ServerScope;
  terminalId: string;
  projectPath: string;
  // Populated with a function that sends keystrokes/text to THIS session's
  // live grid-WS, so a parent (ChatSession's send bar) can write to the PTY
  // over the same connected socket. Cleared to null on disconnect/unmount.
  onInputRef?: { current: ((text: string) => void) | null };
  // Populated with a function that forces a fresh reconnect of THIS
  // session's grid-WS (tears down + re-opens → new snapshot). Lets a parent
  // (ChatSession's reload button) recover a broken/stale stream.
  onReloadRef?: { current: (() => void) | null };
  /** Drive: claim this terminal at this pane's measured size. May be true
   *  from the first render (the page opens in Drive): the claim then goes
   *  out when the socket opens, or once the pane can be measured. */
  drive?: boolean;
  /** Has the person acted in this open of the terminal (typed, tapped a
   *  key, the output, the message field or the pencil)? Until then a copy
   *  made by a program in it (OSC 52) never replaces this phone's
   *  clipboard, although the page already drives. */
  personActedRef: { readonly current: boolean };
  /** Optional: a plain tap on the grid while watching (not Drive) — the
   *  same tap classification as everywhere else, so drags (scroll) and
   *  long-press selection never fire it. Called synchronously inside
   *  the touchend, so the parent may focus an input in the gesture.
   *  The classic page does not pass it. */
  onTapWhileViewing?: () => void;
}

/** Does this released touch ask the parent to claim Drive? Only a
 *  plain tap, while watching, that is not clearing a selection. */
export function tapRequestsDrive(opts: {
  kind: GestureKind;
  selectionUp: boolean;
  drive: boolean;
}): boolean {
  return opts.kind === "tap" && !opts.selectionUp && !opts.drive;
}

export function TerminalView({
  scope,
  terminalId,
  projectPath,
  onInputRef,
  onReloadRef,
  drive = false,
  personActedRef,
  onTapWhileViewing,
  leaveLeftEdge = 0,
}: Props) {
  const leaveLeftEdgeRef = useRef(leaveLeftEdge);
  leaveLeftEdgeRef.current = leaveLeftEdge;
  const onTapWhileViewingRef = useRef(onTapWhileViewing);
  onTapWhileViewingRef.current = onTapWhileViewing;
  const linesRef = useRef<Map<number, CompactLine>>(new Map());
  const [grid, setGrid] = useState<{
    rows: number;
    cols: number;
    /** PTY viewport rows from the live stream (0 = unknown / HTTP
     *  fallback) — the scale-to-fit grid height. */
    viewportRows: number;
    cursorRow: number;
    cursorCol: number;
    cursorVisible: boolean;
    cursorShape: string;
    displayOffset: number;
    version: number;
  }>({
    rows: 0, cols: 0, viewportRows: 0,
    cursorRow: 0, cursorCol: 0,
    cursorVisible: true, cursorShape: "block",
    displayOffset: 0, version: 0,
  });

  const containerRef = useRef<HTMLDivElement>(null);
  const cellWRef = useRef(0);
  const cellHRef = useRef(0);
  const [cellW, setCellW] = useState(0);
  const [cellH, setCellH] = useState(0);
  const liveRef = useRef<LiveGrid | null>(null);
  const renderedRef = useRef<LiveGrid | null>(null);
  const [liveSnap, setLiveSnap] = useState<LiveGrid | null>(null);
  const [legacyRows, setLegacyRows] = useState<RenderRun[][]>([]);
  const scrollbackLoadedRef = useRef(false);
  const debugRef = useRef("");
  // Grid-only heal (forceGridResync). Never bump a remount key — that
  // would unmount the last painted snapshot. Reload uses the live socket.
  // null = still probing GET /companion/capabilities.
  const [gridDial, setGridDial] = useState<GridDial | null>(null);
  // Container box (border-box px) — the scale-to-fit input. Updated
  // synchronously by the ResizeObserver so keyboard/rotation reflows
  // re-scale immediately (the DIMS emit is what's debounced, not this).
  const [box, setBox] = useState({ w: 0, h: 0 });

  // ── Claim / pin / mode state machine (lib/claimState.ts) ──
  // Ref is the SSOT (event handlers + the socket effect read it
  // synchronously); state mirrors it for render.
  const claimRef = useRef<ClaimState>(initialClaimState);
  const [claimState, setClaimState] = useState<ClaimState>(initialClaimState);
  const dispatchClaim = useCallback((e: ClaimEvent) => {
    claimRef.current = reduceClaim(claimRef.current, e);
    setClaimState(claimRef.current);
  }, []);
  // Another terminal in the same view: nothing the last one's server said
  // (pin, can't drive) holds for this one.
  const [claimForId, setClaimForId] = useState(terminalId);
  if (claimForId !== terminalId) {
    setClaimForId(terminalId);
    claimRef.current = initialClaimState;
    setClaimState(initialClaimState);
    // Nor its output: it is no first paint of this one.
    setLiveSnap(null);
    setLegacyRows([]);
  }

  // Mirror mode/claim into the tiny store T3 consumes (input roles).
  useEffect(() => {
    useTerminalMetaStore.getState().set(terminalId, {
      mode: claimState.mode,
      capable: claimState.capable,
      claimedByMe: claimState.claimedByMe,
      pinnedByOther: pinnedByOther(claimState),
    });
  }, [terminalId, claimState]);
  useEffect(
    () => () => useTerminalMetaStore.getState().clear(terminalId),
    [terminalId]
  );

  // ── T5a fullscreen-TUI touch scroll ──
  // Mode bits from the latest k1 snapshot (absent on the JSON path from
  // older daemons → stays "local", scrollback scrolling unchanged).
  // Refs, not state: read inside bind-once touch handlers; nothing
  // repaints when they flip.
  const mouseModeRef = useRef<{
    mouseReport: boolean;
    sgrMouse: boolean;
    altScreen: boolean;
  }>({
    mouseReport: false,
    sgrMouse: false,
    altScreen: false,
  });
  // SGR wheel over the live socket — Drive-only, never onInputRef
  // (Direct/accessory bytes go sendPtyBytes so they are not SGR-filtered).
  const rawInputRef = useRef<((text: string) => void) | null>(null);
  const wheelPumpRef = useRef(initialWheelPump());
  const wheelRafRef = useRef<number | null>(null);
  const wheelPosRef = useRef({ col: 1, row: 1 });
  const scrollPxRef = useRef(0);
  const [scrollPx, setScrollPx] = useState(0);
  const scrollAccumRef = useRef(0);
  // Desktop overlay-scrollbar parity: the indicator shows while the
  // position genuinely changes and hides 1s after the last change.
  const [scrollIndicatorActive, setScrollIndicatorActive] = useState(false);
  const prevScrollPxRef = useRef(0);
  useEffect(() => {
    if (prevScrollPxRef.current === scrollPx) return;
    prevScrollPxRef.current = scrollPx;
    setScrollIndicatorActive(true);
    const t = setTimeout(() => setScrollIndicatorActive(false), SCROLL_INDICATOR_HIDE_MS);
    return () => clearTimeout(t);
  }, [scrollPx]);
  const scrollRafRef = useRef<number | null>(null);
  const lastTouchRef = useRef<{ y: number; t: number } | null>(null);
  // Ref mirrors for the bind-once touch handlers (desktop TerminalPane
  // idiom: handlers read refs so the listener never re-binds per frame).
  const gridStateRef = useRef<{ cols: number; viewportRows: number; rows: number }>({
    cols: 0,
    viewportRows: 0,
    rows: 0,
  });
  const layoutRef = useRef<{
    scale: number;
    offsetX: number;
    offsetY: number;
    padX: number;
    padY: number;
  }>({
    scale: 1,
    offsetX: 0,
    offsetY: 0,
    padX: PAINT_PAD,
    padY: PAINT_PAD,
  });
  const stripLayoutRef = useRef(computeStripLayout(0, 0, 0, 1));

  // ── T5b/T6: gesture classification + selection + clipboard ──
  // One tracker per touch: start point/time, whether it strayed past
  // the tap/long-press movement ceiling, and whether the long-press
  // timer fired (sgrMouse.ts owns the pure disambiguation).
  const gestureRef = useRef<{
    x: number;
    y: number;
    t: number;
    moved: boolean;
    longPress: boolean;
  } | null>(null);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Live selection (ref = SSOT for the bind-once handlers, state
  // mirrors for render); `selectionDone` = released, Copy button up.
  const selectionRef = useRef<Selection | null>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [selectionDone, setSelectionDone] = useState(false);
  // OSC 52 dedupe (desktop oscClipboard parity: claude re-emits the
  // same payload on every repaint while a selection stays live).
  const lastOsc52Ref = useRef<string | null>(null);
  // Clipboard UX: transient "Copied" pill + the WKWebView manual-copy
  // fallback (writeText rejected / unavailable).
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [clipFallback, setClipFallback] = useState<string | null>(null);

  const showToast = useCallback((text: string) => {
    setToast(text);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => {
      toastTimerRef.current = null;
      setToast(null);
    }, 1500);
  }, []);
  useEffect(
    () => () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
    },
    []
  );

  /** OS-clipboard write with the honest WKWebView fallback: silent
   *  rejection → surface the text with a manual Copy button (a button
   *  tap is a fresh user gesture, so the retry usually succeeds). */
  const applyClipboardText = useCallback(
    (text: string) => {
      void copyPlainText(text).then((r) => {
        if (r === "written") showToast("Copied");
        else setClipFallback(text);
      });
    },
    [showToast]
  );

  const clearSelection = useCallback(() => {
    selectionRef.current = null;
    setSelection(null);
    setSelectionDone(false);
  }, []);

  const handleCopySelection = useCallback(() => {
    const sel = selectionRef.current;
    clearSelection();
    if (!sel) return;
    const text = copySelectionText(
      (abs) => linesRef.current.get(abs),
      normalizeSelection(sel)
    );
    if (text) applyClipboardText(text);
  }, [clearSelection, applyClipboardText]);

  // ── Resize hold-and-scale bookkeeping (Kessel parity) ──
  // While a resize/claim we sent is in flight — the container reshaped
  // but incoming frames still carry the OLD cols/rows — the scale
  // layout keeps rendering the last grid stretched/letterboxed to the
  // new box instead of drawing old-geometry content 1:1 and then
  // flashing. Cleared when a NON-BLANK frame at the requested dims
  // lands, or by the timeout (after which we render the truth).
  const holdRef = useRef<{ cols: number; rows: number } | null>(null);
  const holdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [pendingResize, setPendingResize] = useState<{ cols: number; rows: number } | null>(null);

  // Socket-effect internals exposed to the Drive toggle.
  const actionsRef = useRef<{
    enterDrive: () => void;
    leaveDrive: () => void;
    metricsChanged: () => void;
  } | null>(null);
  const prevDriveRef = useRef(drive);
  // Last measured phone fit (cols×rows) — the claim button's dims and
  // the drove-the-dims check in the render path.
  const lastFitRef = useRef<{ cols: number; rows: number } | null>(null);
  const driveRef = useRef(drive);
  driveRef.current = drive;

  // WebGL2 is the session default. `painterFatal` demotes THIS
  // session to the DOM strip; remount after iOS context loss is the
  // only retry, and a remount fatal stays on DOM.
  const [painterFatal, setPainterFatal] = useState<string | null>(null);
  const painterFatalRef = useRef<string | null>(null);
  painterFatalRef.current = painterFatal;
  const [surfaceWanted, setSurfaceWanted] = useState(
    () => typeof document === "undefined" || document.visibilityState === "visible",
  );

  // Desktop scale-wrapper transition (120ms ease-out), armed two rAFs
  // after a session's first painted frame while visible — so the first
  // paint, a re-show or a session switch never zooms from a stale scale.
  const hasLiveSnap = liveSnap !== null;

  // ── First paint after opening ──
  // The page opens in Drive, so this phone's size is on its way while the
  // first frames come. They can be at another size: the terminal's last
  // one, or our own first claim, when the letters turn out wider than
  // measured (no WebGL here, so the DOM paints them at their own width;
  // the font landed late). Painted, those lines are cut off or shrunk for
  // a moment, then wrap again. So the first paint waits for a frame at the
  // size that fits, FIRST_PAINT_WAIT_MS at most. Frames are applied and
  // drawn meanwhile, out of sight. `paintedFor`: the terminal that has had
  // its first paint; nothing hides it after that.
  const [paintedFor, setPaintedFor] = useState<string | null>(null);
  const sizeIsOurs = drive && claimState.capable && !pinnedByOther(claimState);
  const firstPaintHeld = hasLiveSnap && sizeIsOurs && paintedFor !== terminalId;
  useEffect(() => {
    if (!firstPaintHeld) return;
    const t = setTimeout(() => setPaintedFor(terminalId), FIRST_PAINT_WAIT_MS);
    return () => clearTimeout(t);
  }, [firstPaintHeld, terminalId]);

  const [scaleTransitionArmed, setScaleTransitionArmed] = useState(false);
  useEffect(() => {
    setScaleTransitionArmed(false);
    if (!surfaceWanted || !hasLiveSnap || firstPaintHeld) return;
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => setScaleTransitionArmed(true));
    });
    return () => {
      cancelAnimationFrame(raf1);
      if (raf2) cancelAnimationFrame(raf2);
    };
  }, [terminalId, surfaceWanted, hasLiveSnap, firstPaintHeld]);

  const webglCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const painterRef = useRef<TerminalPainter | null>(null);
  const coalescerRef = useRef<FrameCoalescer<PendingFrame> | null>(null);
  const useWebglRef = useRef(false);
  const scrollMapRef = useRef({ sb: 0, cellH: 1 });
  const lastPaintedRef = useRef<{
    snapshot: PainterFrame["snapshot"] | null;
    scrollPx: number;
    selection: Selection | null;
  }>({ snapshot: null, scrollPx: -1, selection: null });
  const paintWebglRef = useRef<
    (scrollPxValue: number, snapOverride?: LiveGrid | null) => void
  >(() => {});

  useEffect(() => {
    setPainterFatal(null);
    painterFatalRef.current = null;
    scrollPxRef.current = 0;
    lastPaintedRef.current.snapshot = null;
    // Session-scoped last snap: do not paint A under B's chrome, and
    // let HTTP fallback run if B's dial fails.
    liveRef.current = null;
    renderedRef.current = null;
    scrollbackLoadedRef.current = false;
    setLiveSnap(null);
    setLegacyRows([]);
    setScrollPx(0);
  }, [terminalId]);

  // Meslo is a lazily loaded @font-face: a probe or atlas raster before
  // it arrives measures and caches the fallback. Bump the epoch when it
  // lands so the probe and the atlas (setMetrics) run again.
  const [fontEpoch, setFontEpoch] = useState(0);
  /** The font is in, or won't come: the cell won't change for it. */
  const [fontSettled, setFontSettled] = useState(false);
  useEffect(() => {
    let cancelled = false;
    void loadTerminalFont(FONT_SIZE).then((loaded) => {
      if (cancelled) return;
      if (loaded) setFontEpoch((n) => n + 1);
      setFontSettled(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  /** What the cell was last measured for (`cellKey`). */
  const [measuredKey, setMeasuredKey] = useState("");
  const cellKey = cellKeyOf(painterFatal, fontEpoch);

  // Same font probe desktop uses. WebGL default uses the integer
  // device-grid path; a fatal remount re-probes the DOM metrics.
  useEffect(() => {
    let raf = 0;
    const probe = () => {
      const probed = probeCellMetrics({
        fontFamily: FONT_FAMILY,
        fontSize: FONT_SIZE,
        useWebgl: painterFatal === null,
        dpr: window.devicePixelRatio || 1,
        charTracking: 1,
        lineHeightMultiplier: LINE_HEIGHT_MULT,
        configLineHeightMultiplier: LINE_HEIGHT_MULT,
      });
      // Text not laid out yet: ask again next frame.
      if (!(probed.width > 0)) {
        raf = requestAnimationFrame(probe);
        return;
      }
      cellWRef.current = probed.width;
      cellHRef.current = probed.height;
      setCellW(probed.width);
      setCellH(probed.height);
      setMeasuredKey(cellKeyOf(painterFatal, fontEpoch));
    };
    probe();
    return () => cancelAnimationFrame(raf);
  }, [painterFatal, fontEpoch]);

  // Probe: k1 + companion token → companion grid. Miss → Connect /cli Watch.
  useEffect(() => {
    let cancelled = false;
    setGridDial(null);
    void api.getCompanionCapabilities(scope).then((r) => {
      if (cancelled) return;
      setGridDial(
        chooseGridDial({
          capabilities: r.data,
          companionToken: api.companionTokenFor(scope),
        }),
      );
    });
    return () => {
      cancelled = true;
    };
  }, [terminalId, scope]);

  // Live grid stream via the daemon grid-WS.
  useEffect(() => {
    if (gridDial === null) return;
    let polling: ReturnType<typeof setTimeout> | null = null;
    let lastText = "";
    let lastHttpRows: RenderRun[][] = [];
    let loadingContent = false;

    // HTTP scrollback fallback — used only when the grid-WS can't open
    // (e.g. iOS-device WKWebView WS limitation). Renders text-by-row.
    const loadContent = async () => {
      // Never replace a last-painted k1 snapshot with HTTP scrollback
      // while the grid socket is merely reconnecting.
      if (liveRef.current) return;
      if (loadingContent) return;
      loadingContent = true;
      let lines: string[] | null = null;
      const r = await api.readTerminal(scope, projectPath, terminalId, 500);
      if (r.ok && r.data?.lines) lines = r.data.lines;
      loadingContent = false;
      if (!lines) return;

      const text = lines.join("\n");
      debugRef.current = `http-lines=${lines.length}`;
      if (text !== lastText) {
        lastText = text;
        scrollbackLoadedRef.current = true;
        linesRef.current.clear();
        const painted: RenderRun[][] = [];
        for (let i = 0; i < lines.length; i++) {
          const run = plainRun(lines[i]);
          linesRef.current.set(i, { row: i, text: lines[i] });
          painted.push([run]);
        }
        const ch = cellHRef.current || Math.ceil(FONT_SIZE * LINE_HEIGHT_MULT);
        const boxH = containerRef.current?.clientHeight ?? 0;
        const httpVp = Math.max(1, Math.floor(Math.max(0, boxH - PAINT_PAD) / (ch || 1)));
        const sbLen = Math.max(0, painted.length - httpVp);
        if (scrollPxRef.current > 0 && lastHttpRows.length > 0) {
          const prev = {
            scrollback: lastHttpRows,
            grid: [] as RenderRun[][],
            rows: httpVp,
          };
          const next = { scrollback: painted, grid: [] as RenderRun[][], rows: httpVp };
          const re = computeResyncScrollPx(prev, next, scrollPxRef.current, ch);
          const nextPx =
            re !== null
              ? clampScrollPx(re, sbLen, ch)
              : anchorScrollPx(
                  scrollPxRef.current,
                  painted.length - lastHttpRows.length,
                  sbLen,
                  ch,
                );
          scrollPxRef.current = nextPx;
          setScrollPx(nextPx);
        } else {
          scrollPxRef.current = clampScrollPx(scrollPxRef.current, sbLen, ch);
        }
        lastHttpRows = painted;
        setLegacyRows(painted);
        setLiveSnap(null);
        liveRef.current = null;
        renderedRef.current = null;
        setGrid((prev) => ({
          ...prev,
          rows: lines!.length,
          viewportRows: httpVp,
          cursorRow: lines!.length - 1,
          version: Date.now(),
        }));
      }
    };

    // k1 merge lives in gridState.applyFrameBatch (snapshot replace,
    // delta patch, resize-hold blank suppression). The painter is a
    // pure consumer of the resulting live grid.
    const paintLive = (snap: LiveGrid) => {
      liveRef.current = snap;
      renderedRef.current = snap;
      syncLinesFromSnap(snap, linesRef.current);
      scrollbackLoadedRef.current = true;
      setLiveSnap(snap);
      setLegacyRows([]);
      setGrid({
        rows: snap.scrollback.length + snap.grid.length,
        cols: snap.cols,
        viewportRows: snap.rows,
        cursorRow: snap.scrollback.length + snap.cursor.row,
        cursorCol: snap.cursor.col,
        cursorVisible: snap.cursor.visible,
        cursorShape: "block",
        displayOffset: snap.displayOffset,
        version: snap.version,
      });
    };

    const coalescer = createFrameCoalescer<PendingFrame>({
      schedule: (flush) => requestAnimationFrame(flush),
      cancel: (id) => cancelAnimationFrame(id),
      apply: (batch) => {
        const result = applyFrameBatch({
          pending: batch,
          live: liveRef.current,
          rendered: renderedRef.current,
          scrollPx: scrollPxRef.current,
          cellHeight: cellHRef.current || Math.ceil(FONT_SIZE * LINE_HEIGHT_MULT),
          resizeHoldActive: holdRef.current !== null,
        });
        liveRef.current = result.live;
        if (result.scrollPx !== scrollPxRef.current) {
          scrollPxRef.current = result.scrollPx;
          setScrollPx(result.scrollPx);
        }
        const live = result.live;
        if (live && typeof live.mouseReport === "boolean") {
          mouseModeRef.current = {
            mouseReport: live.mouseReport,
            sgrMouse: live.sgrMouse === true,
            altScreen: live.altScreen === true,
          };
        }
        const last = batch[batch.length - 1];
        if (last?.kind === "snapshot") {
          debugRef.current = `ws-snapshot sb=${live?.scrollback.length ?? 0} vp=${live?.grid.length ?? 0}`;
        } else if (last?.kind === "delta") {
          debugRef.current = `ws-delta dmg=${last.payload.damagedRows.length}`;
        }
        const hold = holdRef.current;
        if (hold && live) {
          const atTarget = live.cols === hold.cols && live.rows === hold.rows;
          if (atTarget && !result.suppressRender) clearHold();
          // A hold taken before any frame (cold open, reconnect) times out
          // from this first one, not from the claim.
          else if (!holdTimerRef.current) armHoldTimer();
        }
        if (!result.suppressRender && live) {
          paintLive(live);
          paintWebglRef.current(scrollPxRef.current, live);
        }
        gridSock.ackApplied(result.ackVersion);
      },
    });
    coalescerRef.current = coalescer;

    const driveHooks = { onSocketOpen: () => {} };

    const onFrame = (frame: GridFrame) => {
      if (frame.event === "snapshot") {
        coalescer.enqueue({
          kind: "snapshot",
          payload: toLiveSnapshot(frame.payload as TermGridSnapshot),
        });
      } else if (frame.event === "delta") {
        coalescer.enqueue(toLiveDelta(frame.payload as TermGridDelta));
      } else if (frame.event === "child_exit") {
        gridSock.close();
      } else if (frame.event === "socket_open") {
        // Ephemeral pins die with their socket: the daemon auto-cleared
        // ours (if any) and told the SURVIVORS — reset local ownership;
        // pin_initial on this connection restores pin truth if any.
        dispatchClaim({ type: "socket_open" });
        // Open while Driving (cold or reconnect): measure this pane, then
        // set_active.
        driveHooks.onSocketOpen();
      } else if (frame.event === "mode") {
        const p = frame.payload as ModePayload;
        // Keep the daemon's real role for chrome. Watch is a local
        // attach policy (no set_active / resize / grid input) — do
        // not forge viewer, that hid Safe send.
        dispatchClaim({
          type: "mode",
          mode: p.mode,
          capable: p.capable,
        });
        // Watch: drop a leftover claim so reconnects stay viewers.
        // Drive owns claimDims until the user taps Watch.
        if (!driveRef.current) gridSock.suppressClaim();
      } else if (frame.event === "pin_initial") {
        const p = frame.payload as PinInitialPayload;
        dispatchClaim({ type: "pin_initial", cols: p.cols, rows: p.rows, setBy: p.set_by });
      } else if (frame.event === "pin_changed") {
        const p = frame.payload as PinChangedPayload;
        dispatchClaim({ type: "pin_changed", cols: p.cols, rows: p.rows, cleared: p.cleared });
      } else if (frame.event === "clipboard") {
        // OSC 52 copy from the child app (payload decoded + size-capped
        // daemon-side; read-back is never implemented). Apply only while
        // this connection may drive (claimer) — wezterm's attached-client
        // model — and the person has acted here: opening a terminal drives
        // by itself, and a phone that only looks on never has its
        // clipboard replaced. Dedupe against the last APPLIED value.
        const text = clipboardTextFromPayload(frame.payload);
        if (
          claimRef.current.mode === "claimer" &&
          personActedRef.current &&
          shouldApplyOsc52(lastOsc52Ref.current, text)
        ) {
          lastOsc52Ref.current = text;
          applyClipboardText(text);
        }
      }
      // title / label_* / bell / error: not consumed yet.
    };

    const gridSock = new GridSocket(scope, onFrame);
    const companionToken = api.companionTokenFor(scope);
    gridSock.connect(terminalId, {
      route: gridDial.route,
      attach: "watch",
      drive: driveRef.current,
      ...(gridDial.tokenKind === "companion" ? { token: companionToken } : {}),
    });
    // Do not zero driveRef / scrollPx here — session switch already
    // resets Drive (ChatSession) and scroll (terminalId effect). A
    // probe remount must keep a Driving last snap in place.
    mouseModeRef.current = {
      mouseReport: false,
      sgrMouse: false,
      altScreen: false,
    };
    wheelPumpRef.current = initialWheelPump();

    // Phone-fit from the content box (RO contentRect). Null when the
    // pane or cell probe is unmeasurable — Drive waits, never 80×24.
    const measureFit = (): { cols: number; rows: number } | null => {
      return measurePaneFit(
        contentBoxSize(containerRef.current),
        cellWRef.current,
        cellHRef.current,
      );
    };

    const clearHold = () => {
      holdRef.current = null;
      if (holdTimerRef.current) {
        clearTimeout(holdTimerRef.current);
        holdTimerRef.current = null;
      }
      setPendingResize(null);
    };

    const armHoldTimer = () => {
      if (holdTimerRef.current) clearTimeout(holdTimerRef.current);
      holdTimerRef.current = setTimeout(() => {
        clearHold();
        // A blank the hold kept off screen is the truth now.
        const live = liveRef.current;
        if (live && live !== renderedRef.current) {
          paintLive(live);
          paintWebglRef.current(scrollPxRef.current, live);
        }
      }, RESIZE_HOLD_TIMEOUT_MS);
    };

    /** `newSocket`: the frames on screen are from before this connection,
     *  and the next one may be at another viewer's size (it had the slot
     *  while we were away). Hold whatever the old dims, and let that next
     *  frame start the timer, however long the link takes to bring it. */
    const startHold = (dims: { cols: number; rows: number }, newSocket: boolean) => {
      const live = newSocket ? null : liveRef.current;
      if (live && live.cols === dims.cols && live.rows === dims.rows) return;
      clearHold();
      holdRef.current = dims;
      setPendingResize(dims);
      if (live) armHoldTimer();
    };

    // The claim is owed but the pane or the cell can't be measured yet.
    // The ResizeObserver and the metrics effect pay it when they can.
    let claimOwed = false;
    let lastClaim: { cols: number; rows: number } | null = null;

    const claimMeasured = (newSocket = false) => {
      const dims = measureFit();
      claimOwed = dims === null;
      if (!dims) return;
      lastFitRef.current = dims;
      // Pinned-by-other: daemon clamps — keep Drive header, no size frames.
      if (pinnedByOther(claimRef.current)) return;
      lastClaim = dims;
      startHold(dims, newSocket);
      // Not OPEN yet: the stored dims go out with the open, and
      // onSocketOpen measures again. Nothing stale is queued.
      gridSock.noteClaim(dims.cols, dims.rows);
      gridSock.reassertClaim();
    };

    driveHooks.onSocketOpen = () => {
      if (!driveRef.current) return;
      gridSock.setDrive(true);
      // Measure again and reassert even at the same cols×rows so
      // elect_on_detach cannot leave us Driving without the slot.
      claimMeasured(true);
    };

    const enterDrive = () => {
      gridSock.setDrive(true);
      // set_mode:claimer first; set_active only after a real measure.
      gridSock.sendFrames(driveEnterFrames(null));
      claimMeasured();
    };

    // The cell was measured for the first time, or changed (the bundled
    // font landed, the painter fell back to the DOM).
    const metricsChanged = () => {
      if (!driveRef.current) return;
      const dims = measureFit();
      if (!dims) return;
      if (!claimOwed && lastClaim?.cols === dims.cols && lastClaim.rows === dims.rows) return;
      claimMeasured();
    };

    const leaveDrive = () => {
      claimOwed = false;
      lastClaim = null;
      if (gridSock.driving) gridSock.sendFrames(driveLeaveFrames());
      gridSock.setDrive(false);
      clearHold();
    };

    // Keyboard/rotate: Watch only stores the local fit (scale-to-fit).
    // Drive remasures and resizes the PTY — never on Watch.
    const refit = () => {
      const dims = measureFit();
      if (!dims) return;
      lastFitRef.current = dims;
      if (!driveRef.current) return;
      gridSock.setDrive(true);
      claimMeasured();
    };

    // K4: one emit per keyboard/rotation transition — debounce to the
    // END of the container-resize burst. The box STATE updates on every
    // tick (scale-to-fit tracks the animation); only the dims emit
    // waits.
    let refitTimer: ReturnType<typeof setTimeout> | null = null;
    const debouncedRefit = () => {
      if (refitTimer) clearTimeout(refitTimer);
      refitTimer = setTimeout(() => {
        refitTimer = null;
        refit();
      }, REFIT_DEBOUNCE_MS);
    };

    const onBoxChange = () => {
      const el = containerRef.current;
      if (el) setBox({ w: el.clientWidth, h: el.clientHeight });
      // An owed claim doesn't wait out the debounce.
      if (claimOwed && driveRef.current) claimMeasured();
      debouncedRefit();
    };
    const ro = new ResizeObserver(onBoxChange);
    if (containerRef.current) ro.observe(containerRef.current);
    onBoxChange();
    // Keyboard-height changes ride the container ResizeObserver (the
    // terminal frame is what shrinks), but the native injection's event
    // also nudges the debounce so a transition that ends without a final
    // RO tick still re-fits. Drive is the only path that emits resize.
    window.addEventListener("k2-viewport-resize", debouncedRefit);

    actionsRef.current = { enterDrive, leaveDrive, metricsChanged };
    rawInputRef.current = (text) => {
      if (!driveRef.current) return;
      gridSock.sendInput(text);
    };
    // Direct type + accessory strip (Esc / ⇧⏎ / Ctrl+C). Not SGR —
    // sendInput is wheel-only. Watch flips claimer for bytes only;
    // it does not set_active (size stays).
    if (onInputRef) {
      onInputRef.current = (text: string) => gridSock.sendPtyBytes(text);
    }
    // Already Driving (cold open, reload, remount): plant dims measured
    // now, so OPEN flushes set_active. Not enterDrive: the socket is not
    // OPEN. Unmeasurable: owed, and OPEN sends only set_mode:claimer.
    if (driveRef.current) {
      gridSock.setDrive(true);
      const dims = measureFit();
      if (dims) {
        lastClaim = dims;
        gridSock.noteClaim(dims.cols, dims.rows);
      } else {
        claimOwed = true;
      }
    }

    // Reload is a grid-only heal: last snapshot stays on screen.
    if (onReloadRef) {
      onReloadRef.current = () => gridSock.forceGridResync("reload");
    }

    // If the WS hasn't produced a frame shortly after connect, fall back
    // to HTTP polling so the user still sees content on WS-restricted
    // platforms. Speed PRD A5: it backs off 2 → 4 → 8 s, skips while the
    // app is hidden, and stops for good once the grid has painted (it
    // used to tick every 2 s until the terminal closed).
    let pollDelay = 2000;
    const pollTick = () => {
      polling = null;
      if (liveRef.current) return;
      if (typeof document === "undefined" || document.visibilityState !== "hidden") void loadContent();
      pollDelay = Math.min(8000, pollDelay * 2);
      polling = setTimeout(pollTick, pollDelay);
    };
    const fallbackTimer = setTimeout(() => {
      if (!gridSock.isOpen && !scrollbackLoadedRef.current) {
        void loadContent();
        polling = setTimeout(pollTick, pollDelay);
      }
    }, 1500);

    return () => {
      rawInputRef.current = null;
      if (onInputRef) onInputRef.current = null;
      if (onReloadRef) onReloadRef.current = null;
      actionsRef.current = null;
      ro.disconnect();
      window.removeEventListener("k2-viewport-resize", debouncedRefit);
      if (refitTimer) clearTimeout(refitTimer);
      if (wheelRafRef.current !== null) {
        cancelAnimationFrame(wheelRafRef.current);
        wheelRafRef.current = null;
      }
      if (scrollRafRef.current !== null) {
        cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = null;
      }
      if (holdTimerRef.current) {
        clearTimeout(holdTimerRef.current);
        holdTimerRef.current = null;
      }
      holdRef.current = null;
      setPendingResize(null);
      clearTimeout(fallbackTimer);
      gridSock.close();
      if (polling) clearTimeout(polling);
      coalescerRef.current = null;
      // Cancels any scheduled rAF flush and drops queued frames —
      // nobody left to render them.
      coalescer.clear();
    };
  }, [terminalId, projectPath, dispatchClaim, applyClipboardText, gridDial, scope, personActedRef]);

  // Header Watch/Drive — flip the live socket, do not reconnect.
  useEffect(() => {
    if (drive) actionsRef.current?.enterDrive();
    else actionsRef.current?.leaveDrive();
  }, [drive]);

  // Cell metrics that land after the socket opened still get the claim out.
  useEffect(() => {
    actionsRef.current?.metricsChanged();
  }, [cellW, cellH]);

  const handleReleaseTap = useCallback(() => {
    // Optimistic; the pin_changed {cleared:true} broadcast confirms.
    dispatchClaim({ type: "release_sent" });
    void api.clearTerminalPin(scope, terminalId);
  }, [dispatchClaim, terminalId, scope]);

  // Auto-scroll to bottom — only if user hasn't scrolled up
  const userScrolledRef = useRef(false);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let raf = 0;

    const handleScroll = () => {
      const atBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 50;
      userScrolledRef.current = !atBottom;
      const { sb, cellH } = scrollMapRef.current;
      scrollPxRef.current = nativeScrollToPx(
        container.scrollTop,
        container.scrollHeight,
        container.clientHeight,
        sb,
        cellH,
      );
      if (!raf) {
        raf = requestAnimationFrame(() => {
          raf = 0;
          paintWebglRef.current(scrollPxRef.current);
        });
      }
    };

    container.addEventListener("scroll", handleScroll);
    return () => {
      container.removeEventListener("scroll", handleScroll);
      if (raf) cancelAnimationFrame(raf);
    };
  }, []);

  useEffect(() => {
    if (containerRef.current && !userScrolledRef.current) {
      containerRef.current.scrollTop = containerRef.current.scrollHeight;
    }
  }, [grid.version]);

  // Remount the GL surface when the app comes back to the foreground
  // after an unrestored context loss. Any other fatal stays on DOM.
  // Grid-socket heal is separate (GridSocket.forceGridResync) — this
  // listener must not close or remount the k1 stream.
  useEffect(() => {
    const onForeground = () => {
      const vis = document.visibilityState === "visible";
      setSurfaceWanted(vis);
      if (!vis) return;
      coalescerRef.current?.flushNow();
      if (shouldClearFatalOnForeground(painterFatalRef.current)) {
        setPainterFatal(null);
      }
    };
    document.addEventListener("visibilitychange", onForeground);
    window.addEventListener("focus", onForeground);
    return () => {
      document.removeEventListener("visibilitychange", onForeground);
      window.removeEventListener("focus", onForeground);
    };
  }, []);

  // ── T5a/T5b/T6: the terminal touch-gesture layer ───────────────
  // One movement threshold splits every single-finger touch into
  // exactly one of:
  //   drag       (moved >10px)          → T5a SGR wheel (forward mode)
  //                                       or the native/shim scrollback
  //                                       path (local mode);
  //   long-press (still ≥500ms)         → T6 selection: anchor at the
  //                                       pressed cell, drag adjusts,
  //                                       release shows Copy;
  //   tap        (still, <300ms)        → T5b SGR click (forward mode);
  //                                       clears a finished selection
  //                                       first; in Direct mode the
  //                                       synthetic click that follows
  //                                       keeps the capture focused.
  // Movement cancels the long-press timer; the timer firing takes the
  // touch away from wheel/click; long-press selection wins EVERYWHERE,
  // including over mouse-reporting TUIs (desktop lets selection
  // coexist with forwarding). Binds once; all live state rides refs
  // (mode bits flip per snapshot).
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const cancelLongPress = () => {
      if (longPressTimerRef.current) {
        clearTimeout(longPressTimerRef.current);
        longPressTimerRef.current = null;
      }
    };
    // Touches on the Copy affordance (rendered INSIDE the scroll
    // container so it rides the content) belong to its button, never
    // to the gesture layer.
    const isCopyUi = (t: EventTarget | null) =>
      t instanceof Element && t.closest("[data-k2-copy-ui]") !== null;
    // The finger's ABSOLUTE strip cell (0-based, scrollback included)
    // for selection; null while grid metrics aren't measurable.
    const absCellAt = (clientX: number, clientY: number) => {
      const layout = layoutRef.current;
      const strip = stripLayoutRef.current;
      const g = gridStateRef.current;
      const rect = el.getBoundingClientRect();
      const s = layout.scale > 0 ? layout.scale : 1;
      const localY =
        (clientY - rect.top - layout.padY - layout.offsetY) / s -
        strip.translateY;
      const localX =
        (clientX - rect.left - layout.padX - layout.offsetX) / s;
      return absCellFromPoint({
        x: localX + (layout.padX ?? 0) + layout.offsetX,
        y: localY + strip.stripStart * cellHRef.current + (layout.padY ?? 0),
        offsetX: layout.offsetX,
        scale: 1,
        cellW: cellWRef.current,
        cellH: cellHRef.current,
        cols: g.cols,
        totalRows: g.rows,
        padX: layout.padX,
        padY: layout.padY,
      });
    };

    const cancelWheelRaf = () => {
      if (wheelRafRef.current !== null) {
        cancelAnimationFrame(wheelRafRef.current);
        wheelRafRef.current = null;
      }
    };
    const flushSgrWheel = () => {
      wheelRafRef.current = null;
      if (
        !canSendSgrWheel({
          drive: driveRef.current,
          mouseReport: mouseModeRef.current.mouseReport,
          sgrMouse: mouseModeRef.current.sgrMouse,
        })
      ) {
        return;
      }
      const send = rawInputRef.current;
      const ch = cellHRef.current;
      if (!send || ch <= 0) return;
      const pos = wheelPosRef.current;
      const flushed = flushWheelNotches(
        wheelPumpRef.current,
        ch,
        pos.col,
        pos.row,
      );
      wheelPumpRef.current = flushed.state;
      if (flushed.seq) send(flushed.seq);
    };
    const scheduleSgrFlush = () => {
      if (wheelRafRef.current === null) {
        wheelRafRef.current = requestAnimationFrame(flushSgrWheel);
      }
    };

    const applyLocalScroll = (deltaPx: number) => {
      const scale = layoutRef.current.scale > 0 ? layoutRef.current.scale : 1;
      scrollAccumRef.current += deltaPx / scale;
      if (scrollRafRef.current !== null) return;
      scrollRafRef.current = requestAnimationFrame(() => {
        scrollRafRef.current = null;
        const accum = scrollAccumRef.current;
        scrollAccumRef.current = 0;
        if (accum === 0) return;
        const ch = cellHRef.current || Math.ceil(FONT_SIZE * LINE_HEIGHT_MULT);
        const live = liveRef.current;
        const g = gridStateRef.current;
        const sbLen = live
          ? live.scrollback.length
          : Math.max(0, g.rows - g.viewportRows);
        const next = clampScrollPx(scrollPxRef.current - accum, sbLen, ch);
        if (next === scrollPxRef.current) return;
        scrollPxRef.current = next;
        // Vsync scroll pump (desktop parity): paint the canvas in this
        // display frame; the commit below dedupes to a no-op.
        paintWebglRef.current(next);
        setScrollPx(next);
      });
    };

    const onTouchStart = (e: TouchEvent) => {
      if (isCopyUi(e.target)) return;
      cancelLongPress();
      // New gesture: fresh cap budget + carry. Multi-touch (pinch) is
      // never ours — drop tracking so a stray move can't emit.
      if (e.touches.length !== 1) {
        lastTouchRef.current = null;
        gestureRef.current = null;
        return;
      }
      const t0 = e.touches[0];
      // The left edge belongs to the page's swipe-back.
      if (leaveLeftEdgeRef.current > 0 && t0.clientX <= leaveLeftEdgeRef.current) {
        lastTouchRef.current = null;
        gestureRef.current = null;
        return;
      }
      wheelPumpRef.current = initialWheelPump();
      lastTouchRef.current = { y: t0.clientY, t: e.timeStamp };
      gestureRef.current = {
        x: t0.clientX,
        y: t0.clientY,
        t: e.timeStamp,
        moved: false,
        longPress: false,
      };
      longPressTimerRef.current = setTimeout(() => {
        longPressTimerRef.current = null;
        const g = gestureRef.current;
        if (!g || g.moved) return;
        const cell = absCellAt(g.x, g.y);
        if (!cell) return; // no measured grid — nothing to select in
        g.longPress = true;
        // A long-press replaces any previous finished selection.
        selectionRef.current = { anchor: cell, focus: cell };
        setSelection(selectionRef.current);
        setSelectionDone(false);
      }, LONG_PRESS_MS);
    };

    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length !== 1) return;
      const touch = e.touches[0];
      const gest = gestureRef.current;
      if (gest && !gest.moved && movedBeyond(gest, touch.clientX, touch.clientY)) {
        gest.moved = true; // drag from here — tap and long-press are out
        cancelLongPress();
      }
      // T6 selection drag: after the long-press fired, the finger
      // adjusts the focus cell; the move neither scrolls (shim) nor
      // wheels (forward mode) — the selection owns the rest of the
      // touch.
      if (gest?.longPress && selectionRef.current) {
        e.preventDefault();
        e.stopPropagation();
        const cell = absCellAt(touch.clientX, touch.clientY);
        if (cell) {
          selectionRef.current = {
            anchor: selectionRef.current.anchor,
            focus: cell,
          };
          setSelection(selectionRef.current);
        }
        return;
      }
      if (gest && !gest.moved) return;
      const last = lastTouchRef.current;
      if (!last) return;
      const deltaPx = last.y - touch.clientY;
      lastTouchRef.current = { y: touch.clientY, t: e.timeStamp };
      if (deltaPx === 0) return;
      e.preventDefault();
      e.stopPropagation();
      const sgr = canSendSgrWheel({
        drive: driveRef.current,
        mouseReport: mouseModeRef.current.mouseReport,
        sgrMouse: mouseModeRef.current.sgrMouse,
      });
      if (sgr) {
        const g = gridStateRef.current;
        const cw = cellWRef.current;
        if (cw > 0 && g.viewportRows > 0) {
          const layout = layoutRef.current;
          const rect = el.getBoundingClientRect();
          wheelPosRef.current = cellFromPoint({
            x: touch.clientX - rect.left,
            y: touch.clientY - rect.top,
            offsetX: layout.offsetX,
            offsetY: layout.offsetY,
            scale: layout.scale,
            cellW: cw,
            cellH: cellHRef.current,
            cols: g.cols,
            viewportRows: g.viewportRows,
            padX: layout.padX,
            padY: layout.padY,
            scrollPx: scrollPxRef.current,
          });
        }
        wheelPumpRef.current = accumulateWheelPx(wheelPumpRef.current, deltaPx);
        scheduleSgrFlush();
        return;
      }
      // Watch + alt-screen: no SGR (viewer) and no scrollback — no-op.
      if (mouseModeRef.current.altScreen) return;
      applyLocalScroll(deltaPx);
    };

    const onTouchEnd = (e: TouchEvent) => {
      lastTouchRef.current = null;
      cancelLongPress();
      const gest = gestureRef.current;
      gestureRef.current = null;
      if (!gest || isCopyUi(e.target)) return;
      const kind = classifyRelease({
        moved: gest.moved,
        longPressFired: gest.longPress,
        durationMs: e.timeStamp - gest.t,
      });
      if (kind === "long-press") {
        // Selection finalized — show the Copy affordance; swallow the
        // synthetic click (Direct-mode tap-to-focus must not fire off
        // a selection release).
        if (selectionRef.current) {
          setSelectionDone(true);
          if (e.cancelable) e.preventDefault();
        }
        return;
      }
      if (kind !== "tap") return;
      // Tap with a selection up: clear it (tap-elsewhere-clears) and
      // consume the tap — it neither clicks nor focuses.
      if (selectionRef.current) {
        clearSelection();
        if (e.cancelable) e.preventDefault();
        return;
      }
      // Watching: a plain tap asks the parent to claim Drive (Zen
      // terminal). Synchronous — still inside the user gesture.
      if (
        tapRequestsDrive({
          kind,
          selectionUp: selectionRef.current !== null,
          drive: driveRef.current,
        })
      ) {
        onTapWhileViewingRef.current?.();
      }
      // Tap-mouse (SGR button 0) is a later cut. sendInput only
      // accepts CSI 64/65.
    };

    const onTouchCancel = () => {
      lastTouchRef.current = null;
      cancelLongPress();
      const gest = gestureRef.current;
      gestureRef.current = null;
      // A cancelled long-press drag still finalizes — iOS fires cancel
      // on system gestures mid-selection; losing it would be hostile.
      if (gest?.longPress && selectionRef.current) setSelectionDone(true);
    };

    el.addEventListener("touchstart", onTouchStart, { passive: true });
    el.addEventListener("touchmove", onTouchMove, { passive: false });
    el.addEventListener("touchend", onTouchEnd, { passive: false });
    el.addEventListener("touchcancel", onTouchCancel, { passive: true });
    return () => {
      cancelLongPress();
      cancelWheelRaf();
      if (scrollRafRef.current !== null) {
        cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = null;
      }
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("touchend", onTouchEnd);
      el.removeEventListener("touchcancel", onTouchCancel);
    };
  }, [clearSelection]);

  // Seed hold on the Drive tap render so the first paint letterboxes
  // the old grid instead of 1:1-clipping it. Effect/measure then
  // owns the timer.
  if (drive && !prevDriveRef.current && !pinnedByOther(claimState)) {
    let fit = lastFitRef.current;
    if (!fit && cellW > 0 && cellH > 0) {
      fit = measurePaneFit(
        contentBoxSize(containerRef.current),
        cellW,
        cellH,
      );
      if (fit) lastFitRef.current = fit;
    }
    const live = liveRef.current;
    if (fit && (!live || live.cols !== fit.cols || live.rows !== fit.rows)) {
      holdRef.current = fit;
      if (
        !pendingResize ||
        pendingResize.cols !== fit.cols ||
        pendingResize.rows !== fit.rows
      ) {
        setPendingResize(fit);
      }
    }
  } else if (!drive && prevDriveRef.current && pendingResize) {
    holdRef.current = null;
    setPendingResize(null);
  }
  prevDriveRef.current = drive;

  // Watch: scale-to-fit. Drive: 1:1 + hold-and-scale while the
  // measured resize is in flight. Pinned-by-other still letterboxes, and
  // so does a grid wider than this pane with no resize of ours coming
  // (another viewer took the size, or the claim was refused): scaled, not
  // cut off. Height alone never does that — the keyboard changes it.
  const holding =
    pendingResize !== null &&
    (pendingResize.cols !== grid.cols || pendingResize.rows !== grid.viewportRows);
  const tooWide = box.w > 0 && grid.cols * cellW > Math.max(0, box.w - PAINT_PAD);
  const isActiveViewer =
    drive &&
    claimState.capable &&
    !pinnedByOther(claimState) &&
    (holding || !tooWide);
  const lineH = cellH || Math.ceil(FONT_SIZE * LINE_HEIGHT_MULT);
  const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
  const layout = computeScaleLayout({
    snapCols: grid.cols,
    snapRows: grid.viewportRows,
    cellWidth: cellW,
    cellHeight: lineH,
    containerWidth: box.w,
    containerHeight: box.h,
    isActiveViewer,
    pinned: claimState.pin !== null && !(claimState.claimedByMe && pendingResize !== null),
    pendingResize,
    // The phone must shrink to the pane, in Watch and in a hold.
    // Desktop's 0.4 floor leaves a 120-col grid ~2× a phone-wide.
    minScale: 0,
  });
  const originX = PAINT_PAD + layout.offsetX;
  const originY = PAINT_PAD + layout.offsetY;

  const allRows: RenderRun[][] = [];
  if (liveSnap) {
    for (const row of liveSnap.scrollback) allRows.push(row);
    for (const row of liveSnap.grid) allRows.push(row);
  } else {
    for (const row of legacyRows) allRows.push(row);
  }

  const totalRows = allRows.length;
  const viewportRows =
    liveSnap?.rows ??
    (grid.viewportRows > 0
      ? grid.viewportRows
      : Math.max(1, Math.floor(Math.max(0, box.h - originY) / (lineH || 1))));
  const strip = computeStripLayout(scrollPx, totalRows, viewportRows, lineH);
  stripLayoutRef.current = strip;
  const scrollThumb = computeScrollbarThumb(
    scrollPx,
    liveSnap ? liveSnap.scrollback.length : Math.max(0, totalRows - viewportRows),
    totalRows,
    viewportRows,
    lineH,
  );

  gridStateRef.current = {
    cols: grid.cols,
    viewportRows,
    rows: totalRows,
  };
  layoutRef.current = {
    scale: layout.scale,
    offsetX: layout.offsetX,
    offsetY: layout.offsetY,
    padX: PAINT_PAD,
    padY: PAINT_PAD,
  };
  scrollMapRef.current = {
    sb: liveSnap?.scrollback.length ?? Math.max(0, grid.rows - grid.viewportRows),
    cellH: lineH,
  };

  const surface = resolvePainterSurface({
    painterFatal,
    surfaceWanted,
    hasLiveGrid: liveSnap !== null,
    cellReady: cellW > 0,
  });
  const useWebgl = surface !== "dom";
  const webglSurfaceActive = surface === "webgl";
  useWebglRef.current = useWebgl;

  paintWebglRef.current = (scrollPxValue, snapOverride) => {
    const painter = painterRef.current;
    const snap = snapOverride ?? liveRef.current;
    if (!painter || !snap || !cellWRef.current || !cellHRef.current) return;
    const last = lastPaintedRef.current;
    const sel = selectionRef.current;
    if (
      last.snapshot === snap &&
      last.scrollPx === scrollPxValue &&
      last.selection === sel
    ) {
      return;
    }
    last.snapshot = snap;
    last.scrollPx = scrollPxValue;
    last.selection = sel;
    const n = sel ? normalizeSelection(sel) : null;
    painter.render({
      snapshot: snap,
      scrollPx: scrollPxValue,
      selection: n,
      theme: PAINTER_THEME,
    });
  };

  useLayoutEffect(() => {
    if (!webglSurfaceActive) return;
    const canvas = webglCanvasRef.current;
    if (!canvas) return;
    const painter = createWebglPainter();
    painter.onFatal((reason) => {
      painterFatalRef.current = reason;
      setPainterFatal(reason);
    });
    painter.mount(canvas);
    painterRef.current = painter;
    lastPaintedRef.current.snapshot = null;
    return () => {
      painterRef.current = null;
      painter.dispose();
    };
  }, [webglSurfaceActive]);

  useLayoutEffect(() => {
    if (!webglSurfaceActive) return;
    const painter = painterRef.current;
    if (!painter || !cellW || !lineH) return;
    painter.setMetrics({
      cssCellW: cellW,
      cssCellH: lineH,
      dpr,
      fontFamily: FONT_FAMILY,
      fontSize: FONT_SIZE,
    });
    lastPaintedRef.current.snapshot = null;
  }, [webglSurfaceActive, cellW, lineH, dpr, fontEpoch]);

  // Paint the REF position (the touch rAF may already be a frame
  // ahead of this commit); `scrollPx` is in the deps as the trigger, so
  // a touch scroll with no new frame still repaints the canvas — the
  // desktop pane keeps it there for the same reason. `fontEpoch`: the
  // new atlas must repaint even when the cell metrics came out equal.
  useLayoutEffect(() => {
    if (!webglSurfaceActive) return;
    if (!liveSnap) return;
    paintWebglRef.current(scrollPxRef.current, liveSnap);
  }, [webglSurfaceActive, liveSnap, scrollPx, cellW, lineH, selection, fontEpoch]);

  // Is this commit the terminal's first paint? It runs before the browser
  // paints and after the painter mounted, so a frame at the right size is
  // seen at once, and a painter that just failed is not.
  useLayoutEffect(() => {
    if (paintedFor === terminalId) return;
    // Output read over HTTP is on screen: the live grid takes over at once.
    if (!liveSnap && legacyRows.length === 0) return;
    if (firstPaintHeld && liveSnap) {
      const cellSettled =
        fontSettled && measuredKey === cellKey && painterFatalRef.current === painterFatal;
      if (!cellSettled) return;
      const fit = measurePaneFit(contentBoxSize(containerRef.current), cellW, cellH);
      if (!fit || fit.cols !== liveSnap.cols || fit.rows !== liveSnap.rows) return;
    }
    setPaintedFor(terminalId);
  });
  // Draw again what was drawn out of sight: not every web view keeps a
  // hidden canvas's picture.
  useLayoutEffect(() => {
    if (firstPaintHeld || !painterRef.current) return;
    lastPaintedRef.current.snapshot = null;
    paintWebglRef.current(scrollPxRef.current, renderedRef.current);
  }, [firstPaintHeld]);
  const hiddenUntilFit = firstPaintHeld ? ("hidden" as const) : undefined;

  const paintRows: { abs: number; row: RenderRun[] }[] = [];
  for (let i = 0; i < strip.rowCount; i++) {
    const abs = strip.stripStart + i;
    paintRows.push({
      abs,
      row: abs < 0 || abs >= totalRows ? [] : allRows[abs],
    });
  }

  const rowElements = useWebgl
    ? null
    : paintRows.map(({ abs, row }) => (
        <TerminalRow
          key={abs}
          row={row}
          absRow={abs}
          defaultFg={DEFAULT_FG_CSS}
          defaultBg={DEFAULT_BG_CSS}
          cellWidth={cellW}
          cellHeight={lineH}
          dpr={dpr}
        />
      ));

  const maxRow = totalRows;
  const hasGrid = liveSnap !== null && liveSnap.cols > 0 && cellW > 0;
  const gridW = grid.cols * cellW;
  const visibleRuns = paintRows.map((p) => p.row);
  const seam = liveSnap
    ? pickSeamColor(
        useWebgl
          ? seamRowsAtScroll(
              liveSnap.scrollback,
              liveSnap.grid,
              scrollPxRef.current,
              lineH,
            )
          : visibleRuns.length > 0
            ? visibleRuns
            : liveSnap.grid,
        liveSnap.cols,
      )
    : null;
  const scaleTransition = scaleTransitionCss(scaleTransitionArmed);
  const fontStyles: React.CSSProperties = {
    fontFamily: FONT_FAMILY,
    fontSize: `${FONT_SIZE}px`,
    lineHeight: `${lineH}px`,
    color: DEFAULT_FG_CSS,
    fontVariantLigatures: "none",
  };

  return (
    <div
      style={{
        position: "absolute",
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        overflow: "hidden",
        background: hexToCss((firstPaintHeld ? null : seam) ?? DEFAULT_BG),
      }}
    >
      {/* Native WKWebView scroll stays off. Touch writes scrollPx;
          the strip translates (overscan already mounted). No fling
          in DOM v1 — D6; WebGL pump is PR2b. */}
      <div
        ref={containerRef}
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          overflow: "hidden",
        }}
      >
        {hasGrid ? (
          <div
            style={{
              position: "absolute",
              left: originX,
              top: originY,
              width: gridW * layout.scale,
              height: viewportRows * lineH * layout.scale,
              overflow: "hidden",
              visibility: hiddenUntilFit,
              transition: scaleTransition,
            }}
          >
            <div
              style={{
                ...fontStyles,
                width: gridW,
                transform: `scale(${layout.scale})`,
                transformOrigin: "0 0",
                transition: scaleTransition,
              }}
            >
              {DEV_MODE && !useWebgl && (
                <div style={{ color: "var(--accent)", fontSize: "9px", padding: "2px 0", opacity: 0.7 }}>
                  {maxRow} lines | {grid.cols}×{grid.viewportRows} | s={layout.scale.toFixed(2)} | px={scrollPx.toFixed(0)}
                  {pendingResize ? ` | hold ${pendingResize.cols}×${pendingResize.rows}` : ""} | {debugRef.current}
                  {painterFatal ? ` | dom(${painterFatal})` : ""}
                </div>
              )}
              {!useWebgl && (
              <div
                style={{
                  position: "relative",
                  transform: `translateY(${strip.translateY}px)`,
                  willChange: "transform",
                }}
              >
                {rowElements}
                <TerminalCursor
                  row={grid.cursorRow - strip.stripStart}
                  col={grid.cursorCol}
                  cellW={cellW}
                  lineHeight={lineH}
                  shape={grid.cursorShape}
                  visible={
                    grid.cursorVisible &&
                    grid.cursorRow >= strip.stripStart &&
                    grid.cursorRow < strip.stripStart + strip.rowCount
                  }
                />
                {selection && (
                  <SelectionOverlay
                    segments={selectionRowSegments(
                      normalizeSelection(selection),
                      grid.cols,
                    ).map((seg) => ({
                      ...seg,
                      abs: seg.abs - strip.stripStart,
                    }))}
                    cellW={cellW}
                    lineHeight={lineH}
                  />
                )}
              </div>
              )}
            </div>
            {selection && selectionDone && (() => {
              const n = normalizeSelection(selection);
              const left = Math.min(
                Math.max(PAINT_PAD, originX + n.endCol * cellW * layout.scale),
                Math.max(PAINT_PAD, box.w - 88),
              );
              const top =
                originY +
                ((n.endAbs - strip.stripStart + 1) * lineH + strip.translateY) *
                  layout.scale +
                6;
              return (
                <CopyAffordance left={left} top={top} onCopy={handleCopySelection} />
              );
            })()}
          </div>
        ) : (
          <div
            style={{
              ...fontStyles,
              padding: "4px 0 0 4px",
              position: "relative",
              whiteSpace: "pre",
              visibility: hiddenUntilFit,
              transform: `translateY(${strip.translateY}px)`,
            }}
          >
            {DEV_MODE && (
              <div style={{ color: "var(--accent)", fontSize: "9px", padding: "2px 0", opacity: 0.7 }}>
                {maxRow} lines | buf={linesRef.current.size} | {grid.rows}r | px={scrollPx.toFixed(0)} | {debugRef.current}
              </div>
            )}
            {rowElements}
          </div>
        )}
      </div>

      {webglSurfaceActive && hasGrid && liveSnap && (
        <div
          style={{
            position: "absolute",
            left: originX,
            top: originY,
            width: gridW,
            height: (grid.viewportRows || liveSnap.rows) * lineH,
            transform: `scale(${layout.scale})`,
            transformOrigin: "0 0",
            transition: scaleTransition,
            pointerEvents: "none",
            visibility: hiddenUntilFit,
            // Wrapper fill is the no-black hole: alpha:false GL hides
            // canvas CSS, including after the 0×0 sanity collapse.
            background: DEFAULT_BG_CSS,
          }}
        >
          <canvas
            ref={webglCanvasRef}
            data-terminal-webgl-canvas=""
            style={{
              display: "block",
              pointerEvents: "none",
            }}
          />
          {DEV_MODE && (
            <div
              style={{
                position: "absolute",
                left: 0,
                top: 0,
                color: "var(--accent)",
                fontSize: "9px",
                padding: "2px 0",
                opacity: 0.7,
              }}
            >
              {maxRow} lines | {grid.cols}×{grid.viewportRows} | s={layout.scale.toFixed(2)} | webgl
              {pendingResize ? ` | hold ${pendingResize.cols}×${pendingResize.rows}` : ""} | {debugRef.current}
            </div>
          )}
          <TerminalCursor
            row={liveSnap.cursor.row}
            col={liveSnap.cursor.col}
            cellW={cellW}
            lineHeight={lineH}
            shape={grid.cursorShape}
            visible={grid.cursorVisible && scrollPxRef.current === 0}
          />
        </div>
      )}

      <ScrollIndicator thumb={scrollThumb} active={scrollIndicatorActive && !firstPaintHeld} />

      <TerminalChrome
        claim={claimState}
        passive={layout.passive && !firstPaintHeld}
        gridCols={grid.cols}
        gridRows={grid.viewportRows}
        onRelease={handleReleaseTap}
      />

      {/* T5b/T6 clipboard UX — transient "Copied" pill; when WKWebView
          rejects the write (no user gesture behind an OSC 52 frame),
          the fallback pill surfaces the text with a manual Copy (a
          fresh gesture, so the retry usually succeeds). */}
      {toast && <ToastPill text={toast} />}
      {clipFallback !== null && (
        <ClipboardFallbackPill
          text={clipFallback}
          onCopy={() => {
            const t = clipFallback;
            setClipFallback(null);
            void copyPlainText(t).then((r) => {
              if (r === "written") showToast("Copied");
              else setClipFallback(t);
            });
          }}
          onDismiss={() => setClipFallback(null)}
        />
      )}
    </div>
  );
}
