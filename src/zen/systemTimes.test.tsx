// @vitest-environment jsdom
// Every K5 system line says when it happened: a notice, a group of notices
// (folded and open), a settled card. Today the clock, "Yesterday 1:04 PM",
// "Dec 10 1:04 PM" before that, in the phone's clock and time zone; no time
// from the server, none shown. The clock never makes a row draw again; the
// day turning does.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, within } from "@testing-library/react";

vi.mock("./zenScope", async () => (await import("../test/zenScopeMock")).zenScopeModule);
vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/client")>();
  return {
    ...actual,
    postThread: vi.fn(),
    getThread: vi.fn(),
    postNoticeAction: vi.fn(),
    getThreadActivity: vi.fn(async () => ({ ok: true, data: { turn: null } })),
  };
});
vi.mock("./overlayEvents", () => ({
  connectOverlayEvents: vi.fn(() => ({ stop: vi.fn(), setViewing: vi.fn() })),
}));
vi.mock("../stores/notifyPrefs", () => ({
  useNotifyPrefsStore: Object.assign(
    (sel: (s: { threadPush: Record<string, boolean> }) => unknown) => sel({ threadPush: {} }),
    { getState: () => ({ probe: async () => {} }) }
  ),
}));
/** What the phone says its clock is (null: it can't say). */
const phone = vi.hoisted(() => ({ hour24: null as boolean | null }));
vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  invoke: vi.fn(async (cmd: string) => {
    if (cmd !== "plugin:k2-push|phone_clock") throw new Error(`no ${cmd}`);
    return { hour24: phone.hour24 };
  }),
}));
vi.mock("./systemWhen", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./systemWhen")>();
  return { ...actual, systemWhen: vi.fn(actual.systemWhen) };
});

import type { ThreadItem } from "../api/client";
import { askPhoneClock } from "../lib/phoneClock";
import { ThreadPane } from "./ThreadPane";
import { useZenStore } from "./zenStore";
import { __resetTimeFormattersForTests, normaliseThreadItem, type ThreadMessage } from "./threadModel";
import { sameMessage } from "./threadCacheMerge";
import { cardSettledAt } from "./cardTime";
import { spanText, systemSpan, systemWhen } from "./systemWhen";
import { fakeScope } from "../test/fakeScope";
import { setZenScope } from "../test/zenScopeMock";
import { AGENT, SYSTEM_AUTHOR, resendAction } from "./systemNotice.fixtures";
import approved from "../test/fixtures/permission-cards-0463/approver-click__approved__cards2.json";
import denied from "../test/fixtures/permission-cards-0463/approver-click__denied__cards2.json";
import expired from "../test/fixtures/permission-cards-0463/approver-click__expired__cards2.json";
import batch from "../test/fixtures/permission-cards-0463/batch-approver__partial__cards2.json";

/** Friday, December 18, 2026, noon here. */
const NOON = new Date(2026, 11, 18, 12, 0);
/** Unix seconds, `back` days before it, at `h:m`. */
const at = (back: number, h: number, m: number) => Math.floor(new Date(2026, 11, 18 - back, h, m).getTime() / 1000);

let seq = 0;
const wire = (doc: Record<string, unknown>): ThreadMessage => {
  const id = `m${++seq}`;
  return normaliseThreadItem({ collection: "thread", seq, id, doc: { from: AGENT, ...doc, id } } as unknown as ThreadItem, "bob")!;
};
const notice = (when: number | null | undefined, body = "K2: job **nightly** removed by alpha.", systemNotice: unknown = { kind: "info", code: "job.removed" }) =>
  wire({ kind: "text", from: "k2", body, created_at: when, author: { ...SYSTEM_AUTHOR }, systemNotice });
const job = (when: number | null, name: string) =>
  notice(when, `K2: job **${name}** added by this workspace's agent: every hour.`, { kind: "info", code: "job.added" });
const settled = (doc: unknown, when: number) => {
  const d = structuredClone(doc) as { choice: { answeredAt?: number; action: { view: { answer?: { at: number } | null } } } };
  d.choice.answeredAt = when;
  if (d.choice.action.view.answer) d.choice.action.view.answer.at = when;
  return wire(d as unknown as Record<string, unknown>);
};

