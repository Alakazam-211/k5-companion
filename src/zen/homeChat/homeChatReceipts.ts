// Read receipts in Home chat DMs (`home-chat-read-receipts-v1`): what this
// phone holds of each DM's other members' seen positions and of the
// person's own setting on each server. Memory only.
//
// Where it comes from (every one gated on the server listing the feature;
// without it nothing here asks anything or keeps anything):
//   - the messages answer's `seen` (the view's reads);
//   - the summary's DM rows' `seen` and its `readReceipts` (Home's reads,
//     and the view's re-read of its one conversation on `summary_changed`);
//   - the events socket: `hello.readReceipts`, `dm_seen` (null `seenId`
//     drops that member), `read_receipts` (off: every position goes);
//   - `GET /cli/home-chat/read-receipts` and the Settings switch's `/set`
//     (optimistic, rolled back on a refusal).

import { create } from "zustand";
import type { ServerScope } from "../../api/scope";
import { fetchHomeChatReadReceipts, fetchHomeChatSummary, setHomeChatReadReceipts } from "../../api/homeChat";
import type { HomeChatFrame } from "../../api/homeChatEvents";
import {
  applyHomeChatSeen,
  homeChatReadReceiptsOn,
  type HomeChatReadReceipts,
  type HomeChatSeen,
  type HomeChatSummary,
} from "../../api/homeChatPure";
import { convKey } from "./homeChatModel";
import { refusalText } from "./homeChatActions";

/** The phone's words for the Settings row (spec §11). */
export const READ_RECEIPTS_LABEL = "Send read receipts";
export const READ_RECEIPTS_HINT = "When this is off, you won't see when others have read your messages either.";
export const READ_RECEIPTS_INSTALL_OFF = "Read receipts are off on this server.";

interface ReceiptsState {
  /** convKey → the other members' positions. */
  seen: Record<string, readonly HomeChatSeen[]>;
  /** serverId → the person's setting (null: the server doesn't know yet). */
  settings: Record<string, HomeChatReadReceipts | null>;
  /** convKey → the DM's members in Sew's order, the viewer included (the
   *  last list K2 sent; a null from K2 keeps it, never a guess). */
  members: Record<string, readonly string[]>;
}

export const useHomeChatReceipts = create<ReceiptsState>(() => ({ seen: {}, settings: {}, members: {} }));

/** A DM's members, or null when none are held. */
export function membersOf(s: ReceiptsState, serverId: string, conv: string | null): readonly string[] | null {
  return (conv && s.members[convKey(serverId, conv)]) || null;
}

function putMembers(serverId: string, conv: string, ids: readonly string[] | null | undefined): void {
  if (!ids) return;
  const key = convKey(serverId, conv);
  useHomeChatReceipts.setState((s) => {
    const had = s.members[key];
    if (had && had.length === ids.length && had.every((x, i) => x === ids[i])) return s;
    return { members: { ...s.members, [key]: ids } };
  });
}

const NO_SEEN: readonly HomeChatSeen[] = Object.freeze([]) as readonly HomeChatSeen[];

/** A conversation's positions (an empty list when none are held). */
export function seenOf(s: ReceiptsState, serverId: string, conv: string | null): readonly HomeChatSeen[] {
  return (conv && s.seen[convKey(serverId, conv)]) || NO_SEEN;
}

function putSeen(serverId: string, conv: string, list: readonly HomeChatSeen[]): void {
  const key = convKey(serverId, conv);
  useHomeChatReceipts.setState((s) => (s.seen[key] === list ? s : { seen: { ...s.seen, [key]: list } }));
}

/** Forget every position on a server (receipts turned off). */
function dropServerSeen(serverId: string): void {
  const prefix = `${serverId}|`;
  useHomeChatReceipts.setState((s) => {
    const keys = Object.keys(s.seen).filter((k) => k.startsWith(prefix));
    if (keys.length === 0) return s;
    const seen = { ...s.seen };
    for (const k of keys) delete seen[k];
    return { seen };
  });
}

/** Keep the person's setting; off clears every position at once. */
export function noteHomeChatReceiptSettings(serverId: string, r: HomeChatReadReceipts | null): void {
  useHomeChatReceipts.setState((s) => ({ settings: { ...s.settings, [serverId]: r } }));
  if (r && !r.active) dropServerSeen(serverId);
}

