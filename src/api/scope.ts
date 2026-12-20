// ServerScope — which saved server a request, socket, cache or memory
// belongs to (multi-server PRD MS4, amended by MA2 and MA28).
//
// Desktop K2 has the same idea in `kessel/server-scope.ts`
// (`scopeForHost`, memoised per hostKey). The phone keys by the saved
// server's stable `id` instead (MA2): the id survives an address edit, and
// every per-server thing the phone already persists (tokens, recovery,
// focus pick, group cursors, revive backoff) is keyed by it.
//
//   - `scopeFor(serverId)` — one specific saved server, memoised per id. It
//     never follows a server switch. `httpBase()`, `wsBase()` and `token()`
//     read the saved entry ON EVERY CALL, so a re-sign-in is picked up. A
//     removed server throws `ServerRemovedError` LAZILY, on its next call
//     (desktop parity), so a room holding the scope fails closed instead of
//     falling back to another server.
//   - `activeScope()` — the compatibility shim: `scopeFor(activeServerId)`
//     resolved at call time, for classic pages and the active-server
//     stores. Capture it ONCE per operation; never re-read it for a retry.
//
// Feature memory (MS31, MA15): what each server's `/boot-status` said —
// `version`, `features[]`, `instanceId` — keyed by server id. Gates read
// `scope.supports(feature)`, never a version string; an unknown server
// supports nothing (desktop rule).

import { netFetch as tauriFetch } from "../lib/netStats";
import {
  hostLabel,
  onServerForget,
  serverHostKey,
  useServersStore,
  type ServerEntry,
} from "../stores/servers";
import { isConnectionLevelError } from "../lib/netRetry";
import { isPossibleAuthFailure, reviveServerSession } from "../lib/revive";
import { scopedFetch } from "./scopedFetch";
import { tryHostKey } from "../lib/hostKey";
import {
  DEFAULT_CLI_NAME,
  DEFAULT_PRODUCT_NAME,
  cliNameOf,
  parseBrandName,
  productNameOf,
} from "../lib/serverBrand";

/** K2 0.46.19/20: two-tier permission cards. `cards=3` is a superset of
 *  `cards=2` (every card doc adds `cardTier`, `cardKind`, `shownSha256`,
 *  `cardFor`, `canAnswer` / `canAnswerWhy`). The one place the name lives;
 *  read through `permissionCardsParam`. K2's name (k2_core::permission::
 *  CARDS_V3_FEATURE_KEY): listed whenever the server serves the cards=3
 *  view, whatever its tier switch says. */
export const FEATURE_PERMISSION_CARD_TIERS = "cards-v3" as const;

/** K2 0.46.20+: the two kinds of permission card. Listed while the
 *  server's card tiers are on; `GET /cli/cards/agents` (each agent's
 *  General and Admin card switches) answers only then. K2's name
 *  (k2_core::permission::TIERS_FEATURE_KEY). */
export const FEATURE_CARD_TIERS = "card-tiers-v1" as const;

/** K2 0.46.20+: the agent drawer's Agent tab changes switches through
 *  `POST /cli/agent-access/set`, one tap on or off (K5 0.47.0: the role
 *  decides, no confirm); zen/agentAccess decides which. Absent → every
 *  switch read-only, as before. */
export const FEATURE_AGENT_ACCESS_WRITE = "agent-access-write-v1" as const;

/** K2 0.46.20: a switch can be turned ON from a phone with a signed
 *  approval (`POST /cli/agent-access/request-on`, then the native approval
 *  screen signs a `k2.agent.access` payload with the Face ID key). Used
 *  only as the fallback after `/set` answers 403
 *  `phone_on_needs_signed_approval`, which only 0.46.20 sends
 *  (zen/agentAccess `signedOnFallback`). */
export const FEATURE_AGENT_ACCESS_SIGNED_ON = "agent-access-signed-on-v1" as const;

/** K5 0.47.x: the server's Admin Agents switch reads on (listed only then).
 *  The agent's Permissions show its Admin Agent switch to the Owner
 *  (zen/AdminAgentSwitch); absent → no switch, nothing asked. */
export const FEATURE_ADMIN_AGENTS = "admin-agents-v1" as const;

/** K5 0.47.x: this server can have Admin Agents (its switch may be off).
 *  The server's settings show the Owner its Admin Agents switch with it or
 *  with `admin-agents-v1`; absent → no switch, nothing asked. */
export const FEATURE_ADMIN_AGENT_SETUP = "admin-agent-setup-v1" as const;

/** K2: Postal friend requests take the 6-digit code from a phone
 *  (`GET /cli/postal/code`, `POST /cli/postal/decide`). Not
 *  `postal-label`. Absent → the friend card says to set it up in K2 on a
 *  computer, as before (zen/postalCard). */
export const FEATURE_POSTAL = "postal" as const;

/** K2: `POST /cli/sessions/v2/spawn` answers a sidecar's full `address`
 *  (`handle/N`); its `agentName` is then the PTY's own key (`tab-…`), not
 *  the suffix. Absent → the address comes from `agentName`, as before
 *  (zenStore `spawnSidecarFor`). */
export const FEATURE_SIDECAR_SPAWN_ADDRESS = "sidecarSpawnAddress" as const;

/** K5 0.47.7: a person's own computer sounds on `/cli/notify/prefs`. */
export const FEATURE_NOTIFY_SOUND = "notify-sound-v1" as const;

/** Does `scope`'s server keep a person's own computer sounds? Unknown /
 *  removed → false. */
export function notifySoundOn(scope: ServerScope): boolean {
  try {
    return !!scope.id && scope.supports(FEATURE_NOTIFY_SOUND);
  } catch {
    return false;
  }
}

/** Does `scope`'s server answer a sidecar spawn with its `address`?
 *  Unknown → false. */