function open(thread: ThreadMessage[]) {
  useZenStore.setState({
    agentSource: "live",
    threadSource: "live",
    threadError: null,
    threadAddr: AGENT,
    threadGroupId: null,
    threadConversationId: "conv-1",
    agentId: AGENT,
    agents: [{ id: AGENT, name: AGENT, initial: "L", path: "/w/ledger", addr: AGENT }],
    thread,
    outbox: [],
    landedKeys: {},
    sending: false,
    sendError: null,
    threadFocusSeq: null,
  });
  return render(<ThreadPane onOpenTerminal={vi.fn()} />);
}
const times = () => screen.queryAllByTestId("notice-time").map((t) => t.textContent);
/** No-break spaces as plain ones. */
const words = (id: string) => screen.getAllByTestId(id).map((e) => (e.textContent ?? "").replace(/\u00a0/g, " "));

/** The phone set to a 24-hour clock. */
function clock24() {
  const real = Intl.DateTimeFormat.prototype.resolvedOptions;
  vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockImplementation(function (this: Intl.DateTimeFormat) {
    return { ...real.call(this), hourCycle: "h23" };
  });
  __resetTimeFormattersForTests();
}

beforeEach(() => {
  seq = 0;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOON);
  __resetTimeFormattersForTests();
  setZenScope(fakeScope({ id: "s1", username: "bob", features: ["thread-system-notice-v1"] }));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  __resetTimeFormattersForTests();
  // @ts-expect-error test cleanup
  delete window.matchMedia;
});

describe("the words", () => {
  it("today, yesterday, last week", () => {
    expect(systemWhen(at(0, 9, 10))).toBe("9:10 AM");
    expect(systemWhen(at(1, 13, 4))).toBe("Yesterday 1:04 PM");
    expect(systemWhen(at(8, 13, 4))).toBe("Dec 10 1:04 PM");
  });

  it("a 24-hour phone", () => {
    clock24();
    expect(systemWhen(at(0, 9, 10))).toBe("09:10");
    expect(systemWhen(at(1, 13, 4))).toBe("Yesterday 13:04");
    expect(spanText(systemSpan([at(0, 9, 10), at(0, 13, 45)]))).toBe("09:10 – 13:45");
  });

  it("no time, or a nonsense one, is none (never 1970)", () => {
    for (const bad of [null, undefined, 0, 9, -5, Number.NaN]) expect(systemWhen(bad)).toBe("");
    expect(systemSpan([null, 0])).toBeNull();
    expect(spanText(null)).toBe("");
  });

  it("a group: oldest to newest, AM or PM once, the day once", () => {
    const span = (...t: (number | null)[]) => spanText(systemSpan(t));
    expect(span(at(0, 9, 10), at(0, 9, 34), at(0, 10, 45))).toBe("9:10 – 10:45 AM");
    expect(span(at(0, 9, 10), at(0, 13, 45))).toBe("9:10 AM – 1:45 PM");
    expect(span(at(1, 9, 10), at(1, 10, 45))).toBe("Yesterday 9:10 – 10:45 AM");
    expect(span(at(8, 9, 10), at(8, 9, 10))).toBe("Dec 10 9:10 AM");
    expect(span(at(1, 23, 50), at(0, 0, 10))).toBe("Yesterday – Today");
    expect(span(at(9, 9, 0), at(8, 9, 0))).toBe("Dec 9 – Dec 10");
    // A member without a time is left out, not guessed.
    expect(span(null, at(0, 9, 10), at(0, 10, 45))).toBe("9:10 – 10:45 AM");
  });

  it("a card's time is when it was settled, never when it was asked or will run out", () => {
    expect(cardSettledAt("answered", at(0, 9, 0), null)).toBe(at(0, 9, 0));
    expect(cardSettledAt("pending", at(0, 9, 0), at(0, 9, 0))).toBeNull();
    expect(cardSettledAt("expired", null, at(1, 9, 0))).toBe(at(1, 9, 0));
    expect(cardSettledAt("expired", null, at(-1, 9, 0))).toBeNull();
    expect(cardSettledAt("voided", null, at(1, 9, 0))).toBeNull();
  });
});

describe("a single notice", () => {
  it("shows its time without a tap, and says it (VoiceOver)", () => {
    open([notice(at(8, 13, 4)), notice(at(1, 13, 4)), notice(at(0, 9, 10), "K2: a guest joined.", { kind: "info", code: "app.test_guest_added" })]);
    expect(times()).toEqual(["Dec 10 1:04 PM", "Yesterday 1:04 PM", "9:10 AM"]);
    expect(screen.getAllByTestId("thread-system-notice")[2].getAttribute("aria-label")).toBe("K2 · system: a guest joined. 9:10 AM");
  });

  it("no time from the server: no time, no label for one", () => {
    const guest = (when: number | null | undefined) => notice(when, "K2: a guest joined.", { kind: "info", code: "app.test_guest_added" });
    open([guest(undefined), guest(null), guest(0)]);
    expect(screen.getAllByTestId("thread-system-notice")).toHaveLength(3);
    expect(times()).toEqual([]);
    expect(screen.getAllByTestId("thread-system-notice")[0].getAttribute("aria-label")).toBe("K2 · system: a guest joined.");
  });

  it("Sent again says when too", () => {
    open([
      notice(at(0, 9, 0), "K2: ledger didn't take it.", {
        kind: "delivery",
        code: "x",
        actions: [resendAction("n", { doneAt: at(0, 9, 6), doneBy: { kind: "user", login: "beta" } })],
      }),
    ]);
    expect(words("notice-done")).toEqual(["Sent again by beta · 9:06 AM"]);
  });
});

