import { FEATURE_POST_IDEMPOTENCY, scopeFor } from "../api/scope";
import { FEATURE_THREAD_ATTACHMENTS } from "../api/threadAttachmentPure";
import { HOME_CHAT_ATTACHMENTS_FEATURE } from "../api/homeChatPure";
import { serverRole } from "../api/serverRole";
import { hostLabel, onServerForget, useServersStore } from "../stores/servers";
import {
  buildShareSnapshot,
  forgetShareServer,
  onShareSent,
  pruneShareDonations,
  refreshShareDonations,
  shareSentAt,
  withShareAvatars,
  writeShareSnapshot,
  type ShareAgentSource,
  type ShareChannelSource,
  type ShareDmSource,
  type ShareInputs,
  type ShareServer,
} from "../lib/shareTargets";
import { useZenStore } from "./zenStore";
import { zenServerId } from "./zenScope";
import { useRemoteRows } from "./multi/remoteRows";
import { peekListCache } from "./listCache";
import { lastAtKey } from "./lastAtFetch";
import { useHomeChatRowsStore } from "./homeChat/homeChatRowsStore";
import { useHomeChatStore } from "./homeChat/homeChatStore";
import { convKey, personColor } from "./homeChat/homeChatModel";
import type { StubAgent } from "./stubData";
import { canAttachFiles, type HomeChatPerson } from "../api/homeChatPure";
import { useAgentPictures } from "./agentPictureStore";
import { usePersonPictures } from "./homeChat/personPictures";
import { queueSharePictures, startSharePictures } from "./sharePictures";
import { forgetShareReads, onShareRead } from "../lib/shareReads";
import { onLoginEnd } from "../stores/serverLogin";

// The share sheet's snapshot (lib/shareTargets.ts), kept current from the
// app's own stores: the saved servers with a login, each server's agents
// (the Agents list: the active list's server from zenStore, others from the
// multi-server rows, else the saved lists), and Home chat's DMs and
// channels (the summary, the people list, the channel names). Rewritten a
// moment after any of them changes (debounced), and after each send. Each
// write also queues the conversations' pictures (zen/sharePictures.ts) and
// refreshes the share sheet's suggestions whose name or picture changed (a
// renamed agent, a new picture: lib/shareTargets `refreshShareDonations`),
// then deletes those of conversations a complete, fresh list read no longer
// lists (an agent at a new address or removed, a channel left:
// `pruneShareDonations`, lib/shareReads.ts).

export const SHARE_SNAPSHOT_DELAY_MS = 2_000;

/** Is this a main agent row the share sheet can send to (not a group, a
 *  sidecar session, or a row without an address)? */
export function shareableAgent(a: StubAgent): boolean {
  const addr = (a.addr ?? "").trim();
  return a.kind !== "group" && !!addr && !a.joinMiss && !addr.includes("/");
}

/** What the stores hold now, as the snapshot builder's inputs. */
export function collectShareInputs(now = Date.now()): ShareInputs {
  const { servers, tokens } = useServersStore.getState();
  const signedIn = servers.filter((s) => (tokens[s.id] ?? "").length > 0);
  const shareServers: ShareServer[] = signedIn.map((s) => {
    let attachments = false;
    let clientMsgId = false;
    let homeChatFiles = false;
    try {
      const scope = scopeFor(s.id);
      attachments = scope.supports(FEATURE_THREAD_ATTACHMENTS);
      clientMsgId = scope.supports(FEATURE_POST_IDEMPOTENCY);
      homeChatFiles = scope.supports(HOME_CHAT_ATTACHMENTS_FEATURE);
    } catch {
      /* a server going away: no features */
    }
    return {
      id: s.id,
      url: s.url,
      label: s.nickname || hostLabel(s.url),
      role: serverRole(s.id, s.username),
      attachments,
      clientMsgId,
      homeChatFiles,
    };
  });

  const zen = useZenStore.getState();
  const activeId = zenServerId();
  const remote = useRemoteRows.getState().byServer;
  const agents: ShareAgentSource[] = [];
  for (const s of signedIn) {
    const rows =
      s.id === activeId && zen.agentSource === "live" && zen.agents.length
        ? zen.agents
        : remote[s.id]?.agents?.length
          ? remote[s.id].agents
          : (peekListCache(s.id)?.agents ?? []);
    for (const a of rows) {
      if (!shareableAgent(a)) continue;
      const addr = (a.addr ?? "").trim();
      agents.push({
        serverId: s.id,
        addr,
        name: a.name,
        projectId: a.projectId ?? null,
        path: a.path ?? null,
        color: a.color ?? null,
        iconUrl: a.iconUrl ?? null,
        shared: !!a.shared,
        lastAt: zen.lastAtByKey[lastAtKey(s.id, "thread", addr)] ?? null,
      });
    }
  }

  const rowsByServer = useHomeChatRowsStore.getState().byServer;
  const chat = useHomeChatStore.getState();
  const dms: ShareDmSource[] = [];
  const channels: ShareChannelSource[] = [];
  for (const s of signedIn) {
    const st = rowsByServer[s.id];
    if (!st?.summary) continue;
    const people: HomeChatPerson[] = st.people?.people ?? chat.people[s.id]?.people.people ?? [];
    const personByExt = new Map(people.map((p) => [p.ext.toLowerCase(), p] as const));
    const channelNames = new Map((st.channels ?? []).map((c) => [c.conv, c.name] as const));
    for (const row of st.summary.convs) {
      // The row's own myPerms, else what the store last heard (a frame).
      const key = convKey(s.id, row.conv);
      const perms = "myPerms" in row ? row.myPerms : key in chat.perms ? chat.perms[key] : undefined;
      const filesAllowed = perms === undefined ? null : canAttachFiles(perms);
      if (row.kind === "dm") {
        const ext = row.with;
        const p = ext ? personByExt.get(ext.toLowerCase()) : undefined;
        if (!p) continue;
        dms.push({
          serverId: s.id,
          conv: row.conv,
          ext: p.ext,
          name: p.displayName || p.username,
          username: p.username,
          hasPicture: !!p.pictureRev,
          color: personColor(p.username || p.displayName),
          lastAt: row.lastAtMs,
          filesAllowed,
        });
      } else {
        const name = channelNames.get(row.conv) ?? chat.channels[convKey(s.id, row.conv)]?.name ?? "";
        if (!name) continue;
        channels.push({ serverId: s.id, conv: row.conv, name, lastAt: row.lastAtMs, filesAllowed });
      }
    }
  }
  return { now, servers: shareServers, agents, dms, channels, sentAt: shareSentAt() };
}

