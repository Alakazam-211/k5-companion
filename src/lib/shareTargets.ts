import { invoke } from "@tauri-apps/api/core";
import { isIosWebView } from "./nativePicker";
import { avatarKey, personAvatarKey, shareAvatarKey, subdomainOfServerUrl, takenAvatarRev } from "./avatarCache";
import { useServersStore } from "../stores/servers";
import { skinInitials } from "../zen/agentRow";
import { uploadDirOf, workspaceHandleOf } from "../zen/composerAttach";

// iOS share sheet targets (the Share extension, K2Share; docs/ios-share-extension.md).
//
// Two things leave the app for iOS here, both through the k2-push plugin's
// `share_op`:
//   - the SNAPSHOT: the saved servers this phone is signed in to and the
//     recent conversations (agents, DMs, channels), newest first, at most
//     SHARE_MAX_CONVERSATIONS, written to the App Group for the extension.
//     No message text and no tokens (the tokens are in the Keychain).
//   - DONATIONS: when the person sends in an agent's Thread, a DM or a
//     channel, an outgoing INSendMessageIntent with the conversation id, so
//     iOS suggests that conversation in the share sheet's people row.
//
// The conversation id is one string on iOS and Android:
//   <serverId>|agent|<agent address>
//   <serverId>|dm|<Home chat conversation id>
//   <serverId>|channel|<Home chat conversation id>
// (K2ShareTargets.swift parses the same; the notification extension donates
// received messages under the same ids.)
//
// Pictures: an agent's or a DM's picture goes to the avatar cache under
// `share|<conversation id>` (zen/sharePictures.ts), and a conversation names
// that key once it is queued or cached; else the notification cache's key
// (hosted servers only), else initials. iOS keeps the picture of the last
// donation, so a sent-to conversation is donated again once its picture
// lands (`redonateWithPicture`).
//
// This module is pure apart from the native calls; zen/shareTargetsWiring.ts
// reads the stores and schedules the snapshot.

export const SHARE_SNAPSHOT_VERSION = 1;
/** Conversations in the snapshot (newest first). */
export const SHARE_MAX_CONVERSATIONS = 50;
/** Sends remembered for recency (newest kept). */
export const SHARE_SENT_MAX = 100;
const SENT_KEY = "k2.share.sent.v1";
/** Conversation id → the share picture rev its last donation carried. */
const REDONATED_KEY = "k2.share.redonated.v1";
const PLUGIN = "plugin:k2-push|share_op";

export type ShareKind = "agent" | "dm" | "channel";

/** `<serverId>|<kind>|<key>`, or null when a part is missing. */
export function shareConversationId(serverId: string | null | undefined, kind: ShareKind, key: string | null | undefined): string | null {
  const s = (serverId ?? "").trim();
  const k = (key ?? "").trim();
  if (!s || !k || s.includes("|")) return null;
  return `${s}|${kind}|${k}`;
}

/** The parts of a conversation id, or null. */
export function parseShareConversationId(id: string): { serverId: string; kind: ShareKind; key: string } | null {
  const a = id.indexOf("|");
  if (a <= 0) return null;
  const b = id.indexOf("|", a + 1);
  if (b < 0) return null;
  const kind = id.slice(a + 1, b);
  const key = id.slice(b + 1);
  if ((kind !== "agent" && kind !== "dm" && kind !== "channel") || !key) return null;
  return { serverId: id.slice(0, a), kind, key };
}

export interface ShareServer {
  id: string;
  url: string;
  label: string;
  /** `voice_chat` for a Voice & Chat only login, else null. */
  role: string | null;
  /** `thread-attachments-v1`. */
  attachments: boolean;
  /** `post-idempotency-v1`. */
  clientMsgId: boolean;
  /** `home-chat-attachments-v1`: photos and files go to DMs and channels. */
  homeChatFiles?: boolean;
}