/** A messages answer's `seen` for `conv` (absent: nothing changes). */
export function noteHomeChatPageSeen(
  scope: ServerScope,
  conv: string,
  seen: readonly HomeChatSeen[] | undefined,
  memberIds?: readonly string[] | null
): void {
  if (!homeChatReadReceiptsOn(scope)) return;
  putMembers(scope.id, conv, memberIds);
  if (seen) putSeen(scope.id, conv, seen);
}

/** A summary answer: each DM row's `seen` and the setting. */
export function noteHomeChatSummaryReceipts(scope: ServerScope, summary: Pick<HomeChatSummary, "convs" | "readReceipts">): void {
  if (!homeChatReadReceiptsOn(scope)) return;
  if (summary.readReceipts !== undefined) noteHomeChatReceiptSettings(scope.id, summary.readReceipts);
  for (const row of summary.convs) {
    if (row.kind !== "dm") continue;
    putMembers(scope.id, row.conv, row.memberIds);
    if (row.seen) putSeen(scope.id, row.conv, row.seen);
  }
}

/** One events-socket frame. True when it was a read-receipt frame (or a
 *  hello carrying the setting). */
export function applyHomeChatReceiptFrame(scope: ServerScope, f: HomeChatFrame): boolean {
  if (!homeChatReadReceiptsOn(scope)) return false;
  switch (f.type) {
    case "hello":
      if (f.readReceipts === undefined) return false;
      noteHomeChatReceiptSettings(scope.id, f.readReceipts);
      return true;
    case "dm_seen": {
      const key = convKey(scope.id, f.conv);
      const cur = useHomeChatReceipts.getState().seen[key] ?? NO_SEEN;
      putSeen(scope.id, f.conv, applyHomeChatSeen(cur, f.memberId, { seenId: f.seenId, seenAt: f.seenAt }));
      return true;
    }
    case "read_receipts":
      noteHomeChatReceiptSettings(scope.id, { share: f.share, installEnabled: f.installEnabled, active: f.active });
      return true;
    default:
      return false;
  }
}

const seenInflight = new Map<string, Promise<void>>();

/** Read one DM's positions again (the summary for that conversation
 *  alone). Nothing goes out without the feature. Single-flight. */
export function refreshHomeChatSeen(scope: ServerScope, conv: string): Promise<void> {
  if (!homeChatReadReceiptsOn(scope)) return Promise.resolve();
  const key = convKey(scope.id, conv);
  const running = seenInflight.get(key);
  if (running) return running;
  const p = (async () => {
    const r = await fetchHomeChatSummary(scope, [conv]);
    if (r.ok) noteHomeChatSummaryReceipts(scope, r);
  })().finally(() => seenInflight.delete(key));
  seenInflight.set(key, p);
  return p;
}

/** Read the person's setting. The refusal's words, or null. */
export async function refreshHomeChatReceiptSettings(scope: ServerScope): Promise<string | null> {
  if (!homeChatReadReceiptsOn(scope)) return null;
  const r = await fetchHomeChatReadReceipts(scope);
  if (!r.ok) return refusalText(r);
  noteHomeChatReceiptSettings(scope.id, r.receipts);
  return null;
}

const setGen = new Map<string, number>();

/** The Settings switch: at once, then the server's answer; a refusal puts
 *  the last one back. The refusal's words, or null. */
export async function setHomeChatShareReceipts(scope: ServerScope, share: boolean): Promise<string | null> {
  if (!homeChatReadReceiptsOn(scope)) return null;
  const before = useHomeChatReceipts.getState().settings[scope.id] ?? null;
  if (before && !before.installEnabled) return null;
  const gen = (setGen.get(scope.id) ?? 0) + 1;
  setGen.set(scope.id, gen);
  if (before) {
    useHomeChatReceipts.setState((s) => ({
      settings: { ...s.settings, [scope.id]: { ...before, share, active: share && before.installEnabled } },
    }));
  }
  const r = await setHomeChatReadReceipts(scope, share);
  if (setGen.get(scope.id) !== gen) return r.ok ? null : refusalText(r);
  if (!r.ok) {
    useHomeChatReceipts.setState((s) => {
      const settings = { ...s.settings };
      if (before) settings[scope.id] = before;
      else delete settings[scope.id];
      return { settings };
    });
    return refusalText(r);
  }
  noteHomeChatReceiptSettings(scope.id, r.receipts);
  return null;
}

/** Tests only. */
export function __resetHomeChatReceiptsForTests(): void {
  seenInflight.clear();
  setGen.clear();
  useHomeChatReceipts.setState({ seen: {}, settings: {}, members: {} });
}
