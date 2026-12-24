import { useEffect, useMemo, useRef, useState } from "react";
import {
  getActivePresets,
  getChatCustomNames,
  getChatList,
  getThreadLatest,
  getWorkspaceLiveSessions,
  spawnResumeTab,
} from "../api/client";
import { activityColor, activityForRow, activityWord, type RowActivity } from "./agentActivity";
import { ActivityMark, SESSION_MARK_PX } from "./ActivityMark";
import { mainHandleOf, workspaceSessions } from "./sessionDrawer";
import { harnessOfSession } from "./llmHarness";
import { LLM_ICON_PX, LlmIcon } from "./LlmIcon";
import { WorkspaceAvatar } from "./WorkspaceAvatar";
import { llmIconSvg } from "./llmIcons";
import { canSidecar, emojiByHarness, parseActiveLlms, type ActiveLlm } from "./llmPresets";
import { PlusGlyph } from "./PlusGlyph";
import {
  OPEN_READ_ONLY,
  OPEN_WITHOUT_WAKING,
  READ_ONLY_NOTE,
  WAKING,
  wakeHistoryRow,
  wakePlanFor,
} from "./historyWake";
import {
  buildHistory,
  HISTORY_PAGE,
  historyCandidates,
  isConversationAddr,
  latestBatches,
  launchForHarness,
  parseChatList,
  parseCustomNames,
  parseThreadLatest,
  parseWorkspaceLive,
  threadAddrOfLive,
  type ChatListEntry,
  type HistoryRow,
  type LatestEntry,
  type LiveWorkspaceSession,
} from "./sessionHistory";
import {
  matchSidecarSession,
  readRememberedSidecars,
  type OverlaySidecar,
  type SessionSidecarInput,
} from "./sidecarRows";
import type { StubAgent } from "./stubData";
import { mountainTime } from "./threadModel";
import { usePhoneClock24 } from "./TimeText";
import { posixNormalize } from "./workspacePath";
import { useZenStore } from "./zenStore";
import { useZenScope, zenScope } from "./zenScope";
import { useRoomSessions } from "./room/useRoomSessions";
import { ServerChip } from "./room/ServerChip";
import {
  useNotifyPrefsStore,
  workspacePrefFor,
  workspaceSourceText,
} from "../stores/notifyPrefs";
import { BellIcon, useNotifyPrefsLive } from "./NotifyBell";
import { GlassCloseButton } from "./GlassCloseButton";
import { useBackHandler } from "../lib/androidBack";

export const SESSIONS_EMPTY = "No other sessions in this workspace";
/** The footer's `+` button: its menu starts an agent session or a plain
 *  terminal, so it says neither. */
export const NEW_SESSION_LABEL = "New";
/** Subtitle on a `+` choice the daemon can only run as a plain tab. */
export const OPENS_AS_TERMINAL = "Opens as a terminal";
/** The `+` menu's plain shell choice, and its subtitle. */
export const NEW_TERMINAL_LABEL = "Terminal";
export const NEW_TERMINAL_HINT = "A shell in this workspace";
/** Subtitle on a live tab with no Thread: tapping opens its terminal. */
export const TERMINAL_ROW_HINT = "Terminal";
export const ACTIVE_HEADING = "Active";
/** Under the agent's name on its own row, over the line. */
export const MAIN_SUBTITLE = "Main agent";
/** The main row's picture. It takes the room of the other rows' marks, so
 *  the words of every row start at the same edge, and reaches a little
 *  further out than in. */
const MAIN_AVATAR_PX = 28;
const MAIN_AVATAR_IN_PX = 2;
export const HISTORY_HEADING = "History";
export const HISTORY_EMPTY = "No past sessions";
/** History's next page failed to load (it loads itself near the bottom). */
export const HISTORY_MORE_ERROR = "Couldn't load more";
/** Load History's next page when the list's bottom is this close (px). */
export const HISTORY_MORE_NEAR_PX = 240;

/** `pendingId` while the `+` menu's Terminal starts (no preset has it). */
const SHELL_PENDING = "\u0000shell";

function Status({ a }: { a: RowActivity | null }) {
  if (!a) return null;
  const color = activityColor(a);
  return (
    <span
      className="flex items-center gap-1.5 text-[11px] leading-4 shrink-0"
      style={{ color }}
      data-testid="session-activity"
    >
      <ActivityMark
        activity={a}
        size={SESSION_MARK_PX}
        testId="session-activity-dot"
        className="relative inline-block shrink-0"
      />
      {activityWord(a)}
    </span>
  );
}