export function sidecarSpawnAddressSupported(scope: ServerScope): boolean {
  try {
    return !!scope.id && scope.supports(FEATURE_SIDECAR_SPAWN_ADDRESS);
  } catch {
    return false;
  }
}

/** Every key the daemon reports in `/boot-status` `features` (K2 0.45.5,
 *  `boot_status.rs` `features()`). Phone consumers today:
 *    - `daemon-activity` — `GET /cli/activity/snapshot` + `thread/activity`
 *      (client.ts activity routes; absent → never asked);
 *    - `spawn-attach-only`, `thread-latest`, `tickets-list-all`,
 *      `thread-address-stable` — read by S2/S3 (rooms, pool, Tickets);
 *    - the `zen-*`, `thread-widget-origin` and `home-avatars-v1` keys gate
 *      desktop-only surfaces; listed so the memory is complete. */
export const DAEMON_FEATURES = [
  "spawn-attach-only",
  "tickets-list-all",
  // `waiting-count?me=1` counts the caller's tickets (the badge's only mine).
  "tickets-badge-me",
  "zen-v1",
  "zen-gardens-v1",
  "zen-chrome-v1",
  "zen-widgets-v1",
  "zen-lib-v1",
  "zen-sync-v1",
  "thread-latest",
  "thread-widget-origin",
  "home-avatars-v1",
  "daemon-activity",
  "thread-address-stable",
  // K2 0.45.5: Thread push prefs routes + payload (`notify/prefs`,
  // viewing frames). Read by push registration and the bells.
  "thread-push-v1",
  // K2 0.46.1: register-device takes `previews` / `environment`. Read by
  // push registration (lib/push `registrationBody`) and Server settings.
  "push-previews-v1",
  "push-environment-v1",
  // K2 0.46.1: unread counts, read cursors and mutes (`thread/unread`,
  // `thread/read`, `project-group/read`, `thread/mute`, read frames).
  // Read by `zen/unreadStore`; absent → no dots, no badge share.
  "thread-read-v1",
  // K2 0.46.1: Homes sync through one server the person picks
  // (`/cli/me/homes*`, `homes_changed` frames, `serverId` in boot-status).
  // Read by the Homes sync engine and Server settings.
  "homes-sync-v1",
  // K2 0.46.1: files on Thread messages (`doc.attachments`,
  // `GET /cli/thread/attachment`, `attachmentCount` on thread/latest).
  // Read by the Thread's file chips; absent → no chips.
  "thread-attachments-v1",
  // K2 0.46.1: delta reads — `after_seq=N` on `GET /cli/thread` and the
  // project chat messages route (items / changed / removed). Read by
  // `api/threadDelta` (chat open and prefetch); absent → newest-page reads.
  "thread-delta-v1",
  // K2 0.46.2: older pages of a project chat — `before_seq=N` on
  // `GET /cli/project-group/messages`. Read by the store's `loadEarlier`
  // and ThreadPane's lazy load; absent → a project chat grows from memory
  // only (an older daemon ignores `before_seq` and sends the newest page).
  "project-chat-paging-v1",
  // K2 0.46.3: image thumbnails (`mode=thumb&px=256|512` on
  // `/cli/thread/attachment`). Read by the Thread's inline images
  // (ThreadImages); absent → images stay file chips.
  "thread-images-v1",
  // K2 0.46.3: one-call foreground catch-up (`POST /cli/thread/catchup`).
  "inbox-catchup-v1",
  // K2 0.46.3: boot-status views (Bearer → `full`).
  "boot-status-views-v1",
  // K2 0.46.3: end-to-end encrypted pushes (register-device `e2e`, sealed
  // alerts and nudges). Read by lib/pushE2e (iOS); absent → today's pushes.
  "push-e2e-v1",
  // K2 0.46.7: format 2, the bigger sealed buckets (alert 2880, nudge
  // 1024). Read by lib/pushE2e (register `e2e.v: 2`; an older daemon
  // answers 400 to it); the NSE opens both formats either way.
  "push-e2e-v2",
  // K2 0.46.3 (Beta, server switch): permission cards. Read by the Thread
  // reads and sockets (`cards=2`) and the card renderer; absent → nothing
  // new is sent or drawn (the daemon's text fallback renders as today).
  "permission-cards-v1",
  // K2 0.46.3: catch-up's `unchanged` short-cut (`sinceRev` + `instanceId`).
  "catchup-unchanged-v1",
  // K2 0.46.4: the LLM account a chat's session uses, with its usage
  // (`/cli/llm/accounts/for`; src/api/llmAccountFor.ts).
  "llm-account-for-v1",
  // K2 0.46.4: pair this phone with a one-time code (src/api/pairing.ts).
  "companion-pairing-v1",
  // K2 0.46.8: Thread and project posts take a `clientMsgId`; a repeat is
  // answered with the stored item and `duplicate:true` (zenStore sends).
  "post-idempotency-v1",
  // K2 0.46.8: the open Thread rides the hub (`viewing` / `viewing_ok`),
  // no overlay socket (zen/hubViewing).
  "hub-viewing-v1",
  // K2 0.46.6: Gardens on a paired phone, through `/cli/zen/remote/*`
  // (zen/gardens). The feature gates all of it, per server.
  "gardens-remote-v1",
  // K2 0.46.8+: a Linux Pro server hosts voice rooms (`/cli/voice/*`,
  // zen/voice). Listed only while it hosts.
  "voice-rooms-v1",
  // K2 0.46.13: people and channels on Home (`/cli/home-chat/*`, its
  // events socket, DM calls). Listed only while the owner's `homeChat`
  // switch is on and Sew's K5 Space is ready (Linux). Read by the gate in
  // api/homeChat (with `GET /cli/home-chat/status` `on`); never assumed.
  "home-chat-v1",
  // K2 0.46.16: phone pushes for Home chat (`/cli/home-chat/notify*`,
  // `/cli/home-chat/push-prefs*`, the viewing lease and `notify` frames on
  // the events socket). Listed only while the owner's `homeChatPush` switch
  // is on. Read by the channel's notify setting, Server settings and the
  // chat view's lease (api/homeChatPure `HOME_CHAT_PUSH_FEATURE`).
  "home-chat-push-v1",
  // K2 0.46.16: a login with a temporary password gets a one-use password
  // ticket (`POST /cli/auth/device/password-ticket`, a web-off box too),
  // and change-password tells its 401s, 423 and `password_unchanged`
  // apart. Read by zen/setPasswordFlow; absent → the step as before.
  "companion-password-ticket-v1",
  // K2: who is typing in an agent Thread (`{"t":"typing"}` on the
  // Thread's live socket, `collection:"typing"` frames back). Read by
  // zen/threadTyping via ThreadPane; absent → nothing sent or shown.
  "thread-typing-v1",
  // K2 0.46.17: workspace and group pictures by rev. `?icons=rev` on
  // `/cli/projects/list` and `/cli/project-group/list` gives every row an
  // `iconRev` and no `iconUrl`; `get-icon` and `/cli/project-group/icon`
  // send `ETag` = rev and answer `If-None-Match` with 304. Read by
  // `projectIconsByRev` (zen/agentPictures); absent → inline iconUrl.
  "project-icons-rev-v1",
  // K2 0.46.10: the Voice & Chat only role, what an owner shares with such
  // a login, and its routes (`/cli/shared*`). Read by api/shared and the
  // lists; absent → a Voice & Chat only login lists no agents here.
  "voice-chat-role-v1",
  // K2 after 0.46.17: an agent's reply in a Voice & Chat only login's own
  // conversation pushes to that login's phones (addr `vc:<agent>:<login>`),
  // and `POST /cli/shared/thread/read` moves its read cursor (badge,
  // per-agent dots). Read by api/shared, the Thread and push taps.
  "voice-chat-push-v1",
  // K2 after 0.46.17: read receipts in Home chat DMs and group DMs (`seen`
  // on the summary's DM rows and on messages, `dm_seen` / `read_receipts`
  // frames, `/cli/home-chat/read-receipts` and its `/set`). Listed only
  // while Sew has `dm_read_receipts`. Read by zen/homeChat/homeChatReceipts;
  // absent → no new calls and no Seen line.
  "home-chat-read-receipts-v1",
  // K2 0.46.15: K2's own Thread lines carry `author {kind: "system",
  // login: "k2"}` and `systemNotice {kind, code, actions?}`, and
  // `POST /cli/thread/resend` sends a delivery notice's message again.
  // Read by the Thread's system rows (zen/systemNotice); absent → every
  // post stays a bubble.
  "thread-system-notice-v1",
  // K2: files in Home chat DMs and channels (`/cli/home-chat/uploads/*`,
  // `attachments` on send, `/cli/home-chat/file`, `attachments_updated`
  // frames). Listed whenever `home-chat-v1` is. Read by the Home chat
  // composer's ＋ (zen/homeChat) and the share sheet's snapshot; absent →
  // no ＋ and no upload calls.
  "home-chat-attachments-v1",
  // K2 0.46.18: `POST /cli/thread/post` takes `replyTo` (the target's seq)
  // and writes the reply header itself; every doc carries `replyTo {seq,
  // cardId?}`. Read by zenStore's sends (zen/threadReply); absent → a reply
  // goes in the text format, and the jump reads the header's `#N`.
  "thread-reply-to-v1",
  // K2 0.46.18: K2 joins a DM call under the same Sew session as a room
  // call. Kept for later use: DM calls are no longer gated on it (they
  // work without it; zen/calls/dmCallGate).
  "dm-call-voice-session-v1",
  // K2 0.46.19: link previews on agent Thread messages (`doc.linkPreview`,
  // `POST /cli/link-preview/fetch`, `GET /cli/thread/link-preview-image`,
  // `linkPreview` on `POST /cli/thread/post`). Read by api/linkPreview,
  // zenStore's sends and the Thread (zen/LinkPreviewCard); absent → plain
  // links, no chip, no card.
  "link-preview-v1",
  // K2 0.46.19/20: permission card tiers. Read by the Thread reads,
  // catch-up and sockets (`cards=3` in place of `cards=2`), the card
  // answers (`shownSha256`) and the cards (tier, "For …", read-only);
  // absent → `cards=2` exactly as before. Keyed on this alone, whatever
  // the server's switch says.
  FEATURE_PERMISSION_CARD_TIERS,
  // K2 0.46.20+: the card tiers switch is on. Read by an agent's
  // Permissions (zen/cardSwitches): its "General cards" and "Admin
  // permission cards" switches, read from `/cli/cards/agents`; absent →
  // neither shows, nothing is asked.
  FEATURE_CARD_TIERS,
  // K2: the agent drawer's switches through one route
  // (`/cli/agent-access/set`), one tap on or off. Read by the drawer's
  // Agent tab (zen/agentAccess); absent → read-only switches, nothing sent.
  FEATURE_AGENT_ACCESS_WRITE,
  // K2 0.46.20: ON from a phone through a signed approval
  // (`/cli/agent-access/request-on` + the native approval screen), only
  // after `/set` answers `phone_on_needs_signed_approval` (0.46.20 alone
  // sends it). Read by the drawer's Agent tab (zen/agentAccess); absent →
  // that answer says to turn it on from the desktop.
  FEATURE_AGENT_ACCESS_SIGNED_ON,
  // K2: Postal. Read by the friend card's code box (zen/PostalCodeBox);
  // absent → Allow is refused `postal_code_needed` and the card says to
  // set it up on a computer.
  FEATURE_POSTAL,
  // K2: a sidecar spawn's answer carries its `address`. Read by zenStore's
  // openSidecar (`spawnSidecarFor`); absent → built from `agentName`.
  FEATURE_SIDECAR_SPAWN_ADDRESS,
  // K2: where a Thread message is on its way to the agent (`doc.delivery`
  // `{state, since}`: held at a prompt, in the inbox, failed). Read by the
  // Thread's status line (zen/deliveryState); absent → the receipts alone.
  "thread-delivery-state-v1",
  // K5 0.47.7: each person's own choice of which agents make a sound on
  // their computers (`sound` on `/cli/notify/prefs`). Read by the sound
  // switches (zen/ComputerSounds, stores/notifyPrefs); absent → no switch,
  // and `sound` is never sent (an older server drops it and answers 200).
  FEATURE_NOTIFY_SOUND,
  // K5 0.47.x: Admin Agents. `admin-agents-v1` while the server's switch
  // is on (the agent's own switch, zen/AdminAgentSwitch);
  // `admin-agent-setup-v1` while it can be turned on (the server's
  // switch). Owner only; absent → neither switch shows, nothing is asked.
  FEATURE_ADMIN_AGENTS,
  FEATURE_ADMIN_AGENT_SETUP,
  // K5 0.47.7: the server counts the badge's chats itself (`chats`,
  // `homeChats`, `homeScope` on the unread answers and pushes). Read by
  // zen/unreadStore (lib/chatCounts); absent → the phone's own count.
  "home-badge-chats-v1",
] as const;