describe("a group of notices", () => {
  const three = () => [job(at(0, 9, 10), "a"), job(at(0, 9, 34), "b"), job(at(0, 10, 45), "c")];

  it("folded: from the oldest to the newest; open: one for each", () => {
    open(three());
    const head = screen.getByTestId("thread-notice-group");
    expect(within(head).getByTestId("thread-notice-group-time").textContent).toBe("9:10 – 10:45 AM");
    expect(head.getAttribute("aria-label")).toBe("3 jobs added by this workspace’s agent, 9:10 to 10:45 AM. Show them.");
    expect(times()).toEqual([]);
    act(() => head.click());
    expect(times()).toEqual(["9:10 AM", "9:34 AM", "10:45 AM"]);
  });

  it("no times at all: just Show", () => {
    open([job(null, "a"), job(null, "b"), job(null, "c")]);
    expect(screen.queryByTestId("thread-notice-group-time")).toBeNull();
    expect(screen.getByTestId("thread-notice-group").getAttribute("aria-label")).toBe("3 jobs added by this workspace’s agent. Show them.");
  });
});

describe("settled cards", () => {
  it("permission: allowed, denied, expired", () => {
    open([settled(approved, at(8, 16, 5)), settled(denied, at(1, 13, 4)), settled(expired, at(0, 7, 10))]);
    expect(words("permission-state")).toEqual([
      "Allowed by riley · Dec 10 4:05 PM",
      "Denied by riley · Yesterday 1:04 PM",
      "Expired unanswered · 7:10 AM",
    ]);
  });

  it("permission batch: each settled request", () => {
    open([wire(batch as unknown as Record<string, unknown>)]);
    const lines = words("permission-item-state");
    expect(lines.length).toBeGreaterThan(0);
    for (const l of lines) expect(l).toMatch(/^Allowed by riley · \w+ \d+ \d+:\d\d (AM|PM)$/);
  });

  it("a question: answered, dismissed, expired; a waiting one says nothing", () => {
    const ask = (choice: Record<string, unknown>) => wire({ kind: "choice", created_at: at(1, 8, 0), choice: { prompt: "Ship it?", options: ["Yes", "No"], ...choice } });
    open([
      ask({ status: "answered", answer: "Yes", answeredAt: at(1, 18, 2) }),
      ask({ status: "voided", closedAs: "dismissed", closeReason: "Not yet.", answeredBy: { kind: "user", login: "beta" }, answeredAt: at(0, 9, 30) }),
      ask({ status: "expired", expiresAt: at(0, 7, 0) }),
      ask({ status: "pending", expiresAt: at(-1, 7, 0) }),
    ]);
    expect(words("choice-result")).toEqual(["Answered · Yesterday 6:02 PM"]);
    expect(words("choice-closed")).toEqual(["Dismissed by beta: Not yet · 9:30 AM"]);
    expect(words("choice-expired")).toEqual(["Expired · 7:00 AM"]);
    expect(screen.getAllByTestId("card-when")).toHaveLength(3);
  });

  it("a question says who answered: a login, the signed-in person, the owner", () => {
    const answered = (answeredBy: Record<string, unknown>, over: Record<string, unknown> = {}) =>
      wire({ kind: "choice", created_at: at(1, 8, 0), choice: { prompt: "Ship it?", options: ["Yes"], status: "answered", answer: "Yes", answeredBy, answeredAt: at(0, 9, 30), ...over } });
    open([
      answered({ kind: "user", login: "beta" }),
      answered({ kind: "user", login: "bob" }),
      answered({ kind: "owner", login: "owner" }),
      answered({ kind: "user", login: "beta" }, { answeredAt: null }),
    ]);
    expect(words("choice-result")).toEqual([
      "Answered by beta · 9:30 AM",
      "Answered by You · 9:30 AM",
      "Answered by the owner · 9:30 AM",
      "Answered by beta",
    ]);
  });

  it("an answer with no time (an older server) reads as before", () => {
    open([wire({ kind: "choice", created_at: at(1, 8, 0), choice: { prompt: "Ship it?", options: ["Yes"], status: "answered", answer: "Yes" } })]);
    expect(words("choice-result")).toEqual(["Answered."]);
  });

  it("secrets and approvals", () => {
    const secret = (over: Record<string, unknown>) => wire({ kind: "secret", created_at: at(1, 8, 0), secret: { name: "KEY", ...over } });
    open([
      secret({ status: "set", answeredBy: { kind: "user", login: "bob" }, answeredAt: at(1, 14, 6) }),
      secret({ status: "voided", closedAs: "withdrawn", answeredAt: at(0, 10, 12) }),
      wire({ kind: "approval", created_at: at(0, 11, 0), approval: { requestId: "ap_00000000000000a1", status: "approved", device: "iPhone", answeredAt: at(0, 11, 3) } }),
    ]);
    expect(words("secret-closed")).toEqual(["KEY saved by You · Yesterday 2:06 PM", "KEY not given"]);
    expect(words("secret-closed-why")).toEqual(["Withdrawn by ledger · 10:12 AM"]);
    expect(words("approval-status")).toEqual(["Approved on iPhone · 11:03 AM"]);
  });

  it("a card settled while open on screen is a change: its row draws again", () => {
    const ask = (over: Record<string, unknown>) => normaliseThreadItem({ id: "a", seq: 1, doc: { id: "a", from: AGENT, kind: "approval", body: "x", created_at: at(0, 9, 0), approval: { requestId: "ap_00000000000000a1", status: "waiting", ...over } } } as unknown as ThreadItem, "bob")!;
    expect(sameMessage(ask({}), ask({}))).toBe(true);
    expect(sameMessage(ask({}), ask({ status: "approved", answeredAt: at(0, 9, 5) }))).toBe(false);
  });
});

