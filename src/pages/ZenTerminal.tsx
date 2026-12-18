import { useState, useRef, useEffect, useSyncExternalStore, type CSSProperties, type FocusEvent, type MouseEvent } from "react";
import { BackChevron } from "../zen/BackArrowButton";
import { flushSync } from "react-dom";
import { useParams, useNavigate, useLocation, useSearchParams } from "react-router-dom";
import { fullViewportHeight, useViewport } from "../lib/useViewportHeight";
import { keyboardColumnHeight } from "../kit/mobileChat/useKeyboardFlip";
import { useKeyboardForwardPlay } from "../kit/mobileChat/useKeyboardForwardPlay";
import { useTapToDismiss } from "../kit/mobileChat/useTapToDismiss";
import { useWorkspacesStore } from "../stores/workspaces";
import { TerminalView } from "../components/TerminalView";
import { ensurePinnedChat, getActivePresets, uploadFsBinary } from "../api/client";
import { MessageComposer } from "../components/MessageComposer";
import { TerminalDirectInput } from "../components/TerminalDirectInput";
import { sendMessageToSession } from "../api/sendMessage";
import {
  modeFor,
  setSendMode,
  getDirectHandles,
  subscribeSendModes,
  pruneSendModes,
  type SendMode,
} from "../lib/sendMode";
import { WorkspaceAvatar } from "../zen/WorkspaceAvatar";
import { composerPlaceholder } from "../zen/GlassComposer";
import {
  MAX_UPLOAD_BYTES,
  attachPathsToDraft,
  fileToBase64,
  uploadDirOf,
  uploadFilename,
  workspaceHandleOf,
} from "../zen/composerAttach";
import { useZenStore } from "../zen/zenStore";
import { threadHeaderTitle, threadSidecarTitle } from "../zen/overlayExtras";
import {
  readZenReturn,
  readZenTerminalAgent,
  readZenThread,
  readZenThreadServer,
  terminalIdForAgent,
  zenAddrPath,
  zenTerminalPath,
  zenThreadPath,
  type ZenTerminalAgent,
} from "../zen/terminalJump";
import { scopeFor, scopedKey } from "../api/scope";
import { isVoiceChatScope } from "../api/serverRole";
import { useTerminalMetaStore } from "../stores/terminalMeta";
import { zenScope } from "../zen/zenScope";
import { classifyTerminal, needsPresets, presetHarnessSet } from "../zen/terminalKind";
import { parseActiveLlms } from "../zen/llmPresets";
import { isActivityChangedFrame } from "../zen/activityLive";
import { subscribeAppEvents } from "../zen/ticketEvents";
import { useRoomSessions } from "../zen/room/useRoomSessions";
import { useMultiServerPrefs } from "../zen/multi/prefs";
import { ServerChip } from "../zen/room/ServerChip";
import { ZEN_SERVER_PARAM, resolveServerRef, withServerParam } from "../zen/room/serverRef";
import { PencilIcon } from "../zen/icons";
import { useBackHandler } from "../lib/androidBack";
import { useSwipeBack } from "../lib/useSwipeBack";
import { useThemeStore } from "../theme/themeStore";
import { EDGE_ARM_PX } from "../lib/swipeBack";

const DEV_MODE: boolean = import.meta.env?.DEV ?? false;

const PILL_PX = 34;
const PILL: CSSProperties = { width: PILL_PX, height: PILL_PX, color: "var(--color-text-primary)" };
/* Viewer/Claimer segmented control (iOS-style). The selected thumb sits
   fully inside the glass pill: inset by SEG_PAD; its corner runs parallel to the pill's (k2-pill-in). */
const SEG_H = 32;
const SEG_PAD = 3;
const SEG_W = 28;
const SEG_BTN: CSSProperties = { width: SEG_W, height: "100%" };
/** Compact row: avatar left of a name / "Terminal" stack. */
const AVATAR_PX = 28;
/** Header row height (plus the top safe area). */
export const ZEN_TERMINAL_HEADER_PX = 46;
/** While a plain shell is open, how often its activity is re-read, so a
 *  `claude` started in it by hand brings the mode toggle back. */
