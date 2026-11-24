// @vitest-environment jsdom
// K2's own notices in the Thread (thread-system-notice-v1): on a server
// that lists the feature, a notice is a centred system row (no bubble,
// name or picture), it ends the agent's run, and it never turns "Delivered"
// into "Read". Without the feature, the same post stays a bubble, "K2: "
// and all.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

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

import { ThreadPane, messageMenuText } from "./ThreadPane";
import { useZenStore } from "./zenStore";
import { normaliseThreadItem, type ThreadMessage } from "./threadModel";
import { fakeScope } from "../test/fakeScope";
import { setZenScope } from "../test/zenScopeMock";
import { AGENT, DELIVERY_NOTICES, INFO_NOTICES } from "./systemNotice.fixtures";

const T0 = 1_793_000_000;
const mineMsg = (id: string, seq: number, text: string, at: number): ThreadMessage => ({
  id,
  seq,
  text,
  from: "bob",
  at,
  mine: true,
  kind: "text",
  choice: null,
});
const noticeMsg = normaliseThreadItem(DELIVERY_NOTICES.neverReadIn, "bob")!;
const infoMsg = normaliseThreadItem(INFO_NOTICES.jobRemoved, "bob")!;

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
  });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  // @ts-expect-error test cleanup
  delete window.matchMedia;
});

describe("on a server that posts notices", () => {
  beforeEach(() => {
    setZenScope(fakeScope({ id: "s1", username: "bob", features: ["thread-system-notice-v1"] }));
  });

  it("draws a notice as a system row, not the agent's bubble", () => {
    openRoom([mineMsg("m1", 0, "Got tokens back.", T0), noticeMsg]);
    render(<ThreadPane onOpenTerminal={vi.fn()} />);
    const row = screen.getByTestId("thread-system-notice");
    const wrap = row.closest("[data-thread-msg]") as HTMLElement;
    expect(wrap.hasAttribute("data-thread-system-row")).toBe(true);
    expect(wrap.querySelector('[data-testid="thread-bubble"]')).toBeNull();
    expect(wrap.querySelector('[data-testid="thread-msg-meta"]')).toBeNull();
    expect(wrap.querySelector('[data-testid="thread-msg-picture"]')).toBeNull();
    expect(row.textContent).not.toContain("K2: ");
    // Only my message is a bubble.
    expect(screen.getAllByTestId("thread-bubble")).toHaveLength(1);
  });

  it("a notice after my message is not the agent reading it", () => {
    openRoom([mineMsg("m1", 0, "Got tokens back.", T0), noticeMsg]);
    render(<ThreadPane onOpenTerminal={vi.fn()} />);
    const receipt = document.querySelector("[data-receipt]");
    expect(receipt?.getAttribute("data-receipt")).toBe("delivered");
  });

  it("Open its terminal opens this chat's agent's terminal", () => {
    const open = vi.fn();
    openRoom([noticeMsg]);
    render(<ThreadPane onOpenTerminal={open} />);
    fireEvent.click(screen.getByTestId("notice-action-open_terminal"));
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("Copy and Save to stash take the words without the lead", () => {
    expect(messageMenuText(infoMsg, true)).toBe("job **nightly-backup** removed by pat.");
    expect(messageMenuText(infoMsg, false)).toBe("K2: job **nightly-backup** removed by pat.");
  });
});

describe("on a server without the feature", () => {
  beforeEach(() => {
    setZenScope(fakeScope({ id: "s1", username: "bob" }));
  });

  it("keeps every post a bubble, words as sent", () => {
    openRoom([mineMsg("m1", 0, "Got tokens back.", T0), noticeMsg]);
    render(<ThreadPane onOpenTerminal={vi.fn()} />);
    expect(screen.queryByTestId("thread-system-notice")).toBeNull();
    const bubbles = screen.getAllByTestId("thread-bubble");
    expect(bubbles).toHaveLength(2);
    expect(bubbles[1].textContent).toContain("K2: ");
  });
});