let timer: ReturnType<typeof setTimeout> | null = null;

/** Build the snapshot, queue its pictures (and those of conversations sent
 *  to), name the ones queued or cached, and write it. */
function writeShareNow(): void {
  const input = collectShareInputs();
  const plain = buildShareSnapshot(input);
  const wanted = new Set([...plain.conversations.map((c) => c.id), ...Object.keys(input.sentAt)]);
  // A picture drawn later (an SVG) writes the snapshot again.
  const avatars = queueSharePictures(input, wanted, () => scheduleShareSnapshot());
  const snap = withShareAvatars(plain, avatars);
  // The snapshot first: the notification extension reads its picture keys.
  void writeShareSnapshot(snap);
  refreshShareDonations(snap.conversations);
  // Only signed-in servers (the snapshot's): a signed-out server's reads
  // were dropped, and the native side checks the snapshot again.
  pruneShareDonations(new Set(snap.servers.map((s) => s.id)));
}

/** Write the snapshot a moment from now (one write for a burst). */
export function scheduleShareSnapshot(delayMs = SHARE_SNAPSHOT_DELAY_MS): void {
  if (timer !== null) return;
  timer = setTimeout(() => {
    timer = null;
    try {
      writeShareNow();
    } catch {
      /* the next change tries again */
    }
  }, delayMs);
}

/** Keep the snapshot current; returns the stop. iOS only in effect (the
 *  native write is a no-op elsewhere). */
export function startShareTargets(): () => void {
  const stops: (() => void)[] = [];
  const kick = () => scheduleShareSnapshot();
  stops.push(useServersStore.subscribe((s, p) => {
    if (s.servers !== p.servers || s.tokens !== p.tokens) kick();
  }));
  // Signed out, or in as someone else (not the same person's new token):
  // that login's reads and its suggestions go, so the next login never
  // prunes with them or donates its conversations again.
  stops.push(
    onLoginEnd((id) => {
      forgetShareReads(id);
      void forgetShareServer(id);
      kick();
    })
  );
  stops.push(useZenStore.subscribe((s, p) => {
    if (s.agents !== p.agents || s.lastAtByKey !== p.lastAtByKey || s.agentSource !== p.agentSource) kick();
  }));
  stops.push(useRemoteRows.subscribe(kick));
  stops.push(useHomeChatRowsStore.subscribe((s, p) => {
    if (s.byServer !== p.byServer) kick();
  }));
  stops.push(useHomeChatStore.subscribe((s, p) => {
    if (s.channels !== p.channels || s.people !== p.people) kick();
  }));
  stops.push(useAgentPictures.subscribe((s, p) => {
    // `small`: an inline picture's stored copy, which is what is shared.
    if (s.pics !== p.pics || s.small !== p.small) kick();
  }));
  stops.push(usePersonPictures.subscribe((s, p) => {
    if (s.pics !== p.pics) kick();
  }));
  stops.push(startSharePictures());
  stops.push(onShareSent(kick));
  stops.push(onShareRead(kick));
  stops.push(
    onServerForget((id) => {
      forgetShareReads(id);
      void forgetShareServer(id);
      kick();
    })
  );
  kick();
  return () => {
    for (const stop of stops) stop();
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
}

export function __resetShareWiringForTests(): void {
  if (timer !== null) clearTimeout(timer);
  timer = null;
}
