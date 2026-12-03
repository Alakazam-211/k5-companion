// K2's own Thread notices are read by one function, `parseSystemNotice`:
// only a post stamped `author: {kind: "system"}` that carries a
// `systemNotice` is one (`notice` is the mail card's field, not this); its
// words lose the leading "K2: " or "[K2] "; its kind is info, delivery or
// action; its buttons come from `systemNotice.actions`. A row draws only on
// a server that lists the feature (`drawnNotice`).
import { describe, expect, it } from "vitest";
import {
  desktopOnlyWords,
  drawnNotice,
  parseSystemNotice,
  resendDoneText,
  stripSystemLead,
  systemNoticeLabel,
  systemNoticeRoute,
  terminalElsewhereWords,
} from "./systemNotice";
import {
  ACTION_NOTICES,
  AGENT,
  DELIVERY_NOTICES,
  INFO_NOTICES,
  LOOKALIKE_AGENT_POST,
  MAIL_NOTICE_CARD,
  OLD_DAEMON_NOTICE,
  RESEND_ACTION,
  UNKNOWN_CODE_NOTICE,
  UNKNOWN_KIND_NOTICE,
  resendAction,
} from "./systemNotice.fixtures";
import { normaliseThreadItem } from "./threadModel";
import type { ThreadItem } from "../api/client";

const docOf = (it: ThreadItem) => (it as { doc: Record<string, unknown> }).doc;
const parse = (it: ThreadItem) => parseSystemNotice(docOf(it));
function withDoc(base: ThreadItem, doc: Record<string, unknown>): ThreadItem {
  return { ...base, doc: { ...docOf(base), ...doc } } as unknown as ThreadItem;
}
function withActions(actions: unknown[]): ThreadItem {
  return withDoc(DELIVERY_NOTICES.neverReadIn, { systemNotice: { kind: "delivery", code: "delivery.not_taken.never_read_in", actions } });
}