export type DaemonFeature = (typeof DAEMON_FEATURES)[number];

/** The `/boot-status` key for pictures by rev (see the list above). */
export const FEATURE_PROJECT_ICONS_REV = "project-icons-rev-v1" as const;

/** Does `scope`'s server send pictures by rev (`?icons=rev`, ETag/304)?
 *  Unknown / removed → false. Lives here so tests that mock the API
 *  modules keep working. */
export function projectIconsByRev(scope: ServerScope): boolean {
  try {
    return !!scope.id && scope.supports(FEATURE_PROJECT_ICONS_REV);
  } catch {
    return false;
  }
}

/** K2 0.46.8: posts carry a `clientMsgId` (zenStore's sends). */
export const FEATURE_POST_IDEMPOTENCY = "post-idempotency-v1" as const;

/** The `/boot-status` key that gates project chat older pages. */
export const FEATURE_PROJECT_CHAT_PAGING = "project-chat-paging-v1" as const;

/** Does `scope`'s server page a project chat backward (`before_seq`)?
 *  Unknown / removed → false. Lives here (not in `projectGroups`) so the
 *  many tests that mock that module keep working. */
export function projectChatPagingSupported(scope: ServerScope): boolean {
  try {
    return scope.supports(FEATURE_PROJECT_CHAT_PAGING);
  } catch {
    return false;
  }
}

