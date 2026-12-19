import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { checkDrawnSoon, fullViewportHeight, useViewport, useViewportTrackRef } from "../lib/useViewportHeight";
import { noteScreen } from "../lib/drawnLine";
import { kbMark } from "../lib/kbDiag";
import { returnFixOn } from "../lib/returnFix";
import { WorkspaceAvatar } from "../zen/WorkspaceAvatar";
import { GroupChatAvatar } from "../zen/GroupChatAvatar";
import { useWorkspacesStore } from "../stores/workspaces";
import { getAllSessions, type GlobalSession } from "../api/client";
import { ChatsList } from "../zen/ChatsList";
import { FilePane } from "../zen/FilePane";
import { useFileDrag } from "../zen/fileDrag";
import { SessionsPane } from "../zen/SessionsPane";
import { RightDrawer } from "../zen/RightDrawer";
import { useSwipeBack } from "../lib/useSwipeBack";
import { useBackHandler } from "../lib/androidBack";
import { FileStage } from "../zen/FileStage";
import { PaneErrorBoundary } from "../zen/PaneErrorBoundary";
import {
  ZEN_ADDR_PARAM,
  ZEN_PROJECT_PARAM,
  readZenReturnState,
  rememberZenReturn,
  rememberZenThread,
  terminalIdForAgent,
  zenTerminalPath,
  zenTerminalReturn,
  type ZenTerminalAgent,
} from "../zen/terminalJump";
import { resumeSessionThread } from "../zen/sessionReturn";
import { ThreadPane } from "../zen/ThreadPane";
import { ZEN_SEQ_PARAM, zenFocusSeq } from "../zen/threadFocus";
import { STUB_BANNER } from "../zen/stubData";
import {
  isOverlayExtraAddr,
  threadHeaderTitle,
  threadSessionHeaderTitle,
  threadSidecarTitle,
} from "../zen/overlayExtras";
import { groupRowId, useZenStore } from "../zen/zenStore";
import { AgentIconSheet } from "../zen/AgentIconSheet";
import { AgentDrawerSheet } from "../zen/AgentDrawerSheet";
import { BackChevron } from "../zen/BackArrowButton";
import { ThreadSearchField } from "../zen/ThreadSearchField";
import { useThreadSearch } from "../zen/threadSearchStore";
import { canChangeIcon, iconTargetFor } from "../zen/workspaceIcon";
import { useSessionIdentity } from "../lib/useSessionIdentity";
import { roomServerId, useZenScope } from "../zen/zenScope";
import { productNameOf } from "../lib/serverBrand";
import { useMultiServerPrefs } from "../zen/multi/prefs";
import { noteRoomInput, useRoomLife } from "../zen/room/useRoomLife";
import { RoomBanner } from "../zen/room/RoomBanner";
import { ServerChip } from "../zen/room/ServerChip";
import { ZEN_SERVER_PARAM, resolveServerRef, withServerParam } from "../zen/room/serverRef";
import { OverlayAddServer } from "../zen/OverlayAddServer";
import { PairLinkHost } from "../zen/PairLinkHost";
import { HomeChatHost } from "../zen/homeChat/HomeChatHost";
import { useHomeChatStore } from "../zen/homeChat/homeChatStore";
import { useOnExternalOpen } from "../zen/externalOpen";
import { clearForExternalOpen } from "../zen/pushReturn";
import { UsagePage } from "../zen/UsagePage";
import { pool } from "../zen/multi/pool";
import { FileIcon, SearchIcon, TerminalIcon } from "../zen/icons";
import { LlmIcon } from "../zen/LlmIcon";
import { ChatterPane } from "../zen/ThreadViewPanes";
import { useChatterSwipe } from "../zen/useChatterSwipe";
import { CHATTER_CLOSED_TRANSFORM, CHATTER_OPEN_TRANSFORM, CHATTER_TRANSITION } from "../zen/chatterSwipe";
import { harnessKey, recallHarness, rememberHarness } from "../zen/harnessMemory";
import { useThreadHarness } from "../zen/threadHarness";
import { activityForRow, harnessForRow, type RowActivity } from "../zen/agentActivity";
import { ActivityMark, ROW_MARK_PX, MARK_RING_PX } from "../zen/ActivityMark";
import { normalizeHarness } from "../zen/llmHarness";
import { readListTab } from "../zen/homes";
import { BackUnreadPill, useBackUnreadCount } from "../zen/UnreadMarks";
import { useUnreadSync } from "../zen/unreadSync";
import { useForegroundCatchup, useUnreadPrefetch } from "../zen/chatPrefetch";
import { installPushInboxDrain } from "../lib/pushInbox";
import { GLASS_HIDDEN_ATTR, HeaderGlass } from "../zen/HeaderGlass";
import { usePressSpring } from "../lib/usePressSpring";
import { useAgentUsage, usageColor, useUsageAgeMinutes } from "../zen/useAgentUsage";
import { usageAgeText } from "../api/llmAccountFor";

/** The Terminal button's badge: the list's "needs you" triangle. */
const NEEDS_YOU: RowActivity = { display: "waiting", counts: { subagents: 0, tools: 0, commands: 0 } };

const HEADER_BTN: CSSProperties = {
  width: 36,
  height: 36,
  color: "var(--color-text-primary)",
};

/** iMessage contact photo above the name. */
const HEADER_AVATAR_PX = 42;
/** Resting header content height (below the safe area): avatar + name. */
export const CHAT_HEADER_PX = 84;
/** Soft shadow under the header avatar, over the name bubble. */
const AVATAR_LIFT = "drop-shadow(0 3px 8px var(--color-shadow))";
/** The LLM mark's own lift inside the usage bubble: closer to the glass
 *  than the picture's. */
const LLM_LIFT = "drop-shadow(0 1.5px 2.5px var(--color-shadow))";
/** Buttons centre on the avatar. */
const HEADER_BTN_TOP = (HEADER_AVATAR_PX - 36) / 2;

