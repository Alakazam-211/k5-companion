// K2's own Thread notices as the daemon posts them (the desktop's
// fixtures, with neutral names): from `k2`, stamped `author: {kind:
// "system", login: "k2"}`, with a `systemNotice` that says its kind, its
// code and, for some, what can be done. The words are the daemon's ("K2: "
// and all), so the tests see what a Thread really receives.

import type { ThreadItem } from "../api/client";

export const AGENT = "ledger";

/** K2's stamp on its own lines. */
export const SYSTEM_AUTHOR = { kind: "system", login: "k2" } as const;

function item(id: string, seq: number, body: string, systemNotice: unknown, via = "k2"): ThreadItem {
  return {
    collection: "thread",
    seq,
    id,
    doc: {
      id,
      kind: "text",
      from: "k2",
      to: AGENT,
      via,
      body,
      created_at: 1_793_000_000 + seq * 60,
      author: { ...SYSTEM_AUTHOR },
      ...(systemNotice === undefined ? {} : { systemNotice }),
    },
  } as unknown as ThreadItem;
}

const QUOTE = 'the message "Got tokens back."';

/** Send again: K2 sends the original message again (`{thread, doc}`: the
 *  Thread's address and the notice's own id). */
export function resendAction(doc: string, done?: { doneAt: number; doneBy?: unknown }) {
  return { id: "resend", label: "Send again", route: "/cli/thread/resend", body: { thread: AGENT, doc }, ...(done ?? {}) };
}
export const RESEND_ACTION = resendAction("n-never");
/** Open its terminal: the app opens the named agent's terminal. */
export const OPEN_TERMINAL_ACTION = { id: "open_terminal", label: "Open its terminal", workspace: AGENT };

const delivery = (id: string, code: string) => ({ kind: "delivery", code, actions: [resendAction(id), OPEN_TERMINAL_ACTION] });

/** The four ways a Thread message can fail to reach its agent. */
export const DELIVERY_NOTICES = {
  neverReadIn: item(
    "n-never",
    1,
    `K2: ${AGENT} didn't take ${QUOTE}. K2 typed it into ${AGENT}'s terminal twice, but the agent never read it in. Its screen may be on another view. Check its terminal, then send the message again.`,
    delivery("n-never", "delivery.not_taken.never_read_in"),
    "thread",
  ),
  retryFailed: item(
    "n-retry",
    2,
    `K2: ${AGENT} didn't take ${QUOTE}, and K2 couldn't type it in again. Check its terminal, then send the message again.`,
    delivery("n-retry", "delivery.not_taken.retry_failed"),
    "thread",
  ),
  restartMidDelivery: item(
    "n-restart",
    3,
    `K2: K2 itself restarted while it was typing ${QUOTE} into ${AGENT}'s terminal, so it may not have reached ${AGENT}. Check before you send it again.`,
    delivery("n-restart", "delivery.not_taken.restart_mid_delivery"),
    "thread",
  ),
  restartTooOld: item(
    "n-old",
    4,
    `K2: ${QUOTE} was still waiting for ${AGENT} when K2 restarted, and it was over an hour old, so K2 didn't send it. Send it again if it still matters.`,
    delivery("n-old", "delivery.not_taken.restart_too_old"),
    "thread",
  ),
} as const;

/** Jobs added and removed, an App's test guest, a model switch, a landed worktree. */
export const INFO_NOTICES = {
  jobAdded: item(
    "n-job-add",
    5,
    "K2: job **nightly-backup** added by pat: every day at 02:00, runs `scripts/backup.sh` (timeout 30m). It runs unattended with only the secrets granted to job:nightly-backup. `k2 job disable nightly-backup` stops it.",
    { kind: "info", code: "job.added" },
    "k2-job",
  ),
  jobRemoved: item("n-job-rm", 6, "K2: job **nightly-backup** removed by pat.", { kind: "info", code: "job.removed" }, "k2-job"),
  testGuest: item(
    "n-guest",
    7,
    "K2: pat added the test guest **qa-1** to App **orders** (role tester, for 2 hours). It signs in only through the App's gateway link and ends on its own. `k2 app user remove qa-1 --test` removes it now.",
    { kind: "info", code: "app.test_guest_added" },
    "k2-apps",
  ),
  modelSwitched: item("n-model", 8, "K2: this session now runs on a different model.", { kind: "info", code: "session.model_switched" }),
  /** A sidecar's worktree line: the "[K2] " lead. */
  landed: item("n-landed", 9, "[K2] Landed 2 commits from design/notices on main (a1b2c3d..d4e5f6a) for grader.", {
    kind: "info",
    code: "sidecar.landed",
  }),
} as const;