describe("parseSystemNotice", () => {
  it("reads the delivery notice: kind, code, words without the lead, Send again and Open its terminal", () => {
    const n = parse(DELIVERY_NOTICES.neverReadIn)!;
    expect(n.kind).toBe("delivery");
    expect(n.code).toBe("delivery.not_taken.never_read_in");
    expect(n.text.startsWith(`${AGENT} didn't take the message "Got tokens back."`)).toBe(true);
    expect(n.actions).toEqual([
      { id: "resend", label: "Send again", call: { kind: "post", route: "thread/resend", body: { thread: AGENT, doc: "n-never" } }, done: null },
      { id: "open_terminal", label: "Open its terminal", call: { kind: "open_terminal", workspace: AGENT }, done: null },
    ]);
  });

  it("reads every delivery code, each with Send again keyed to its own notice", () => {
    const codes = Object.values(DELIVERY_NOTICES).map((it) => {
      const n = parse(it)!;
      expect(n.kind).toBe("delivery");
      // The body links the button to this notice: the Thread and the notice's doc id.
      expect(n.actions[0].call).toEqual({ kind: "post", route: "thread/resend", body: { thread: AGENT, doc: docOf(it).id } });
      return n.code;
    });
    expect(codes).toEqual([
      "delivery.not_taken.never_read_in",
      "delivery.not_taken.retry_failed",
      "delivery.not_taken.restart_mid_delivery",
      "delivery.not_taken.restart_too_old",
    ]);
  });

  it("reads info notices, with no buttons", () => {
    for (const it of Object.values(INFO_NOTICES)) {
      const n = parse(it)!;
      expect(n.kind).toBe("info");
      expect(n.actions).toEqual([]);
    }
    expect(parse(INFO_NOTICES.jobRemoved)?.text).toBe("job **nightly-backup** removed by pat.");
  });

  it("reads action notices and their buttons", () => {
    expect(parse(ACTION_NOTICES.resendOffer)?.kind).toBe("action");
    expect(parse(ACTION_NOTICES.calendarLink)?.actions).toEqual([
      {
        id: "link_calendar",
        label: "Link read-only",
        call: { kind: "link_calendar", address: "pat@example.com", provider: "gmail", workspace: "/w/ledger" },
        done: null,
      },
    ]);
    expect(parse(ACTION_NOTICES.heartbeatOff)?.actions[0].call).toEqual({
      kind: "post",
      route: "heartbeat/enable",
      body: { project: "/w/ledger", name: "triage", enabled: true },
    });
    expect(parse(ACTION_NOTICES.outOfTokens)?.actions.map((a) => a.call)).toEqual([
      { kind: "post", route: "llm/accounts/switch", body: { id: "acc-2" } },
      { kind: "add_login", tool: "claude" },
    ]);
  });

  it('hides either lead, "K2: " or "[K2] ", and only the lead', () => {
    expect(parse(INFO_NOTICES.landed)?.text).toBe("Landed 2 commits from design/notices on main (a1b2c3d..d4e5f6a) for grader.");
    expect(parse(DELIVERY_NOTICES.restartMidDelivery)?.text.startsWith("K2 itself restarted")).toBe(true);
    expect(stripSystemLead("K2:K2 again")).toBe("K2 again");
    expect(stripSystemLead("Not a lead K2: here")).toBe("Not a lead K2: here");
  });

  it('a K5 server: hides "K5: " / "[K5] " too (and still "K2: " / "[K2] "), any case, only at the start', () => {
    expect(stripSystemLead("K5: job added.", "K5")).toBe("job added.");
    expect(stripSystemLead("[K5] Landed 2 commits.", "K5")).toBe("Landed 2 commits.");
    expect(stripSystemLead("k5: lower case.", "K5")).toBe("lower case.");
    expect(stripSystemLead("[k5]Tight.", "K5")).toBe("Tight.");
    expect(stripSystemLead("K2: an older line.", "K5")).toBe("an older line.");
    expect(stripSystemLead("[K2] an older line.", "K5")).toBe("an older line.");
    expect(stripSystemLead("Not a lead K5: here", "K5")).toBe("Not a lead K5: here");
    expect(stripSystemLead("K5: K5 again", "K5")).toBe("K5 again");
    // A K2 server's lead only: "K5:" is words there.
    expect(stripSystemLead("K5: words", "K2")).toBe("K5: words");
    // No product known: the brand's lead (and K2's).
    expect(stripSystemLead("K5: words")).toBe("words");
    // A product name with regex characters is matched literally.
    expect(stripSystemLead("K.5: x", "K.5")).toBe("x");
    expect(stripSystemLead("KX5: x", "K.5")).toBe("KX5: x");
    const k5 = {
      ...INFO_NOTICES.jobRemoved,
      doc: { ...(INFO_NOTICES.jobRemoved as { doc: Record<string, unknown> }).doc, body: "K5: job **nightly-backup** removed by pat." },
    } as ThreadItem;
    expect(normaliseThreadItem(k5, "pat", "K5")?.systemNotice?.text).toBe("job **nightly-backup** removed by pat.");
    expect(normaliseThreadItem(k5, "pat", "K2")?.systemNotice?.text).toBe("K5: job **nightly-backup** removed by pat.");
    expect(normaliseThreadItem(k5, "pat")?.systemNotice?.text).toBe("job **nightly-backup** removed by pat.");
  });

  it("draws an unknown code by its kind, and an unknown kind as info (never dropped)", () => {
    expect(parse(UNKNOWN_CODE_NOTICE)).toMatchObject({ kind: "delivery", code: "future.thing", text: "something new happened." });
    expect(parse(UNKNOWN_KIND_NOTICE)).toMatchObject({ kind: "info", code: "future.kind", text: "a later kind." });
    expect(parse(withDoc(INFO_NOTICES.jobAdded, { systemNotice: {} }))).toMatchObject({ kind: "info", code: "", actions: [] });
  });

  it("is never a notice without the exact system stamp, whatever the words or fields say", () => {
    expect(parse(LOOKALIKE_AGENT_POST)).toBeNull();
    expect(parse(OLD_DAEMON_NOTICE)).toBeNull();
    expect(parse(withDoc(DELIVERY_NOTICES.neverReadIn, { author: { kind: "System", login: "k2" } }))).toBeNull();
    expect(parse(withDoc(DELIVERY_NOTICES.neverReadIn, { author: "system" }))).toBeNull();
    expect(parse(withDoc(DELIVERY_NOTICES.neverReadIn, { author: null }))).toBeNull();
  });

  it("needs the systemNotice field as an object", () => {
    expect(parse(withDoc(DELIVERY_NOTICES.neverReadIn, { systemNotice: undefined }))).toBeNull();
    expect(parse(withDoc(DELIVERY_NOTICES.neverReadIn, { systemNotice: [1, 2] }))).toBeNull();
    expect(parse(withDoc(DELIVERY_NOTICES.neverReadIn, { systemNotice: "delivery" }))).toBeNull();
  });

  it("leaves K2's cards as cards (the mail notice, the changed-files card) and a deleted notice as deleted", () => {
    expect(parse(MAIL_NOTICE_CARD)).toBeNull();
    expect(parse(withDoc(INFO_NOTICES.jobAdded, { kind: "changes", systemNotice: { kind: "info", code: "turn.changes" } }))).toBeNull();
    expect(parse(withDoc(INFO_NOTICES.jobAdded, { deleted: true }))).toBeNull();
  });

  it("keeps only buttons it knows, with safe routes", () => {
    const n = parse(
      withActions([
        RESEND_ACTION,
        { id: "mystery", label: "Do a thing" },
        { id: "later", label: "Later", route: "/cli/thread/later" },
        { id: "resend", label: "", route: "/cli/thread/resend" },
        { label: "No id", route: "/cli/thread/resend" },
        { id: "resend", label: "Away", route: "https://elsewhere.test/cli/x" },
        { id: "resend", label: "Up", route: "/cli/../boot-status" },
        { id: "resend", label: "Query", route: "/cli/thread/resend?token=x" },
        { id: "resend", label: "No route" },
        { id: "llm_switch", label: "Wrong route", route: "/cli/thread/resend", body: { id: "a" } },
        { id: "heartbeat_enable", label: "No name", route: "/cli/heartbeat/enable", body: { project: "/w" } },
        "resend",
        null,
      ]),
    );
    expect(n?.actions.map((a) => a.label)).toEqual(["Send again"]);
  });

  it("open_terminal never posts, and names its workspace", () => {
    const n = parse(
      withActions([
        { id: "open_terminal", label: "Open its terminal", workspace: " ledger " },
        { id: "open_terminal", label: "Open it", route: "/cli/thread/resend" },
      ]),
    );
    expect(n?.actions.map((a) => a.call)).toEqual([
      { kind: "open_terminal", workspace: "ledger" },
      { kind: "open_terminal", workspace: null },
    ]);
  });

  it("reads a done action from doneAt and doneBy", () => {
    const n = parse(withActions([resendAction("n-never", { doneAt: 1_793_000_100, doneBy: { kind: "user", login: "pat" } })]));
    expect(n?.actions[0].done).toEqual({ at: 1_793_000_100, by: { kind: "user", login: "pat" } });
    expect(parse(withActions([resendAction("n-never", { doneAt: 1_793_000_100, doneBy: "pat" })]))?.actions[0].done).toEqual({
      at: 1_793_000_100,
      by: null,
    });
    expect(parse(withActions([resendAction("n-never", { doneAt: 0 })]))?.actions[0].done).toBeNull();
  });

  it("draws at most four buttons", () => {
    expect(parse(withActions([RESEND_ACTION, RESEND_ACTION, RESEND_ACTION, RESEND_ACTION, RESEND_ACTION]))?.actions).toHaveLength(4);
  });
});

