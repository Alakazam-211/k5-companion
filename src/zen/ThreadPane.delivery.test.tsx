// @vitest-environment jsdom
// A Thread message that waits for its agent (`thread-delivery-state-v1`):
// the line under it, the receipt that keeps off it, and Retry.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("./zenScope", async () => (await import("../test/zenScopeMock")).zenScopeModule);
vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/client")>();
  return {
    ...actual,
    postThread: vi.fn(),
    getThread: vi.fn(),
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

import { getThread, postThread, type ThreadItem } from "../api/client";
import type { DaemonFeature } from "../api/scope";
import { ThreadPane } from "./ThreadPane";
import { useZenStore } from "./zenStore";
import { RESENT_KEY, useResentStore } from "./deliveryState";
import { healthStore } from "./multi/serverHealth";
import { normaliseThreadItem } from "./threadModel";
import { fakeScope } from "../test/fakeScope";
import { setZenScope } from "../test/zenScopeMock";

const T0 = 1_700_000_000;
const SINCE = T0 * 1000;
const WAITING = "Waiting: the agent has a question open";
type Extra = Record<string, unknown>;
const held = { delivery: { state: "held_at_prompt", since: SINCE } };
const inbox = { delivery: { state: "in_inbox", since: SINCE } };
const failed = { delivery: { state: "failed", since: SINCE } };
/** `seq` ten minutes apart by default: each its own run. */
const wire = (seq: number, body: string, from = "bob", extra: Extra = {}): ThreadItem =>
  ({ id: `m${seq}`, seq, doc: { id: `m${seq}`, seq, from, body, created_at: T0 + seq * 600, ...extra } }) as unknown as ThreadItem;
const close = (seq: number, body: string, from = "bob", extra: Extra = {}) => wire(seq, body, from, { created_at: T0 + seq, ...extra });

const ON: DaemonFeature[] = ["thread-delivery-state-v1", "post-idempotency-v1", "thread-reply-to-v1", "thread-attachments-v1"];
const scopeWith = (features: DaemonFeature[]) => setZenScope(fakeScope({ id: "s1", username: "bob", features }));

function open(items: ThreadItem[], over: Record<string, unknown> = {}, onOpenTerminal?: () => void) {
  useZenStore.setState({
    agentSource: "live",
    threadSource: "live",
    threadError: null,
    threadCached: false,
    threadAddr: "aspen",
    threadGroupId: null,
    threadConversationId: "conv-1",
    agentId: "aspen",
    agents: [{ id: "aspen", name: "aspen", initial: "A", path: "/Users/Bob/Aspen", addr: "aspen" }],
    thread: items.map((i) => normaliseThreadItem(i, "bob")!),
    outbox: [],
    landedKeys: {},
    sending: false,
    sendError: null,
    ...over,
  });
  return render(<ThreadPane onOpenTerminal={onOpenTerminal} />);
}
const frame = (i: ThreadItem) => act(() => useZenStore.getState().ingestThreadRaw(i));
const rowOf = (text: string) =>
  screen.getAllByTestId("thread-bubble").find((b) => b.textContent?.includes(text))!.closest("[data-thread-msg]") as HTMLElement;
const lineOf = (text: string) => rowOf(text).querySelector('[data-testid="thread-delivery"]') as HTMLElement | null;
const boxOf = (text: string) => rowOf(text).querySelector('[data-testid="thread-msg-time"]') as HTMLElement | null;
const said = () => screen.queryByTestId("thread-delivery-said")?.textContent ?? null;

beforeEach(() => {
  localStorage.clear();
  useResentStore.getState().reload();
  scopeWith(ON);
});
afterEach(() => {
  cleanup();
  vi.mocked(postThread).mockReset();
  vi.mocked(getThread).mockReset();
  vi.useRealTimers();
});

describe("Open terminal on the line", () => {
  const link = (text: string) => rowOf(text).querySelector('[data-testid="thread-delivery-open-terminal"]') as HTMLButtonElement | null;

  it("after a question's words only, under anyone's message, and it opens the agent's terminal", () => {
    const go = vi.fn();
    const turn = { delivery: { state: "held_in_turn", since: SINCE } };
    open(
      [wire(1, "one", "bob", held), wire(2, "two", "bob", turn), wire(3, "three", "bob", inbox), wire(4, "four", "bob", failed), wire(5, "hers", "ana", held), wire(6, "six")],
      {},
      go
    );
    expect(lineOf("one")?.textContent).toBe(`${WAITING} · Open terminal`);
    expect(link("one")?.getAttribute("aria-label")).toBe("Open terminal, aspen needs you");
    expect(lineOf("two")?.textContent).toBe("Waiting: the agent is still working");
    expect(lineOf("three")?.textContent).toBe("In the agent's inbox");
    expect(lineOf("four")?.textContent).not.toContain("terminal");
    expect(link("hers")).not.toBeNull();
    expect(document.querySelectorAll('[data-testid="thread-delivery-open-terminal"]')).toHaveLength(2);
    fireEvent.click(link("one")!);
    expect(go).toHaveBeenCalledTimes(1);
  });

  it("a press leaves focus where it is, so the keyboard stays", () => {
    open([wire(1, "one", "bob", held)], {}, vi.fn());
    expect(fireEvent.mouseDown(link("one")!)).toBe(false);
    expect(fireEvent.pointerDown(link("one")!)).toBe(false);
  });

  it("goes with the line; none where the chat has no terminal", () => {
    open([wire(1, "one", "bob", held)], {}, vi.fn());
    frame(wire(1, "one"));
    expect(link("one")).toBeNull();
    cleanup();
    open([wire(1, "one", "bob", held)]);
    expect(lineOf("one")?.textContent).toBe(WAITING);
    expect(link("one")).toBeNull();
  });
});

describe("the line", () => {
  it("each state, in the receipt's own box, warn colour only for Not delivered", () => {
    open([wire(1, "one", "bob", held), wire(2, "two", "bob", inbox), wire(3, "three", "bob", failed)]);
    expect(lineOf("one")?.textContent).toBe(WAITING);
    expect(lineOf("two")?.textContent).toBe("In the agent's inbox");
    expect(lineOf("three")?.textContent).toContain("Not delivered");
    expect(boxOf("one")?.className).toContain("zen-receipt");
    expect(boxOf("one")?.className).toContain("text-[11px]");
    expect(boxOf("one")?.getAttribute("data-receipt")).toBe("delivery");
    expect(lineOf("one")?.className).not.toContain("warn");
    expect(lineOf("three")?.className).toContain("--color-status-warn-text");
  });

  it("comes, changes and goes in the same element; the receipt comes back by itself", () => {
    open([wire(1, "one")]);
    const box = boxOf("one");
    expect(box?.getAttribute("data-receipt")).toBe("delivered");
    frame(wire(1, "one", "bob", held));
    expect(boxOf("one")).toBe(box);
    expect(box?.getAttribute("data-receipt")).toBe("delivery");
    frame(wire(1, "one", "bob", inbox));
    expect(lineOf("one")?.textContent).toBe("In the agent's inbox");
    frame(wire(1, "one"));
    expect(boxOf("one")).toBe(box);
    expect(lineOf("one")).toBeNull();
    expect(box?.getAttribute("data-receipt")).toBe("delivered");
  });

  it("says why under the words, when the server does: plain, two lines, a tap for the rest", () => {
    const because = (state: string, reason: string) => ({ delivery: { state, since: SINCE, reason } });
    open([wire(1, "one", "bob", because("failed", "The agent's AI tool isn't signed in.")), wire(2, "two", "bob", because("in_inbox", "It was closed."))]);
    const why = (text: string) => lineOf(text)?.querySelector('[data-testid="thread-delivery-reason"]');
    expect(why("one")?.textContent).toBe("The agent's AI tool isn't signed in.");
    expect(why("one")?.className).toContain("zen-delivery-reason-short");
    fireEvent.click(why("one")!);
    expect(why("one")?.className).not.toContain("zen-delivery-reason-short");
    expect(lineOf("one")?.querySelector("button")?.textContent).toBe("Not delivered · Retry");
    expect(why("two")?.textContent).toBe("It was closed.");
    frame(wire(2, "two", "bob", inbox));
    expect(lineOf("two")?.textContent).toBe("In the agent's inbox");
  });

  it("held for a turn: nothing for two seconds, not even Delivered, then its words", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    open([wire(1, "one")]);
    frame(wire(1, "one", "bob", { delivery: { state: "held_in_turn", since: Date.now() } }));
    expect(lineOf("one")).toBeNull();
    expect(boxOf("one")?.getAttribute("data-receipt")).toBeNull();
    act(() => void vi.advanceTimersByTime(1900));
    expect(lineOf("one")).toBeNull();
    expect(said()).not.toContain("working");
    act(() => void vi.advanceTimersByTime(200));
    expect(lineOf("one")?.textContent).toBe("Waiting: the agent is still working");
    expect(said()).toBe("Waiting: the agent is still working");
    frame(wire(1, "one"));
    expect(lineOf("one")).toBeNull();
    expect(boxOf("one")?.getAttribute("data-receipt")).toBe("delivered");
  });

  it("held for a quick turn: never a word; for an old one as the chat opens: at once", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    open([wire(1, "old", "bob", { delivery: { state: "held_in_turn", since: Date.now() - 5000 } }), wire(2, "quick")]);
    expect(lineOf("old")?.textContent).toBe("Waiting: the agent is still working");
    frame(wire(2, "quick", "bob", { delivery: { state: "held_in_turn", since: Date.now() } }));
    act(() => void vi.advanceTimersByTime(1000));
    frame(wire(2, "quick"));
    act(() => void vi.advanceTimersByTime(5000));
    expect(lineOf("quick")).toBeNull();
  });

  it("under someone else's message too, and gone with the field", () => {
    open([wire(1, "hers", "ana")]);
    expect(rowOf("hers").querySelector(".zen-receipt")).toBeNull();
    frame(wire(1, "hers", "ana", held));
    expect(lineOf("hers")?.textContent).toBe(WAITING);
    frame(wire(1, "hers", "ana"));
    expect(rowOf("hers").querySelector(".zen-receipt")).toBeNull();
  });

  it("three in a row share one; a mid-run line opens and shuts without a trace", () => {
    open([close(1, "one", "bob", held), close(2, "two", "bob", held), close(3, "three", "bob", held)]);
    expect(lineOf("one")).toBeNull();
    expect(lineOf("two")).toBeNull();
    expect(lineOf("three")?.textContent).toBe(WAITING);
    frame(close(2, "two", "bob", failed));
    expect(lineOf("one")?.textContent).toBe(WAITING);
    expect(lineOf("two")?.textContent).toContain("Not delivered");
    frame(close(1, "one"));
    expect(boxOf("one")).toBeNull();
  });

  it("slides where there was no box, and is gone for good once shut", () => {
    vi.useFakeTimers();
    const animate = vi.fn((..._a: unknown[]) => ({ cancel: vi.fn(), finished: Promise.resolve() }));
    Element.prototype.animate = animate as never;
    try {
      open([wire(1, "hers", "ana")]);
      frame(wire(1, "hers", "ana", held));
      expect(animate).toHaveBeenCalledTimes(1);
      frame(wire(1, "hers", "ana"));
      expect(animate).toHaveBeenCalledTimes(2);
      const shutting = screen.getByTestId("thread-delivery-theirs");
      expect(shutting.getAttribute("aria-hidden")).toBe("true");
      act(() => void vi.advanceTimersByTime(300));
      expect(screen.queryByTestId("thread-delivery-theirs")).toBeNull();
    } finally {
      // @ts-expect-error test cleanup
      delete Element.prototype.animate;
    }
  });

  it("an old server, and a project chat: nothing new at all", () => {
    scopeWith([]);
    open([wire(1, "one", "bob", failed)]);
    expect(lineOf("one")).toBeNull();
    expect(boxOf("one")?.getAttribute("data-receipt")).toBe("delivered");
    expect(said()).toBeNull();
    cleanup();
    scopeWith(ON);
    open([wire(1, "one", "bob", held)], { threadGroupId: "pg1" });
    expect(lineOf("one")).toBeNull();
    expect(boxOf("one")?.getAttribute("data-receipt")).toBe("delivered");
  });

  it("never with Waiting for connection: a queued send has its own words", () => {
    healthStore.setState({ downSince: { s1: Date.now() } });
    open([wire(1, "one", "bob", held)]);
    act(() => {
      const id = useZenStore.getState().queueOutgoing({ text: "later" });
      useZenStore.getState().patchOutgoing(id, { status: "queued" });
    });
    expect(boxOf("later")?.textContent).toBe("Waiting for connection…");
    expect(lineOf("later")).toBeNull();
    expect(boxOf("one")?.textContent).not.toContain("connection");
    healthStore.setState({ downSince: {} });
  });
});