/** A scope's server is no longer saved. Never falls back to another one. */
export class ServerRemovedError extends Error {
  readonly serverId: string;
  constructor(serverId: string, label?: string) {
    super(`${label || "This server"} was removed from this phone`);
    this.name = "ServerRemovedError";
    this.serverId = serverId;
  }
}

export interface ServerScope {
  /** The saved server's id (`""` only for the no-server scope). */
  readonly id: string;
  /** Canonical host key right now (follows an address edit of this id). */
  readonly hostKey: string;
  /** Nickname, else the host. For copy and logs. */
  readonly label: string;
  /** `https://host[:port]` read from the saved entry now. `""` only on the
   *  no-server scope; throws `ServerRemovedError` for a removed server. */
  httpBase(): string;
  /** `wss://host[:port]` (or `ws://` for plain http). Same rules. */
  wsBase(): string;
  /** This server's session token now (`""` when signed out). Throws
   *  `ServerRemovedError` for a removed server. Tokens never cross servers. */
  token(): string;
  /** The username saved for this server (`""` when unknown / removed). */
  username(): string;
  /** Did this server's `/boot-status` list `feature`? Unknown → false. */
  supports(feature: DaemonFeature): boolean;
  /** This server's version from `/boot-status`, or null while unknown. */
  version(): string | null;
  /** How this server names its product (`/boot-status` `productName`,
   *  K2 0.46.15+), trimmed; the brand (lib/brand) when absent or unknown. Only this
   *  server's own answer, never another server's. For copy that names the
   *  server's product ("K5 · system", "runs K5 0.47.0"). */
  productName(): string;
  /** This server's command name (`/boot-status` `cliName`: `k2` | `k5`),
   *  trimmed; "k2" when absent or unknown. For commands the PHONE writes. */
  cliName(): string;
}

export { DEFAULT_CLI_NAME, DEFAULT_PRODUCT_NAME, cliNameOf, parseBrandName, productNameOf };

/** The product name of the saved server `serverId` (no scope at hand). */
export function productNameForServer(serverId: string | null | undefined): string {
  return serverId ? productNameOf(scopeFor(serverId)) : DEFAULT_PRODUCT_NAME;
}

// ─── Boot-status memory (per server id) ───

export interface BootInfo {
  version: string | null;
  /** null = the body had no `features` (an older daemon: none). */
  features: ReadonlySet<string> | null;
  instanceId: string | null;
  phase: string | null;
  /** `airgap.enabled` (hide-UI only; the daemon refuses by itself). */
  airgap?: boolean;
  /** `standalone` | `bundled-app` | `unknown`, or null when absent. */
  installKind?: string | null;
  /** K2 0.46.1: the box's stable id (16 hex), the same on every client —
   *  unlike the host key ("local" on the laptop, "example.k2.dev" here).
   *  Null from an older daemon. */
  serverId?: string | null;
  /** K2 0.46.1: the box's public tunnel host (`example.k2.dev`), lowercase;
   *  null when absent. Optional; Homes sync maps it to `serverId`. */
  publicHost?: string | null;
  /** K2 0.46.3 (`boot-status-views-v1`): `full` | `compat` | `public`;
   *  null from an older daemon (which always answers in full). */
  view?: string | null;
  /** The protocol range the box speaks (`protocolMin` from 0.46.3). */
  protocol?: number | null;
  protocolMin?: number | null;
  /** K2 0.46.15: how the server names its product (`K2` | `K5`), trimmed;
   *  null when absent (an older server: K2). */
  productName?: string | null;
  /** K2 0.46.15: the server's command name (`k2` | `k5`); null when absent. */
  cliName?: string | null;
  at: number;
}