export interface ShareConversation {
  id: string;
  kind: ShareKind;
  server: string;
  title: string;
  avatarKey: string | null;
  color: string | null;
  initials: string;
  /** ms since 1970, or null. */
  lastAt: number | null;
  addr?: string;
  workspace?: string | null;
  uploadDir?: string | null;
  conv?: string;
  ext?: string | null;
  /** A DM or channel where this login may not add files (its `myPerms`
   *  lack ATTACH_FILES); absent when files may go or it isn't known. */
  filesAllowed?: false;
}

export interface ShareSnapshot {
  v: number;
  at: number;
  servers: ShareServer[];
  conversations: ShareConversation[];
}

/** An agent as the lists hold it (StubAgent's fields used here). */
export interface ShareAgentSource {
  serverId: string;
  addr: string;
  name: string;
  projectId?: string | null;
  path?: string | null;
  color?: string | null;
  /** The row's `iconUrl` (what its avatar draws). */
  iconUrl?: string | null;
  shared?: boolean;
  lastAt?: number | null;
}

export interface ShareDmSource {
  serverId: string;
  conv: string;
  ext: string | null;
  name: string;
  /** Their login name, for their colour (the app's person colour). */
  username?: string | null;
  /** They have a picture (the people list's `pictureRev`). */
  hasPicture?: boolean;
  color?: string | null;
  lastAt?: number | null;
  /** canAttachFiles(myPerms): false when files may not go there. */
  filesAllowed?: boolean | null;
}

export interface ShareChannelSource {
  serverId: string;
  conv: string;
  name: string;
  lastAt?: number | null;
  filesAllowed?: boolean | null;
}

export interface ShareInputs {
  now: number;
  servers: ShareServer[];
  agents: ShareAgentSource[];
  dms: ShareDmSource[];
  channels: ShareChannelSource[];
  /** Conversation id → when the person last sent there from this phone. */
  sentAt: Record<string, number>;
}

/** A time as ms: seconds (some reads) are scaled; anything else is null. */
export function asMs(v: number | null | undefined): number | null {
  if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) return null;
  return v < 1e12 ? Math.round(v * 1000) : Math.round(v);
}

function newest(...xs: (number | null | undefined)[]): number | null {
  let best: number | null = null;
  for (const x of xs) {
    const ms = asMs(x);
    if (ms !== null && (best === null || ms > best)) best = ms;
  }
  return best;
}

/** The snapshot from what the app knows. Pure. Servers without a URL are
 *  left out, and so are conversations on servers not listed. */