function Check() {
  return (
    <svg
      data-testid="session-current"
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="var(--color-accent-text)"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-label="Viewing"
      className="shrink-0"
    >
      <polyline points="20 6 9 17 4 12" />
    </svg>
  );
}

/** A row: inset 6px in the tile, 10px padding (words 16px from the edge),
 *  rounded, 2px apart, no rules (.k2-drawer-row; K2 Design 2026-11-20). */
const ROW = "k2-drawer-row flex items-center gap-2 text-left px-2.5 py-2 min-h-[44px]";
const HEADING = "k2-drawer-heading";
/** A row's title: 14px, 600 on the current row. */
function titleClass(current: boolean, muted = false): string {
  return `truncate text-[14px] leading-5 ${current ? "font-semibold" : "font-medium"} ${
    muted ? "text-[var(--color-text-muted)]" : "text-[var(--color-text-primary)]"
  }`;
}
const SUB = "truncate text-[12px] leading-4 text-[var(--color-text-muted)]";
/** Empty and error lines: 13px, 16px from the tile's edge. */
const LINE = "px-4 py-2 text-[13px] text-[var(--color-text-muted)]";

function When({ at }: { at: number | null }) {
  usePhoneClock24();
  const when = mountainTime(at);
  if (!when) return null;
  return (
    <span className={SUB} data-testid="session-when">
      {when}
    </span>
  );
}

/** "Notifications for <workspace>" at the top of the Sessions drawer
 *  (K2 0.45.5, `thread-push-v1`). One switch per workspace: sidecars ride
 *  their workspace's setting. Hidden until the active server has the
 *  feature and its prefs list this workspace. */
function WorkspaceNotify({
  handle,
  projectId,
  fallbackName,
}: {
  handle: string;
  projectId: string | null;
  fallbackName: string;
}) {
  // The bell is about the room's server (MS23), not the active one.
  const serverId = useZenScope().id || null;
  useNotifyPrefsLive(serverId ? [serverId] : []);
  const on = useNotifyPrefsStore((s) => !!serverId && s.threadPush[serverId] === true);
  const prefs = useNotifyPrefsStore((s) => (serverId ? s.prefs[serverId] : undefined));
  const error = useNotifyPrefsStore((s) => (serverId ? s.errors[serverId] ?? null : null));
  const ws = on ? workspacePrefFor(prefs, { handle, projectId }) : null;
  if (!serverId || !prefs || !ws) return null;
  const enabled = ws.threadPush;
  const name = ws.name || fallbackName || handle;
  const set = (v: boolean | null) =>
    void useNotifyPrefsStore.getState().setWorkspacePush(serverId, ws.projectId, v);
  return (
    <div className="pl-4 pr-2.5 pb-2" data-testid="workspace-notify">
      <div className="flex items-center gap-2">
        <span className="flex-1 min-w-0 truncate text-[12px] text-[var(--color-text-primary)]">
          Notifications for {name}
        </span>
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          aria-label={`Notifications for ${name}`}
          data-testid="workspace-bell"
          className="shrink-0 flex items-center justify-center bg-transparent border-0"
          style={{ width: 28, height: 28, color: enabled ? "var(--color-text-primary)" : "var(--color-text-muted)" }}
          onClick={() => set(!enabled)}
        >
          <BellIcon on={enabled} size={16} />
        </button>
      </div>
      <div className="flex items-center gap-2 text-[10px] text-[var(--color-text-muted)]">
        <span className="truncate" data-testid="workspace-notify-source">
          {error ? `Could not save: ${error}` : workspaceSourceText(ws, prefs.principal)}
        </span>
        {ws.source === "user" ? (
          <button
            type="button"
            data-testid="workspace-notify-reset"
            className="shrink-0 bg-transparent border-0 p-0 text-[10px]"
            style={{ color: "var(--color-accent-text)" }}
            onClick={() => set(null)}
          >
            Reset
          </button>
        ) : null}
      </div>
    </div>
  );
}

/** Sessions in the open chat's workspace. Same shell as the Files drawer.
 *  The main agent stands alone at the top, with its own picture and name; a
 *  line sets it apart from the others when there are any.
 *  **Active** (`GET /cli/companion/sessions`): sidecar chats as
 *  `agent/sidecar`, then plain tabs, each with its harness's mark. **+ New**: an LLM preset or a plain
 *  Terminal. **History**: past conversations here that are not open (see
 *  `sessionHistory.ts`). A History tap wakes the session first
 *  (`historyWake.ts`), so it moves to Active; a harness K2 cannot resume
 *  opens read-only.
 *  A row with a Thread opens it in Done mode (the chat header's Terminal
 *  button still reaches the PTY); a plain tab with no Thread opens its
 *  terminal. */
