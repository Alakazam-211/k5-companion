// Theme preview fixtures: one saved server, a handful of agents, one open
// Thread. Everything goes straight into the stores (as the component tests
// do); the stubbed network never answers, so nothing replaces it.
// Names are made up: never a real fleet.

import permissionPending from "../test/fixtures/permission-cards-0463/approver-click__pending__cards2.json";
import permissionApproved from "../test/fixtures/permission-cards-0463/approver-click__approved__cards2.json";
import permissionDenied from "../test/fixtures/permission-cards-0463/approver-click__denied__cards2.json";
import permissionExpired from "../test/fixtures/permission-cards-0463/approver-click__expired__cards2.json";
import { DELIVERY_NOTICES, SYSTEM_AUTHOR } from "../zen/systemNotice.fixtures";
import { serverHostKey, useServersStore, type ServerEntry } from "../stores/servers";
import { HOMES_LAST_SELECTED_KEY, HOMES_STORAGE_KEY, LIST_TAB_KEY, homeAddress, useHomesStore } from "../zen/homes";
import { noteBootStatus } from "../api/scope";
import { useGroupsSheet } from "../zen/groups/groupsSheetStore";
import { groupRowId, useZenStore } from "../zen/zenStore";
import { useMultiServerPrefs } from "../zen/multi/prefs";
import { useUnreadStore } from "../zen/unreadStore";
import { unreadKey, type UnreadEntry } from "../zen/unread";
import { lastAtKey } from "../zen/lastAtFetch";
import { composerDraftKey, useComposerDrafts } from "../zen/composerDrafts";
import { normaliseThreadItem, type ThreadMessage } from "../zen/threadModel";
import type { ThreadItem } from "../api/client";
import type { StubAgent } from "../zen/stubData";
import type { ServerProject } from "../zen/serverPins";
import type { RowLast } from "../zen/rowPreview";
import { useHomeGridStore } from "../zen/homeGrid";
import { seedHomeChatServer } from "../zen/homeChat/homeChatRowsStore";
import type { HomeChatGate } from "../api/homeChat";
import {
  NO_HOME_CHAT_FLAGS,
  homeChatNoChatLine,
  type HomeChatChannel,
  type HomeChatFlags,
  type HomeChatPerson,
  type HomeChatSummaryRow,
} from "../api/homeChatPure";
import { CHANNEL_CONV, seedHomeChat } from "./homeChatFixtures";
import { useHomeChatNotify } from "../zen/homeChat/homeChatNotify";
import { convKey } from "../zen/homeChat/homeChatModel";
import type { StashItem } from "../zen/stash/stashModel";
import { markdownCases } from "./markdownCases";

export const SERVER_ID = "preview";
const SERVER: ServerEntry = {
  id: SERVER_ID,
  nickname: "Studio",
  url: "https://studio.preview.invalid",
  username: "sam",
  rememberPassword: false,
};

type Agent = StubAgent & { id: string };

function agent(handle: string, name: string, color: string): Agent {
  const path = `/Users/sam/${handle}`;
  return { id: path, name, initial: name[0], path, addr: handle, kind: "agent", color, enabled: true, live: true };
}

const ASPEN = agent("aspen", "Aspen", "#5e5ce6");
const BUILDER = agent("builder", "Builder", "#30b0c7");
const SCRIBE = agent("scribe", "Scribe", "#ff9f0a");
const LEDGER = agent("ledger", "Ledger", "#34c759");
const ATLAS = agent("atlas", "Atlas", "#bf5af2");
const QUILL = agent("quill", "Quill", "#ff375f");
const HARBOR = agent("harbor", "Harbor", "#64d2ff");
const RELAY = agent("relay", "Relay", "#ac8e68");
const LAUNCH: Agent = {
  id: groupRowId("launch"),
  name: "Launch",
  initial: "L",
  kind: "group",
  groupId: "launch",
  memberCount: 3,
  addr: null,
  color: "#0a84ff",
};

/** `many=1`: 40 rows on Home and 100 messages in the Thread, for timing. */
const MANY = typeof location !== "undefined" && new URLSearchParams(location.search).get("many") === "1";
/** `unread=<n>`: Builder's, so Back's count in the open Thread. */
const UNREAD = (typeof location !== "undefined" && Number(new URLSearchParams(location.search).get("unread"))) || 3;
const CARDS = typeof location !== "undefined" && new URLSearchParams(location.search).get("cards") === "1";
const EXTRA: Agent[] = MANY ? Array.from({ length: 34 }, (_, i) => agent(`extra${i}`, `Agent ${i + 1}`, ["#5e5ce6", "#30b0c7", "#ff9f0a", "#34c759"][i % 4])) : [];