/** The `/boot-status` protocol this build speaks (K2 0.46.3 contract). */
export const PHONE_PROTOCOL = 1;

/** A `compat` / `public` body (K2 0.46.3): it leaves fields out because
 *  the caller holds no credential the box accepts, not because the box
 *  lacks them. Absent there means "unknown", never "unsupported". */
export function isPartialBootView(view: unknown): boolean {
  return view === "public" || view === "compat";
}

/** Does this box need a newer phone (or an older one)? False while the
 *  range is unknown. */
export function protocolOutOfRange(info: Pick<BootInfo, "protocol" | "protocolMin"> | null): boolean {
  if (!info) return false;
  const max = info.protocol;
  const min = info.protocolMin ?? (typeof max === "number" ? 1 : null);
  if (typeof max !== "number" || typeof min !== "number") return false;
  return PHONE_PROTOCOL < min || PHONE_PROTOCOL > max;
}

const bootInfo = new Map<string, BootInfo>();

// ─── Product names, kept across launches (per saved server id) ───
//
// The boot-status memory above lasts one launch. The names a server gave
// are kept in localStorage too, so a cold start offline (cached chats, a
// server that is down) still names that server's product its own way.
// Keyed by saved server id; dropped when the server is forgotten.

export const SERVER_BRANDS_KEY = "k2.server.brands.v1";

interface SavedBrand {
  productName?: string;
  cliName?: string;
}

let savedBrands: Record<string, SavedBrand> | null = null;

function brands(): Record<string, SavedBrand> {
  if (savedBrands) return savedBrands;
  const out: Record<string, SavedBrand> = {};
  try {
    const raw = localStorage.getItem(SERVER_BRANDS_KEY);
    const j = raw ? (JSON.parse(raw) as unknown) : null;
    if (j && typeof j === "object") {
      for (const [id, v] of Object.entries(j as Record<string, unknown>)) {
        if (!v || typeof v !== "object") continue;
        const r = v as Record<string, unknown>;
        const productName = parseBrandName(r.productName);
        const cliName = parseBrandName(r.cliName);
        if (productName || cliName) {
          out[id] = {
            ...(productName ? { productName } : {}),
            ...(cliName ? { cliName } : {}),
          };
        }
      }
    }
  } catch {
    /* nothing kept */
  }
  savedBrands = out;
  return out;
}

function writeBrands(): void {
  try {
    localStorage.setItem(SERVER_BRANDS_KEY, JSON.stringify(savedBrands ?? {}));
  } catch {
    /* lasts this launch */
  }
}

function keepBrand(serverId: string, productName: string | null, cliName: string | null): void {
  const all = brands();
  const prev = all[serverId];
  if ((prev?.productName ?? null) === productName && (prev?.cliName ?? null) === cliName) return;
  if (!productName && !cliName) delete all[serverId];
  else
    all[serverId] = {
      ...(productName ? { productName } : {}),
      ...(cliName ? { cliName } : {}),
    };
  writeBrands();
}

function forgetBrand(serverId: string): void {
  const all = brands();
  if (!(serverId in all)) return;
  delete all[serverId];
  writeBrands();
}

/** This saved server's product name: its `/boot-status` this launch, else
 *  the one kept from an earlier launch, else DEFAULT_PRODUCT_NAME. */
function productNameFor(serverId: string): string {
  const info = bootInfo.get(serverId);
  if (info && info.productName !== undefined) return info.productName ?? DEFAULT_PRODUCT_NAME;
  return brands()[serverId]?.productName ?? DEFAULT_PRODUCT_NAME;
}

function cliNameFor(serverId: string): string {
  const info = bootInfo.get(serverId);
  if (info && info.cliName !== undefined) return info.cliName ?? DEFAULT_CLI_NAME;
  return brands()[serverId]?.cliName ?? DEFAULT_CLI_NAME;
}

/** A box id as `/boot-status` spells it: 16 hex characters (lowercased). */
export function parseBoxServerId(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim().toLowerCase();
  return /^[0-9a-f]{16}$/.test(t) ? t : null;
}

/** `publicHost` in host-key form (`example.k2.dev`); null when absent or
 *  not a host. */
export function parsePublicHost(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? tryHostKey(v) : null;
}

type BootListener = (savedServerId: string, info: BootInfo) => void;
const bootListeners = new Set<BootListener>();

/** Hear every recorded `/boot-status` (Homes sync learns `serverId`). */
export function onBootInfo(fn: BootListener): () => void {
  bootListeners.add(fn);
  return () => {
    bootListeners.delete(fn);
  };
}

/** Record what a server's `/boot-status` said (the S2 pool calls this on
 *  every check; `ensureBootStatus` does in S1). */