describe("drawing", () => {
  it("the clock never draws a row again; the day turning draws each once", () => {
    open([notice(at(0, 9, 10)), settled(denied, at(0, 9, 20))]);
    const drawn = vi.mocked(systemWhen);
    drawn.mockClear();
    // The pane draws again (its rows needn't).
    const redraw = (threadHasMore: boolean) => act(() => useZenStore.setState({ threadHasMore }));
    for (let m = 1; m <= 5; m++) {
      vi.setSystemTime(new Date(2026, 11, 18, 12, m));
      redraw(m % 2 === 1);
    }
    expect(drawn).not.toHaveBeenCalled();
    expect(times()).toEqual(["9:10 AM"]);
    // Past midnight: the next time the chat draws, both say Yesterday.
    vi.setSystemTime(new Date(2026, 11, 19, 0, 1));
    redraw(false);
    expect(times()).toEqual(["Yesterday 9:10 AM"]);
    expect(words("permission-state")).toEqual(["Denied by riley · Yesterday 9:20 AM"]);
    drawn.mockClear();
    vi.setSystemTime(new Date(2026, 11, 19, 0, 2));
    redraw(true);
    expect(drawn).not.toHaveBeenCalled();
  });

  it("the phone's 24-Hour Time switch draws each row once, every time in it", async () => {
    const user = wire({ kind: "text", from: AGENT, body: "Shipped.", created_at: at(1, 13, 4) });
    const three = [job(at(0, 13, 10), "a"), job(at(0, 13, 34), "b"), job(at(0, 14, 45), "c")];
    const guest = notice(at(0, 9, 10), "K2: a guest joined.", { kind: "info", code: "app.test_guest_added" });
    open([user, ...three, settled(denied, at(1, 13, 20)), guest]);
    const page = () => (document.body.textContent ?? "").replace(/\u00a0/g, " ");
    expect(page()).toContain("Yesterday 1:04 PM");
    const drawn = vi.mocked(systemWhen);
    try {
      phone.hour24 = true;
      await act(() => askPhoneClock());
      expect(times()).toEqual(["09:10"]);
      expect(screen.getByTestId("thread-notice-group-time").textContent).toBe("13:10 – 14:45");
      expect(words("permission-state")).toEqual(["Denied by riley · Yesterday 13:20"]);
      expect(page()).toContain("Yesterday 13:04");
      expect(page()).not.toMatch(/\d (AM|PM)/);
      // The same answer again draws nothing.
      drawn.mockClear();
      await act(() => askPhoneClock());
      expect(drawn).not.toHaveBeenCalled();
    } finally {
      phone.hour24 = null;
      await act(() => askPhoneClock());
    }
    expect(times()).toEqual(["9:10 AM"]);
  });
});
