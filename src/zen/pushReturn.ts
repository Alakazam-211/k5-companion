// The way back from a page an in-app notification tap opened (a DM, a
// channel or an agent Thread). Back, the left-edge swipe and Android Back
// on that page all return to the page the person was on when they tapped.
// A tap that launched the app (cold) has no such page: Back is Home.
//
//   - A DM or channel tap while Zen is on screen opens the chat OVER the
//     page that is there (Home, a Thread, Settings). Nothing navigates
//     away, so closing the chat uncovers that page as it was. Over another
//     chat, that chat is remembered and opened again.
//   - From a page outside Zen (a terminal, Gardens) the chat needs Zen:
//     Home first, and Back navigates to that page again with its router
//     state (the terminal's agent and its own way back).
//   - An agent Thread tap replaces the Thread on screen. A chat over it is
//     set aside first, so the Thread is the top screen (its swipe and
//     Android Back are its own); Back opens the chat again. A Thread it
//     replaces comes back through `/zen?addr=` + `{ zenReturn }`, the way
//     terminal Done returns.
//
// Each tap that leaves something behind adds one entry: the page it opened
// and the way back. Back on that page takes its entry (and drops any newer
// ones, which no longer describe the screens). Memory only.

import { useServersStore } from "../stores/servers";
import type { HomeChatTarget } from "./homeChat/homeChatModel";
import { closeHomeChat, openHomeChat, useHomeChatStore } from "./homeChat/homeChatStore";
import { useMultiServerPrefs } from "./multi/prefs";
import { withServerParam } from "./room/serverRef";
import { zenAddrPath, zenThreadPath, zenThreadReturn, type ZenTerminalReturn } from "./terminalJump";
import { roomServerId, zenServerId } from "./zenScope";
import { useZenStore } from "./zenStore";

/** How a tap navigates: a path, plus router state when a way back has one. */
export type PushNavigate = (path: string, opts?: { state?: unknown }) => void;

/** Where the person is: the router path (with its query) and its state. */
export type PushRoute = { path: string; state?: unknown };

export type PushReturn =
  /** A page outside Zen, shown again by navigating to it. */
  | { kind: "route"; path: string; state?: unknown }
  /** A DM or channel, opened again over Zen. */
  | { kind: "homeChat"; target: HomeChatTarget }
  /** An agent Thread on Zen. `back` is null for a row without an addr
   *  (it reopens by `?thread=<agentId>`). */
  | { kind: "thread"; serverId: string | null; agentId: string; back: ZenTerminalReturn | null };

type Entry = { page: string; ret: PushReturn; navigate: PushNavigate };

/** Enough for any chain a person taps through; the oldest go first. */
const MAX_ENTRIES = 8;
const entries: Entry[] = [];

/** The page key of a DM or channel (a DM is its person: Sew may move it
 *  to a new conversation id while it is open). */
export function homeChatPageKey(t: Pick<HomeChatTarget, "serverId" | "kind" | "conversationId" | "ext">): string {
  const who = t.kind === "dm" && t.ext ? t.ext : (t.conversationId ?? t.ext ?? "");
  return `chat|${t.serverId}|${t.kind}|${who}`;
}

/** The page key of an agent Thread on a server. */
export function threadPageKey(serverId: string | null | undefined, addr: string | null | undefined): string {
  return `thread|${serverId ?? ""}|${(addr ?? "").trim().toLowerCase()}`;
}

/** The router location on screen (BrowserRouter keeps its state under
 *  `history.state.usr`). */
export function currentRoute(): PushRoute {
  try {
    const usr = (window.history.state as { usr?: unknown } | null)?.usr;
    return { path: `${window.location.pathname}${window.location.search}`, ...(usr == null ? {} : { state: usr }) };
  } catch {
    return { path: "/zen" };
  }
}