describe("the receipt", () => {
  it("falls back to the message it applies to", () => {
    open([wire(1, "one"), wire(2, "which?", "aspen"), wire(3, "two", "bob", held)]);
    expect(boxOf("one")?.getAttribute("data-receipt")).toBe("read");
    expect(boxOf("two")?.getAttribute("data-receipt")).toBe("delivery");
  });

  it("an unknown state shows nothing and still has no receipt", () => {
    open([wire(1, "one", "bob", { delivery: { state: "somewhere_new", since: SINCE } })]);
    expect(lineOf("one")).toBeNull();
    expect(boxOf("one")?.getAttribute("data-receipt")).toBeNull();
    expect(document.querySelectorAll('[data-receipt="delivered"], [data-receipt="read"]')).toHaveLength(0);
  });

  it("bad values: an ordinary message", () => {
    for (const delivery of [null, 3, "failed", []]) {
      open([wire(1, "one", "bob", { delivery })]);
      expect(lineOf("one")).toBeNull();
      expect(boxOf("one")?.getAttribute("data-receipt")).toBe("delivered");
      cleanup();
    }
  });
});

describe("VoiceOver", () => {
  it("says an own change once, politely; nothing on opening, for others, or on arrival", () => {
    vi.useFakeTimers();
    open([wire(1, "old", "bob", failed), wire(2, "one"), wire(3, "hers", "ana")]);
    const region = screen.getByTestId("thread-delivery-said");
    expect(region.getAttribute("aria-live")).toBe("polite");
    expect(said()).toBe("");
    frame(wire(3, "hers", "ana", held));
    expect(said()).toBe("");
    frame(wire(2, "one", "bob", held));
    expect(said()).toBe(WAITING);
    act(() => void vi.advanceTimersByTime(5000));
    expect(said()).toBe("");
    frame(wire(2, "one"));
    expect(said()).toBe("");
  });
});