export function noteBootStatus(serverId: string, body: unknown): BootInfo {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const view = typeof b.view === "string" && b.view ? b.view : null;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const parsed: BootInfo = {
    version: typeof b.version === "string" && b.version ? b.version : null,
    features: Array.isArray(b.features)
      ? new Set(b.features.filter((f): f is string => typeof f === "string"))
      : null,
    instanceId: typeof b.instanceId === "string" ? b.instanceId : null,
    phase: typeof b.phase === "string" ? b.phase : null,
    airgap:
      !!b.airgap &&
      typeof b.airgap === "object" &&
      (b.airgap as Record<string, unknown>).enabled === true,
    installKind: typeof b.installKind === "string" ? b.installKind : null,
    serverId: parseBoxServerId(b.serverId),
    publicHost: parsePublicHost(b.publicHost),
    view,
    protocol: num(b.protocol),
    protocolMin: num(b.protocolMin),
    productName: parseBrandName(b.productName),
    cliName: parseBrandName(b.cliName),
    at: Date.now(),
  };
  // K2 0.46.3: a stranger's view (no credential, or one the box no longer
  // accepts) omits fields. Update only what it carries; keep the rest.
  const prev = isPartialBootView(view) ? bootInfo.get(serverId) : undefined;
  const info: BootInfo = { ...parsed };
  if (isPartialBootView(view)) {
    const has = (k: string) => Object.prototype.hasOwnProperty.call(b, k);
    if (!has("version")) info.version = prev?.version ?? null;
    if (!has("features")) info.features = prev?.features ?? null;
    if (!has("airgap")) info.airgap = prev?.airgap ?? false;
    if (!has("installKind")) info.installKind = prev?.installKind ?? null;
    if (!has("serverId")) info.serverId = prev?.serverId ?? null;
    if (!has("publicHost")) info.publicHost = prev?.publicHost ?? null;
    if (!has("productName")) info.productName = prev?.productName ?? brands()[serverId]?.productName ?? null;
    if (!has("cliName")) info.cliName = prev?.cliName ?? brands()[serverId]?.cliName ?? null;
  }
  bootInfo.set(serverId, info);
  keepBrand(serverId, info.productName ?? null, info.cliName ?? null);
  for (const fn of [...bootListeners]) {
    try {
      fn(serverId, info);
    } catch {
      /* a listener never breaks the memory */
    }
  }
  return info;
}

export function bootInfoFor(serverId: string): BootInfo | null {
  return bootInfo.get(serverId) ?? null;
}

/** What a `/boot-status` said, as text (everything but when it was read):
 *  equal for two reads that said the same, so a listener re-renders only
 *  when something changed. */
export function bootInfoSignature(info: BootInfo | null | undefined): string {
  if (!info) return "";
  const { at: _at, features, ...rest } = info;
  return JSON.stringify([rest, features ? [...features].sort() : null]);
}

// ─── Scopes ───

function savedEntry(serverId: string): ServerEntry | null {
  return useServersStore.getState().servers.find((s) => s.id === serverId) ?? null;
}

function makeScope(serverId: string): ServerScope {
  let lastHostKey = "";
  let lastLabel = "";
  const entry = (): ServerEntry => {
    const e = savedEntry(serverId);
    if (!e) throw new ServerRemovedError(serverId, lastLabel);
    lastHostKey = serverHostKey(e);
    lastLabel = e.nickname || hostLabel(e.url);
    return e;
  };
  return {
    id: serverId,
    get hostKey(): string {
      const e = savedEntry(serverId);
      if (e) lastHostKey = serverHostKey(e);
      return lastHostKey;
    },
    get label(): string {
      const e = savedEntry(serverId);
      if (e) lastLabel = e.nickname || hostLabel(e.url);
      return lastLabel || serverId;
    },
    httpBase(): string {
      return entry().url.replace(/\/+$/, "");
    },
    wsBase(): string {
      return entry().url.replace(/\/+$/, "").replace(/^http/i, "ws");
    },
    token(): string {
      entry();
      return useServersStore.getState().tokens[serverId] ?? "";
    },
    username(): string {
      return savedEntry(serverId)?.username ?? "";
    },
    supports(feature: DaemonFeature): boolean {
      return bootInfo.get(serverId)?.features?.has(feature) ?? false;
    },
    version(): string | null {
      return bootInfo.get(serverId)?.version ?? null;
    },
    productName(): string {
      return productNameFor(serverId);
    },
    cliName(): string {
      return cliNameFor(serverId);
    },
  };
}

/** The scope used when no server is saved / active: every base is `""`
 *  (callers answer "Not connected"), no token, no features. */
export const NO_SERVER_SCOPE: ServerScope = {
  id: "",
  hostKey: "",
  label: "",
  httpBase: () => "",
  wsBase: () => "",
  token: () => "",
  username: () => "",
  supports: () => false,
  version: () => null,
  productName: () => DEFAULT_PRODUCT_NAME,
  cliName: () => DEFAULT_CLI_NAME,
};

const scopes = new Map<string, ServerScope>();

/** The scope pinned to one saved server. Same object per id. */
export function scopeFor(serverId: string | null | undefined): ServerScope {
  if (!serverId) return NO_SERVER_SCOPE;
  let scope = scopes.get(serverId);
  if (!scope) {
    scope = makeScope(serverId);
    scopes.set(serverId, scope);
  }
  return scope;
}

/** Compatibility shim (MS5): the active server's scope, resolved NOW. For
 *  classic pages and the active-server stores. Capture once per call. */
export function activeScope(): ServerScope {
  const s = useServersStore.getState();
  return scopeFor(s.servers.find((x) => x.id === s.activeServerId)?.id);
}

/** `<serverId>|<key>` — the per-server storage / memory key (MS8 as
 *  amended by MA2). A path or id alone is never an identity across servers. */
export function scopedKey(scope: Pick<ServerScope, "id">, key: string): string {
  return `${scope.id}|${key}`;
}

// ─── Per-server module memory ───

/** A module-level memory with one slot per server id (MA6). The slot is
 *  dropped automatically when that server is removed or re-keyed (MS3). */
export interface ServerMemory<T> {
  get(serverId: string): T;
  peek(serverId: string): T | undefined;
  delete(serverId: string): void;
  clear(): void;
}

export function serverMemory<T>(init: () => T): ServerMemory<T> {
  const slots = new Map<string, T>();
  onServerForget((id) => slots.delete(id));
  return {
    get(serverId) {
      let v = slots.get(serverId);
      if (v === undefined) {
        v = init();
        slots.set(serverId, v);
      }
      return v;
    },
    peek: (serverId) => slots.get(serverId),
    delete: (serverId) => void slots.delete(serverId),
    clear: () => slots.clear(),
  };
}

