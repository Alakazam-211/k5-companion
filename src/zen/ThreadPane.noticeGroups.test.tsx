// @vitest-environment jsdom
// Thread notice groups (K2 Design, thread-notice-groups) in the Thread: a
// run of 3+ job notices folds into one row with the newest time; a tap
// opens it; a new one joins it in place; unread members put the dot on
// the count; a link to a member opens the group.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";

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

import type { ThreadItem } from "../api/client";
import { ThreadPane } from "./ThreadPane";
import { useZenStore } from "./zenStore";
import { mountainTime, normaliseThreadItem, type ThreadMessage } from "./threadModel";
import { spanText, systemSpan } from "./systemWhen";
import { useUnreadStore, __resetUnreadStoreForTests } from "./unreadStore";
import { fakeScope } from "../test/fakeScope";
import { setZenScope } from "../test/zenScopeMock";
import { AGENT, SYSTEM_AUTHOR } from "./systemNotice.fixtures";

const T0 = 1_793_000_000;

function jobNotice(seq: number, name: string, verb = "added"): ThreadMessage {
  const id = `n-${seq}`;
  const item = {
    collection: "thread",
    seq,
    id,
    doc: {
      id,
      kind: "text",
      from: "k2",
      to: AGENT,
      via: "k2-job",
      body: `K2: job **${name}** ${verb} by this workspace's agent: every hour, runs \`scripts/${name}.sh\` (timeout 10m).`,
      created_at: T0 + seq * 60,
      author: { ...SYSTEM_AUTHOR },
      systemNotice: { kind: "info", code: `job.${verb}` },
    },
  } as unknown as ThreadItem;
  return normaliseThreadItem(item, "bob")!;
}

const agentMsg = (seq: number, text: string): ThreadMessage => ({
  id: `a-${seq}`,
  seq,
  text,
  from: AGENT,
  at: T0 + seq * 60,
  mine: false,
  kind: "text",
  choice: null,
});

function openRoom(thread: ThreadMessage[]) {
  useZenStore.setState({
    agentSource: "live",
    threadSource: "live",
    threadError: null,
    threadAddr: AGENT,
    threadGroupId: null,
    threadConversationId: "conv-1",
    agentId: AGENT,
    agents: [{ id: AGENT, name: AGENT, initial: "L", path: "/Users/bob/ledger", addr: AGENT }],
    thread,
    outbox: [],
    landedKeys: {},
    sending: false,
    sendError: null,
    threadFocusSeq: null,
  });
}

/** What a group of `thread[from..to]` says about when. */
const spanOf = (thread: ThreadMessage[], from: number, to: number, joint?: string) =>
  spanText(systemSpan(thread.slice(from, to + 1).map((m) => m.at)), joint);

const FOUR = () => [
  agentMsg(1, "Setting up the collectors now."),
  jobNotice(2, "collect-ovh"),
  jobNotice(3, "backup-db"),
  jobNotice(4, "sync-prices"),
  jobNotice(5, "rotate-logs"),
];

beforeEach(() => {
  setZenScope(fakeScope({ id: "s1", username: "bob", features: ["thread-system-notice-v1"] }));
  __resetUnreadStoreForTests();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  __resetUnreadStoreForTests();
  // @ts-expect-error test cleanup
  delete window.matchMedia;
});