describe("systemNoticeRoute", () => {
  it("takes /cli/ routes and bare routes, nothing else", () => {
    expect(systemNoticeRoute("/cli/thread/resend")).toBe("thread/resend");
    expect(systemNoticeRoute("thread/resend")).toBe("thread/resend");
    expect(systemNoticeRoute("/api/x")).toBeNull();
    expect(systemNoticeRoute(7)).toBeNull();
  });
});

describe("the thread model", () => {
  it("keeps the notice on the message, and the words as sent for the bubble", () => {
    const m = normaliseThreadItem(DELIVERY_NOTICES.neverReadIn, "pat")!;
    expect(m.from).toBe("k2");
    expect(m.mine).toBe(false);
    expect(m.text.startsWith("K2: ")).toBe(true);
    expect(m.systemNotice?.kind).toBe("delivery");
    expect(m.systemNotice?.text.startsWith("K2: ")).toBe(false);
  });

  it("gives a look-alike, an old daemon's line and the mail card no notice", () => {
    expect(normaliseThreadItem(LOOKALIKE_AGENT_POST, "pat")?.systemNotice).toBeUndefined();
    expect(normaliseThreadItem(OLD_DAEMON_NOTICE, "pat")?.systemNotice).toBeUndefined();
    expect(normaliseThreadItem(MAIL_NOTICE_CARD, "pat")?.systemNotice).toBeUndefined();
  });

  it("draws the notice only on a server that lists the feature", () => {
    const m = normaliseThreadItem(INFO_NOTICES.jobAdded, "pat")!;
    expect(drawnNotice(m, true)?.code).toBe("job.added");
    expect(drawnNotice(m, false)).toBeNull();
  });
});