function pathnameOf(path: string): string {
  return path.split(/[?#]/)[0] || "/";
}

/** Zen itself (Home, a Thread, its sheets) is on screen. */
function onZen(here: PushRoute): boolean {
  return pathnameOf(here.path) === "/zen";
}

/** A page outside Zen that navigating to it shows again. */
function routeReturn(here: PushRoute): PushReturn | null {
  if (!pathnameOf(here.path).startsWith("/zen/")) return null;
  return { kind: "route", path: here.path, ...(here.state === undefined ? {} : { state: here.state }) };
}

/** The Thread on screen as a way back, with its page key (null: none). */
function threadOnScreen(): { page: string; ret: PushReturn } | null {
  const z = useZenStore.getState();
  if (z.screen !== "thread" || !z.agentId) return null;
  const row = z.agents.find((a) => a.id === z.agentId);
  const serverId = zenServerId();
  return {
    page: threadPageKey(serverId, row?.addr || z.threadAddr),
    ret: { kind: "thread", serverId, agentId: z.agentId, back: zenThreadReturn(row, z.drawerOrigin, roomServerId()) },
  };
}

function remember(page: string, ret: PushReturn, navigate: PushNavigate): void {
  entries.push({ page, ret, navigate });
  if (entries.length > MAX_ENTRIES) entries.splice(0, entries.length - MAX_ENTRIES);
}

/** Forget every way back (a cold start; tests). */
export function clearPushReturns(): void {
  entries.length = 0;
}

/** A DM or channel tap. `cold`: the tap launched the app and its router
 *  has already gone Home; the chat opens over Home and Back is Home. */
export function openHomeChatFromTap(
  target: HomeChatTarget,
  navigate: PushNavigate,
  opts: { cold?: boolean; here?: PushRoute } = {}
): void {
  if (opts.cold) {
    clearPushReturns();
    openHomeChat(target);
    return;
  }
  const here = opts.here ?? currentRoute();
  const page = homeChatPageKey(target);
  if (onZen(here)) {
    const open = useHomeChatStore.getState().open;
    if (open && homeChatPageKey(open) !== page) remember(page, { kind: "homeChat", target: { ...open } }, navigate);
    openHomeChat(target);
    return;
  }
  const ret = routeReturn(here);
  navigate("/zen");
  if (ret) remember(page, ret, navigate);
  openHomeChat(target);
}

/** An agent Thread tap, in the app, read before anything moves (a server
 *  switch may follow). Returns the step to run just before the Thread's
 *  navigate: it sets aside a chat on screen and remembers the way back. */
export function prepareThreadTap(
  serverId: string,
  addr: string,
  navigate: PushNavigate,
  here: PushRoute = currentRoute()
): () => void {
  const page = threadPageKey(serverId, addr);
  let ret: PushReturn | null = null;
  let setAside: HomeChatTarget | null = null;
  if (onZen(here)) {
    setAside = useHomeChatStore.getState().open;
    if (setAside) ret = { kind: "homeChat", target: { ...setAside } };
    else {
      const t = threadOnScreen();
      if (t && t.page !== page) ret = t.ret;
    }
  } else {
    ret = routeReturn(here);
  }
  return () => {
    if (setAside && useHomeChatStore.getState().open === setAside) closeHomeChat();
    if (ret) remember(page, ret, navigate);
  };
}

/** Show the page a way back names: "navigated" (a route change), "opened"
 *  (a chat over Zen), or false when it can't be (its server is gone, or a
 *  room elsewhere with multi-server off): the caller's own Back stands. */
export function restorePushReturn(ret: PushReturn, navigate: PushNavigate): "navigated" | "opened" | false {
  const { servers, activeServerId } = useServersStore.getState();
  const saved = (id: string | null) => !id || servers.some((s) => s.id === id);
  if (ret.kind === "homeChat") {
    if (!saved(ret.target.serverId)) return false;
    openHomeChat(ret.target);
    return "opened";
  }
  if (ret.kind === "route") {
    navigate(ret.path, ret.state === undefined ? undefined : { state: ret.state });
    return "navigated";
  }
  if (!saved(ret.serverId)) return false;
  const room = ret.serverId && ret.serverId !== activeServerId ? ret.serverId : null;
  if (room && !useMultiServerPrefs.getState().multiServer) return false;
  if (ret.back) {
    // The room is named against the active server now (a tap may have
    // switched it since).
    const back: ZenTerminalReturn = { ...ret.back };
    delete back.serverId;
    if (room) back.serverId = room;
    navigate(withServerParam(zenAddrPath(back.addr), room), { state: { zenReturn: back } });
  } else {
    navigate(withServerParam(zenThreadPath(ret.agentId), room));
  }
  return "navigated";
}

/** Back has just closed `page`: show the page its tap covered, if any.
 *  `navigate` defaults to the one the tap used. */
export function returnFromPage(page: string, navigate?: PushNavigate): "navigated" | "opened" | false {
  let i = entries.length - 1;
  while (i >= 0 && entries[i].page !== page) i--;
  if (i < 0) return false;
  const [entry] = entries.splice(i);
  return restorePushReturn(entry.ret, navigate ?? entry.navigate);
}