export function SessionsPane({
  agent,
  active = true,
  onClose,
  onOpenTerminal,
  notice,
}: {
  agent: StubAgent | undefined;
  /** False while the drawer slides away (still mounted): Back is not its. */
  active?: boolean;
  onClose: () => void;
  onOpenTerminal: (terminalId: string, title: string) => void;
  /** Why Terminal couldn't start the agent (shown above the list). */
  notice?: string | null;
}) {
  /** The room's server: the drawer lists, spawns and wakes on it (MA18). */
  const scope = useZenScope();
  // Android Back hides the drawer, like its glass X.
  useBackHandler(active, onClose);
  const roomSessions = useRoomSessions(scope);
  const sessions = roomSessions.sessions;
  const agents = useZenStore((s) => s.agents);
  const activity = useZenStore((s) => s.activity);
  const chatSessions = useZenStore((s) => s.chatSessions);
  const openWorkspaceSession = useZenStore((s) => s.openWorkspaceSession);
  const spawnLlmSession = useZenStore((s) => s.spawnLlmSession);
  const spawnShellSession = useZenStore((s) => s.spawnShellSession);
  const [loading, setLoading] = useState(true);
  /** Enabled presets (`GET /cli/companion/presets`). Null (not loaded, 404
   *  on an older daemon, or an unknown body) leaves `+` with Terminal only. */
  const [llms, setLlms] = useState<ActiveLlm[] | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [addError, setAddError] = useState<string | null>(null);
  const mounted = useRef(true);
  /** `/cli/sessions/list-for-workspace`: plain tab → Thread addr. */
  const [live, setLive] = useState<LiveWorkspaceSession[] | null>(null);
  const [chats, setChats] = useState<ChatListEntry[] | null>(null);
  const [names, setNames] = useState<Record<string, string>>({});
  const [latest, setLatest] = useState<Map<string, LatestEntry>>(() => new Map());
  const [historyLimit, setHistoryLimit] = useState(HISTORY_PAGE);
  const [historyLoading, setHistoryLoading] = useState(true);
  /** The last History lookup failed outright (Retry re-runs it). */
  const [historyError, setHistoryError] = useState(false);
  const [historyRetry, setHistoryRetry] = useState(0);
  /** The next page was asked for and has not landed (single-flight). */
  const moreInFlight = useRef(false);
  /** The reader has scrolled the list (no page loads on the first paint). */
  const userScrolled = useRef(false);
  const listRef = useRef<HTMLDivElement>(null);
  /** The list has scrolled: the header shows its rule. */
  const [scrolled, setScrolled] = useState(false);
  /** History row being woken (its addr), and the last wake failure. */
  const [waking, setWaking] = useState<string | null>(null);
  const [wakeError, setWakeError] = useState<{ addr: string; error: string } | null>(null);
  /** Bumped after a wake to re-read live tabs + History. */
  const [reload, setReload] = useState(0);
  useEffect(() => {
    mounted.current = true;
    void getActivePresets(scope)
      .then((r) => {
        if (mounted.current) setLlms(r.ok ? parseActiveLlms(r.data) : null);
      })
      .catch(() => {
        if (mounted.current) setLlms(null);
      });
    return () => {
      mounted.current = false;
    };
  }, [scope]);

  useEffect(() => {
    let alive = true;
    void roomSessions
      .refresh()
      .finally(() => {
        if (alive) setLoading(false);
      });
    void useZenStore.getState().refreshActivity();
    return () => {
      alive = false;
    };
  }, []);

  const path = (agent?.path || "").trim();
  // A History conversation (bare id) is not a workspace handle: use the
  // workspace's main chat row on the same path.
  const handle = isConversationAddr(agent?.addr)
    ? mainHandleOf(
        agents.find(
          (a) =>
            (a.path || "").trim() === path &&
            a.kind !== "group" &&
            !!a.addr &&
            !a.addr.includes("/") &&
            !isConversationAddr(a.addr)
        )?.addr
      )
    : mainHandleOf(agent?.addr);

  useEffect(() => {
    if (!path) {
      setLive([]);
      setChats([]);
      setHistoryLoading(false);
      return;
    }
    let alive = true;
    void Promise.all([
      getWorkspaceLiveSessions(scope, path).catch(() => null),
      getChatList(scope, path).catch(() => null),
      getChatCustomNames(scope).catch(() => null),
    ]).then(([l, c, n]) => {
      if (!alive) return;
      setLive(l?.ok ? parseWorkspaceLive(l.data) : []);
      setChats(c?.ok ? parseChatList(c.data) : []);
      setNames(n?.ok ? parseCustomNames(n.data) : {});
    });
    return () => {
      alive = false;
    };
  }, [scope, path, reload]);

  const mainRow =
    agents.find(
      (a) => (a.path || "").trim() === path && (a.addr || "").trim() === handle && a.kind !== "group"
    ) ?? null;
  const name = mainRow?.name || agent?.name || handle;
  /** Whose picture the main row shows (a sidecar has its workspace's). */
  const face = mainRow ?? agent;
  const serverProjects = useZenStore((s) => s.serverProjects);
  const normPath = posixNormalize(path);
  const workspaceProjectId =
    mainRow?.projectId ||
    agent?.projectId ||
    serverProjects.find((p) => !!normPath && p.path === normPath)?.id ||
    null;
  const listed = path && handle
    ? workspaceSessions(sessions, { path, name, addr: handle, projectId: workspaceProjectId })
    : { mainTerminalId: null, sidecars: [] as OverlaySidecar[], terminals: [] };
  const currentAddr = (agent?.addr || "").trim();
  const byTerminal = new Map<string, SessionSidecarInput>();
  for (const s of sessions) if (s.terminalId) byTerminal.set(s.terminalId, s);
  const emojis = emojiByHarness(llms);
  const iconFor = (terminalId: string | null | undefined, fallback?: SessionSidecarInput) => {
    const harness = harnessOfSession(
      (terminalId ? byTerminal.get(terminalId) : undefined) ?? fallback ?? { terminalId },
      activity.bySession
    );
    // A vendored mark wins; a custom preset's emoji covers the rest.
    const emoji = harness && !llmIconSvg(harness) ? emojis[harness] ?? null : null;
    return <LlmIcon harness={harness} emoji={emoji} />;
  };
  const hasOthers = listed.sidecars.length > 0 || listed.terminals.length > 0;

  const liveById = new Map((live ?? []).map((l) => [l.sessionId, l]));
  const terminalRows = listed.terminals.map((t) => ({
    ...t,
    addr: threadAddrOfLive(liveById.get(t.terminalId)),
  }));
  const activeAddrs = new Set<string>([
    handle,
    ...listed.sidecars.map((c) => c.addr),
    ...terminalRows.map((t) => t.addr || ""),
  ].filter(Boolean));
  const liveConversations = (live ?? []).map((l) => l.conversationId || "").filter(Boolean);
  const mainConversation = latest.get(handle)?.conversationId ?? null;
  const activeConversations = new Set<string>(
    [...liveConversations, mainConversation || ""].filter(Boolean)
  );
  const remembered = useMemo(() => {
    const norm = posixNormalize(path);
    return readRememberedSidecars(scope.id, { adoptLegacy: true }).filter(
      (r) => norm && posixNormalize(r.path) === norm && mainHandleOf(r.addr) === handle
    );
  }, [scope, path, handle]);
  const candidates = chats ? historyCandidates(chats, activeConversations) : [];
  const page = candidates.slice(0, historyLimit);
  const lookupKey = [handle, ...remembered.map((r) => r.addr), ...page.map((c) => c.id)].join(",");

  useEffect(() => {
    if (!chats || live === null) return;
    const want = lookupKey.split(",").filter((a) => a && !latest.has(a));
    if (want.length === 0) {
      moreInFlight.current = false;
      setHistoryLoading(false);
      return;
    }
    let alive = true;
    setHistoryLoading(true);
    setHistoryError(false);
    void Promise.all(
      latestBatches(want).map((batch) => getThreadLatest(scope, batch).catch(() => null))
    ).then((results) => {
      if (!alive) return;
      moreInFlight.current = false;
      // Nothing came back at all (offline, server down): say so, with a
      // Retry, rather than marking the page missing.
      if (results.every((r) => !r?.ok)) {
        setHistoryError(true);
        setHistoryLoading(false);
        return;
      }
      const next = new Map(latest);
      for (const r of results) {
        if (!r?.ok) continue;
        for (const [addr, entry] of parseThreadLatest(r.data)) next.set(addr, entry);
      }
      // A failed lookup must not loop: mark what came back empty as missing.
      for (const a of want) if (!next.has(a)) next.set(a, { addr: a, conversationId: null, at: null, missing: true });
      setLatest(next);
      setHistoryLoading(false);
    });
    return () => {
      alive = false;
    };
    // `latest` is read, not watched: it changes only from this effect.
  }, [scope, lookupKey, chats, live, historyRetry]);

  const history: HistoryRow[] = chats
    ? buildHistory({
        chats: page,
        names,
        remembered,
        latest,
        activeAddrs,
        activeConversations,
      })
    : [];
  const historyMore = candidates.length > historyLimit;

  /** History pages itself: near the list's bottom (after the reader has
   *  scrolled), the next page loads, one at a time. */
  const loadMoreIfNear = () => {
    const el = listRef.current;
    if (!el || !userScrolled.current || !historyMore || historyLoading || historyError) return;
    if (moreInFlight.current) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight > HISTORY_MORE_NEAR_PX) return;
    moreInFlight.current = true;
    setHistoryLimit((n) => n + HISTORY_PAGE);
  };
  const loadMoreRef = useRef(loadMoreIfNear);
  loadMoreRef.current = loadMoreIfNear;
  // A page landed and the list is still short of the view: the next.
  useEffect(() => {
    if (!historyLoading) loadMoreRef.current();
  }, [historyLoading, historyLimit]);

  const pickMain = () => {
    onClose();
    openWorkspaceSession({ addr: handle, path });
  };
  const pickSide = (side: OverlaySidecar) => {
    onClose();
    openWorkspaceSession({ addr: side.addr, path: side.path, side });
  };
  /** A plain tab with a Thread (`ws/N` or conversation id) opens it; one
   *  without (a shell, a terminal-only preset) opens its terminal. Until the
   *  Thread lookup lands the row waits, so it never opens the wrong one. */
  const pickTerminal = (t: { terminalId: string; title: string; addr: string | null }) => {
    if (t.addr) {
      pickSide({ addr: t.addr, path, name, chatTitle: t.title, terminalId: t.terminalId });
      return;
    }
    if (live === null) return;
    onClose();
    onOpenTerminal(t.terminalId, t.title);
  };
  /** Open a History row's Thread without waking it (read-only history). */
  const openHistoryReadOnly = (h: HistoryRow) => {
    pickSide({
      addr: h.addr,
      path,
      name,
      chatTitle: h.label || h.title,
      hostLive: false,
      launch: launchForHarness(h.harness, llms),
    });
  };
  /** Wake a History row the way desktop Chat history does (resume spawn,
   *  or the sidecar respawn), then open its Thread in Done mode. A failure
   *  stays on the row with an "Open without waking" action. */
  const pickHistory = (h: HistoryRow) => {
    if (waking) return;
    if (wakePlanFor(h, llms).kind === "readonly") {
      openHistoryReadOnly(h);
      return;
    }
    setWaking(h.addr);
    setWakeError(null);
    // Captured once: the whole wake (list, spawn, resync) stays on it.
    const wakeScope = zenScope();
    void wakeHistoryRow(
      { row: h, path, llms, sidecarLaunch: launchForHarness(h.harness, llms) },
      {
        listLive: async (p) => {
          const r = await getWorkspaceLiveSessions(wakeScope, p);
          return r.ok ? parseWorkspaceLive(r.data) : null;
        },
        spawnTab: async (p, launch, label) => {
          const r = await spawnResumeTab(wakeScope, p, launch, label);
          return { ok: r.ok, sessionId: r.data?.sessionId ?? null, error: r.error };
        },
        ensureSidecar: (row) => useZenStore.getState().ensureSidecarHost(row),
        refreshSessions: () => roomSessions.refresh(),
      }
    ).then((r) => {
      if (!mounted.current) return;
      setWaking(null);
      if (!r.ok) {
        setWakeError({ addr: h.addr, error: r.error });
        return;
      }
      setReload((n) => n + 1);
      pickSide({
        addr: r.addr,
        path,
        name,
        chatTitle: h.label || h.title,
        hostLive: true,
        terminalId: r.terminalId ?? undefined,
        launch: launchForHarness(h.harness, llms),
      });
    });
  };
  const pickLlm = (llm: ActiveLlm) => {
    if (!agent || pendingId) return;
    setPendingId(llm.id);
    setAddError(null);
    void spawnLlmSession(
      agent.id,
      llm,
      listed.sidecars.map((c) => c.addr)
    ).then((r) => {
      if (!r.ok) {
        if (mounted.current) {
          setPendingId(null);
          setAddError(r.error);
        }
        return;
      }
      if (mounted.current) setPendingId(null);
      onClose();
      if (r.kind === "terminal") onOpenTerminal(r.terminalId, r.title);
    });
  };
  /** Plain shell tab (no command): every server that takes a preset tab
   *  takes this, so it needs no capability beyond the route itself. */
  const pickShell = () => {
    if (!agent || pendingId) return;
    setPendingId(SHELL_PENDING);
    setAddError(null);
    void spawnShellSession(agent.id).then((r) => {
      if (!r.ok) {
        if (mounted.current) {
          setPendingId(null);
          setAddError(r.error);
        }
        return;
      }
      if (mounted.current) setPendingId(null);
      onClose();
      onOpenTerminal(r.terminalId, r.title);
    });
  };
  /** `+` needs a workspace to start in; presets are optional (a server with
   *  none, or no presets route, still offers Terminal). */
  const canAdd = !!agent && !!path && !!handle && agent.kind !== "group";
  const presets = llms ?? [];

  return (
    <aside className="flex flex-col h-full min-h-0 min-w-0" data-testid="sessions-drawer">
      {/* Header (48px) and the workspace's bell: no rule at rest, a 1px
          wash once the list under them has scrolled. */}
      <div
        className="k2-drawer-head shrink-0"
        data-testid="sessions-head"
        data-scrolled={scrolled ? "1" : undefined}
      >
        <div className="flex items-center gap-1.5 pl-4 pr-2 h-12">
          <span className="flex-1 min-w-0 flex flex-col">
            {/* Same title style as the Files drawer header. */}
            <span className="truncate text-[15px] font-semibold text-[var(--color-text-primary)]">
              Sessions
            </span>
            <ServerChip serverId={scope.id} testId="sessions-server" align="left" />
          </span>
          <GlassCloseButton onClick={onClose} label="Hide sessions" testId="sessions-close" />
        </div>
        {handle && agent?.kind !== "group" ? (
          <WorkspaceNotify
            handle={handle}
            projectId={workspaceProjectId}
            fallbackName={name}
          />
        ) : null}
      </div>
      <div
        ref={listRef}
        className="flex-1 min-h-0 overflow-y-auto pb-2"
        data-testid="sessions-list"
        onScroll={() => {
          userScrolled.current = true;
          const el = listRef.current;
          setScrolled(!!el && el.scrollTop > 0);
          loadMoreIfNear();
        }}
      >
        {notice ? (
          <p
            className="mx-4 mt-2 text-[13px]"
            style={{ color: "var(--color-status-error-text)" }}
            role="alert"
            data-testid="sessions-start-error"
          >
            Couldn't start the agent: {notice}
          </p>
        ) : null}
        {handle ? (
          <div role="group" aria-label={name} className="pt-2">
            <button
              type="button"
              className={ROW}
              data-testid="session-row-main"
              data-current={currentAddr === handle ? "1" : undefined}
              aria-current={currentAddr === handle || undefined}
              onClick={pickMain}
            >
              <span className="flex shrink-0" style={{ marginLeft: LLM_ICON_PX - MAIN_AVATAR_PX + MAIN_AVATAR_IN_PX, marginRight: -MAIN_AVATAR_IN_PX }}>
                <WorkspaceAvatar
                  initial={face?.initial || name.slice(0, 1).toUpperCase() || "?"}
                  color={face?.color}
                  iconUrl={face?.iconUrl}
                  size={MAIN_AVATAR_PX}
                  fontSize={14}
                  fallback="#2c2c2e"
                />
              </span>
              <span className="flex flex-col flex-1 min-w-0">
                <span className={titleClass(currentAddr === handle)}>{name}</span>
                <span className={SUB}>{MAIN_SUBTITLE}</span>
                <Status
                  a={
                    path
                      ? activityForRow({ path, addr: handle }, activity, false, chatSessions)
                      : null
                  }
                />
              </span>
              {currentAddr === handle ? <Check /> : null}
            </button>
          </div>
        ) : null}
        {handle && hasOthers ? <div role="separator" className="k2-drawer-line" data-testid="sessions-main-line" /> : null}
        {hasOthers ? (
          <div className={HEADING} data-testid="sessions-active">
            {ACTIVE_HEADING}
          </div>
        ) : null}
        {listed.sidecars.map((side) => {
          const current = currentAddr === side.addr;
          return (
            <button
              key={side.addr}
              type="button"
              className={ROW}
              data-testid="session-row-sidecar"
              data-current={current ? "1" : undefined}
              aria-current={current || undefined}
              onClick={() => pickSide(side)}
            >
              {iconFor(side.terminalId, matchSidecarSession(side.addr, side.path, sessions))}
              <span className="flex flex-col flex-1 min-w-0">
                <span className={titleClass(current)}>{side.addr}</span>
                {side.chatTitle && side.chatTitle !== side.addr.split("/").slice(1).join("/") ? (
                  <span className={SUB}>{side.chatTitle}</span>
                ) : null}
                <Status a={activityForRow(side, activity, true)} />
              </span>
              {current ? <Check /> : null}
            </button>
          );
        })}
        {terminalRows.map((t) => {
          const current = !!t.addr && currentAddr === t.addr;
          return (
            <button
              key={t.terminalId}
              type="button"
              className={ROW}
              data-testid="session-row-terminal"
              data-thread-addr={t.addr || undefined}
              data-opens={t.addr ? "thread" : live === null ? undefined : "terminal"}
              data-current={current ? "1" : undefined}
              aria-current={current || undefined}
              aria-busy={(!t.addr && live === null) || undefined}
              onClick={() => pickTerminal(t)}
            >
              {iconFor(t.terminalId)}
              <span className="flex flex-col flex-1 min-w-0">
                <span className={titleClass(current)}>{t.title}</span>
                {t.addr ? (
                  t.addr.includes("/") ? <span className={SUB}>{t.addr}</span> : null
                ) : (
                  <span className={SUB} data-testid="session-terminal-hint">
                    {live === null ? "loading" : TERMINAL_ROW_HINT}
                  </span>
                )}
                <Status a={activityForRow({ terminalId: t.terminalId }, activity, true)} />
              </span>
              {current ? <Check /> : null}
            </button>
          );
        })}
        {!hasOthers ? (
          <div className={LINE} data-testid="sessions-empty">
            {loading && sessions.length === 0 ? "loading" : SESSIONS_EMPTY}
          </div>
        ) : null}
        <div className={HEADING} data-testid="sessions-history">
          {HISTORY_HEADING}
        </div>
        {history.map((h) => {
          const busy = waking === h.addr;
          const readOnly = wakePlanFor(h, llms).kind === "readonly";
          const failed = wakeError?.addr === h.addr ? wakeError.error : null;
          const emoji = h.harness && !llmIconSvg(h.harness) ? emojis[h.harness] ?? null : null;
          const current = currentAddr === h.addr;
          return (
            <div key={h.addr} data-testid="session-history-item" data-thread-addr={h.addr}>
              <button
                type="button"
                className={ROW}
                data-testid="session-row-history"
                data-thread-addr={h.addr}
                data-read-only={readOnly || undefined}
                data-current={current ? "1" : undefined}
                aria-current={current || undefined}
                aria-busy={busy || undefined}
                disabled={!!waking}
                style={waking && !busy ? { opacity: 0.4 } : undefined}
                onClick={() => pickHistory(h)}
              >
                <LlmIcon harness={h.harness} emoji={emoji} />
                <span className="flex flex-col flex-1 min-w-0">
                  <span className={titleClass(current)}>{h.title}</span>
                  {h.label ? <span className={SUB}>{h.label}</span> : null}
                  {busy ? (
                    <span
                      className="truncate text-[12px] leading-4 text-[var(--color-accent-text)]"
                      data-testid="session-waking"
                    >
                      {WAKING}
                    </span>
                  ) : (
                    <When at={h.at} />
                  )}
                  {readOnly ? (
                    <>
                      <span
                        className="truncate text-[12px] leading-4 text-[var(--color-text-primary)]"
                        data-testid="session-read-only"
                      >
                        {OPEN_READ_ONLY}
                      </span>
                      <span
                        className="text-[11px] leading-snug text-[var(--color-text-muted)]"
                        data-testid="session-read-only-note"
                      >
                        {READ_ONLY_NOTE}
                      </span>
                    </>
                  ) : null}
                </span>
                {current ? <Check /> : null}
              </button>
              {failed ? (
                <div className="px-4 pb-2">
                  <p
                    className="text-[13px]"
                    style={{ color: "var(--color-status-error-text)" }}
                    role="alert"
                    data-testid="session-wake-error"
                  >
                    {failed}
                  </p>
                  <button
                    type="button"
                    className="mt-1 text-[13px] text-[var(--color-accent-text)] bg-transparent p-0"
                    data-testid="session-open-without-waking"
                    onClick={() => {
                      setWakeError(null);
                      openHistoryReadOnly(h);
                    }}
                  >
                    {OPEN_WITHOUT_WAKING}
                  </button>
                </div>
              ) : null}
            </div>
          );
        })}
        {history.length === 0 && !historyError ? (
          <div className={LINE} data-testid="sessions-history-empty">
            {historyLoading || chats === null ? "loading" : HISTORY_EMPTY}
          </div>
        ) : null}
        {/* No "Show more": the next page loads near the bottom. A small
            spinner while it does; a Retry line if it failed; nothing at
            the end. */}
        {historyError ? (
          <div className={`${LINE} text-center`} data-testid="sessions-history-error" role="alert">
            {HISTORY_MORE_ERROR} ·{" "}
            <button
              type="button"
              className="bg-transparent p-0 text-[var(--color-accent-text)]"
              data-testid="sessions-history-retry"
              onClick={() => {
                setHistoryError(false);
                setHistoryRetry((n) => n + 1);
              }}
            >
              Retry
            </button>
          </div>
        ) : historyLoading && history.length > 0 ? (
          <div className="flex justify-center py-2" data-testid="sessions-history-loading" aria-label="Loading">
            <span
              aria-hidden
              className="inline-block animate-spin"
              data-radius="circle"
              style={{
                width: 14,
                height: 14,
                borderRadius: "var(--radius-circle)",
                border: "2px solid var(--color-text-muted)",
                borderTopColor: "transparent",
              }}
            />
          </div>
        ) : null}
      </div>
      {/* New session: a footer pinned at the drawer's bottom (it doesn't
          scroll away); its LLM menu opens upward over the list. */}
      {canAdd ? (
        <div className="k2-drawer-foot relative shrink-0 p-2" data-testid="sessions-new">
          {addOpen ? (
            <div
              role="menu"
              aria-label="New session or terminal"
              className="absolute left-2 right-2 k2-tile k2-tile-raised overflow-y-auto"
              data-radius="card"
              style={{ bottom: "calc(100% + 8px)", borderRadius: "var(--radius-card)", maxHeight: "min(60vh, 320px)", zIndex: 1 }}
              data-testid="sessions-llm-list"
            >
              {presets.map((llm) => {
                const busy = pendingId === llm.id;
                const terminalOnly = !canSidecar(llm.harness);
                return (
                  <button
                    key={llm.id}
                    type="button"
                    role="menuitem"
                    className="w-full flex items-center gap-2 text-left px-3 py-1.5 min-h-[44px] bg-transparent active:bg-[var(--color-wash-1)]"
                    style={{ opacity: pendingId && !busy ? 0.4 : 1 }}
                    disabled={!!pendingId}
                    data-testid="sessions-llm"
                    data-llm-id={llm.id}
                    onClick={() => pickLlm(llm)}
                  >
                    <LlmIcon harness={llm.harness ?? llm.name} emoji={llm.emoji} />
                    <span className="flex flex-col flex-1 min-w-0">
                      <span className="truncate text-[14px] leading-5 text-[var(--color-text-primary)]">
                        {busy ? `Starting ${llm.name}…` : llm.name}
                      </span>
                      {terminalOnly ? <span className={SUB}>{OPENS_AS_TERMINAL}</span> : null}
                    </span>
                  </button>
                );
              })}
              {/* Last: nearest the button the menu opens from. */}
              <button
                type="button"
                role="menuitem"
                className="w-full flex items-center gap-2 text-left px-3 py-1.5 min-h-[44px] bg-transparent active:bg-[var(--color-wash-1)]"
                style={{ opacity: pendingId && pendingId !== SHELL_PENDING ? 0.4 : 1 }}
                disabled={!!pendingId}
                data-testid="sessions-new-terminal"
                onClick={pickShell}
              >
                <LlmIcon harness={null} />
                <span className="flex flex-col flex-1 min-w-0">
                  <span className="truncate text-[14px] leading-5 text-[var(--color-text-primary)]">
                    {pendingId === SHELL_PENDING ? "Starting Terminal…" : NEW_TERMINAL_LABEL}
                  </span>
                  <span className={SUB}>{NEW_TERMINAL_HINT}</span>
                </span>
              </button>
            </div>
          ) : null}
          {addError ? (
            <p
              className="mb-2 px-2 text-[13px]"
              style={{ color: "var(--color-status-error-text)" }}
              role="alert"
              data-testid="sessions-new-error"
            >
              {addError}
            </p>
          ) : null}
          <button
            type="button"
            className="k2-drawer-button k2-edge rounded-pill w-full flex items-center gap-2 text-left px-4"
            aria-expanded={addOpen}
            aria-haspopup="menu"
            style={{ minHeight: 44 }}
            data-testid="sessions-new-toggle"
            disabled={!!pendingId}
            onClick={() => {
              setAddError(null);
              setAddOpen((v) => !v);
            }}
          >
            <PlusGlyph color="var(--color-accent-text)" />
            <span className="text-[14px]">{NEW_SESSION_LABEL}</span>
          </button>
        </div>
      ) : null}
    </aside>
  );
}
