// Opening a chat from OUTSIDE the app's own navigation: a tapped
// notification (an agent Thread, a DM or channel, a missed call, a ticket,
// a project chat), warm or at a cold start.
//
// Back from such a chat goes to the list that holds it, in one step, and
// never to whatever chat happened to be open before (owner 2026-12-18):
//
//   - an agent on one of Home's groups: Home, with that group selected (the
//     one on screen when it holds the agent, else the first that does);
//   - any other agent: Agents, which is its server's list (the tap made
//     that server the active one);
//   - a DM or channel: Home, with the group that holds it when one does.
//
// There is no "way back" to remember: the list is picked and everything
// over or under the chat is put away AS IT OPENS (externalOpen.ts), so the header's Back, the
// edge swipe (the list it uncovers included) and Android Back all do what
// they always do, which is show the list. The router side of it is
// `externalNavigate`: an external open REPLACES the history entry, so taps
// never stack chats under each other (Android Back on the list walks the
// WebView's history).
//
// Following something inside the app (a Home row over a Thread, terminal
// Done, the Sessions drawer) doesn't come through here and keeps its own
// Back.

import { useServersStore } from "../stores/servers";
import type { HomeChatTarget } from "./homeChat/homeChatModel";
import { chatServer } from "./homeChat/homeChatRowsStore";
import { closeHomeChat, openHomeChat, useHomeChatStore } from "./homeChat/homeChatStore";
import { announceExternalOpen } from "./externalOpen";
import { entryMatchesHomeHost } from "./homeServerIds";
import {
  homeRowKind,
  parseHomeAddress,
  selectedHome,
  useHomesStore,
  writeListTab,
  type Home,
  type HomeRowKind,
  type ListTab,
} from "./homes";
import { zenServerId } from "./zenScope";
import { useZenStore } from "./zenStore";

/** How an external open navigates. */
export type PushNavigate = (path: string, opts?: { replace?: boolean }) => void;

/** The navigate every external open uses: it replaces the entry on screen
 *  (a Thread, a terminal), so Back can never walk into it. */
export function externalNavigate(
  navigate: (path: string, opts: { replace: boolean }) => unknown
): PushNavigate {
  return (path, opts) => void navigate(path, { ...opts, replace: true });
}

// ─── Putting things away ───

/** A ticket or project link: its own page opens over the list (Back goes
 *  to Tickets or Projects); everything else is put away first. */
export function clearForExternalOpen(): void {
  closeHomeChat();
  useZenStore.getState().dismissFiles();
  announceExternalOpen({ sameChat: false, tab: null });
}

// ─── Which list ───

/** The Home group holding this agent, person or channel: the one on screen
 *  first. */
function groupHolding(serverId: string, kind: HomeRowKind, handle: string): Home | null {
  const server = useServersStore.getState().servers.find((s) => s.id === serverId);
  const want = handle.trim().toLowerCase();
  if (!server || !want) return null;
  const holds = (h: Home) =>
    h.rows.some((r) => {
      const a = homeRowKind(r) === kind ? parseHomeAddress(r.address) : null;
      return !!a && a.handle === want && entryMatchesHomeHost(server, a.host);
    });
  const st = useHomesStore.getState();
  const shown = selectedHome(st);
  return holds(shown) ? shown : st.homes.find(holds) ?? null;
}

/** Make the list that holds it the one under the chat. */
function pickList(serverId: string, kind: HomeRowKind, handle: string): ListTab {
  const group = groupHolding(serverId, kind, handle);
  if (group) useHomesStore.getState().selectHome(group.id);
  const tab: ListTab = group || kind !== "agent" ? "home" : "agents";
  writeListTab(tab);
  return tab;
}

// ─── An agent Thread ───

/** The page key of an agent Thread on a server. */
function threadKey(serverId: string | null | undefined, addr: string | null | undefined): string {
  return `${serverId ?? ""}|${(addr ?? "").trim().toLowerCase()}`;
}

/** The open Thread's key (under a DM, or behind the terminal, too). */
function openThreadKey(): string | null {
  const z = useZenStore.getState();
  if (z.screen !== "thread" || !z.agentId) return null;
  const row = z.agents.find((a) => a.id === z.agentId);
  return threadKey(zenServerId(), row?.addr || z.threadAddr);
}

/** An agent Thread's tap, read before anything moves (a server switch may
 *  follow, or fail). Returns the step to run just before its navigate. */
export function prepareThreadTap(serverId: string, addr: string): () => void {
  const sameChat = openThreadKey() === threadKey(serverId, addr);
  return () => {
    closeHomeChat();
    useZenStore.getState().dismissFiles();
    // A sidecar (`handle/2`) is on the list by its workspace's handle.
    announceExternalOpen({ sameChat, tab: sameChat ? null : pickList(serverId, "agent", addr.trim().split("/")[0]) });
  };
}

// ─── A DM or channel ───

/** The same DM or channel: by conversation, or a DM's person (Sew may move
 *  a DM to a new conversation id; a call's tap knows only the id). */
function sameHomeChat(a: HomeChatTarget, b: HomeChatTarget): boolean {
  if (a.serverId !== b.serverId || a.kind !== b.kind) return false;
  if (a.conversationId && a.conversationId === b.conversationId) return true;
  return a.kind === "dm" && !!a.ext && a.ext === b.ext;
}

/** What its Home row is keyed on: a channel's id, a DM's person (found by
 *  conversation when the tap doesn't say). */
function homeChatHandle(t: HomeChatTarget): string {
  if (t.kind === "channel") return t.conversationId ?? "";
  if (t.ext) return t.ext;
  const hit = Object.entries(chatServer(t.serverId).dms).find(([, conv]) => conv === t.conversationId);
  return hit?.[0] ?? "";
}

function onZen(here: string | undefined): boolean {
  return (here ?? window.location.pathname).split(/[?#]/)[0] === "/zen";
}

/** A DM or channel tap. `here`: the router path on screen (default: the
 *  window's). */
export function openHomeChatFromTap(
  target: HomeChatTarget,
  navigate: PushNavigate,
  opts: { here?: string } = {}
): void {
  const open = useHomeChatStore.getState().open;
  if (open && onZen(opts.here) && sameHomeChat(open, target)) {
    announceExternalOpen({ sameChat: true, tab: null });
    if (target.conversationId !== open.conversationId) openHomeChat(target);
    return;
  }
  const z = useZenStore.getState();
  z.dismissFiles();
  z.setProjectsOpen(false);
  // A Thread under it would be what Back uncovers.
  if (z.screen === "thread") z.closeChat();
  announceExternalOpen({
    sameChat: false,
    tab: pickList(target.serverId, target.kind === "channel" ? "channel" : "person", homeChatHandle(target)),
  });
  navigate("/zen");
  openHomeChat(target);
}