describe("Retry", () => {
  const button = (text: string) => rowOf(text).querySelector('[data-testid="thread-delivery-retry"]') as HTMLButtonElement | null;
  const lands = (body: string, extra: Extra = {}) => {
    vi.mocked(postThread).mockResolvedValue({ ok: true, data: { id: "m9", seq: 9 } } as never);
    vi.mocked(getThread).mockImplementation(async () => ({
      ok: true,
      data: { conversation_id: "conv-1", items: [wire(1, "one", "bob", failed), wire(9, body, "bob", extra)] },
    }));
  };

  it("reads like Not sent · Retry, on own failed messages only", () => {
    open([wire(1, "one", "bob", failed), wire(2, "hers", "ana", failed), wire(3, "two", "bob", inbox)]);
    expect(button("one")?.textContent).toBe("Not delivered · Retry");
    expect(button("one")?.getAttribute("aria-label")).toContain("Not delivered. Retry");
    expect(lineOf("hers")?.textContent).toBe("Not delivered");
    expect(button("hers")).toBeNull();
    expect(button("two")).toBeNull();
  });

  it("one tap, one new message; the failed one stays, and isn't offered again after a relaunch", async () => {
    let answer!: (v: never) => void;
    vi.mocked(postThread).mockReturnValue(new Promise((r) => (answer = r)) as never);
    const items = [wire(1, "one", "bob", failed)];
    vi.mocked(getThread).mockResolvedValue({ ok: true, data: { conversation_id: "conv-1", items: [...items, wire(9, "one")] } });
    open(items);
    const b = button("one")!;
    act(() => {
      b.click();
      b.click();
    });
    expect(useZenStore.getState().outbox).toHaveLength(1);
    expect(postThread).toHaveBeenCalledTimes(1);
    const call = vi.mocked(postThread).mock.calls[0];
    expect(call[2]).toBe("one");
    expect(call[4]).toMatch(/^[0-9a-f]{32}$/);
    expect(screen.queryByTestId("thread-delivery-retry")).toBeNull();
    expect(screen.getAllByTestId("thread-delivery")[0].textContent).toBe("Not delivered");
    expect(localStorage.getItem(RESENT_KEY)).toBeNull();
    await act(async () => answer({ ok: true, data: { id: "m9", seq: 9 } } as never));
    await waitFor(() => expect(useZenStore.getState().outbox).toHaveLength(0));
    expect(useZenStore.getState().thread.map((m) => [m.id, m.delivery?.state ?? null])).toEqual([["m1", "failed"], ["m9", null]]);
    expect(JSON.parse(localStorage.getItem(RESENT_KEY)!)).toEqual(["s1|m1"]);
    cleanup();
    useResentStore.setState({ keys: [] });
    useResentStore.getState().reload(); // a relaunch
    open(items);
    expect(lineOf("one")?.textContent).toBe("Not delivered");
    expect(button("one")).toBeNull();
  });

  it("refused: the new bubble says Not sent and holds the Retry; put back, it is offered again", async () => {
    vi.mocked(postThread).mockResolvedValue({ ok: false, error: "nope" } as never);
    open([wire(1, "one", "bob", failed)]);
    fireEvent.click(button("one")!);
    await waitFor(() => expect(screen.getByTestId("outgoing-retry")).not.toBeNull());
    expect(screen.queryByTestId("thread-delivery-retry")).toBeNull();
    expect(localStorage.getItem(RESENT_KEY)).toBeNull();
    fireEvent.click(screen.getByTestId("outgoing-restore"));
    expect(button("one")).not.toBeNull();
  });

  it("keeps the reply", async () => {
    const body = "↩ #4 aspen:\n> Which accent?\n\n  Gold.";
    lands(body, { replyTo: { seq: 4 } });
    open([wire(1, body, "bob", { ...failed, replyTo: { seq: 4 } })]);
    fireEvent.click(screen.getByTestId("thread-delivery-retry"));
    await waitFor(() => expect(postThread).toHaveBeenCalledTimes(1));
    const call = vi.mocked(postThread).mock.calls[0];
    expect(call[2]).toBe("Gold.");
    expect(call[5]).toBe(4);
    await waitFor(() => expect(useZenStore.getState().outbox).toHaveLength(0));
  });

  it("files go again by path; no Retry when one can't, and never back to the composer without them", async () => {
    const file = { kind: "file", state: "ok", path: ".k2/downloads/a.txt", name: "a.txt", size: 3, mime: "text/plain" };
    vi.mocked(postThread).mockResolvedValue({ ok: false, error: "nope" } as never);
    open([wire(1, "one", "bob", { ...failed, attachments: [file] }), wire(2, "two", "bob", { ...failed, attachments: [{ ...file, state: "gone" }] })]);
    expect(button("two")).toBeNull();
    fireEvent.click(button("one")!);
    await waitFor(() => expect(postThread).toHaveBeenCalledTimes(1));
    expect(vi.mocked(postThread).mock.calls[0][3]).toEqual([".k2/downloads/a.txt"]);
    await waitFor(() => expect(screen.getByTestId("outgoing-retry")).not.toBeNull());
    expect(screen.queryByTestId("outgoing-restore")).toBeNull();
    expect(screen.getAllByTestId("thread-files")).toHaveLength(3);
  });
});