// ─── /boot-status ───

const BOOT_TIMEOUT_MS = 4000;
/** Re-read at most this often from `ensureBootStatus` (the S2 pool owns
 *  the real cadence). */
export const BOOT_STATUS_MAX_AGE_MS = 5 * 60_000;

const bootInflight = new Map<string, Promise<BootInfo | null>>();

/** The scope's token, or "" (signed out, removed). */
function tokenOf(scope: ServerScope): string {
  try {
    return scope.token();
  } catch {
    return "";
  }
}

/** K2 0.46.3: re-check a login at most this often per server when the
 *  box answered a token-bearing `/boot-status` with a stranger's view. */
export const BOOT_STALE_RECHECK_MS = 5 * 60_000;
const staleRecheckAt = new Map<string, number>();

/** Per server, the token whose stranger's view is EXPLAINED: whoami said
 *  `mustChangePassword` (K2 0.46.3 answers such a session compat until the
 *  password changes). No re-checks for it; a new token (sign-in, password
 *  change) or a `full` answer ends it. */
const mustChangeToken = new Map<string, string>();

/** Token sent, `view` not `full`: the box may no longer accept this login
 *  (e.g. sessions wiped by a restart). One whoami (never "offline"):
 *    - `mustChangePassword: true` → explained; the pool's change-password
 *      row stays, no more re-checks for this token;
 *    - a stale-session rejection → the re-login path (revive, background:
 *      whoami twice; a dead token is kept and the server marked
 *      signin-required, MA22);
 *    - anything else → nothing until the next window. */
function noteStaleSession(serverId: string, token: string): void {
  if (mustChangeToken.get(serverId) === token) return;
  const now = Date.now();
  const last = staleRecheckAt.get(serverId);
  if (last !== undefined && now - last < BOOT_STALE_RECHECK_MS) return;
  if (useServersStore.getState().recovery[serverId] === "signin-required") return;
  staleRecheckAt.set(serverId, now);
  void (async () => {
    const res = await scopedFetch(scopeFor(serverId), "/cli/auth/whoami", {
      revive: false,
      timeoutMs: BOOT_WHOAMI_TIMEOUT_MS,
    });
    if (isPossibleAuthFailure(res.status, res.text)) {
      await reviveServerSession(serverId, { background: true });
      return;
    }
    if (!res.ok) return;
    let body: unknown = null;
    try {
      body = JSON.parse(res.text);
    } catch {
      return;
    }
    if (body && typeof body === "object" && (body as Record<string, unknown>).mustChangePassword === true) {
      mustChangeToken.set(serverId, token);
    }
  })().catch(() => {});
}

const BOOT_WHOAMI_TIMEOUT_MS = 8000;

/** whoami said this server's `token` must change its password. */
export function mustChangeHeld(serverId: string, token: string): boolean {
  return !!token && mustChangeToken.get(serverId) === token;
}

/** "Set your new password" finished on this server: forget the explained
 *  must-change token and the re-check throttle, so the new session starts
 *  clean. */
export function clearMustChange(serverId: string): void {
  mustChangeToken.delete(serverId);
  staleRecheckAt.delete(serverId);
}

/** Tests: forget the stale-login re-check throttle. */
export function __resetBootStaleForTests(): void {
  staleRecheckAt.clear();
  mustChangeToken.clear();
}

/** `GET /boot-status`. K2 0.46.3: with the server's token as Bearer when
 *  one is held (the box answers its `full` view), retried once without it
 *  on a 401/403 (≤0.46.2 with a must-change-password session). */
async function getBootStatus(base: string, token = "", serverId = ""): Promise<unknown | null> {
  const fetchOnce = (bearer: string) =>
    Promise.race([
      tauriFetch(
        `${base}/boot-status`,
        bearer ? { method: "GET", headers: { Authorization: `Bearer ${bearer}` } } : { method: "GET" }
      ),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("boot-status timed out")), BOOT_TIMEOUT_MS)
      ),
    ]);
  const once = async () => {
    let res = await fetchOnce(token);
    let sent = !!token;
    if (sent && (res.status === 401 || res.status === 403)) {
      res = await fetchOnce("");
      sent = false;
    }
    if (!res.ok) return null;
    const body = (await res.json()) as unknown;
    const view =
      body && typeof body === "object" ? (body as Record<string, unknown>).view : undefined;
    if (sent && serverId && typeof view === "string") {
      if (view !== "full") noteStaleSession(serverId, token);
      else mustChangeToken.delete(serverId);
    }
    return body;
  };
  try {
    return await once();
  } catch (err) {
    // MA11: one immediate retry on a connection error only (a timeout is
    // not retried).
    if (!isConnectionLevelError(err)) return null;
    try {
      return await once();
    } catch {
      return null;
    }
  }
}

/** The raw `GET /boot-status` body on `scope` (Bearer when a token is
 *  held; 4 s, one retry on a network error only), or null when
 *  unreachable / non-2xx / removed. NOT recorded: the S2 pool reads it to tell offline from live
 *  (`refreshBootStatus` keeps the last good answer on a failure). */
export async function readBootStatus(scope: ServerScope): Promise<unknown | null> {
  if (!scope.id) return null;
  let base: string;
  try {
    base = scope.httpBase();
  } catch {
    return null;
  }
  if (!base) return null;
  // Speed PRD A1: callers at the same moment (the pool's recheck and the
  // room's foreground check) share one request.
  const key = `${scope.id}|${base}|${tokenOf(scope)}`;
  const running = bootReads.get(key);
  if (running) return running;
  const p = getBootStatus(base, tokenOf(scope), scope.id).finally(() => bootReads.delete(key));
  bootReads.set(key, p);
  return p;
}

const bootReads = new Map<string, Promise<unknown | null>>();