/** `logo=1`: agents with a logo that has see-through parts, right to the
 *  edge, and one whose link is dead. */
const LOGO =
  "data:image/png;base64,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";
if (typeof location !== "undefined" && new URLSearchParams(location.search).get("logo") === "1") {
  for (const a of [ASPEN, BUILDER, LEDGER, QUILL]) a.iconUrl = LOGO;
  SCRIBE.iconUrl = "data:image/png;base64,AAAA";
}

const AGENTS: Agent[] = [ASPEN, BUILDER, SCRIBE, LEDGER, ATLAS, QUILL, HARBOR, RELAY, LAUNCH, ...EXTRA];

/** A thread repeated to 100 messages, its newest kept last. */
function repeated<T extends { id: string; seq?: number | null }>(one: T[]): T[] {
  const out: T[] = [];
  for (let round = 0; out.length < 100; round++) for (const m of one) out.push({ ...m, id: `${m.id}-r${round}`, seq: out.length + 1 });
  return out.slice(0, 100);
}

const PROJECTS: ServerProject[] = AGENTS.filter((a) => a.kind === "agent").map((a, i) => ({
  id: `p-${a.addr}`,
  name: a.name,
  path: a.path ?? null,
  handle: a.addr ?? null,
  pinned: a === ASPEN || a === SCRIBE || a === ATLAS,
  tabOrder: i,
  focusGroupId: null,
}));

const MIN = 60_000;

/** Line two of each row: its Thread's newest message. */
function lasts(now: number): Record<string, RowLast> {
  const row = (ago: number, text: string, mine = false): RowLast => ({
    at: now - ago * MIN,
    seq: 10,
    mine,
    kind: "text",
    text,
  });
  return {
    [lastAtKey(SERVER_ID, "thread", "aspen")]: row(1, "Which accent should Dusk default to?"),
    [lastAtKey(SERVER_ID, "thread", "builder")]: row(6, "Build **202611150912** is up on TestFlight."),
    [lastAtKey(SERVER_ID, "thread", "scribe")]: row(12, "Looking into the keyboard drag lag.", true),
    [lastAtKey(SERVER_ID, "thread", "ledger")]: row(40, "Approve the invoice run for November?"),
    [lastAtKey(SERVER_ID, "thread", "atlas")]: row(180, "Mapped every `--color-*` use in src/zen."),
    [lastAtKey(SERVER_ID, "thread", "quill")]: row(60 * 26, "Release notes drafted.", true),
    [lastAtKey(SERVER_ID, "thread", "harbor")]: row(60 * 30, "Pushed the [deploy checklist](https://example.invalid) to the wiki."),
    [lastAtKey(SERVER_ID, "thread", "relay")]: row(60 * 72, "No new tickets since Tuesday."),
    [lastAtKey(SERVER_ID, "group", "launch")]: row(90, "Builder: green across the board."),
  };
}

function entry(conv: string, over: Partial<UnreadEntry>): UnreadEntry {
  return {
    kind: "thread",
    id: conv,
    projectId: null,
    lastReadSeq: 0,
    lastSeq: 10,
    unread: 0,
    waiting: 0,
    muted: false,
    mutedUntil: null,
    ...over,
  };
}

const msg = (seq: number, text: string, over: Partial<ThreadMessage> = {}): ThreadMessage => ({
  id: `m${seq}`,
  seq,
  text,
  from: "aspen",
  at: Math.floor(Date.now() / 1000) - (20 - seq) * 60,
  mine: false,
  kind: "text",
  choice: null,
  ...over,
});

const LONG = [
  "Here's the plan for the palette switch:",
  "",
  "1. **Obsidian** stays exactly as today.",
  "2. **Veil** flips every surface to light; glass gets a white frost.",
  "3. **Dusk** keeps the dark grounds with a warm gold accent.",
  "",
  "The one call every component makes:",
  "",
  "```ts",
  'applyTheme("veil", null);',
  'document.documentElement.dataset.scheme; // "light"',
  "```",
  "",
  "The full color map is in [the conversion guide](https://github.com/Alakazam-211/k5-companion/blob/main/docs/glass-palettes-conversion.md).",
].join("\n");

