// Complete, fresh list reads, for deleting the share sheet's suggestions of
// conversations that no longer exist (an agent renamed to a new address or
// removed, a channel left, a DM gone). See lib/shareTargets.ts
// `pruneShareDonations` and K2ShareDonations.swift `prune`.
//
// iOS keeps suggesting a conversation as long as its donations are there,
// with the name and picture they had. An agent's suggestion is keyed by its
// address (`<serverId>|agent|<addr>`), so when the agent gets a new address
// the old suggestion stays, under the old name, and nothing sends there.
//
// The list loaders note each read here only when it is COMPLETE:
//   - "agents": the agent list and the workspace list both read and
//     understood, every agent joined to its workspace (serverRows
//     `addresses`), or a Voice & Chat only login's whole shared list;
//   - "chat": Home chat's summary with the chat link live (every DM and
//     channel the person is in).
// A failed or partial read notes nothing, so an agent that only failed to
// load never loses its suggestion. A read is used once, while fresh, and
// only for a server that is signed in.
//
// Pure apart from its module state; no imports (the stores import it).

export type ShareReadPart = "agents" | "chat";

export interface ShareListRead {
  serverId: string;
  part: ShareReadPart;
  /** The conversation ids of this part that exist. */
  keep: string[];
  /** When the read was asked (ms since 1970): a donation after this is
   *  newer than the read and is never pruned by it. */
  startedAt: number;
  /** Bumped per read (used once). */
  seq: number;
}

/** A read older than this is not used. */
export const SHARE_READ_FRESH_MS = 2 * 60 * 1000;

export interface SharePruneRequest {
  server: string;
  kinds: ("agent" | "dm" | "channel")[];
  keep: string[];
  readAt: number;
}

const reads = new Map<string, ShareListRead>();
const used = new Map<string, number>();
let seq = 0;
const listeners = new Set<() => void>();

function key(serverId: string, part: ShareReadPart): string {
  return `${serverId}\u0000${part}`;
}

function idOf(serverId: string, kind: "agent" | "dm" | "channel", k: string): string | null {
  const s = serverId.trim();
  const v = k.trim();
  if (!s || !v || s.includes("|")) return null;
  return `${s}|${kind}|${v}`;
}

function note(serverId: string, part: ShareReadPart, keep: string[], startedAt: number): void {
  if (!serverId || serverId.includes("|") || !Number.isFinite(startedAt) || startedAt <= 0) return;
  const prev = reads.get(key(serverId, part));
  // An older read finishing late never replaces a newer one.
  if (prev && prev.startedAt > startedAt) return;
  seq += 1;
  reads.set(key(serverId, part), { serverId, part, keep, startedAt, seq });
  for (const fn of [...listeners]) {
    try {
      fn();
    } catch {
      /* a listener never stops a read */
    }
  }
}

/** A complete agent list of `serverId` (every address on it), asked at
 *  `startedAt`. `null` addresses (an incomplete read) note nothing. */
export function noteShareAgentsRead(serverId: string, addresses: readonly string[] | null | undefined, startedAt: number): void {
  if (!addresses) return;
  const keep = new Set<string>();
  for (const a of addresses) {
    const id = idOf(serverId, "agent", a ?? "");
    if (id) keep.add(id);
  }
  note(serverId, "agents", [...keep], startedAt);
}

/** Home chat's whole summary of `serverId` (only with its chat link
 *  `live`: else the list may be short), asked at `startedAt`. Each
 *  conversation is kept as a DM and as a channel (a kind the summary
 *  learns late never loses a suggestion). */
export function noteShareChatRead(serverId: string, chat: string, convs: readonly { conv: string }[], startedAt: number): void {
  if (chat !== "live") return;
  const keep = new Set<string>();
  for (const c of convs) {
    for (const kind of ["dm", "channel"] as const) {
      const id = idOf(serverId, kind, c.conv ?? "");
      if (id) keep.add(id);
    }
  }
  note(serverId, "chat", [...keep], startedAt);
}

/** Told after each read noted (the wiring writes the snapshot soon). */
export function onShareRead(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** A server signed out, signed in again or removed: its reads go. */
export function forgetShareReads(serverId: string): void {
  for (const part of ["agents", "chat"] as const) {
    reads.delete(key(serverId, part));
    used.delete(key(serverId, part));
  }
}

/** The prunes due now (pure apart from the module state; doesn't mark
 *  them used): each read not used yet, fresh, of a signed-in server. */
export function sharePruneRequests(signedIn: ReadonlySet<string>, now: number): SharePruneRequest[] {
  const out: SharePruneRequest[] = [];
  for (const [k, r] of reads) {
    if (used.get(k) === r.seq) continue;
    if (!signedIn.has(r.serverId)) continue;
    if (now - r.startedAt > SHARE_READ_FRESH_MS || r.startedAt > now + 60_000) continue;
    out.push({
      server: r.serverId,
      kinds: r.part === "agents" ? ["agent"] : ["dm", "channel"],
      keep: r.keep,
      readAt: r.startedAt,
    });
  }
  return out.sort((a, b) => a.server.localeCompare(b.server) || a.kinds[0].localeCompare(b.kinds[0]));
}

/** This prune went to iOS: its read isn't used again. */
export function markSharePruneSent(req: SharePruneRequest): void {
  const part: ShareReadPart = req.kinds.includes("agent") ? "agents" : "chat";
  const r = reads.get(key(req.server, part));
  if (r && r.startedAt === req.readAt) used.set(key(req.server, part), r.seq);
}

/** Is this prune's read still the latest of its server and part (not
 *  dropped by a login ending, nor replaced)? A prune queued behind another
 *  of the same server checks this at its turn. */
export function sharePruneStillDue(req: SharePruneRequest): boolean {
  const part: ShareReadPart = req.kinds.includes("agent") ? "agents" : "chat";
  return reads.get(key(req.server, part))?.startedAt === req.readAt;
}

/** This prune failed to go: tried again with the next snapshot. */
export function unmarkSharePruneSent(req: SharePruneRequest): void {
  const part: ShareReadPart = req.kinds.includes("agent") ? "agents" : "chat";
  const r = reads.get(key(req.server, part));
  if (r && r.startedAt === req.readAt && used.get(key(req.server, part)) === r.seq) used.delete(key(req.server, part));
}

export function __resetShareReadsForTests(): void {
  reads.clear();
  used.clear();
  listeners.clear();
  seq = 0;
}