export const SHELL_ACTIVITY_POLL_MS = 15_000;

/** Zen terminal page — a glass copy of the ChatSession shell. Same
 *  TerminalView, Watch/Drive, send modes, reload/respawn and keyboard
 *  sizing; only the chrome differs. Back returns to the agent's Zen
 *  thread, never /sessions. No thread toggle here by design. */
export function ZenTerminal() {
  const { terminalId } = useParams<{ terminalId: string }>();
  // The terminal is always dark (the owner 2026-11-19): Obsidian or Dusk,
  // even with Veil on screen, while this page is open.
  useEffect(() => useThemeStore.getState().holdDark(), []);
  const navigate = useNavigate();
  const location = useLocation();
  const [search] = useSearchParams();
  // The server this terminal lives on, fixed for the page (MS6/MS7, MA17):
  // `?server=` (a room on another server, flag on), else Zen's room
  // server, which with no room open is the active one. Old links without
  // `server=` mean the active server.
  const multiOn = useMultiServerPrefs((s) => s.multiServer);
  const [termScope] = useState(() => {
    const ref = multiOn ? (search.get(ZEN_SERVER_PARAM) || "").trim() : "";
    const id = ref ? resolveServerRef(ref) : null;
    return id ? scopeFor(id) : zenScope();
  });
  // Another server's sessions come from THAT server (MA18).
  const { sessions: allSessions, onActive } = useRoomSessions(termScope);
  const projects = useWorkspacesStore((s) => s.projects);
  const session = allSessions.find((sess) => sess.terminalId === terminalId);

  // Who this terminal belongs to: router state (survives reload via
  // history.state) → the Zen store by terminal id → generic header.
  const stateAgent = readZenTerminalAgent(location.state);
  const zenAgents = useZenStore((s) => s.agents);
  const storeAgent = stateAgent
    ? null
    : zenAgents.find((a) => a.terminalId && a.terminalId === terminalId) ??
      zenAgents.find(
        (a) => a.kind !== "group" && terminalIdForAgent(a, allSessions) === terminalId
      ) ??
      null;
  const agent: ZenTerminalAgent | null =
    stateAgent ??
    (storeAgent
      ? {
          agentId: storeAgent.id,
          name: threadHeaderTitle(storeAgent),
          initial: storeAgent.initial,
          color: storeAgent.color,
          iconUrl: storeAgent.iconUrl,
          chatTitle: threadSidecarTitle(storeAgent),
          projectPath: storeAgent.path ?? null,
          addr: storeAgent.addr ?? null,
        }
      : null);
  // `＋` uploads into the agent's workspace `.k2/downloads/` (the Zen
  // thread's flow, desktop's compose bar): handle from its overlay addr,
  // dir from its absolute path.
  const storeById = agent ? zenAgents.find((a) => a.id === agent.agentId) : undefined;
  const attachWorkspace = workspaceHandleOf(agent?.addr ?? storeById?.addr);
  const attachDir = uploadDirOf(agent?.projectPath ?? storeById?.path);
  const canAttach = Boolean(attachWorkspace) && Boolean(attachDir);
  const agentName = (agent?.name || "").trim();
  const headerName = agentName && agentName !== "—" ? agentName : "Terminal";

  const projectPath = session?.cwd || agent?.projectPath || "";
  const workspacePath =
    (session && projects.find((p) => p.id === session.workspaceId)?.path) ||
    projectPath;
  const [input, setInput] = useState("");
  const viewport = useViewport();
  const containerHeight = viewport.height;

  const directHandles = useSyncExternalStore(
    subscribeSendModes,
    getDirectHandles,
    getDirectHandles
  );
  // Send-mode memory is per server (MA6): `<serverId>|<terminalId>`.
  const modeKey = terminalId ? scopedKey(termScope, terminalId) : "";
  const savedMode: SendMode = modeKey ? modeFor(directHandles, modeKey) : "safe";

  // Agent or plain shell? A shell has no agent to message: it types
  // directly and the mode toggle goes (derived, never written to the saved
  // modes). Agent signals: a known LLM in the session's command or in the
  // activity snapshot, the main chat, an agent-named PTY, or this page
  // opened as an agent's own terminal. The snapshot is Zen's server's.
  const onZenServer = termScope.id === zenScope().id;
  const activityHarness = useZenStore((s) =>
    terminalId && onZenServer ? s.activity?.bySession?.[terminalId]?.harness ?? null : null
  );
  const storeOwnsPty = zenAgents.some(
    (a) => a.kind !== "group" && !!a.terminalId && a.terminalId === terminalId
  );
  // A server with no `isMainChat` (older daemons): the agent's Terminal
  // button (no sidecar title) opens its main chat, so trust that.
  const oldServerMain =
    !!session &&
    typeof session.isMainChat !== "boolean" &&
    !!agent?.addr &&
    !agent.chatTitle;
  const kindInput = {
    session,
    activityHarness,
    agentTerminal: storeOwnsPty || oldServerMain,
  };
  const presetsWanted = needsPresets(kindInput);
  const [presets, setPresets] = useState<{
    scopeId: string;
    harnesses: ReadonlySet<string>;
  } | null>(null);
  const presetHarnesses = presets?.scopeId === termScope.id ? presets.harnesses : null;
  const loadedPresetsFor = presets?.scopeId ?? null;
  useEffect(() => {
    if (!presetsWanted || loadedPresetsFor === termScope.id) return;
    let alive = true;
    const done = (harnesses: ReadonlySet<string>) => {
      if (alive) setPresets({ scopeId: termScope.id, harnesses });
    };
    try {
      void getActivePresets(termScope).then(
        (r) => done(presetHarnessSet(r.ok ? parseActiveLlms(r.data) : null)),
        () => done(new Set())
      );
    } catch {
      done(new Set());
    }
    return () => {
      alive = false;
    };
  }, [presetsWanted, loadedPresetsFor, termScope]);
  const kind = classifyTerminal({ ...kindInput, presetHarnesses });
  const isShell = kind === "shell";

  // A shell that turns into an agent (`claude` started in it) keeps
  // typing directly until the user switches: hold direct for this
  // terminal from the moment it was seen as a shell.
  const [heldDirect, setHeldDirect] = useState<string | null>(null);
  if (isShell && modeKey && heldDirect !== modeKey) setHeldDirect(modeKey);
  const holding = !!modeKey && heldDirect === modeKey;
  const sendMode: SendMode = isShell || holding ? "direct" : savedMode;
  // Once it is an agent, that direct is the user's mode: remember it.
  useEffect(() => {
    if (kind === "agent" && holding && savedMode !== "direct") setSendMode(modeKey, "direct");
  }, [kind, holding, savedMode, modeKey]);

  // Watch a shell's activity so the toggle comes back with an LLM: hub
  // frames when the hub is up, and a slow re-read (the Zen list's poll
  // isn't running on this page).
  const watchActivity = isShell && onZenServer;
  useEffect(() => {
    if (!watchActivity) return;
    const read = () => {
      if (document.visibilityState === "hidden") return;
      void useZenStore.getState().refreshActivity().catch(() => {});
    };
    read();
    const timer = setInterval(read, SHELL_ACTIVITY_POLL_MS);
    const frames = subscribeAppEvents(termScope, isActivityChangedFrame, () => {}, (f) =>
      useZenStore.getState().applyActivityFrame(f)
    );
    return () => {
      clearInterval(timer);
      frames.stop();
    };
  }, [watchActivity, termScope]);
  const sendModeRef = useRef(sendMode);
  sendModeRef.current = sendMode;
  const [sendBusy, setSendBusy] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);

  // The page opens in Drive (the pencil: type, and the terminal takes this
  // phone's size). The eye's tap is Watch for this open terminal, through
  // reconnects and the background; another terminal, or this one opened
  // again, starts in Drive.
  const [driveForId, setDriveForId] = useState(terminalId);
  const [wantDrive, setDrive] = useState(true);
  // The person has acted in this open of the terminal: only then may a
  // program in it replace the phone's clipboard (TerminalView). Opening in
  // Drive isn't acting. Back to false with the eye and another terminal.
  const actedRef = useRef(false);
  if (terminalId && driveForId !== terminalId) {
    setDriveForId(terminalId);
    setDrive(true);
    actedRef.current = false;
  }
  // Watch while this connection can't drive: the server said so for this
  // login on this terminal, or the login never types (Voice & Chat only).
  const refused = useTerminalMetaStore((s) =>
    terminalId ? s.meta[terminalId]?.capable === false : false
  );
  const canDrive = !refused && !isVoiceChatScope(termScope);
  const drive = wantDrive && canDrive;

  // Drop this server's dead terminals from the saved modes. Keys are
  // scoped (`<serverId>|<terminalId>`): compare scoped keys, and keep
  // every other server's.
  useEffect(() => {
    if (allSessions.length === 0) return;
    const prefix = scopedKey(termScope, "");
    const others = [...getDirectHandles()].filter((k) => !k.startsWith(prefix));
    pruneSendModes([...others, ...allSessions.map((s) => scopedKey(termScope, s.terminalId))]);
  }, [allSessions, termScope]);

  const terminalWrapperRef = useRef<HTMLDivElement>(null);
  const columnRef = useRef<HTMLDivElement>(null);
  // Mobile chat kit, forward play: the grid re-fits its rows on every
  // size change, so it must not re-lay out while the keyboard moves. Show:
  // the column is held at its old height (keyboardColumnHeight); hide:
  // the column goes final and the grid's box is pinned at its old height.
  // The composer plays by transform; when the motion clears, the pin and
  // the transform go in one commit — the grid re-fits ONCE.
  const gridPin = useRef<{ flex: string; height: string } | null>(null);
  useKeyboardForwardPlay({
    motion: viewport.motion,
    movers: () => [
      columnRef.current?.querySelector<HTMLElement>(
        '[data-testid="terminal-composer-bar"], [data-testid="zen-terminal-direct-bar"]'
      ) ?? null,
    ],
    hold: {
      begin(m) {
        const w = terminalWrapperRef.current;
        if (!w || m.to <= m.from) return; // show: the column holds
        gridPin.current = { flex: w.style.flex, height: w.style.height };
        // The column grew by (to − from) in this commit; the grid had
        // that much less.
        const h = Math.max(0, w.getBoundingClientRect().height - (m.to - m.from));
        w.style.flex = "0 0 auto";
        w.style.height = `${h}px`;
      },
      end() {
        const w = terminalWrapperRef.current;
        const pin = gridPin.current;
        gridPin.current = null;
        if (!w || !pin) return;
        w.style.flex = pin.flex;
        w.style.height = pin.height;
      },
    },
  });
  // Reading the output closes the keyboard (a tap, not a scroll) — unless
  // the terminal takes typing directly (a tap there means "type here").
  useTapToDismiss({
    area: () => terminalWrapperRef.current,
    composer: () =>
      columnRef.current?.querySelector<HTMLElement>('[data-testid="terminal-composer-bar"]') ?? null,
    canDismiss: () => sendModeRef.current !== "direct",
  });
  const sendInputRef = useRef<((text: string) => void) | null>(null);
  const reloadRef = useRef<(() => void) | null>(null);
  const captureFocusRef = useRef<(() => void) | null>(null);
  const [reloading, setReloading] = useState(false);
  const [debugInfo, setDebugInfo] = useState("");

  useEffect(() => {
    const wrapper = terminalWrapperRef.current;
    if (!wrapper) return;
    const updateDebug = () => {
      setDebugInfo(`w=${wrapper.offsetHeight} h=${containerHeight.toFixed(0)}`);
    };
    requestAnimationFrame(updateDebug);
    const t = setTimeout(updateDebug, 500);
    return () => clearTimeout(t);
  }, [containerHeight]);

  // Tapping into the composer ("Message <Agent>") while watching claims Drive —
  // the same setDrive(true) as the pencil segment, so TerminalView's
  // claim/resize is identical. One-way: never flips back to Watch.
  // Only state changes; the composer stays mounted and focused, so the
  // iOS keyboard still opens and the column re-sizes as usual.
  // Not when the app comes back from the background: the field that had
  // the focus gets a focus event again with no tap, and the eye must hold.
  // Such a blur leaves the field as the active element.
  const refocusRef = useRef(false);
  const noteBlur = (e: FocusEvent<HTMLElement>) => {
    refocusRef.current = document.activeElement === e.target;
  };
  const claimOnComposerFocus = () => {
    const returned = refocusRef.current;
    refocusRef.current = false;
    if (!drive && !returned) setDrive(true);
  };

  // Tapping the terminal itself while watching claims Drive the same
  // way (TerminalView only fires this for a plain tap — never a scroll
  // drag or long-press selection). Focus is called synchronously in
  // the same touchend so iOS raises the keyboard on this tap; in safe
  // send there is no direct input, so it only claims (as in Drive).
  const claimOnTerminalTap = () => {
    actedRef.current = true;
    if (drive) return;
    setDrive(true);
    if (sendMode === "direct") captureFocusRef.current?.();
  };

  // A tap on the output, the message field or the key strip is the person
  // acting (a scroll or a long-press selection sends no click; the
  // selection's Copy button is not the terminal's).
  const noteActed = (e: MouseEvent<HTMLElement>) => {
    const t = e.target;
    if (!(t instanceof Element) || t.closest("[data-k2-copy-ui]")) return;
    if (
      terminalWrapperRef.current?.contains(t) ||
      t.closest('textarea, [data-testid="zen-terminal-direct-bar"]')
    ) {
      actedRef.current = true;
    }
  };

  const handleSend = () => {
    const text = input.trim();
    if (!text || !terminalId || sendBusy) return;
    setSendError(null);
    setSendBusy(true);
    // Clear at once (no waiting out the tunnel round-trip); a failure
    // puts the text back, ahead of anything typed since.
    setInput("");
    void sendMessageToSession(termScope, terminalId, text)
      .catch((e: unknown) => ({
        ok: false as const,
        message: e instanceof Error ? e.message : String(e),
      }))
      .then((out) => {
        setSendBusy(false);
        if (out.ok) return;
        setSendError(out.message);
        setInput((cur) => (cur.trim() ? `${text}\n${cur}` : text));
      });
  };

  // `＋`: upload now, then put the returned path(s) in the draft the way
  // desktop's compose bar does, so the user sends them with the normal send.
  const handleAttach = (files: File[]) => {
    if (!files.length || uploading) return;
    if (!canAttach || !attachWorkspace || !attachDir) {
      setSendError("Files need this agent's workspace.");
      return;
    }
    const tooBig = files.find((f) => f.size > MAX_UPLOAD_BYTES);
    if (tooBig) {
      setSendError(`"${uploadFilename(tooBig)}" is too large (50 MB max)`);
      return;
    }
    setSendError(null);
    setUploading(true);
    void (async () => {
      const paths: string[] = [];
      try {
        for (const f of files) {
          const filename = uploadFilename(f);
          const r = await uploadFsBinary(
            termScope,
            attachWorkspace,
            attachDir,
            filename,
            await fileToBase64(f)
          );
          if (!r.ok || !r.data?.path) {
            setSendError(r.error || `Could not upload ${filename}`);
            break;
          }
          paths.push(r.data.path);
        }
      } finally {
        setUploading(false);
      }
      if (paths.length) setInput((prev) => attachPathsToDraft(prev, paths));
    })();
  };

  // The toggle swaps the message field for the direct-typing field. The
  // keyboard stays as it was: open moves focus to the new field in this
  // same tap (iOS keeps the keyboard up), closed stays closed.
  const switchMode = (mode: SendMode) => {
    if (!terminalId) return;
    const column = columnRef.current;
    const active = document.activeElement;
    const keyboardOpen =
      !!column && active instanceof HTMLElement && column.contains(active) && active.matches("textarea, input");
    flushSync(() => {
      setHeldDirect(null);
      setSendMode(modeKey, mode);
      setSendError(null);
    });
    if (!keyboardOpen) return;
    const next =
      mode === "direct"
        ? column?.querySelector<HTMLElement>('[data-k2="live-capture"]')
        : column?.querySelector<HTMLElement>('[data-testid="terminal-composer-bar"] textarea');
    next?.focus({ preventScroll: true });
  };

  const handleReload = async () => {
    if (reloading) return;
    setReloading(true);
    try {
      // Pinned main chat: force-respawn, then follow the new PTY id on
      // THIS page (keep the agent context in state).
      if (session?.isMainChat && workspacePath) {
        const r = await ensurePinnedChat(termScope, workspacePath, { forceRespawn: true });
        if (onActive) await useWorkspacesStore.getState().fetchAllSessions();
        if (r.ok && r.data?.sessionId && r.data.sessionId !== terminalId) {
          navigate(withServerParam(zenTerminalPath(r.data.sessionId), onActive ? null : termScope.id), {
            replace: true,
            state: agent ? { agent } : location.state,
          });
          return;
        }
      }
      reloadRef.current?.();
      await new Promise((res) => setTimeout(res, 800));
    } finally {
      setReloading(false);
    }
  };

  const backToThread = () => {
    // The session's own Thread (Done mode, drawer origin), even after a
    // reload dropped history.state; `?thread=` would re-read the agent
    // list and lose a drawer-built row ("Not chattable").
    // Back to THIS terminal's server (MA17): a room elsewhere carries it.
    const room = onActive ? null : termScope.id;
    const back = agent?.back ?? readZenReturn(terminalId);
    if (back) {
      navigate(withServerParam(zenAddrPath(back.addr), back.serverId ?? room), {
        state: { zenReturn: back },
      });
      return;
    }
    const id = agent?.agentId || readZenThread();
    const threadServer = agent?.agentId ? room : readZenThreadServer() ?? room;
    navigate(withServerParam(zenThreadPath(id), id ? threadServer : null));
  };

  // Android Back = Done: back to this session's Thread.
  const terminalOnTop = useBackHandler(Boolean(terminalId), backToThread);
  // The left-edge swipe is that Back too (owner 2026-11-14): the screen
  // follows the finger and goes back to the chat, while nothing (a sheet,
  // a menu) is on top. The terminal leaves the edge strip to it.
  const swipeRef = useSwipeBack(backToThread, { enabled: () => terminalOnTop() });

  if (!terminalId) return null;

  const subtitle = agent?.chatTitle ? `${agent.chatTitle} · Terminal` : "Terminal";

  return (
    // Fixed backdrop + visualViewport-sized column (ChatSession / Zen
    // thread keyboard idiom): the composer sits on the keyboard and an
    // iOS focus-pan can't drag the header under the notch.
    <div
      ref={swipeRef}
      className="fixed inset-0 z-40 zen-font"
      data-testid="zen-terminal"
      style={{ background: "var(--color-bg)" }}
    >
      <div
        ref={columnRef}
        className="relative flex flex-col min-h-0"
        data-testid="zen-terminal-column"
        onBlur={noteBlur}
        onClickCapture={noteActed}
        onPointerDownCapture={() => {
          refocusRef.current = false;
        }}
        style={{ height: keyboardColumnHeight(viewport, fullViewportHeight()), overflow: "hidden" }}
      >
        {/* Glass header with the Zen thread's progressive blur. In flow,
            not over the grid: a terminal row under the header would be
            unreadable and TerminalView sizes rows to its box. */}
        <header
          className="relative w-full min-w-0 shrink-0"
          data-testid="zen-terminal-header"
          style={{ zIndex: 10, paddingTop: "env(safe-area-inset-top)" }}
        >
          <div className="zen-header-blur" data-testid="zen-terminal-header-blur" aria-hidden>
            <span className="zen-header-blur-1" />
            <span className="zen-header-blur-2" />
            <span className="zen-header-blur-3" />
            <span className="zen-header-blur-4" />
            <span className="zen-header-tint" />
          </div>
          <div
            className="relative flex items-center w-full min-w-0 px-3"
            data-testid="zen-terminal-header-row"
            style={{ height: ZEN_TERMINAL_HEADER_PX, columnGap: 8 }}
          >
            <button
              type="button"
              onClick={backToThread}
              data-testid="zen-terminal-done"
              className="flex items-center justify-center shrink-0 zen-glass zen-glass-pill"
              style={{ width: PILL_PX, height: PILL_PX, color: "var(--color-text-primary)" }}
              aria-label="Back"
            >
              <BackChevron />
            </button>
            <span data-testid="zen-terminal-avatar" className="flex shrink-0">
              <WorkspaceAvatar
                initial={agent?.initial || headerName.slice(0, 1) || "?"}
                color={storeById ? storeById.color : agent?.color}
                iconUrl={storeById ? storeById.iconUrl : agent?.iconUrl}
                size={AVATAR_PX}
                fontSize={12}
                fallback="#2c2c2e"
              />
            </span>
            <div
              className="flex-1 min-w-0 flex flex-col zen-header-text"
              data-testid="zen-terminal-titles"
            >
              <span
                data-testid="zen-terminal-title"
                className="block w-full text-[15px] font-semibold truncate leading-tight"
                style={{ color: "var(--color-text-primary)" }}
              >
                {headerName}
              </span>
              <span
                data-testid="zen-terminal-subtitle"
                className="block w-full text-[12px] truncate leading-tight"
                style={{ color: "var(--color-text-muted)" }}
              >
                {subtitle}
              </span>
              <ServerChip serverId={termScope.id} testId="zen-terminal-server" align="left" />
            </div>
            <span className="flex items-center shrink-0" style={{ gap: 6 }}>
              <div
                data-k2="watch-drive"
                className="zen-seg flex items-center shrink-0 zen-glass zen-glass-pill overflow-hidden"
                style={{ position: "relative", height: SEG_H, padding: SEG_PAD, overflow: "hidden" }}
                role="group"
                aria-label="Viewer or claimer"
              >
                <span
                  data-k2="watch-drive-thumb"
                  className="zen-seg-thumb k2-pill-in"
                  aria-hidden
                  data-radius="pill"
                  style={{
                    position: "absolute",
                    top: SEG_PAD,
                    bottom: SEG_PAD,
                    left: SEG_PAD,
                    width: `calc(50% - ${SEG_PAD}px)`,
                    borderRadius: "var(--radius-pill)",
                    ["--k2-gap" as string]: "3.5px",
                    transform: drive ? "translateX(100%)" : "translateX(0%)",
                  }}
                />
                <button
                  data-k2="watch-btn"
                  type="button"
                  aria-pressed={!drive}
                  aria-label="Viewer — watch only"
                  title="Viewer — watch only"
                  onClick={() => {
                    actedRef.current = false;
                    setDrive(false);
                  }}
                  className="zen-seg-btn flex items-center justify-center"
                  data-selected={!drive || undefined}
                  style={SEG_BTN}
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                    <path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7z" />
                    <circle cx="12" cy="12" r="3" />
                  </svg>
                </button>
                <button
                  data-k2="drive-btn"
                  type="button"
                  aria-pressed={drive}
                  aria-label="Claimer — type and resize"
                  title="Claimer — type and resize"
                  onClick={() => {
                    actedRef.current = true;
                    setDrive(true);
                  }}
                  disabled={!canDrive}
                  className="zen-seg-btn flex items-center justify-center disabled:opacity-40"
                  data-selected={drive || undefined}
                  style={SEG_BTN}
                >
                  <PencilIcon size={15} strokeWidth={1.75} />
                </button>
              </div>
              {/* A plain shell has no agent to message: no toggle. */}
              {!isShell && (
                <button
                  data-k2="mode-toggle"
                  type="button"
                  // A tap here must not blur the open field first (iOS drops
                  // the keyboard); switchMode moves focus itself.
                  onPointerDown={(e) => e.preventDefault()}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => switchMode(sendMode === "safe" ? "direct" : "safe")}
                  aria-label={
                    sendMode === "safe" ? "Switch to direct typing" : "Switch to safe send"
                  }
                  className="flex items-center justify-center shrink-0 zen-glass zen-glass-pill"
                  style={PILL}
                >
                  {/* The icon names the mode a tap switches TO: the
                      terminal prompt while the message field is up, the
                      keyboard while direct typing is. */}
                  {sendMode === "safe" ? (
                    <span aria-hidden="true" className="text-[12px] font-semibold leading-none">
                      &gt;_
                    </span>
                  ) : (
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <rect x="2" y="6" width="20" height="12" rx="2" />
                      <path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M8 14h8" />
                    </svg>
                  )}
                </button>
              )}
              <button
                type="button"
                onClick={handleReload}
                disabled={reloading}
                aria-label="Reload session"
                className="flex items-center justify-center shrink-0 zen-glass zen-glass-pill disabled:opacity-60"
                style={PILL}
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={reloading ? "animate-spin" : ""} aria-hidden>
                  <path d="M21 2v6h-6" />
                  <path d="M3 12a9 9 0 0 1 15-6.7L21 8" />
                  <path d="M3 22v-6h6" />
                  <path d="M21 12a9 9 0 0 1-15 6.7L3 16" />
                </svg>
              </button>
            </span>
          </div>
        </header>

        {DEV_MODE && (
          <div style={{ flexShrink: 0, color: "var(--color-text-muted)", fontSize: 9, padding: "2px 8px", opacity: 0.7 }}>
            h={containerHeight.toFixed(0)} | vv={window.visualViewport?.height?.toFixed(0)} | {debugInfo}
          </div>
        )}

        <div
          ref={terminalWrapperRef}
          style={{ flex: 1, minHeight: 0, overflow: "hidden", position: "relative" }}
          onClick={() => {
            if (sendMode === "direct") captureFocusRef.current?.();
          }}
        >
          <TerminalView
            scope={termScope}
            terminalId={terminalId}
            projectPath={projectPath}
            onInputRef={sendInputRef}
            leaveLeftEdge={EDGE_ARM_PX}
            onReloadRef={reloadRef}
            drive={drive}
            personActedRef={actedRef}
            onTapWhileViewing={claimOnTerminalTap}
          />
        </div>

        {sendMode === "direct" ? (
          <div
            className="px-3 pt-2 zen-composer-bar"
            data-testid="zen-terminal-direct-bar"
            style={{ flexShrink: 0 }}
          >
            <TerminalDirectInput
              send={(bytes) => {
                actedRef.current = true;
                sendInputRef.current?.(bytes);
              }}
              focusRef={captureFocusRef}
              sessionKey={terminalId}
            />
          </div>
        ) : (
          <MessageComposer
            variant="zen"
            testIdPrefix="terminal-composer"
            value={input}
            onChange={(text) => {
              actedRef.current = true;
              setInput(text);
            }}
            onSend={handleSend}
            busy={sendBusy || uploading}
            onAttach={canAttach ? handleAttach : undefined}
            onAttachError={setSendError}
            attachDisabled={uploading || sendBusy}
            placeholder={composerPlaceholder({
              name: agentName,
              addr: agent?.addr ?? storeById?.addr,
              sidecar: agent?.chatTitle,
            })}
            onFocus={claimOnComposerFocus}
            accessory={
              uploading ? (
                <p
                  className="text-[11px] text-[var(--color-text-muted)] leading-snug mb-1.5"
                  data-testid="terminal-composer-label"
                >
                  Uploading…
                </p>
              ) : sendError ? (
                <div className="flex items-start gap-2 pb-2">
                  <span className="flex-1 text-[var(--color-status-warn-text)] text-[11px] leading-snug">
                    {sendError}
                  </span>
                  <button
                    onClick={() => setSendError(null)}
                    aria-label="Dismiss send error"
                    className="text-[var(--color-text-muted)] text-[11px] px-1 shrink-0"
                  >
                    ✕
                  </button>
                </div>
              ) : undefined
            }
          />
        )}
      </div>
    </div>
  );
}