export function threadFixture(): ThreadMessage[] {
  return [
    msg(1, "Morning! The palette tokens are stamped on `<html>`. Want me to start converting the Thread?"),
    msg(2, "Yes please. Keep Obsidian looking the same as today.", { mine: true, from: "sam" }),
    msg(3, LONG),
    msg(4, "", { choice: { prompt: "Ship the palette build to TestFlight?", options: ["Ship it", "Wait"], answer: "Ship it" } }),
    msg(5, "↩ #3 aspen:\n> Here's the plan for the palette switch:\n\nLooks right. Do the jump pill too.", {
      mine: true,
      from: "sam",
    }),
    msg(6, "", {
      choice: { prompt: "Which accent should Dusk default to?", options: ["Gold", "Blue", "Pink"], answer: null },
    }),
  ];
}

/** `cards=1`: the buttons a chat repeats: a permission card waiting for you,
 *  and K2's notice with Send again (the app's own golden samples). */
export function cardsFixture(): ThreadMessage[] {
  const now = Math.floor(Date.now() / 1000);
  const ask = structuredClone(permissionPending) as { choice: { expiresAt: number; action: { view: { expiresAt: number } } } };
  ask.choice.expiresAt = ask.choice.action.view.expiresAt = now + 86_400;
  const items = [{ collection: "thread", seq: 2, doc: { ...ask, seq: 2, created_at: now - 300 } }, DELIVERY_NOTICES.neverReadIn] as unknown as ThreadItem[];
  const [card, notice] = items.map((i) => normaliseThreadItem(i, "sam")!);
  return [
    msg(1, "The tests pass here. They take 40 minutes, so I'd like to run them on another machine."),
    card,
    msg(3, "Got tokens back.", { mine: true, from: "sam" }),
    { ...notice, seq: 4, at: now - 120 },
  ];
}

/** Unix seconds, `back` days ago at `h:m` on this machine's clock. */
function clockAt(back: number, h: number, m: number): number {
  const d = new Date();
  d.setDate(d.getDate() - back);
  d.setHours(h, m, 0, 0);
  return Math.floor(d.getTime() / 1000);
}

/** `system=notices`: K2's notices with their times: one from last week, one
 *  from yesterday, a group from yesterday across noon, a group from today, a
 *  long one, one waiting on the person, one sent again. */
export function noticesFixture(): ThreadMessage[] {
  let seq = 0;
  const say = (at: number, text: string, mine = false) => msg(++seq, text, { at, ...(mine ? { mine, from: "sam" } : null) });
  const tell = (at: number | null, body: string, systemNotice: Record<string, unknown>): ThreadMessage => {
    const id = `sys${++seq}`;
    const doc = { id, kind: "text", from: "k2", to: "aspen", body, created_at: at, author: { ...SYSTEM_AUTHOR }, systemNotice };
    return normaliseThreadItem({ collection: "thread", seq, id, doc } as unknown as ThreadItem, "sam")!;
  };
  const job = (at: number, name: string, verb = "added") =>
    tell(at, `K5: job **${name}** ${verb} by this workspace's agent: every hour, runs \`scripts/${name}.sh\`.`, { kind: "info", code: `job.${verb}` });
  const again = { id: "resend", label: "Send again", route: "/cli/thread/resend", body: { thread: "aspen", doc: "m1" } };
  return [
    tell(clockAt(9, 13, 4), "K5: job **backup-photos** removed by this workspace's agent.", { kind: "info", code: "job.removed" }),
    say(clockAt(1, 8, 50), "Please set up the nightly jobs.", true),
    tell(clockAt(1, 8, 58), "K5: this session now runs on a different model.", { kind: "info", code: "session.model_switched" }),
    job(clockAt(1, 10, 40), "collect-hosts"),
    job(clockAt(1, 11, 55), "collect-disks"),
    job(clockAt(1, 12, 45), "collect-logs"),
    say(clockAt(1, 12, 46), "Started with the collectors. The rest follows today."),
    job(clockAt(0, 9, 10), "backup-db"),
    job(clockAt(0, 9, 34), "sync-prices"),
    job(clockAt(0, 10, 2), "rotate-logs", "changed"),
    job(clockAt(0, 10, 45), "warm-cache"),
    say(clockAt(0, 10, 46), "All four are scheduled."),
    tell(
      clockAt(0, 11, 20),
      "K5: alpha added the test guest **qa-1** to App **orders** (role tester, for 2 hours). It signs in only through the App's gateway link and ends on its own.",
      { kind: "info", code: "app.test_guest_added" }
    ),
    tell(clockAt(0, 11, 32), "K5: aspen didn't take the message \"Got tokens back.\" Check its terminal, then send the message again.", {
      kind: "delivery",
      code: "delivery.not_taken.never_read_in",
      actions: [{ ...again, doneAt: clockAt(0, 11, 36), doneBy: { kind: "user", login: "beta" } }, { id: "open_terminal", label: "Open its terminal", workspace: "aspen" }],
    }),
    tell(clockAt(0, 11, 48), "K5: Aspen needs you: it asks you to sign in. Open its terminal to answer.", {
      kind: "action",
      code: "agent.needs_you",
      actions: [{ id: "open_terminal", label: "Open its terminal", workspace: "aspen" }],
    }),
    tell(null, "K5: a notice with no time shows none.", { kind: "info", code: "session.model_switched" }),
  ];
}