/** Action notices: a step waits on a person. */
export const ACTION_NOTICES = {
  resendOffer: item("n-action", 10, "K2: The agent asked to resend the last message.", {
    kind: "action",
    code: "resend.offer",
    actions: [resendAction("n-action")],
  }),
  calendarLink: item("n-cal", 11, "K2: ledger asks to read pat@example.com's calendar.", {
    kind: "action",
    code: "calendar.link_request",
    actions: [
      {
        id: "link_calendar",
        label: "Link read-only",
        body: { address: "pat@example.com", provider: "gmail", workspace: "/w/ledger" },
        workspace: "/w/ledger",
      },
    ],
  }),
  heartbeatOff: item("n-hb", 12, "K2: turned off the heartbeat **triage** after 5 failures in a row.", {
    kind: "action",
    code: "heartbeat.auto_disabled",
    actions: [{ id: "heartbeat_enable", label: "Turn it back on", route: "/cli/heartbeat/enable", body: { project: "/w/ledger", name: "triage", enabled: true } }],
  }),
  outOfTokens: item("n-llm", 13, "K2: the login **work** is out of usage until 4 PM.", {
    kind: "action",
    code: "llm.out_of_usage.switch_available",
    actions: [
      { id: "llm_switch", label: "Switch to personal", route: "/cli/llm/accounts/switch", body: { id: "acc-2" } },
      { id: "llm_add_login", label: "Add a login", body: { tool: "claude" } },
    ],
  }),
} as const;

/** A code no client knows yet, of each kind: drawn by its kind, never dropped. */
export const UNKNOWN_CODE_NOTICE = item("n-new", 14, "K2: something new happened.", { kind: "delivery", code: "future.thing" });
export const UNKNOWN_KIND_NOTICE = item("n-shout", 15, "K2: a later kind.", { kind: "shout", code: "future.kind" });

/** An agent's own post that starts with "K2: " and carries a look-alike
 *  `systemNotice`: no system stamp, so it stays the agent's bubble. */
export const LOOKALIKE_AGENT_POST = {
  collection: "thread",
  seq: 16,
  id: "n-lookalike",
  doc: {
    id: "n-lookalike",
    kind: "text",
    from: AGENT,
    author: { kind: "agent", login: AGENT },
    body: `K2: ${AGENT} didn't take ${QUOTE}. Check its terminal, then send the message again.`,
    created_at: 1_793_000_960,
    systemNotice: { kind: "delivery", code: "delivery.not_taken.never_read_in", actions: [RESEND_ACTION] },
  },
} as unknown as ThreadItem;

/** An old daemon's notice: "K2: " in the words, no stamp and no notice. */
export const OLD_DAEMON_NOTICE = {
  collection: "thread",
  seq: 17,
  id: "n-old-daemon",
  doc: {
    id: "n-old-daemon",
    kind: "text",
    from: AGENT,
    body: `K2: ${AGENT} didn't take ${QUOTE}, and K2 couldn't type it in again. Check its terminal, then send the message again.`,
    created_at: 1_793_001_020,
  },
} as unknown as ThreadItem;

/** K2's mail notice: stamped and with a `systemNotice` too, but its
 *  `notice` is the mail card, which keeps drawing as it did. */
export const MAIL_NOTICE_CARD = {
  collection: "thread",
  seq: 18,
  id: "n-mail",
  doc: {
    id: "n-mail",
    kind: "text",
    from: "k2",
    via: "k2",
    author: { ...SYSTEM_AUTHOR },
    body: "K2: new mail from pat@example.com",
    created_at: 1_793_001_080,
    notice: { source: "imap", inbox: "orders", fromAddr: "pat@example.com", subject: "Invoice", noticeId: 7 },
    systemNotice: { kind: "info", code: "mail.vip" },
  },
} as unknown as ThreadItem;