export function Zen() {
  const navigate = useNavigate();
  // offsetTop: an iOS pan the scroll reset could not undo (resume with
  // the composer focused, IMG_0844) — the fixed home follows it down.
  // motion: the iOS keyboard is easing the height (UIKeyboardWill*): the
  // column glides on its curve and the Thread pins the newest throughout.
  const {
    height: containerHeight,
    offsetTop: viewportTop,
    motion: viewportMotion,
    interactive: viewportInteractive,
  } = useViewport();
  // Interactive keyboard dismiss: the store sizes the column per frame.
  const threadColumnRef = useViewportTrackRef();
  const [params, setParams] = useSearchParams();
  const threadParam = params.get("thread");
  // Push tap on a project chat: `/zen?project=<groupId>`.
  const projectParam = (params.get(ZEN_PROJECT_PARAM) || "").trim();
  // Terminal Done: `/zen?addr=<session addr>` (+ state.zenReturn).
  const addrParam = (params.get(ZEN_ADDR_PARAM) || "").trim();
  // Push tap: `/zen?addr=<addr>&seq=<seq>` also scrolls to that message.
  const seqParam = addrParam ? zenFocusSeq(params.get(ZEN_SEQ_PARAM)) : null;
  const location = useLocation();
  // Multi-server rooms (MA17): `?server=` names the thread's server. Only
  // with the flag on; without it (or with the flag off) the active server.
  const multiOn = useMultiServerPrefs((s) => s.multiServer);
  const serverRef = multiOn ? (params.get(ZEN_SERVER_PARAM) || "").trim() : "";
  const paramServer = serverRef ? resolveServerRef(serverRef) : null;
  /** A `server=` that names no saved server: drop the link, never open it
   *  on another server (MS7). */
  const deadServerLink = Boolean(serverRef) && !paramServer;
  const screen = useZenStore((s) => s.screen);
  const agentId = useZenStore((s) => s.agentId);
  const agents = useZenStore((s) => s.agents);
  const [stripNeedsYou, setStripNeedsYou] = useState(false);
  /** The open chat's agent needs you (owner 2026-12-12): the list's
   *  triangle, on the header's Terminal button, where the answer goes. */
  const rowNeedsYou = useZenStore((s) => {
    if (s.agentSource !== "live" || !s.agentId) return false;
    const a = s.agents.find((x) => x.id === s.agentId);
    if (!a) return false;
    return activityForRow(a, s.activity, isOverlayExtraAddr(a.addr), s.chatSessions)?.display === "waiting";
  });
  // ... and the strip's word: one answer (needsYouWatch).
  const openNeedsYou = rowNeedsYou || stripNeedsYou;
  const agentSource = useZenStore((s) => s.agentSource);
  const fileSource = useZenStore((s) => s.fileSource);
  const agentError = useZenStore((s) => s.agentError);
  const fileError = useZenStore((s) => s.fileError);
  const hydrateAgents = useZenStore((s) => s.hydrateAgents);
  const closeChat = useZenStore((s) => s.closeChat);
  const dismissFiles = useZenStore((s) => s.dismissFiles);
  const toggleFiles = useZenStore((s) => s.toggleFiles);
  const filesOpen = useZenStore((s) => s.filesOpen);
  const openFileIds = useZenStore((s) => s.openFileIds);
  const drawerOrigin = useZenStore((s) => s.drawerOrigin);
  const returnToDrawerOrigin = useZenStore((s) => s.returnToDrawerOrigin);
  const agent = agents.find((a) => a.id === agentId);
  /** A project chat (project group): only Files (the group's resources),
   *  no Terminal or Sessions. */
  const groupChat = agent?.kind === "group" && Boolean(agent.groupId);
  /** An agent shared with a Voice & Chat only login (K2 0.46.10): its own
   *  conversation only. No Terminal, Sessions, Files, Chatter or usage. */
  const sharedChat = agent?.shared === true;
  const projectsOpen = useZenStore((s) => s.projectsOpen);
  /** Opened from the Projects sheet: Back (and the edge swipe) return there. */
  const fromProjects = groupChat && projectsOpen;
  /** Opened from the Sessions drawer: Done (not Back) returns to the origin. */
  const drawerPicked = Boolean(drawerOrigin) && drawerOrigin !== agentId;
  const [sessionsOpen, setSessionsOpen] = useState(false);
  /** Terminal is starting the main agent (spinner; taps ignored). */
  const [terminalWaking, setTerminalWaking] = useState(false);
  /** Why the agent couldn't be started, shown atop the Sessions drawer. */
  const [startError, setStartError] = useState<string | null>(null);
  const extraChat = isOverlayExtraAddr(agent?.addr);
  const headerTitle = threadHeaderTitle(agent);
  const sidecarTitle = threadSidecarTitle(agent);
  /** Centre title: `<Agent>`, or `<Agent>/<sidecar>` on a separate session. */
  const centreTitle =
    extraChat || drawerPicked ? threadSessionHeaderTitle(agent, drawerPicked) : headerTitle;
  /** The chat's LLM, left of the header avatar (none for a project chat
   *  or when nothing tells). Live: the snapshot, else the row's launch
   *  command; else the last one seen for this chat (below). */
  const liveHarness = useZenStore((s) =>
    !agent || groupChat
      ? null
      : normalizeHarness(harnessForRow(agent, s.activity, extraChat, s.chatSessions)) ??
        normalizeHarness(agent.launch?.command)
  );
  const headerRef = useRef<HTMLDivElement>(null);
  // Header buttons grow while pressed (usePressSpring; the owner 2026-10-23).
  const pressBack = usePressSpring<HTMLButtonElement>();
  const pressTerminal = usePressSpring<HTMLButtonElement>();
  const pressSessions = usePressSpring<HTMLButtonElement>();
  const pressFiles = usePressSpring<HTMLButtonElement>();
  const [headerPx, setHeaderPx] = useState(CHAT_HEADER_PX);
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const [renameBusy, setRenameBusy] = useState(false);
  const [renameError, setRenameError] = useState<string | null>(null);
  const serverProjects = useZenStore((s) => s.serverProjects);
  const zen = useZenScope();
  const harnessAt = !agent || groupChat ? "" : harnessKey(zen.id, agent);
  useEffect(() => {
    if (liveHarness) rememberHarness(harnessAt, liveHarness);
  }, [harnessAt, liveHarness]);
  // Unread counts (K2 0.46.1 `thread-read-v1`): summaries, frames, badge.
  useUnreadSync();
  // A chat whose unread state moves is prefetched (fresh when opened).
  useUnreadPrefetch();
  useForegroundCatchup();
  // K2 0.46.3 sealed pushes: messages the notification extension saved.
  useEffect(() => installPushInboxDrain(), []);
  const openAddr = useZenStore((s) => s.threadAddr);
  const openConv = useZenStore((s) => s.threadConversationId);
  // The Thread's own session first (its conversation's provider), then
  // the live snapshot / launch command, then the last one seen here.
  const threadHarness = useThreadHarness(
    !agent || groupChat || sharedChat ? null : zen,
    agent?.path,
    openConv
  );
  const headerHarness =
    threadHarness ?? liveHarness ?? (harnessAt ? recallHarness(harnessAt) : null);
  // The highest usage percent of the LLM account this chat's session uses
  // (K2 0.46.4), shown beside the LLM icon like the desktop's top-bar chip.
  const searchOpen = useThreadSearch((s) => s.open);
  /** Searching (owner 2026-11-10): everything in the header steps aside
   *  while the field is open, Back and its count too (2026-12-12: the field
   *  lay over both), and comes back when it closes. Hidden, not removed, so
   *  the header keeps its height and nothing under the field shows through
   *  or takes a tap; the merged glass leaves them out (GLASS_HIDDEN_ATTR). */
  const searchHides = searchOpen
    ? {
        style: { visibility: "hidden", pointerEvents: "none" } as const,
        attrs: { "aria-hidden": true, [GLASS_HIDDEN_ATTR]: "" },
      }
    : { style: null, attrs: null };
  const agentUsage = useAgentUsage(zen, groupChat || sharedChat ? null : openAddr);
  const usageAgeMin = useUsageAgeMinutes(agentUsage?.updatedAt ?? null);
  const usageAge = usageAgeMin == null ? null : usageAgeText(usageAgeMin);
  const usageAgeSuffix = usageAge ? `, as of ${usageAge.spoken}` : "";
  const openGroup = useZenStore((s) => (s.threadGroupId || "").trim());
  // Back's count: the list it returns to, the open chat left out. The
  // Agents / Home pick cannot change while a chat is open.
  const backUnread = useBackUnreadCount({
    origin: fromProjects ? "projects" : readListTab() === "home" ? "home" : "agents",
    serverId: zen.id,
    open: openGroup
      ? { kind: "project", groupId: openGroup }
      : openAddr || openConv
        ? { kind: "thread", addr: openAddr, conversationId: openConv }
        : null,
    multiOn,
  });
  const identity = useSessionIdentity(zen);
  const [iconOpen, setIconOpen] = useState(false);
  // The usage bubble → this chat's server's Usage page (the one under
  // Servers → a server → Usage). The page takes any saved server, so a
  // chat open on another server (a room) needs no server switch.
  const [usageServerId, setUsageServerId] = useState<string | null>(null);
  // Header avatar or name bubble → the agent drawer (Workspace | Agent);
  // its Agent tab's picture → Change icon: the workspace's (a sidecar edits
  // its parent's).
  const iconTarget = canChangeIcon(identity) && !sharedChat ? iconTargetFor(agent, serverProjects) : null;
  const [drawerOpen, setDrawerOpen] = useState(false);
  const viewingFile = openFileIds.length > 0;
  /** A file is being dragged out of the Files drawer: the drawer slides
   *  mostly aside and fades so the composer under it is a drop target. */
  const fileDragging = useFileDrag((s) => s.drag !== null);
  const filesPaneOpen = filesOpen || viewingFile;

  const closeSessions = () => {
    setSessionsOpen(false);
    setStartError(null);
  };
  /** A right drawer is up: the Thread under it is hidden from assistive
   *  tech (the drawer is a modal dialog). */
  const drawerUp = (filesOpen && !viewingFile) || (sessionsOpen && !groupChat);

  // A different chat closes the Sessions drawer (and the agent drawer and
  // icon sheet).
  useEffect(() => {
    setSessionsOpen(false);
    setIconOpen(false);
    setDrawerOpen(false);
  }, [agentId]);
  // A notification opens a chat (this one or another): what covers the
  // chat here goes away.
  useOnExternalOpen(() => {
    closeSessions();
    setIconOpen(false);
    setDrawerOpen(false);
    setRenameOpen(false);
    setUsageServerId(null);
  });
  const openDrawer = () => {
    if (filesPaneOpen) dismissFiles();
    setSessionsOpen(false);
    setDrawerOpen(true);
  };

  const openTerminal = (tid: string, chatTitle: string | null) => {
    // Done on the terminal returns to this exact Thread (Done mode, origin),
    // on this room's server (MA17).
    const roomServer = roomServerId();
    const back = zenTerminalReturn(agent, tid, drawerOrigin, roomServer);
    rememberZenReturn(back);
    const ctx: ZenTerminalAgent | null = agentId
      ? {
          agentId,
          name: headerTitle,
          initial: agent?.initial ?? null,
          color: agent?.color ?? null,
          iconUrl: agent?.iconUrl ?? null,
          chatTitle,
          projectPath: agent?.path ?? null,
          addr: agent?.addr ?? null,
          back,
          ...(roomServer ? { serverId: roomServer } : {}),
        }
      : null;
    navigate(withServerParam(zenTerminalPath(tid), roomServer), {
      state: ctx ? { agent: ctx } : undefined,
    });
  };
  /** The header's Terminal button (and a K2 notice's Open its terminal,
   *  and the Thread's Open terminal links while the agent needs you):
   *  this agent's live terminal, its host started first when it has none,
   *  else the Sessions drawer. */
  const openThreadTerminal = () => {
    if (terminalWaking) return;
    rememberZenThread(agentId, roomServerId());
    setStartError(null);
    const go = async () => {
      let tid: string | null = null;
      if (agent) {
        const host = await useZenStore
          .getState()
          .ensureSidecarHost(agent);
        tid = host.terminalId ?? null;
      }
      // The room's own server's sessions (MS23): a room on
      // another server never looks in the active one's list.
      let sessions: GlobalSession[];
      if (roomServerId()) {
        const r = await getAllSessions(zen);
        sessions = r.ok && Array.isArray(r.data) ? r.data : [];
      } else {
        await useWorkspacesStore.getState().fetchAllSessions();
        sessions = useWorkspacesStore.getState().allSessions;
      }
      if (!tid) tid = terminalIdForAgent(agent, sessions);
      if (!tid && agent) {
        // The main agent isn't running: start it, as a
        // message would, then open its terminal.
        setTerminalWaking(true);
        const woke = await useZenStore.getState().ensureMainHost(agent);
        setTerminalWaking(false);
        if (woke.ok) tid = woke.terminalId ?? null;
        else setStartError(woke.error || "Could not start the agent");
      }
      if (!tid) {
        // No live terminal: the Sessions drawer lists this
        // agent's sessions (and New session).
        dismissFiles();
        setSessionsOpen(true);
        return;
      }
      openTerminal(tid, sidecarTitle);
    };
    void go();
  };
  // ?thread= paints the thread on first frame (no chats-list flash). After
  // Back, ignore that query until it is stripped, or closeChat leaves an em dash.
  const [ignoreThreadQuery, setIgnoreThreadQuery] = useState(false);
  const skipHydrateOnClear = useRef(false);
  const wantThread =
    screen === "thread" ||
    (Boolean((threadParam || "").trim() || addrParam) && !ignoreThreadQuery && !deadServerLink);
  // The keyboard log says what is open (drawnLine.ts).
  const homeChatOpen = useHomeChatStore((s) => s.open !== null);
  useEffect(() => noteScreen({ screen, chat: wantThread, homeChat: homeChatOpen }), [screen, wantThread, homeChatOpen]);
  // Another screen on top: once it has settled, what is drawn is checked
  // against what is true (return fix; useViewportHeight `checkDrawn`).
  const shown = useRef({ wantThread, homeChatOpen });
  useEffect(() => {
    const was = shown.current;
    shown.current = { wantThread, homeChatOpen };
    // Where a chat's visit falls among the log's scroll lines.
    if (was.wantThread !== wantThread) kbMark(wantThread ? "chat opened" : "chat closed");
    if (was.homeChatOpen !== homeChatOpen) kbMark(homeChatOpen ? "home chat opened" : "home chat closed");
    if (was.wantThread !== wantThread || was.homeChatOpen !== homeChatOpen) checkDrawnSoon();
  }, [wantThread, homeChatOpen]);
  useEffect(() => () => noteScreen(null), []);

  // The open room's life: keep-alive, foreground resync, failure banner
  // (multi-server MS24/MS28/MS36). Inert with the flag off.
  const room = useRoomLife({ open: wantThread, agent });

  // `?addr=` reopens that session's Thread before paint. The cold
  // hydrate below must not run over it (it ends Done mode).
  const zenReturn = readZenReturnState(location.state, addrParam);
  const zenReturnKey = zenReturn ? JSON.stringify(zenReturn) : "";
  useLayoutEffect(() => {
    if (!addrParam || seqParam == null) return;
    useZenStore.setState({ threadFocusSeq: seqParam });
  }, [addrParam, seqParam]);
  useLayoutEffect(() => {
    if (!addrParam || deadServerLink) return;
    // A session's Thread (push tap, terminal Done): not inside Projects.
    useZenStore.getState().setProjectsOpen(false);
    setIgnoreThreadQuery(false);
    // The link's server (none = the active one), before anything loads.
    useZenStore.getState().enterRoomServer(paramServer);
    void resumeSessionThread(addrParam, zenReturnKey ? JSON.parse(zenReturnKey) : null);
  }, [addrParam, zenReturnKey, paramServer, deadServerLink]);

  // `?project=<groupId>`: open Projects, then that project chat on top
  // (Back lands on the sheet). Rewritten to the `?thread=group:<id>`
  // resume so the group row comes from the same list read.
  // (navigate from an effect: the router ignores one during mount layout.)
  useEffect(() => {
    if (!projectParam) return;
    clearForExternalOpen();
    useZenStore.getState().setProjectsOpen(true);
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete(ZEN_PROJECT_PARAM);
        next.delete(ZEN_ADDR_PARAM);
        next.delete(ZEN_SEQ_PARAM);
        next.set("thread", groupRowId(projectParam));
        return next;
      },
      { replace: true }
    );
  }, [projectParam, setParams]);

  // Chat return (`?thread=`) must first-paint LOADING, never leftover bubbles.
  // hydrateAgents is useEffect (after paint); this runs before paint.
  useLayoutEffect(() => {
    const id = (threadParam || "").trim();
    if (!id || ignoreThreadQuery || deadServerLink) return;
    useZenStore.getState().enterRoomServer(paramServer);
    useZenStore.setState({
      screen: "thread",
      agentId: id,
      thread: [],
      threadError: null,
      threadSource: "loading",
      sending: false,
      sendError: null,
      threadGroupId: null,
    });
  }, [threadParam, ignoreThreadQuery, paramServer, deadServerLink]);

  useEffect(() => {
    const id = (threadParam || "").trim();
    if (deadServerLink) {
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          for (const k of ["thread", ZEN_ADDR_PARAM, ZEN_SEQ_PARAM, ZEN_SERVER_PARAM]) next.delete(k);
          return next;
        },
        { replace: true }
      );
      return;
    }
    if (id) {
      setIgnoreThreadQuery(false);
      void hydrateAgents({ resumeId: id });
      return;
    }
    if (addrParam) return;
    // Rewritten to `?thread=group:<id>` this frame; that resume hydrates.
    if (projectParam) return;
    if (skipHydrateOnClear.current) {
      skipHydrateOnClear.current = false;
      return;
    }
    void hydrateAgents();
  }, [hydrateAgents, threadParam, addrParam, projectParam, deadServerLink, setParams]);

  // A chat closed some other way than Back (its row hidden or gone, its
  // server removed, a ticket link) while a link still names it: the link
  // goes too, or the chat's empty screen stays up over the list (return
  // fix; Back already does this itself).
  const lastScreen = useRef(screen);
  useEffect(() => {
    const was = lastScreen.current;
    lastScreen.current = screen;
    if (was !== "thread" || screen !== "list" || ignoreThreadQuery || !returnFixOn()) return;
    if (!(threadParam || "").trim() && !addrParam) return;
    setIgnoreThreadQuery(true);
    skipHydrateOnClear.current = true;
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete("thread");
        next.delete(ZEN_ADDR_PARAM);
        next.delete(ZEN_SEQ_PARAM);
        next.delete(ZEN_SERVER_PARAM);
        return next;
      },
      { replace: true }
    );
  }, [screen, ignoreThreadQuery, threadParam, addrParam, setParams]);

  const backToChats = () => {
    // closeChat is zustand-sync and would re-render with the query still
    // holding the thread column (empty name, em dash). Dismiss first.
    flushSync(() => setIgnoreThreadQuery(true));
    closeChat();
    if ((threadParam || "").trim() || addrParam || serverRef) {
      skipHydrateOnClear.current = true;
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.delete("thread");
          next.delete(ZEN_ADDR_PARAM);
          next.delete(ZEN_SEQ_PARAM);
          next.delete(ZEN_SERVER_PARAM);
          return next;
        },
        { replace: true }
      );
    }
  };

  // Android Back on the open chat: the header's Done (drawer-picked) or
  // Back, the same as the edge swipe. Layers over the chat (drawers,
  // sheets, the file viewer) register on their own, later, so they win.
  // The edge swipe asks the same stack: it arms only while the chat is
  // the topmost layer (rename, icon sheet, sign-in, drawers all register).
  const threadOnTop = useBackHandler(wantThread, drawerPicked ? returnToDrawerOrigin : backToChats);
  // The search field has the header's row, Back's place too: Android Back
  // closes it first. The edge swipe still leaves the chat.
  const closeSearch = () => useThreadSearch.getState().setOpen(false);
  const searchOnTop = useBackHandler(wantThread && searchOpen, closeSearch);
  // Chatter (owner 2026-11-14): a page right of the Thread, swiped in
  // from the right (chatterSwipe.ts) instead of a header switch. While it
  // is open its Back handler is on top: Back and a rightward swipe close
  // it, and the left-edge swipe to the chats list is off.
  const chatterRootRef = useRef<HTMLElement | null>(null);
  const columnRef = useCallback(
    (el: HTMLElement | null) => {
      threadColumnRef(el);
      chatterRootRef.current = el;
    },
    [threadColumnRef]
  );
  const chatterOnTopRef = useRef<() => boolean>(() => false);
  const chatter = useChatterSwipe(chatterRootRef, {
    active: wantThread,
    resetKey: agentId ?? "",
    canOpen: () => !groupChat && !sharedChat && !filesPaneOpen && !sessionsOpen && !searchOpen && threadOnTop(),
    canClose: () => chatterOnTopRef.current(),
  });
  chatterOnTopRef.current = useBackHandler(wantThread && chatter.open, chatter.close);
  /** The chats list peeks from under a back-chevron swipe (it is where
   *  Back lands); Done returns to another chat, so that drag shows the page. */
  const chatsLayerRef = useRef<HTMLDivElement>(null);
  const peekChats = (on: boolean) => {
    const el = chatsLayerRef.current;
    if (!el) return;
    if (on) el.setAttribute("data-peek", "1");
    else el.removeAttribute("data-peek");
  };
  /** The peeking list trails the drag (parallax + dim) and finishes with
   *  the release animation (useSwipeBack's underlay). The transform goes
   *  on ChatsList's own `position: fixed` root, never on the layer around
   *  it: a transform on an ancestor makes it the fixed root's containing
   *  block, so the list would sit relative to the layer's box during the
   *  slide and jump back to the viewport the frame the transform clears. */
  const chatsUnderlay = () => {
    const layer = chatsLayerRef.current;
    return layer?.querySelector<HTMLElement>('[data-testid="chats-home"]') ?? null;
  };

  const closeRename = () => {
    if (renameBusy) return;
    setRenameOpen(false);
    setRenameError(null);
  };
  useBackHandler(wantThread && renameOpen && extraChat, closeRename);

  // The header floats over the list; the list's top padding tracks the
  // header's real height (Hide chat, banner grow it).
  useLayoutEffect(() => {
    const el = headerRef.current;
    if (!el) return;
    const read = () => {
      const h = Math.ceil(el.getBoundingClientRect().height);
      if (h > 0) setHeaderPx(h);
    };
    read();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [wantThread]);

  const stubBanner =
    agentSource === "stub" && fileSource === "stub" ? STUB_BANNER : "";
  const err = [agentError, fileError].filter(Boolean).join(" · ");
  const headerSub = [stubBanner, err].filter(Boolean).join(" · ");

  return (
    <div className="relative h-full min-h-0 zen-font" style={{ background: "var(--color-bg)" }}>
      <div
        ref={chatsLayerRef}
        className="h-full min-h-0 zen-chats-layer"
        data-testid="chats-layer"
        style={
          wantThread
            ? {
                visibility: "hidden",
                position: "absolute",
                inset: 0,
                // Own stacking context: its sheets (Projects z 6…) stay
                // under the thread when the list peeks during a swipe.
                zIndex: 0,
                pointerEvents: "none",
              }
            : undefined
        }
        aria-hidden={wantThread}
      >
        <ChatsList />
      </div>
      {wantThread ? (
        // The ChatsList keyboard idiom (981b610): a `fixed` backdrop so an
        // iOS keyboard pan of #root cannot drag the header off screen, plus
        // a column sized to visualViewport.height so the composer at its
        // bottom sits directly above the keyboard.
        <ThreadHome
          onSwipeBack={drawerPicked ? returnToDrawerOrigin : backToChats}
          swipeEnabled={() => !filesPaneOpen && !sessionsOpen && (threadOnTop() || searchOnTop())}
          onSwipeDrag={drawerPicked ? undefined : peekChats}
          swipeUnderlay={drawerPicked ? undefined : chatsUnderlay}
          top={viewportTop}
        >
        <div
          className="relative flex flex-col min-h-0 overflow-x-hidden"
          data-testid="thread-column"
          ref={columnRef}
          // Keyboard motion plays on the compositor (ThreadPane's FLIP): no
          // height transition. While the keyboard rises the column stays
          // at its old height (nothing clipped) and takes the new one as
          // the motion clears. During an interactive dismiss it is full
          // height (as beginKeyboardDrag set it).
          style={{
            height: viewportInteractive
              ? fullViewportHeight()
              : viewportMotion && viewportMotion.to < viewportMotion.from
                ? viewportMotion.from
                : containerHeight,
          }}
          onClick={
            filesPaneOpen || sessionsOpen
              ? () => {
                  if (filesPaneOpen) dismissFiles();
                  setSessionsOpen(false);
                }
              : undefined
          }
        >
          {/* Floats over the list from y=0 (under the status bar). The blur
              and the header box pass touches through; only its controls
              take them, so the list still scrolls underneath. */}
          <header
            className="absolute top-0 left-0 right-0 w-full min-w-0"
            data-testid="chat-header"
            style={{
              zIndex: 10,
              paddingTop: "env(safe-area-inset-top)",
              pointerEvents: "none",
            }}
          >
            <div className="zen-header-blur" data-testid="chat-header-blur" aria-hidden>
              <span className="zen-header-blur-1" />
              <span className="zen-header-blur-2" />
              <span className="zen-header-blur-3" />
              <span className="zen-header-blur-4" />
              <span className="zen-header-tint" />
            </div>
            <div
              ref={headerRef}
              className="relative grid items-start w-full min-w-0 px-3"
              data-testid="chat-header-content"
              // The name stays centred however long it gets (owner
              // 2026-10-22, "Idea 1"): side columns that can shrink to
              // nothing, equally, so a long name grows over them to the
              // header's padding and only then ellipses. (`1fr` kept a
              // min-content floor: the left column stopped at the back
              // button, the right at its three, and the name slid left.)
              // The buttons stay anchored to the edges; their glass and
              // the name's merge where they meet (HeaderGlass).
              style={{
                gridTemplateColumns: "minmax(0, 1fr) auto minmax(0, 1fr)",
                minHeight: CHAT_HEADER_PX,
                paddingTop: 6,
                paddingBottom: 12,
                columnGap: 0,
              }}
            >
            <HeaderGlass />
            {/* Left: Back, then Search (owner 2026-11-10: "top left, right
                of the back button"). The open field takes the whole row. */}
            <div className="flex items-start justify-self-start" style={{ gap: 8, gridColumn: 1, ...searchHides.style }} {...searchHides.attrs}>
            {drawerPicked ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                if (chatter.open) chatter.close();
                else returnToDrawerOrigin();
              }}
              ref={pressBack}
              data-testid="chat-done"
              data-glass-shape="button"
              className="flex items-center justify-center shrink-0 justify-self-start zen-glass zen-glass-pill"
              aria-label="Back"
              style={{
                position: "relative",
                zIndex: 1,
                ...HEADER_BTN,
                marginTop: HEADER_BTN_TOP,
                pointerEvents: "auto",
              }}
            >
              <BackChevron size={18} />
            </button>
            ) : (
            <button
              type="button"
              onClick={chatter.open ? chatter.close : backToChats}
              ref={pressBack}
              data-testid="chat-back"
              data-glass-shape="button"
              className="flex items-center justify-center shrink-0 justify-self-start zen-glass zen-glass-pill"
              style={{
                ...HEADER_BTN,
                position: "relative",
                zIndex: 1,
                ...(backUnread > 0 ? { width: "auto", minWidth: 36, padding: "0 8px 0 6px", gap: 2 } : null),
                marginTop: HEADER_BTN_TOP,
                pointerEvents: "auto",
              }}
              aria-label={
                (chatter.open ? "Back to thread" : fromProjects ? "Back to projects" : "Back to chats") +
                (backUnread > 0 ? `, ${backUnread > 99 ? "99+" : backUnread} unread` : "")
              }
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <polyline points="15 18 9 12 15 6" />
              </svg>
              <BackUnreadPill count={backUnread} />
            </button>
            )}
            <button
              type="button"
              aria-label="Search this chat"
              aria-expanded={searchOpen}
              data-glass-shape="button"
              data-testid="chat-search"
              className="flex items-center justify-center shrink-0 zen-glass zen-glass-pill"
              style={{ ...HEADER_BTN, position: "relative", zIndex: 1, marginTop: HEADER_BTN_TOP, pointerEvents: "auto" }}
              onClick={(e) => {
                e.stopPropagation();
                useThreadSearch.getState().setOpen(true);
              }}
            >
              <SearchIcon size={18} />
            </button>
            </div>
            {searchOpen ? (
              <div
                className="absolute"
                style={{ left: 12, right: 12, top: 6 + HEADER_BTN_TOP, zIndex: 4 }}
                onClick={(e) => e.stopPropagation()}
              >
                <ThreadSearchField onClose={closeSearch} />
              </div>
            ) : null}
            <div
              className="relative min-w-0 flex flex-col items-center justify-center zen-header-text"
              style={{ zIndex: 1, ...searchHides.style }}
              {...searchHides.attrs}
            >
              {/* The avatar overlaps the name bubble's top edge; the shadow
                  lifts it off the glass. */}
              <span className="relative flex" style={{ zIndex: 2 }}>
              {headerHarness && agentUsage ? (
                // The LLM mark and the usage percent of the account this
                // chat runs on (K2 0.46.4) in one glass bubble at the
                // picture's top-left, low enough that the merged header
                // glass joins it to the name bubble (owner 2026-10-24,
                // prototype header-glass). zIndex -1 in the avatar's layer
                // (z 2): under the picture, over the name bubble.
                <button
                  type="button"
                  data-testid="chat-header-usage"
                  data-glass-shape="button"
                  data-llm={headerHarness}
                  className="absolute flex items-center zen-glass zen-glass-pill font-semibold"
                  title={`${agentUsage.label || agentUsage.tool}: ${agentUsage.maxPercent}% used${usageAgeSuffix}`}
                  aria-label={`${agentUsage.label || agentUsage.tool}: ${agentUsage.maxPercent}% used${usageAgeSuffix}. Open usage for ${zen.label}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (filesPaneOpen) dismissFiles();
                    setSessionsOpen(false);
                    setUsageServerId(zen.id);
                  }}
                  style={{
                    pointerEvents: "auto",
                    border: 0,
                    right: "calc(100% - 11px)",
                    // Its top lines up with the header buttons' (owner
                    // 2026-10-27).
                    top: HEADER_BTN_TOP,
                    height: 32,
                    padding: "0 15px 0 13px",
                    gap: 4,
                    fontSize: 13,
                    whiteSpace: "nowrap",
                    zIndex: -1,
                    color: usageColor(agentUsage.maxPercent),
                  }}
                >
                  <span className="flex" style={{ filter: LLM_LIFT }}>
                    <LlmIcon harness={headerHarness} size={18} />
                  </span>
                  <span>
                    {agentUsage.maxPercent}%
                  </span>
                </button>
              ) : headerHarness ? (
                <span
                  data-testid="chat-header-llm"
                  data-llm={headerHarness}
                  className="absolute flex items-center"
                  // Tucked under the avatar's lower-left edge and over the
                  // name bubble's top (owner 2026-10-18; easy to revert:
                  // was right 100%, marginRight 8, top 0, height = avatar).
                  // zIndex -1 stays inside the avatar's stacking layer
                  // (z 2): under the picture, still over the bubble (z 1).
                  style={{ right: "100%", marginRight: -4, top: HEADER_AVATAR_PX - 18, zIndex: -1 }}
                >
                  <LlmIcon harness={headerHarness} size={18} />
                </span>
              ) : null}
              {iconTarget ? (
                <button
                  type="button"
                  data-testid="chat-header-avatar"
                  data-corner-bare=""
                  className="flex bg-transparent border-0 p-0"
                  data-radius="avatar"
                  style={{ borderRadius: "var(--radius-avatar)", pointerEvents: "auto", filter: AVATAR_LIFT }}
                  aria-label={`Open ${headerTitle}'s workspace and agent`}
                  onClick={(e) => {
                    e.stopPropagation();
                    openDrawer();
                  }}
                >
                  <WorkspaceAvatar
                    initial={agent?.initial || headerTitle.slice(0, 1) || "?"}
                    color={agent?.color}
                    iconUrl={agent?.iconUrl}
                    size={HEADER_AVATAR_PX}
                    fontSize={16}
                    fallback="#2c2c2e"
                  />
                </button>
              ) : (
                <span data-testid="chat-header-avatar" className="flex" style={{ filter: AVATAR_LIFT }}>
                  {groupChat && agent?.groupId ? (
                    // The project's own image from its settings, else its
                    // colour + initial (the Projects sheet row's avatar).
                    <GroupChatAvatar
                      groupId={agent.groupId}
                      name={agent.name || headerTitle}
                      color={agent.color}
                      size={HEADER_AVATAR_PX}
                      fontSize={16}
                    />
                  ) : (
                    <WorkspaceAvatar
                      initial={agent?.initial || headerTitle.slice(0, 1) || "?"}
                      color={agent?.color}
                      iconUrl={agent?.iconUrl}
                      size={HEADER_AVATAR_PX}
                      fontSize={16}
                      fallback="#2c2c2e"
                    />
                  )}
                </span>
              )}
              </span>
              {/* Main chat: `<Agent>`. A separate session swaps in
                  `<Agent>/<sidecar>` plus the rename pencil; the text
                  truncates, the pencil never does. */}
              {/* Agent name + its server in one glass bubble. With a
                  drawer to open it's a button like the picture above it;
                  a span with the button role, since it holds the rename
                  pencil (a button can't hold a button). */}
              <span
                data-testid="chat-header-name-pill"
                data-glass-shape="pill"
                className="flex flex-col items-center min-w-0 max-w-full zen-glass zen-glass-pill"
                style={{
                  position: "relative",
                  zIndex: 1,
                  marginTop: -8,
                  padding: "10px 16px 7px",
                  ...(iconTarget ? { pointerEvents: "auto" as const, cursor: "pointer" } : {}),
                }}
                {...(iconTarget
                  ? {
                      role: "button",
                      tabIndex: 0,
                      "aria-label": `Open ${headerTitle}'s workspace and agent`,
                      onClick: (e: ReactMouseEvent) => {
                        e.stopPropagation();
                        openDrawer();
                      },
                      onKeyDown: (e: ReactKeyboardEvent) => {
                        if (e.key !== "Enter" && e.key !== " ") return;
                        e.preventDefault();
                        openDrawer();
                      },
                    }
                  : {})}
              >
              <span
                data-testid="chat-header-title-row"
                className="flex items-center justify-center w-full min-w-0"
                style={{ columnGap: 4 }}
              >
                <span
                  data-testid="chat-header-title"
                  className="block min-w-0 text-[15px] font-bold truncate text-center"
                  style={{ color: "var(--color-text-primary)" }}
                >
                  {centreTitle}
                </span>
                {extraChat && sidecarTitle ? (
                  <button
                    type="button"
                    data-testid="chat-rename-open"
                    className="shrink-0 flex items-center justify-center bg-transparent border-0 p-0"
                    style={{ color: "var(--color-text-primary)", width: 18, height: 18, pointerEvents: "auto" }}
                    aria-label={`Rename ${sidecarTitle}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      setRenameValue(sidecarTitle);
                      setRenameError(null);
                      setRenameOpen(true);
                    }}
                  >
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                      <path d="M12 20h9" />
                      <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
                    </svg>
                  </button>
                ) : null}
              </span>
              <ServerChip serverId={zen.id} testId="chat-header-server" />
              </span>
              {extraChat && !drawerPicked ? (
                <button
                  type="button"
                  data-testid="chat-hide"
                  className="text-[11px] bg-transparent border-0 p-0"
                  style={{ color: "var(--color-text-muted)", pointerEvents: "auto" }}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (agentId) useZenStore.getState().hideSidecarChat(agentId);
                    backToChats();
                  }}
                >
                  Hide chat
                </button>
              ) : null}
              {headerSub ? (
                <span
                  className="block w-full text-[9px] tracking-widest uppercase truncate text-center"
                  style={{ color: "var(--color-status-warn-text)" }}
                  data-testid="chat-header-sub"
                >
                  {headerSub}
                </span>
              ) : null}
            </div>
            {/* Right column: the three buttons. The session name lives in
                the centre title now. */}
            <div
              data-testid="chat-header-right"
              className="relative flex flex-col items-end zen-header-text"
              style={{ marginTop: HEADER_BTN_TOP, rowGap: 6, zIndex: 1, gridColumn: 3, ...searchHides.style }}
              {...searchHides.attrs}
            >
            <span
              data-testid="chat-header-buttons"
              className="flex items-center"
              style={{ gap: 8, pointerEvents: "auto" }}
            >
              {/* A project chat has only Files: no Terminal, no Sessions. */}
              {groupChat || sharedChat ? null : (
              <>
              {/* The badge stands beside the button, not in it: the
                  squircle's clip would cut it where it hangs over. */}
              <span className="relative flex shrink-0">
              <button
                type="button"
                ref={pressTerminal}
                aria-label={openNeedsYou ? "Terminal, needs you" : "Terminal"}
                data-glass-shape="button"
                className="flex items-center justify-center shrink-0 zen-glass zen-glass-pill"
                style={HEADER_BTN}
                aria-busy={terminalWaking || undefined}
                onClick={(e) => {
                  e.stopPropagation();
                  openThreadTerminal();
                }}
              >
                {terminalWaking ? (
                  <span
                    data-testid="terminal-waking"
                    className="block w-4 h-4 rounded-circle border-2 border-current border-t-transparent opacity-70 animate-spin motion-reduce:animate-none"
                    aria-hidden
                  />
                ) : (
                  <TerminalIcon size={18} strokeWidth={2} />
                )}
              </button>
              {openNeedsYou ? (
                <ActivityMark
                  activity={NEEDS_YOU}
                  size={ROW_MARK_PX + 2}
                  ring={MARK_RING_PX}
                  testId="chat-terminal-needs-you"
                  className="absolute pointer-events-none"
                  style={{ top: -5, right: -5 }}
                />
              ) : null}
              </span>
              <button
                type="button"
                aria-label="Sessions"
                ref={pressSessions}
                data-testid="chat-sessions"
                data-glass-shape="button"
                className="flex items-center justify-center shrink-0 zen-glass zen-glass-pill"
                style={{
                  ...HEADER_BTN,
                  background: sessionsOpen ? "var(--color-wash-3)" : undefined,
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  if (filesPaneOpen) dismissFiles();
                  setSessionsOpen((v) => !v);
                }}
              >
                {/* Sessions glyph (a list). */}
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <line x1="8" y1="6" x2="21" y2="6" />
                  <line x1="8" y1="12" x2="21" y2="12" />
                  <line x1="8" y1="18" x2="21" y2="18" />
                  <line x1="3" y1="6" x2="3.01" y2="6" />
                  <line x1="3" y1="12" x2="3.01" y2="12" />
                  <line x1="3" y1="18" x2="3.01" y2="18" />
                </svg>
              </button>
              </>
              )}
              {sharedChat ? null : (
              <button
                type="button"
                ref={pressFiles}
                aria-label="Files"
                data-testid="chat-files"
                data-glass-shape="button"
                className="flex items-center justify-center shrink-0 zen-glass zen-glass-pill"
                style={{
                  ...HEADER_BTN,
                  background: filesPaneOpen ? "var(--color-wash-3)" : undefined,
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  setSessionsOpen(false);
                  if (filesPaneOpen) dismissFiles();
                  else toggleFiles();
                }}
              >
                <FileIcon size={18} strokeWidth={2} />
              </button>
              )}
            </span>
            </div>
            </div>
          </header>
          <PaneErrorBoundary name="thread">
            <ThreadPane
              viewportHeight={containerHeight}
              viewportInteractive={viewportInteractive}
              viewportMotion={viewportMotion}
              topInset={headerPx}
              covered={viewingFile}
              ariaHidden={drawerUp}
              roomBanner={
                room.failure ? <RoomBanner failure={room.failure} onAction={room.act} /> : null
              }
              roomQueuesInput={room.failure?.queuesInput === true}
              onComposerInput={noteRoomInput}
              onOpenTerminal={groupChat || sharedChat ? undefined : openThreadTerminal}
              onNeedsYou={setStripNeedsYou}
            />
          </PaneErrorBoundary>
          {/* Chatter (with the workspace's heartbeats), the page right of
              the Thread: over it, under the header; mounted only while
              open or moving (it polls). */}
          {!groupChat && !sharedChat && chatter.mounted ? (
            <div
              ref={chatter.panelRef}
              className="absolute inset-0"
              style={{
                zIndex: 5,
                background: "var(--color-bg)",
                transform: chatter.open ? CHATTER_OPEN_TRANSFORM : CHATTER_CLOSED_TRANSFORM,
                transition: CHATTER_TRANSITION,
                willChange: "transform",
              }}
              data-testid="chatter-page"
              data-open={chatter.open ? "1" : undefined}
              aria-hidden={!chatter.open || undefined}
            >
              <PaneErrorBoundary name="chatter">
                <ChatterPane scope={zen} addr={agent?.addr ?? null} project={agent?.path ?? null} topInset={headerPx} />
              </PaneErrorBoundary>
            </div>
          ) : null}
          {/* The right drawers (K2 Design 2026-11-20): a floating tile
              over a dim scrim (chat and header); a tap on the scrim, the
              X, Back or a rightward swipe closes. Each stays mounted for
              its closing slide. */}
          <RightDrawer
            open={filesOpen && !viewingFile}
            label="Files"
            testId="file-pane"
            onClose={dismissFiles}
            closeSelector='[data-testid="files-close"]'
            returnFocusSelector='[data-testid="chat-files"]'
            dragging={fileDragging}
          >
            <PaneErrorBoundary name="files">
              <FilePane closing={!(filesOpen && !viewingFile)} />
            </PaneErrorBoundary>
          </RightDrawer>
          <RightDrawer
            open={sessionsOpen && !groupChat}
            label="Sessions"
            testId="sessions-pane"
            onClose={closeSessions}
            closeSelector='[data-testid="sessions-close"]'
            returnFocusSelector='[data-testid="chat-sessions"]'
          >
            <PaneErrorBoundary name="sessions">
              <SessionsPane
                agent={agent}
                active={sessionsOpen && !groupChat}
                onClose={closeSessions}
                notice={startError}
                onOpenTerminal={(tid, title) => {
                  rememberZenThread(agentId, roomServerId());
                  openTerminal(tid, title);
                }}
              />
            </PaneErrorBoundary>
          </RightDrawer>
          {viewingFile ? (
            <div
              className="absolute bottom-0 right-0 w-[78%] border-l border-[var(--color-border)] bg-[var(--color-bg)] flex flex-col"
              data-testid="file-stage"
              style={{ top: "env(safe-area-inset-top)", zIndex: 15 }}
              onClick={(e) => e.stopPropagation()}
            >
              <FileStage />
            </div>
          ) : null}
          {drawerOpen && agent && iconTarget ? (
            <AgentDrawerSheet
              scope={zen}
              agent={agent}
              target={iconTarget}
              onChangeIcon={() => setIconOpen(true)}
              onClose={() => {
                setDrawerOpen(false);
                setIconOpen(false);
              }}
            />
          ) : null}
          {iconOpen && agent && iconTarget ? (
            <AgentIconSheet agent={agent} target={iconTarget} settingsDoor={false} onClose={() => setIconOpen(false)} />
          ) : null}
          {renameOpen && extraChat ? (
            <div
              className="absolute inset-0 z-20 flex items-end justify-center"
              data-testid="chat-rename"
              style={{ background: "var(--color-scrim)" }}
              onClick={(e) => {
                e.stopPropagation();
                closeRename();
              }}
            >
              <form
                className="w-full px-4 pt-4 k2-tile k2-tile-sheet"
                data-radius="sheet"
                style={{
                  borderTopLeftRadius: "var(--radius-sheet)",
                  borderTopRightRadius: "var(--radius-sheet)",
                  paddingBottom: "calc(16px + var(--safe-bottom))",
                }}
                onClick={(e) => e.stopPropagation()}
                onSubmit={(e: FormEvent) => {
                  e.preventDefault();
                  const name = renameValue.trim();
                  if (!name || !agentId || renameBusy) return;
                  setRenameBusy(true);
                  setRenameError(null);
                  void useZenStore
                    .getState()
                    .renameSidecarTitle(agentId, name)
                    .then((r) => {
                      if (r.ok) {
                        setRenameOpen(false);
                        setRenameError(null);
                      } else {
                        setRenameError(r.error || `${productNameOf(zen)} did not take the new name`);
                      }
                    })
                    .finally(() => {
                      setRenameBusy(false);
                    });
                }}
              >
                <label className="block text-[12px] mb-2" style={{ color: "var(--color-text-muted)" }}>
                  Chat name
                </label>
                <input
                  data-testid="chat-rename-input"
                  value={renameValue}
                  onChange={(e) => setRenameValue(e.target.value)}
                  className="k2-pill-line w-full px-4 py-2 text-[16px] rounded-pill k2-tile k2-tile-raised"
                  style={{ color: "var(--color-text-primary)", ["--k2-pill-pad" as string]: "18px" }}
                  autoFocus
                />
                {renameError ? (
                  <p
                    data-testid="chat-rename-error"
                    className="mt-2 text-[12px]"
                    style={{ color: "var(--color-status-error-text)" }}
                  >
                    {renameError}
                  </p>
                ) : null}
                <div className="flex justify-end gap-2 mt-3">
                  <button
                    type="button"
                    className="px-3 py-2 text-[14px] bg-transparent border-0"
                    style={{ color: "var(--color-text-muted)" }}
                    onClick={() => setRenameOpen(false)}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    data-testid="chat-rename-save"
                    disabled={renameBusy || !renameValue.trim()}
                    className="px-3 py-2 text-[14px] bg-transparent border-0"
                    style={{ color: "var(--color-accent-text)" }}
                  >
                    Save
                  </button>
                </div>
              </form>
            </div>
          ) : null}
        </div>
        </ThreadHome>
      ) : null}
      {wantThread && room.signInOpen ? (
        // MS34 / MA3: sign in to THE ROOM's server only, never switching.
        <div
          className="fixed inset-0 flex flex-col"
          style={{ background: "var(--color-bg)", zIndex: 60, paddingTop: "env(safe-area-inset-top)" }}
          data-testid="room-sign-in"
        >
          <OverlayAddServer
            key={room.scope.id}
            editingId={room.scope.id}
            activate={false}
            onCancel={() => room.setSignInOpen(false)}
            onSaved={() => room.setSignInOpen(false)}
            onSignedIn={(id) => {
              room.setSignInOpen(false);
              void pool.check(id);
              const z = useZenStore.getState();
              if (z.agentId) void z.hydrateAgents({ resumeId: z.agentId });
            }}
          />
        </div>
      ) : null}
      {usageServerId ? (
        <div className="fixed inset-0" style={{ zIndex: 55 }} data-testid="chat-usage-page">
          <UsagePage serverId={usageServerId} onBack={() => setUsageServerId(null)} />
        </div>
      ) : null}
      {/* A DM or channel on Home (openHomeChat), over everything above. */}
      <HomeChatHost />
      <PairLinkHost />
    </div>
  );
}

/** Fixed thread backdrop. A left-edge swipe acts like the header's top-left
 *  control: Back (to the chats list or Projects), or Done while the chat
 *  was picked from the Sessions drawer (own component so the swipe hook
 *  binds when the thread mounts, not when Zen does). */
function ThreadHome({
  children,
  onSwipeBack,
  swipeEnabled,
  onSwipeDrag,
  swipeUnderlay,
  top = 0,
}: {
  children: ReactNode;
  onSwipeBack: () => void;
  /** Read at each touch start. */
  swipeEnabled: () => boolean;
  onSwipeDrag?: (dragging: boolean) => void;
  /** The layer the swipe reveals (parallax + dim while dragging). */
  swipeUnderlay?: () => HTMLElement | null;
  /** visualViewport.offsetTop left after the scroll reset (0 normally). */
  top?: number;
}) {
  const swipeRef = useSwipeBack(onSwipeBack, {
    enabled: swipeEnabled,
    onDragChange: onSwipeDrag,
    underlay: swipeUnderlay,
  });
  return (
    <div
      ref={swipeRef}
      className="fixed inset-0"
      data-testid="thread-home"
      style={{
        position: "fixed",
        top,
        left: 0,
        right: 0,
        bottom: 0,
        background: "var(--color-bg)",
      }}
    >
      {children}
    </div>
  );
}