/** `system=cards`: settled cards, each saying when. */
export function settledCardsFixture(): ThreadMessage[] {
  let seq = 0;
  const put = (asked: number, doc: Record<string, unknown>): ThreadMessage => {
    const id = `card${++seq}`;
    return normaliseThreadItem({ collection: "thread", seq, id, doc: { from: "aspen", ...doc, id, seq, created_at: asked } } as unknown as ThreadItem, "sam")!;
  };
  const permission = (from: unknown, asked: number, at: number) => {
    const doc = structuredClone(from) as { choice: { answeredAt: number; action: { view: { answer?: { at: number } | null } } } };
    doc.choice.answeredAt = at;
    if (doc.choice.action.view.answer) doc.choice.action.view.answer.at = at;
    return put(asked, doc as unknown as Record<string, unknown>);
  };
  const choice = (asked: number, prompt: string, over: Record<string, unknown>) =>
    put(asked, { kind: "choice", choice: { prompt, options: ["Ship it", "Wait"], ...over } });
  const secret = (asked: number, name: string, over: Record<string, unknown>) =>
    put(asked, { kind: "secret", secret: { name, status: "set", scope: "workspace", hosts: [], delivery: "fetch", ...over } });
  return [
    permission(permissionApproved, clockAt(9, 15, 50), clockAt(9, 16, 5)),
    permission(permissionDenied, clockAt(1, 13, 0), clockAt(1, 13, 4)),
    permission(permissionExpired, clockAt(1, 13, 10), clockAt(0, 7, 10)),
    choice(clockAt(1, 18, 0), "Ship the palette build?", { status: "answered", answer: "Ship it", answeredBy: { kind: "user", login: "beta" }, answeredAt: clockAt(1, 18, 2) }),
    choice(clockAt(0, 9, 0), "Ship the second build?", {
      status: "voided",
      closedAs: "dismissed",
      closeReason: "Not before the review.",
      answeredBy: { kind: "user", login: "beta" },
      answeredAt: clockAt(0, 9, 30),
    }),
    secret(clockAt(1, 14, 0), "STRIPE_KEY", { ref: "k2v://ws/aspen/STRIPE_KEY", answeredBy: { kind: "user", login: "sam" }, answeredAt: clockAt(1, 14, 6) }),
    secret(clockAt(0, 10, 0), "MAIL_KEY", { status: "voided", closedAs: "withdrawn", answeredAt: clockAt(0, 10, 12) }),
    put(clockAt(0, 11, 0), {
      kind: "approval",
      approval: { requestId: "ap_00000000000000a1", status: "approved", requestedBy: "aspen", device: "iPhone", answeredVia: "phone", answeredAt: clockAt(0, 11, 3) },
    }),
  ];
}

/** `delivery=<name>`: an own message still on its way to the agent
 *  (`thread-delivery-state-v1`): each state on the newest message, all of
 *  them mid-chat, three waiting in a row, one after a read message, a state
 *  this app doesn't know, and words long enough to wrap. */
export type DeliveryPreview = "held" | "turn" | "reason" | "inbox" | "failed" | "mid" | "three" | "afterread" | "unknown" | "wrap";