describe("a folded run of K2 notices", () => {
  it("draws one row: the words, when they happened, Show", () => {
    const thread = FOUR();
    openRoom(thread);
    render(<ThreadPane onOpenTerminal={vi.fn()} />);
    const row = screen.getByTestId("thread-notice-group");
    expect(screen.getAllByTestId("thread-notice-group")).toHaveLength(1);
    expect(screen.getByTestId("thread-notice-group-words").textContent).toBe(
      "4 jobs added by this workspace’s agent: collect-ovh, backup-db, sync-prices and rotate-logs"
    );
    expect(screen.getByTestId("thread-notice-group-count").textContent).toBe("4 jobs added");
    expect(screen.getByTestId("thread-notice-group-time").textContent).toBe(spanOf(thread, 1, 4));
    expect(screen.getByTestId("thread-notice-group-verb").textContent).toBe("Show");
    expect(row.getAttribute("aria-expanded")).toBe("false");
    expect(row.getAttribute("aria-label")).toBe(`4 jobs added by this workspace’s agent, ${spanOf(thread, 1, 4, " to ")}. Show them.`);
    // Folded: no member rows drawn.
    expect(screen.queryByTestId("thread-system-notice")).toBeNull();
    // The agent's message is still a bubble.
    expect(screen.getAllByTestId("thread-bubble")).toHaveLength(1);
  });

  it("the agent's own Thread only: a project chat's notices never fold (K2 Design)", () => {
    const thread = FOUR();
    openRoom(thread);
    useZenStore.setState({ threadGroupId: "grp-1" });
    render(<ThreadPane onOpenTerminal={vi.fn()} />);
    expect(screen.queryByTestId("thread-notice-group")).toBeNull();
    // Each notice still shows on its own (a project chat draws them its own
    // way; folding never hides one).
    for (const name of ["collect-ovh", "backup-db", "sync-prices", "rotate-logs"]) {
      expect(screen.getByTestId("thread-content").textContent, name).toContain(name);
    }
  });

  it("two in a row stay as they are", () => {
    openRoom([agentMsg(1, "Two jobs."), jobNotice(2, "a"), jobNotice(3, "b")]);
    render(<ThreadPane onOpenTerminal={vi.fn()} />);
    expect(screen.queryByTestId("thread-notice-group")).toBeNull();
    expect(screen.getAllByTestId("thread-system-notice")).toHaveLength(2);
  });

  it("a tap opens it: the members as today's rows, each with its own time; again closes", () => {
    const thread = FOUR();
    openRoom(thread);
    render(<ThreadPane onOpenTerminal={vi.fn()} />);
    const row = screen.getByTestId("thread-notice-group");
    const members = screen.getByTestId("thread-notice-group-members");
    expect(row.getAttribute("aria-controls")).toBe(members.id);
    expect(members.getAttribute("role")).toBe("group");
    expect(members.getAttribute("aria-label")).toBe("4 jobs added by this workspace’s agent");
    fireEvent.click(row);
    expect(row.getAttribute("aria-expanded")).toBe("true");
    expect(row.getAttribute("aria-label")).toBe(`4 jobs added by this workspace’s agent, ${spanOf(thread, 1, 4, " to ")}. Hide them.`);
    expect(screen.getByTestId("thread-notice-group-verb").textContent).toBe("Hide");
    const rows = within(members).getAllByTestId("thread-system-notice");
    expect(rows).toHaveLength(4);
    expect(rows[0].textContent).toContain("collect-ovh");
    expect(within(members).getAllByTestId("notice-time").map((t) => t.textContent)).toEqual(thread.slice(1).map((m) => mountainTime(m.at)));
    // The members keep their hold menu; the group row has none.
    expect(members.querySelectorAll("[aria-haspopup='menu']")).toHaveLength(4);
    expect(row.getAttribute("aria-haspopup")).toBeNull();
    fireEvent.click(row);
    expect(row.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByTestId("thread-system-notice")).toBeNull();
  });

  it("a new one joins it in place: count, names and time change, same row", () => {
    const thread = FOUR().slice(0, 4);
    openRoom(thread);
    render(<ThreadPane onOpenTerminal={vi.fn()} />);
    const row = screen.getByTestId("thread-notice-group");
    expect(screen.getByTestId("thread-notice-group-count").textContent).toBe("3 jobs added");
    const next = jobNotice(5, "rotate-logs", "changed");
    act(() => useZenStore.setState({ thread: [...thread, next] }));
    expect(screen.getByTestId("thread-notice-group")).toBe(row);
    expect(screen.getAllByTestId("thread-notice-group")).toHaveLength(1);
    expect(screen.getByTestId("thread-notice-group-words").textContent).toBe(
      "4 job changes by this workspace’s agent: collect-ovh, backup-db, sync-prices and rotate-logs"
    );
    expect(screen.getByTestId("thread-notice-group-time").textContent).toBe(spanOf([...thread, next], 1, 4));
    // Open, a newcomer shows open too.
    fireEvent.click(row);
    const later = jobNotice(6, "inbox-sweep");
    act(() => useZenStore.setState({ thread: [...thread, next, later] }));
    expect(screen.getByTestId("thread-notice-group").getAttribute("aria-expanded")).toBe("true");
    expect(within(screen.getByTestId("thread-notice-group-members")).getAllByTestId("thread-system-notice")).toHaveLength(5);
    expect(screen.getByTestId("thread-notice-group-words").textContent).toContain("and 2 more");
  });

  it("two singles plus a third make a group", () => {
    const thread = FOUR().slice(0, 3);
    openRoom(thread);
    render(<ThreadPane onOpenTerminal={vi.fn()} />);
    expect(screen.getAllByTestId("thread-system-notice")).toHaveLength(2);
    act(() => useZenStore.setState({ thread: [...thread, jobNotice(4, "sync-prices")] }));
    expect(screen.getByTestId("thread-notice-group-count").textContent).toBe("3 jobs added");
    expect(screen.queryByTestId("thread-system-notice")).toBeNull();
  });

  it("unread members put the dot on the count (and ', new' in the label)", () => {
    useUnreadStore.setState({
      servers: {
        s1: {
          byKey: {
            "thread:conv-1": {
              kind: "thread",
              id: "conv-1",
              projectId: null,
              lastReadSeq: 3,
              lastSeq: 5,
              unread: 2,
              waiting: 0,
              muted: false,
              mutedUntil: null,
            },
          },
          total: 2,
          waitingTotal: 0,
          loaded: true,
        },
      },
    });
    openRoom(FOUR());
    render(<ThreadPane onOpenTerminal={vi.fn()} />);
    expect(screen.getByTestId("thread-notice-group-unread")).toBeTruthy();
    expect(screen.getByTestId("thread-notice-group").getAttribute("aria-label")).toBe(
      `4 jobs added by this workspace’s agent, ${spanOf(FOUR(), 1, 4, " to ")}, new. Show them.`
    );
    // No "New" divider (K2 hasn't decided on dividers).
    expect(screen.queryByText("New")).toBeNull();
  });

  it("all read: no dot", () => {
    openRoom(FOUR());
    render(<ThreadPane onOpenTerminal={vi.fn()} />);
    expect(screen.queryByTestId("thread-notice-group-unread")).toBeNull();
  });

  it("a link to a member opens its group and outlines that row", () => {
    openRoom(FOUR());
    render(<ThreadPane onOpenTerminal={vi.fn()} />);
    expect(screen.getByTestId("thread-notice-group").getAttribute("aria-expanded")).toBe("false");
    act(() => useZenStore.setState({ threadFocusSeq: 4 }));
    const row = screen.getByTestId("thread-notice-group");
    expect(row.getAttribute("aria-expanded")).toBe("true");
    const target = document.querySelector('[data-seq="4"]') as HTMLElement;
    expect(target).toBeTruthy();
    expect(screen.getByTestId("thread-notice-group-members").contains(target)).toBe(true);
    expect(target.getAttribute("data-highlight")).toBe("true");
  });
});