describe("words", () => {
  it("says who sent it again when that wasn't you", () => {
    const who = (a: { login: string }) => (a.login === "me" ? "You" : a.login);
    expect(resendDoneText("you", who)).toBe("Sent again");
    expect(resendDoneText({ at: 1, by: { kind: "user", login: "pat" } }, who)).toBe("Sent again by pat");
    expect(resendDoneText({ at: 1, by: { kind: "user", login: "me" } }, who)).toBe("Sent again");
    expect(resendDoneText({ at: 1, by: null }, who)).toBe("Sent again");
  });

  it("names the desktop for steps the phone has no screen for", () => {
    expect(desktopOnlyWords({ kind: "link_calendar", address: "a", provider: "gmail", workspace: "/w" })).toMatch(/desktop/);
    expect(desktopOnlyWords({ kind: "add_login", tool: "claude" })).toMatch(/desktop/);
    expect(desktopOnlyWords({ kind: "post", route: "thread/resend", body: {} })).toBeNull();
  });

  it("names the server's product: the brand (K5) when it doesn't say, K2 on a server that says K2", () => {
    const cal = { kind: "link_calendar", address: "a", provider: "gmail", workspace: "/w" } as const;
    expect(desktopOnlyWords(cal)).toBe("Link the calendar from K5 on your desktop.");
    expect(desktopOnlyWords(cal, "K2")).toBe("Link the calendar from K2 on your desktop.");
    expect(desktopOnlyWords(cal, "K5")).toBe("Link the calendar from K5 on your desktop.");
    expect(desktopOnlyWords({ kind: "add_login", tool: "claude" }, "K5")).toBe("Add a login from K5 on your desktop.");
    expect(terminalElsewhereWords()).toBe("Open its terminal from K5 on your desktop.");
    expect(terminalElsewhereWords("K5")).toBe("Open its terminal from K5 on your desktop.");
    expect(systemNoticeLabel()).toBe("K5 · system");
    expect(systemNoticeLabel("K2")).toBe("K2 · system");
    expect(systemNoticeLabel("K5")).toBe("K5 · system");
  });
});