export function deliveryFixture(name: string): ThreadMessage[] {
  const me = (seq: number, text: string, state?: string, reason?: string): ThreadMessage =>
    msg(seq, text, {
      mine: true,
      from: "sam",
      ...(state ? { delivery: { state, since: Date.now() - (20 - seq) * MIN, ...(reason ? { reason } : null) } } : null),
    });
  const asks = msg(6, "One question before I ship it: which accent should Dusk default to? It's open in my terminal.");
  const lead = [
    msg(1, "The palette build is ready. I left the jump pill for last."),
    me(2, "Great, thanks. Send me the link when it's up."),
    msg(3, "Will do."),
    me(5, "And check Veil's glass on a light photo."),
    asks,
  ];
  if (name === "mid") {
    return [
      msg(1, "The palette build is ready. I left the jump pill for last."),
      me(2, "Put it on the second phone too.", "failed"),
      msg(3, "Starting the light pass now."),
      me(5, "Check Veil's glass on a light photo.", "in_inbox"),
      asks,
      me(8, "Gold, please.", "held_at_prompt"),
      msg(11, "I'd pick gold too.", { from: "ana", delivery: { state: "held_at_prompt", since: Date.now() - 9 * MIN } }),
      me(14, "Then go ahead.", "held_at_prompt"),
    ];
  }
  if (name === "reason") {
    return [
      ...lead.slice(0, 3),
      me(5, "And check Veil's glass on a light photo.", "in_inbox", "The agent was closed for a day."),
      asks,
      me(12, "Gold, please.", "failed", "The agent's AI tool isn't signed in."),
      me(13, "Are you there?", "failed", "The agent's workspace is on a computer that has been off since Tuesday, so there was nobody to give the message to. Turn it on and send the message again, or ask another agent."),
    ];
  }
  if (name === "three") {
    return [
      ...lead,
      me(10, "Gold, please.", "held_at_prompt"),
      me(11, "And keep the dark grounds.", "held_at_prompt"),
      me(12, "Ship it once that's in.", "held_at_prompt"),
    ];
  }
  const state = name === "inbox" ? "in_inbox" : name === "failed" ? "failed" : name === "turn" ? "held_in_turn" : name === "unknown" ? "on_the_moon" : "held_at_prompt";
  // `afterread`: "Read" stays on the message the agent did pick up.
  if (name === "afterread") return [...lead.slice(0, 3), me(5, "And check Veil's glass on a light photo."), asks, me(12, "Gold, please.", state)];
  return [...lead, me(12, name === "wrap" ? "Gold." : "Gold, please. Ship it once that's in.", state)];
}

/** `md=lists|breaks|boxes`: the markdown cases (markdownCases.ts), one per
 *  message; `mine=1` puts the lists and breaks in your own bubble. */
export function markdownFixture(name: string, mine: boolean): ThreadMessage[] {
  return markdownCases(name).map((c, i) =>
    (c.mine ?? mine) ? msg(i + 1, c.text, { mine: true, from: "sam" }) : msg(i + 1, c.text)
  );
}

const markdownPreview = typeof location === "undefined" ? null : new URLSearchParams(location.search).get("md");
const markdownMine = typeof location !== "undefined" && new URLSearchParams(location.search).get("mine") === "1";
const systemPreview = typeof location === "undefined" ? null : new URLSearchParams(location.search).get("system");
const deliveryPreview = typeof location === "undefined" ? null : new URLSearchParams(location.search).get("delivery");

export type PreviewScreen =
  | "thread"
  | "home"
  | "settings"
  | "themes"
  /** A DM (Maya): reactions, a reply and its chip, typing, a missed call. */
  | "home-chat"
  /** A channel (#design): names over runs, three people typing. */
  | "home-chat-channel"
  /** The DM with a bubble's hold menu open (quick emoji on top). */
  | "home-chat-menu"
  /** The channel's members sheet. */
  | "home-chat-members"
  /** Home groups (the group bar) and the Groups sheet on Errands. */
  | "home-groups"
  | "home-groups-sheet"
  /** People and channel rows on Home (a pinned person, badges, a greyed
   *  row from a Mac server), a person's hold menu, "Same person?". */
  | "home-people"
  | "home-people-menu"
  | "home-same-person"
  /** Add to Home on People, Channels, and the New channel form. */
  | "add-to-home"
  | "add-to-home-channels"
  | "add-to-home-new";

/** The people and channel ROWS screens (Home list, Add to Home). */
export const HOME_ROWS_SCREENS: readonly PreviewScreen[] = [
  "home-people",
  "home-people-menu",
  "home-same-person",
  "add-to-home",
  "add-to-home-channels",
  "add-to-home-new",
];

export const PREVIEW_SCREENS: readonly PreviewScreen[] = [
  "thread",
  "home",
  "settings",
  "themes",
  "home-chat",
  "home-chat-channel",
  "home-chat-menu",
  "home-chat-members",
  "home-groups",
  "home-groups-sheet",
  ...HOME_ROWS_SCREENS,
];

/** The Home chat screens: which conversation they open. */
export function homeChatKindOf(screen: PreviewScreen): "dm" | "channel" | null {
  if (screen === "home-chat" || screen === "home-chat-menu") return "dm";
  if (screen === "home-chat-channel" || screen === "home-chat-members") return "channel";
  return null;
}

/** A second saved server, signed in, whose chat is off (a Mac server): its
 *  rows grey and its picker sections say why. */
export const PARITY_ID = "preview-parity";
const PARITY: ServerEntry = {
  id: PARITY_ID,
  nickname: "Parity",
  url: "https://parity.preview.invalid",
  username: "sam",
  rememberPassword: false,
};