/** `GET /boot-status` on `scope` (Bearer when held; 4 s, one retry on a
 *  network error), recorded in the feature memory. Single-flight per server. A
 *  failure keeps what was known. */
export function refreshBootStatus(scope: ServerScope): Promise<BootInfo | null> {
  if (!scope.id) return Promise.resolve(null);
  const running = bootInflight.get(scope.id);
  if (running) return running;
  const p = (async () => {
    let base: string;
    try {
      base = scope.httpBase();
    } catch {
      return null;
    }
    if (!base) return null;
    const body = await getBootStatus(base, tokenOf(scope), scope.id);
    if (body === null) return bootInfo.get(scope.id) ?? null;
    // The server may have been removed or re-keyed while we waited.
    if (!savedEntry(scope.id)) return null;
    return noteBootStatus(scope.id, body);
  })().finally(() => bootInflight.delete(scope.id));
  bootInflight.set(scope.id, p);
  return p;
}

/** The known boot info when fresh, else one `refreshBootStatus`. */
export function ensureBootStatus(
  scope: ServerScope,
  maxAgeMs = BOOT_STATUS_MAX_AGE_MS
): Promise<BootInfo | null> {
  const known = bootInfo.get(scope.id);
  if (known && Date.now() - known.at < maxAgeMs) return Promise.resolve(known);
  return refreshBootStatus(scope);
}

// ─── Version compare (verb rules, MA15) ───

/** `a >= b` for dotted versions (`0.44.4`, `v0.45.3-dev`). Unparseable → false. */
export function versionAtLeast(a: string | null, b: string): boolean {
  if (!a) return false;
  const parse = (v: string) => {
    const m = /(\d+)\.(\d+)\.(\d+)/.exec(v);
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
  };
  const x = parse(a);
  const y = parse(b);
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) {
    if (x[i] !== y[i]) return x[i] > y[i];
  }
  return true;
}

onServerForget((id, reason) => {
  bootInfo.delete(id);
  bootInflight.delete(id);
  staleRecheckAt.delete(id);
  mustChangeToken.delete(id);
  forgetBrand(id);
  if (reason === "removed") scopes.delete(id);
});

/** Tests only: a new launch — this launch's boot-status memory and the
 *  in-memory copy of the kept product names go; localStorage stays. */
export function __relaunchForTests(): void {
  bootInfo.clear();
  savedBrands = null;
}

/** Tests only. */
export function __resetScopesForTests(): void {
  scopes.clear();
  bootInfo.clear();
  savedBrands = null;
  try {
    localStorage.removeItem(SERVER_BRANDS_KEY);
  } catch {
    /* no storage */
  }
  staleRecheckAt.clear();
  mustChangeToken.clear();
  bootInflight.clear();
}

/** K2 0.46.3 permission cards: this server serves the rich card doc to a
 *  client that sends `cards=2` (Thread reads, catch-up, sockets). */
export function permissionCardsOn(scope: ServerScope): boolean {
  return !!scope.id && scope.supports("permission-cards-v1");
}

/** K2 0.46.19/20 permission card tiers: this server serves `cards=3`. */
export function permissionCardTiersOn(scope: ServerScope): boolean {
  return !!scope.id && scope.supports(FEATURE_PERMISSION_CARD_TIERS);
}

/** Are the server's card tiers on (`card-tiers-v1`)? Unknown / removed →
 *  false. */
export function cardTiersOn(scope: ServerScope): boolean {
  try {
    return !!scope.id && scope.supports(FEATURE_CARD_TIERS);
  } catch {
    return false;
  }
}

/** Is the server's permission cards switch on (`permission-cards-v1`, listed
 *  only while it is)? Unknown / removed → false. */
export function permissionCardsSwitchOn(scope: ServerScope): boolean {
  try {
    return !!scope.id && scope.supports("permission-cards-v1");
  } catch {
    return false;
  }
}

/** Does `scope`'s server take agent switch writes from a phone? Unknown /
 *  removed → false (read-only). */
export function agentAccessWriteOn(scope: ServerScope): boolean {
  try {
    return !!scope.id && scope.supports(FEATURE_AGENT_ACCESS_WRITE);
  } catch {
    return false;
  }
}

/** Is the server's Admin Agents switch on (`admin-agents-v1`)? Unknown /
 *  removed → false. */
export function adminAgentsOn(scope: ServerScope): boolean {
  try {
    return !!scope.id && scope.supports(FEATURE_ADMIN_AGENTS);
  } catch {
    return false;
  }
}

/** Can this server have Admin Agents (the switch on, or able to be)? */
export function adminAgentsAvailable(scope: ServerScope): boolean {
  try {
    return !!scope.id && (scope.supports(FEATURE_ADMIN_AGENTS) || scope.supports(FEATURE_ADMIN_AGENT_SETUP));
  } catch {
    return false;
  }
}

/** Does `scope`'s server turn switches ON from a phone with a signed
 *  approval? Needs the write capability too. Unknown / removed → false. */
export function agentAccessSignedOnOn(scope: ServerScope): boolean {
  try {
    return (
      !!scope.id && scope.supports(FEATURE_AGENT_ACCESS_WRITE) && scope.supports(FEATURE_AGENT_ACCESS_SIGNED_ON)
    );
  } catch {
    return false;
  }
}

/** Does `scope`'s server take a Postal friend's code from a phone?
 *  Unknown / removed → false. */
export function postalOn(scope: ServerScope): boolean {
  try {
    return !!scope.id && scope.supports(FEATURE_POSTAL);
  } catch {
    return false;
  }
}

/** The `cards` opt-in for Thread reads, catch-up and sockets: 3 on a
 *  server listing the tiers capability, 2 on one listing only permission
 *  cards, else null (nothing sent). */
export function permissionCardsParam(scope: ServerScope): 3 | 2 | null {
  if (permissionCardTiersOn(scope)) return 3;
  return permissionCardsOn(scope) ? 2 : null;
}