export function buildShareSnapshot(input: ShareInputs): ShareSnapshot {
  const servers = input.servers.filter((s) => s.id && s.url);
  const byId = new Map(servers.map((s) => [s.id, s] as const));
  const out = new Map<string, ShareConversation & { order: number }>();
  let order = 0;
  const put = (c: ShareConversation) => {
    if (!byId.has(c.server) || out.has(c.id)) return;
    out.set(c.id, { ...c, order: order++ });
  };
  const sub = (serverId: string) => subdomainOfServerUrl(byId.get(serverId)?.url);

  for (const a of input.agents) {
    const name = a.name.trim() || a.addr;
    const id = shareConversationId(a.serverId, "agent", a.addr);
    if (!id) continue;
    const s = sub(a.serverId);
    const shared = !!a.shared || byId.get(a.serverId)?.role === "voice_chat";
    const workspace = shared ? null : workspaceHandleOf(a.addr) || null;
    const uploadDir = shared ? null : uploadDirOf(a.path);
    put({
      id,
      kind: "agent",
      server: a.serverId,
      title: name,
      avatarKey: s && a.projectId ? avatarKey(s, a.projectId) : null,
      color: a.color || null,
      initials: skinInitials(name),
      lastAt: newest(a.lastAt, input.sentAt[id]),
      addr: a.addr,
      workspace: workspace && uploadDir ? workspace : null,
      uploadDir: workspace && uploadDir ? uploadDir : null,
    });
  }
  for (const d of input.dms) {
    const id = shareConversationId(d.serverId, "dm", d.conv);
    const name = d.name.trim();
    if (!id || !name) continue;
    const s = sub(d.serverId);
    put({
      id,
      kind: "dm",
      server: d.serverId,
      title: name,
      avatarKey: s && d.ext && d.hasPicture ? personAvatarKey(s, d.ext) : null,
      color: d.color || null,
      initials: skinInitials(name),
      lastAt: newest(d.lastAt, input.sentAt[id]),
      conv: d.conv,
      ext: d.ext,
      ...(d.filesAllowed === false ? { filesAllowed: false as const } : {}),
    });
  }
  for (const c of input.channels) {
    const id = shareConversationId(c.serverId, "channel", c.conv);
    const name = c.name.trim().replace(/^#/, "");
    if (!id || !name) continue;
    put({
      id,
      kind: "channel",
      server: c.serverId,
      title: name,
      avatarKey: null,
      color: null,
      initials: skinInitials(name),
      lastAt: newest(c.lastAt, input.sentAt[id]),
      conv: c.conv,
      ...(c.filesAllowed === false ? { filesAllowed: false as const } : {}),
    });
  }
  const conversations = [...out.values()]
    .sort((a, b) => (b.lastAt ?? -1) - (a.lastAt ?? -1) || a.order - b.order)
    .slice(0, SHARE_MAX_CONVERSATIONS)
    .map(({ order: _order, ...c }) => c);
  const used = new Set(conversations.map((c) => c.server));
  return {
    v: SHARE_SNAPSHOT_VERSION,
    at: input.now,
    // Every signed-in server stays (a suggestion may name one with nothing
    // recent); the order follows the conversations.
    servers: [...servers].sort((a, b) => Number(used.has(b.id)) - Number(used.has(a.id))),
    conversations,
  };
}

/** Conversations whose share picture is queued or cached (id → its
 *  `share|…` key) name that key; the rest keep theirs. Pure. */
export function withShareAvatars(snap: ShareSnapshot, avatars: Record<string, string>): ShareSnapshot {
  let changed = false;
  const conversations = snap.conversations.map((c) => {
    const key = avatars[c.id];
    if (!key || c.kind === "channel" || c.avatarKey === key) return c;
    changed = true;
    return { ...c, avatarKey: key };
  });
  return changed ? { ...snap, conversations } : snap;
}

// ── Native calls (iOS only) ─────────────────────────────────────────────

let iosOverride: boolean | null = null;
function onIos(): boolean {
  if (iosOverride !== null) return iosOverride;
  try {
    return isIosWebView();
  } catch {
    return false;
  }
}

/** Tests: pretend to be (or not be) the iOS app. Null: ask the webview. */
export function __setShareIosForTests(on: boolean | null): void {
  iosOverride = on;
}

let lastSnapshot: string | null = null;

/** Write the snapshot for the extension, when it changed. Never throws. */
export async function writeShareSnapshot(snap: ShareSnapshot): Promise<boolean> {
  if (!onIos()) return false;
  // `at` alone changing isn't a change.
  const key = JSON.stringify({ ...snap, at: 0 });
  if (key === lastSnapshot) return true;
  try {
    const r = await invoke<{ ok?: boolean }>(PLUGIN, { op: "snapshot", json: JSON.stringify(snap) });
    if (r?.ok) lastSnapshot = key;
    return !!r?.ok;
  } catch {
    return false;
  }
}

/** A removed server: its suggestions go (`forget`, by the donations'
 *  group id), and its sends are forgotten here. */
export async function forgetShareServer(serverId: string): Promise<void> {
  forgetSent(serverId);
  if (!onIos() || !serverId) return;
  try {
    await invoke(PLUGIN, { op: "forget", server: serverId });
  } catch {
    /* best effort */
  }
}

// ── Sends: recency + donations ──────────────────────────────────────────

export type ShareSend =
  | {
      kind: "agent";
      serverId: string;
      addr: string;
      name?: string | null;
      projectId?: string | null;
      color?: string | null;
    }
  | {
      kind: "dm";
      serverId: string;
      conv: string;
      name?: string | null;
      ext?: string | null;
      /** They have a picture. */
      hasPicture?: boolean;
      color?: string | null;
    }
  | { kind: "channel"; serverId: string; conv: string; name?: string | null };

const sentListeners = new Set<() => void>();

/** Told after each send (the wiring refreshes the snapshot). */
export function onShareSent(fn: () => void): () => void {
  sentListeners.add(fn);
  return () => {
    sentListeners.delete(fn);
  };
}

function readSent(): Record<string, number> {
  try {
    const raw = globalThis.localStorage?.getItem(SENT_KEY);
    const v = raw ? (JSON.parse(raw) as unknown) : null;
    if (!v || typeof v !== "object") return {};
    const out: Record<string, number> = {};
    for (const [k, t] of Object.entries(v as Record<string, unknown>)) {
      if (typeof t === "number" && Number.isFinite(t)) out[k] = t;
    }
    return out;
  } catch {
    return {};
  }
}

function writeSent(m: Record<string, number>): void {
  try {
    const kept = Object.entries(m)
      .sort((a, b) => b[1] - a[1])
      .slice(0, SHARE_SENT_MAX);
    globalThis.localStorage?.setItem(SENT_KEY, JSON.stringify(Object.fromEntries(kept)));
  } catch {
    /* storage full or blocked: recency is a nicety */
  }
}

/** Conversation id → when the person last sent there from this phone. */
export function shareSentAt(): Record<string, number> {
  return readSent();
}

function forgetSent(serverId: string): void {
  const m = readSent();
  let changed = false;
  for (const k of Object.keys(m)) {
    if (k.startsWith(`${serverId}|`)) {
      delete m[k];
      changed = true;
    }
  }
  if (changed) writeSent(m);
  const r = readRedonated();
  let gone = false;
  for (const k of Object.keys(r)) {
    if (k.startsWith(`${serverId}|`)) {
      delete r[k];
      gone = true;
    }
  }
  if (gone) writeRedonated(r);
  for (const k of [...targets.keys()]) if (k.startsWith(`${serverId}|`)) targets.delete(k);
}

function readRedonated(): Record<string, string> {
  try {
    const raw = globalThis.localStorage?.getItem(REDONATED_KEY);
    const v = raw ? (JSON.parse(raw) as unknown) : null;
    if (!v || typeof v !== "object") return {};
    const out: Record<string, string> = {};
    for (const [k, r] of Object.entries(v as Record<string, unknown>)) {
      if (typeof r === "string" && r) out[k] = r;
    }
    return out;
  } catch {
    return {};
  }
}

/** Kept only for conversations still in the sent map. */
function writeRedonated(m: Record<string, string>): void {
  try {
    const sent = readSent();
    const kept = Object.entries(m).filter(([k]) => k in sent);
    globalThis.localStorage?.setItem(REDONATED_KEY, JSON.stringify(Object.fromEntries(kept)));
  } catch {
    /* storage blocked: the launch guard still holds */
  }
}

/** The share picture rev a donation carried (null: none, so its picture
 *  landing donates again). */
function noteDonatedRev(id: string, rev: string | null): void {
  const m = readRedonated();
  if (rev) {
    if (m[id] === rev) return;
    m[id] = rev;
  } else {
    if (!(id in m)) return;
    delete m[id];
  }
  writeRedonated(m);
}

export interface ShareDonation {
  id: string;
  title: string;
  avatarKey: string | null;
  color: string | null;
  initials: string;
  ext: string | null;
}

/** A conversation's share picture key when the native cache already holds
 *  it (a donation reads the file at once), else `fallback`. */
function donationAvatarKey(id: string, fallback: string | null): string | null {
  const key = shareAvatarKey(id);
  return takenAvatarRev(key) ? key : fallback;
}

/** What the donation sends the plugin for one send (null: not enough to
 *  name it). Pure apart from reading the server's address and the avatar
 *  cache's state. */
export function shareDonation(send: ShareSend): ShareDonation | null {
  const url = useServersStore.getState().servers.find((s) => s.id === send.serverId)?.url ?? null;
  const sub = subdomainOfServerUrl(url);
  if (send.kind === "agent") {
    const id = shareConversationId(send.serverId, "agent", send.addr);
    const title = (send.name ?? "").trim() || send.addr.trim();
    if (!id || !title) return null;
    return {
      id,
      title,
      avatarKey: donationAvatarKey(id, sub && send.projectId ? avatarKey(sub, send.projectId) : null),
      color: send.color || null,
      initials: skinInitials(title),
      ext: null,
    };
  }
  const id = shareConversationId(send.serverId, send.kind, send.conv);
  const title = (send.name ?? "").trim().replace(send.kind === "channel" ? /^#/ : /^$/, "");
  if (!id || !title) return null;
  if (send.kind === "dm") {
    return {
      id,
      title,
      avatarKey: donationAvatarKey(id, sub && send.ext && send.hasPicture ? personAvatarKey(sub, send.ext) : null),
      color: send.color || null,
      initials: skinInitials(title),
      ext: send.ext || null,
    };
  }
  return { id, title, avatarKey: null, color: null, initials: skinInitials(title), ext: null };
}

/** The person's own send went through: remember when (the snapshot's
 *  recency) and tell iOS (the share sheet's suggestions). Never throws. */
export function noteShareSend(send: ShareSend, now = Date.now()): void {
  try {
    const d = shareDonation(send);
    if (!d) return;
    targets.set(d.id, d);
    const m = readSent();
    m[d.id] = now;
    writeSent(m);
    for (const fn of [...sentListeners]) {
      try {
        fn();
      } catch {
        /* a listener never stops a send */
      }
    }
    if (!onIos()) return;
    const shareKey = shareAvatarKey(d.id);
    noteDonatedRev(d.id, d.avatarKey === shareKey ? takenAvatarRev(shareKey) : null);
    void invoke(PLUGIN, { op: "donate", ...d }).catch(() => {});
  } catch {
    /* a donation never breaks a send */
  }
}

// ── Donating again when a picture lands ─────────────────────────────────

/** Conversation id → what a donation names it (the last snapshot and this
 *  launch's sends). */
const targets = new Map<string, ShareDonation>();
/** `<id>\n<rev>` donated again this launch. */
const redonatedNow = new Set<string>();

/** The snapshot's conversations, for donating again. Never throws. */
export function rememberShareTargets(conversations: ReadonlyArray<ShareConversation>): void {
  try {
    for (const c of conversations) {
      if (c.kind === "channel") continue;
      targets.set(c.id, {
        id: c.id,
        title: c.title,
        avatarKey: c.avatarKey,
        color: c.color,
        initials: c.initials,
        ext: c.ext ?? null,
      });
    }
  } catch {
    /* only a later re-donation is lost */
  }
}

/** A conversation's share picture landed in the native cache under `rev`.
 *  When the person has sent there, donate it again with the picture, at
 *  most once per rev (iOS keeps the last donation's picture). iOS only.
 *  True when it donated. Never throws. */
export function redonateWithPicture(id: string, rev: string): boolean {
  try {
    if (!onIos() || !id || !rev) return false;
    const once = `${id}\n${rev}`;
    if (redonatedNow.has(once) || !(id in readSent())) return false;
    if (readRedonated()[id] === rev) return false;
    const t = targets.get(id);
    if (!t) return false;
    redonatedNow.add(once);
    noteDonatedRev(id, rev);
    void invoke(PLUGIN, { op: "donate", ...t, avatarKey: shareAvatarKey(id) }).catch(() => {});
    return true;
  } catch {
    return false;
  }
}

export function __resetShareTargetsForTests(): void {
  lastSnapshot = null;
  iosOverride = null;
  sentListeners.clear();
  targets.clear();
  redonatedNow.clear();
  try {
    globalThis.localStorage?.removeItem(SENT_KEY);
    globalThis.localStorage?.removeItem(REDONATED_KEY);
  } catch {
    /* none */
  }
}