const ALL_FLAGS: HomeChatFlags = {
  channelMemberAddRemove: true,
  channelMembersCanLeave: true,
  httpTyping: true,
  readStateUnreadCount: true,
  memberChannelsLevelOnly: true,
  agentsDmWithBoxPeople: true,
  callCancel: true,
};

const PEOPLE: HomeChatPerson[] = [
  { ext: "k2:connect:ana", username: "ana", displayName: "Ana Ruiz", picture: null, role: "admin", ready: true, memberId: "77" },
  { ext: "k2:connect:ben", username: "ben", displayName: "Ben Okafor", picture: null, role: "member", ready: true, memberId: "78" },
  { ext: "k2:connect:chloe", username: "chloe", displayName: "Chloé Martin", picture: null, role: "member", ready: true, memberId: "79" },
  { ext: "k2:connect:dev", username: "dev", displayName: "Dev Patel", picture: null, role: "voice_chat", ready: false, memberId: null },
  { ext: "k2:owner", username: "owner", displayName: "Rosa Lind", picture: null, role: "owner", ready: true, memberId: "1" },
];

const CHANNELS: HomeChatChannel[] = [
  { conv: "501", name: "general", open: true, inviteOnly: false, archived: false, home: false, allowAgents: false },
  { conv: "502", name: "design-crit", open: false, inviteOnly: true, archived: false, home: true, allowAgents: false },
  { conv: "503", name: "launch-room", open: false, inviteOnly: true, archived: false, home: true, allowAgents: false },
  { conv: "504", name: "random", open: true, inviteOnly: false, archived: false, home: false, allowAgents: false },
];

/** People and channels on Home: the Studio group with agents, people and
 *  channels (a pinned person in the grid, badges, a greyed row from a Mac
 *  server), the Home chat state of both servers, and the extras each
 *  screen opens. Once, before the first render. */
export function seedHomeRows(screen: PreviewScreen): void {
  try {
    localStorage.removeItem(HOMES_STORAGE_KEY);
    localStorage.removeItem(HOMES_LAST_SELECTED_KEY);
    localStorage.setItem(LIST_TAB_KEY, "home");
  } catch {
    /* in-memory only */
  }
  useHomesStore.getState().reload();
  useHomesStore.getState().ensureSeeded();
  const s = () => useHomesStore.getState();
  const host = serverHostKey(SERVER);
  const parity = serverHostKey(PARITY);
  const launch = s().selectedId;
  s().renameGroup(launch, "Launch");
  s().setHomeIcon(launch, "rocket");
  const agentRow = (a: Agent) => ({ address: homeAddress(a.addr as string, host), workspaceId: null, label: a.name });
  const person = (ext: string, label: string, h = host) => ({ kind: "person" as const, address: homeAddress(ext, h), workspaceId: null, label });
  const channel = (conv: string, label: string) => ({ kind: "channel" as const, address: homeAddress(conv, host), workspaceId: null, label });
  s().addRow(launch, person("k2:connect:ana", "Ana Ruiz"));
  s().addRow(launch, agentRow(QUILL));
  s().addRow(launch, agentRow(ATLAS));
  s().addRow(launch, person("k2:connect:ben", "Ben Okafor"));
  s().addRow(launch, channel("501", "general"));
  s().addRow(launch, channel("502", "design-crit"));
  s().addRow(launch, person("k2:connect:mia", "Mia Chen", parity));
  s().pinRow(launch, homeAddress("k2:connect:ana", host));
  s().pinRow(launch, homeAddress("quill", host));
  s().pinRow(launch, homeAddress("atlas", host));
  // A fourth pin past the 3-wide grid: a pinned row (its quiet pin mark).
  s().pinRow(launch, homeAddress("k2:connect:ben", host));
  useHomeGridStore.getState().setSize(launch, 3);
  try {
    const tab = screen === "add-to-home-channels" || screen === "add-to-home-new" ? "channels" : "people";
    localStorage.setItem(`k2.addToHome.tab.${launch}`, tab);
  } catch {
    /* opens on Agents */
  }
}

/** The two servers' Home chat state (re-seeded with the stores). */
function seedHomeChatServers(now: number): void {
  const gate = (offered: boolean, reason: string | null): HomeChatGate => ({
    offered,
    feature: true,
    on: offered,
    reason,
    flags: offered ? { ...ALL_FLAGS } : { ...NO_HOME_CHAT_FLAGS },
    chat: offered ? "live" : null,
    checkedAt: now,
    refusal: null,
    pickerLine: offered ? null : homeChatNoChatLine(reason),
  });
  const iso = (minAgo: number) => new Date(now - minAgo * MIN).toISOString();
  const conv = (c: string, kind: "dm" | "channel", n: number | "dot" | 0, minAgo: number, extra: Partial<HomeChatSummaryRow> = {}): HomeChatSummaryRow => ({
    conv: c,
    kind,
    unread: n !== 0,
    badge: n === "dot" ? { kind: "dot" } : n === 0 ? { kind: "none" } : { kind: "count", n },
    lastAt: iso(minAgo),
    lastAtMs: now - minAgo * MIN,
    lastMessageId: null,
    with: null,
    inviteOnly: null,
    ...extra,
  });
  seedHomeChatServer(SERVER_ID, {
    gate: gate(true, null),
    people: { me: { ext: "k2:connect:sam", memberId: "80" }, people: PEOPLE },
    peopleAt: now,
    channels: CHANNELS,
    channelsAt: now,
    summary: {
      chat: "live",
      convs: [
        conv("601", "dm", 2, 3, { with: "k2:connect:ana" }),
        conv("602", "dm", 0, 95, { with: "k2:connect:ben" }),
        conv("501", "channel", 0, 30, { inviteOnly: false }),
        conv("502", "channel", "dot", 8, { inviteOnly: true }),
      ],
    },
  });
  seedHomeChatServer(PARITY_ID, { gate: gate(false, "mac") });
}

/** Home groups (K2 0.46.13): groups with icons, one without, pins, on the
 *  Home tab; `sheet` opens the Groups sheet on Errands. Once, before the
 *  first render (storage is this preview origin's own). */
export function seedHomeGroups(sheet: boolean): void {
  try {
    localStorage.removeItem(HOMES_STORAGE_KEY);
    localStorage.removeItem(HOMES_LAST_SELECTED_KEY);
    localStorage.setItem(LIST_TAB_KEY, "home");
  } catch {
    /* in-memory only */
  }
  useHomesStore.getState().reload();
  useHomesStore.getState().ensureSeeded();
  const s = () => useHomesStore.getState();
  const host = serverHostKey(SERVER);
  const add = (id: string, a: Agent) =>
    s().addRow(id, { address: homeAddress(a.addr as string, host), workspaceId: null, label: a.name });
  const studio = s().selectedId;
  s().renameGroup(studio, "Studio");
  s().setHomeIcon(studio, "briefcase");
  for (const a of [ASPEN, BUILDER, SCRIBE, LEDGER, ATLAS, HARBOR]) add(studio, a);
  s().pinRow(studio, homeAddress("scribe", host));
  s().pinRow(studio, homeAddress("aspen", host));
  const errands = s().createGroup();
  s().renameGroup(errands, "Errands");
  s().setHomeIcon(errands, "rocket");
  s().setRecentFirst(errands, true);
  for (const a of [QUILL, RELAY]) add(errands, a);
  const reading = s().createGroup();
  s().renameGroup(reading, "Reading");
  s().setHomeIcon(reading, "book-open");
  add(reading, LEDGER);
  s().createGroup();
  const lab = s().createGroup();
  s().renameGroup(lab, "Lab");
  s().setHomeIcon(lab, "flask-conical");
  s().selectHome(studio);
  useGroupsSheet.setState({ open: sheet ? { view: "group", groupId: errands } : null });
}

/** Put the fixtures in the stores. Safe to call again (after the app's
 *  mount effects started their loads, which then never answer). */
export function seedStores(screen: PreviewScreen): void {
  const now = Date.now();
  const rows = HOME_ROWS_SCREENS.includes(screen);
  useServersStore.setState({
    servers: rows ? [SERVER, PARITY] : [SERVER],
    activeServerId: SERVER_ID,
    hydrated: true,
    tokens: rows ? { [SERVER_ID]: "preview-token", [PARITY_ID]: "preview-token-2" } : { [SERVER_ID]: "preview-token" },
    recovery: { [SERVER_ID]: "connected" },
  });
  useMultiServerPrefs.setState({ multiServer: rows });
  if (rows) seedHomeChatServers(now);

  const byKey: Record<string, UnreadEntry> = {
    [unreadKey("thread", "conv-builder")]: entry("conv-builder", { unread: UNREAD, lastReadSeq: 7 }),
    [unreadKey("thread", "conv-ledger")]: entry("conv-ledger", { waiting: 1, unread: 1, lastReadSeq: 9 }),
    [unreadKey("thread", "conv-quill")]: entry("conv-quill", { muted: true }),
  };
  useUnreadStore.setState({
    servers: { [SERVER_ID]: { byKey, total: UNREAD + 1, waitingTotal: 1, loaded: true } },
    addrs: {
      [SERVER_ID]: {
        aspen: "conv-aspen",
        builder: "conv-builder",
        scribe: "conv-scribe",
        ledger: "conv-ledger",
        atlas: "conv-atlas",
        quill: "conv-quill",
        harbor: "conv-harbor",
        relay: "conv-relay",
      },
    },
  });

  const rowLasts = lasts(now);
  const thread = screen === "thread";
  if (deliveryPreview) noteBootStatus(SERVER_ID, { features: ["thread-delivery-state-v1"] });
  if (CARDS || systemPreview) noteBootStatus(SERVER_ID, { features: ["thread-system-notice-v1"] });
  useZenStore.setState({
    agentSource: "live",
    fileSource: "live",
    agents: AGENTS,
    agentError: null,
    fileError: null,
    serverProjects: PROJECTS,
    pinnedIds: [ASPEN.id, SCRIBE.id, ATLAS.id],
    activity: {
      byPath: {
        [SCRIBE.path!]: { display: "working", counts: { subagents: 1, tools: 4, commands: 2 } },
        [LEDGER.path!]: { display: "waiting", counts: { subagents: 0, tools: 0, commands: 0 } },
      },
      bySession: {},
    },
    previewByKey: rowLasts,
    lastAtByKey: Object.fromEntries(Object.entries(rowLasts).map(([k, v]) => [k, v.at])),
    screen: thread ? "thread" : "list",
    agentId: thread ? ASPEN.id : "",
    threadAddr: thread ? "aspen" : null,
    threadGroupId: null,
    threadConversationId: thread ? "conv-aspen" : null,
    thread: thread ? (markdownPreview ? markdownFixture(markdownPreview, markdownMine) : systemPreview === "cards" ? settledCardsFixture() : systemPreview ? noticesFixture() : CARDS ? (MANY ? repeated(cardsFixture()) : cardsFixture()) : deliveryPreview ? deliveryFixture(deliveryPreview) : MANY ? repeated(threadFixture()) : threadFixture()) : [],
    threadSource: thread ? "live" : "stub",
    threadError: null,
    outbox: [],
    sending: false,
    sendError: null,
  });
  const chat = homeChatKindOf(screen);
  if (chat) seedHomeChat(chat, SERVER_ID);
  if (screen === "home-chat-members") {
    // The channel's All messages | @mentions only.
    noteBootStatus(SERVER_ID, { features: ["home-chat-push-v1"] });
    const conv = CHANNEL_CONV;
    useHomeChatNotify.setState({ byConv: { [convKey(SERVER_ID, conv)]: { conv, convKind: "channel", level: "mentions", effective: "mentions", inherited: false, fixed: false, muted: false, allMessagesLive: true } } });
  }
}

/** The composer's text in the open Thread (a saved draft, as on the phone). */
export function seedDraft(text = "Gold for Dusk, and check Veil's glass"): void {
  useComposerDrafts.getState().setDraft(composerDraftKey(SERVER_ID, null, "aspen"), text);
}

/** `stash=1`: saved messages of every length, one with files. */
export function stashFixture(): StashItem[] {
  const item = (n: number, age: number, text: string, agent: string, files: string[] = []): StashItem => ({
    v: 1,
    id: `00000000-0000-4000-8000-00000000000${n}`,
    text,
    attachments: files.map((name, i) => ({ id: `${n}-${i}`, name, type: "image/png", size: 1000, device_id: null, path: null })),
    quotes: [],
    source: { server_id: "studio.example", server_label: "Studio", user: "sam", agent, agent_name: agent },
    created_at: Date.now() - age * MIN,
    updated_at: Date.now() - age * MIN,
    updated_by: null,
    deleted_at: null,
  });
  return [
    item(1, 1, "Choose a picture for yourself that fits the work we have done so far.", "Aspen"),
    item(2, 180, "Can the release notes list the fixes people asked for first?", "Quill", ["notes.png", "list.png"]),
    item(3, 2900, "So, the design team wants its own copy of the palette. They can decide whether it stays in step with ours, and for how long. They have given us the first set of colors, and now they would like everything to follow them, all the way through.", "Builder"),
    item(4, 9000, "Make a table of the two options and weigh them.", "Ledger"),
    item(5, 21000, "Ship it.", "Atlas"),
    item(6, 30000, "It might not happen early on, but we should be able to make it work in pieces over time, so the parts can be swapped.", "Harbor"),
  ];
}
