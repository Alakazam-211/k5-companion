// @vitest-environment jsdom
// K2 thread-reply-to-v1 in the Thread: a whole-message reply posts its
// words and `replyTo` (no header) on a server with the feature, the text
// format without it; a part reply stays text; a reply to a message that
// is gone puts the words back; the strip and `#N` links jump.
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

import { postThread } from "../api/client";
import type { DaemonFeature } from "../api/scope";
import { ThreadPane } from "./ThreadPane";
import { useZenStore } from "./zenStore";
import { useComposerDrafts } from "./composerDrafts";
import { fakeScope } from "../test/fakeScope";
import { setZenScope } from "../test/zenScopeMock";
import { HOLD_MENU_MS } from "./useHoldMenu";
import { resetThreadRefAnswers } from "../components/chat/threadRefs";
import type { ThreadMessage } from "./threadModel";

const agentMsg = (id: string, seq: number, text: string, over: Partial<ThreadMessage> = {}): ThreadMessage => ({
  id,
  seq,
  text,
  from: "aspen",
  at: 1_760_000_000,
  mine: false,
  kind: "text",
  choice: null,
  ...over,
});

const input = () => screen.getByTestId("composer-input") as HTMLTextAreaElement;
const type = (v: string) => fireEvent.change(input(), { target: { value: v } });

function hold(el: Element) {
  vi.useFakeTimers();
  fireEvent.pointerDown(el, { clientX: 10, clientY: 10, button: 0 });
  act(() => vi.advanceTimersByTime(HOLD_MENU_MS));
  fireEvent.pointerUp(el);
  vi.useRealTimers();
}

function replyToFirst() {
  hold(screen.getAllByTestId("thread-bubble")[0]);
  fireEvent.pointerDown(screen.getByTestId("message-menu"));
  fireEvent.click(screen.getByRole("menuitem", { name: "Reply" }));
}

function setup(features: DaemonFeature[] | null) {
  setZenScope(fakeScope({ id: "s1", username: "bob", hostKey: "riley.k2.dev", label: "Riley", features }));
}

beforeEach(() => {
  localStorage.clear();
  resetThreadRefAnswers();
  useComposerDrafts.getState().reload();
  setup(["thread-reply-to-v1"]);
  vi.mocked(postThread).mockReturnValue(new Promise(() => {}));
  useZenStore.setState({
    agentSource: "live",
    threadSource: "live",
    threadError: null,
    threadAddr: "aspen",
    threadGroupId: null,
    threadConversationId: "conv-1",
    threadHasMore: false,
    threadFocusSeq: null,
    agentId: "aspen",
    agents: [{ id: "aspen", name: "Aspen", initial: "A", path: "/Users/Bob/Aspen", addr: "aspen" }],
    thread: [agentMsg("m1", 42, "Ship it?\nAll green.")],
    outbox: [],
    sending: false,
    sendError: null,
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.mocked(postThread).mockReset();
});

describe("posting a reply", () => {
  it("with thread-reply-to-v1: the words and replyTo, no header; the bubble still draws the quote", async () => {
    render(<ThreadPane />);
    replyToFirst();
    type("Yes, ship it.");
    fireEvent.click(screen.getByTestId("composer-send"));
    await waitFor(() => expect(postThread).toHaveBeenCalled());
    const call = vi.mocked(postThread).mock.calls[0];
    expect(call.slice(1)).toEqual(["aspen", "Yes, ship it.", undefined, undefined, 42]);
    expect(call.some((a) => typeof a === "string" && a.includes("↩"))).toBe(false);
    // The optimistic bubble: the quote strip from the target, then the words.
    const out = useZenStore.getState().outbox[0];
    expect(out.replyTo).toBe(42);
    const strips = screen.getAllByTestId("reply-quote");
    expect(strips[strips.length - 1].textContent).toBe("aspen: Ship it?");
  });

  it("without it: the text format, header and quote", async () => {
    setup(null);
    render(<ThreadPane />);
    replyToFirst();
    type("Yes, ship it.");
    fireEvent.click(screen.getByTestId("composer-send"));
    await waitFor(() => expect(postThread).toHaveBeenCalled());
    expect(vi.mocked(postThread).mock.calls[0].slice(1)).toEqual(["aspen", "↩ #42 aspen:\n> Ship it?\n> All green.\n\nYes, ship it."]);
  });

  async function replyToSelection() {
    const body = screen.getByTestId("thread-bubble").querySelector("[data-bubble-body]")!;
    const text = (function first(n: Node): Node {
      return n.nodeType === 3 ? n : first(n.firstChild!);
    })(body);
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, 8);
    await act(async () => {
      window.getSelection()!.removeAllRanges();
      window.getSelection()!.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
      await new Promise((r) => setTimeout(r, 30));
    });
    fireEvent.click(screen.getByTestId("selection-reply"));
  }

  it("a reply to part of a message (rev 2): the words, replyTo and replyQuote; the bubble's strip is the part", async () => {
    useZenStore.setState({ thread: [agentMsg("m1", 42, "Ship it? All green.")] });
    render(<ThreadPane />);
    await replyToSelection();
    type("Yes.");
    fireEvent.click(screen.getByTestId("composer-send"));
    await waitFor(() => expect(postThread).toHaveBeenCalled());
    expect(vi.mocked(postThread).mock.calls[0].slice(1)).toEqual(["aspen", "Yes.", undefined, undefined, 42, "Ship it?"]);
    expect(useZenStore.getState().outbox[0]).toMatchObject({ replyTo: 42, replyQuote: "Ship it?" });
    const strip = screen.getByTestId("reply-quote");
    expect(strip.textContent).toBe("aspen (part): Ship it?");
    expect(strip.getAttribute("data-reply-part")).toBe("true");
  });

  it("without the feature a part reply stays text", async () => {
    setup(null);
    useZenStore.setState({ thread: [agentMsg("m1", 42, "Ship it? All green.")] });
    render(<ThreadPane />);
    await replyToSelection();
    type("Yes.");
    fireEvent.click(screen.getByTestId("composer-send"));
    await waitFor(() => expect(postThread).toHaveBeenCalled());
    expect(vi.mocked(postThread).mock.calls[0].slice(1)).toEqual(["aspen", "↩ part of #42 aspen:\n> Ship it?\n\nYes."]);
  });

  it("400 reply_quote_not_in_target anyway: once more in the text format", async () => {
    vi.mocked(postThread)
      .mockResolvedValueOnce({ ok: false, status: 400, error: "not in #42", code: "reply_quote_not_in_target" } as never)
      .mockReturnValue(new Promise(() => {}));
    useZenStore.setState({ thread: [agentMsg("m1", 42, "Ship it? All green.")] });
    render(<ThreadPane />);
    await replyToSelection();
    type("Yes.");
    fireEvent.click(screen.getByTestId("composer-send"));
    await waitFor(() => expect(postThread).toHaveBeenCalledTimes(2));
    expect(vi.mocked(postThread).mock.calls[0].slice(1)).toEqual(["aspen", "Yes.", undefined, undefined, 42, "Ship it?"]);
    expect(vi.mocked(postThread).mock.calls[1].slice(1)).toEqual(["aspen", "↩ part of #42 aspen:\n> Ship it?\n\nYes."]);
  });

  it.each(["reply_not_found", "reply_deleted"])("%s: \"That message is gone\", the words back in the field, no reply", async (code) => {
    vi.mocked(postThread).mockResolvedValue({ ok: false, status: 404, error: "no message #42", code } as never);
    render(<ThreadPane />);
    replyToFirst();
    type("Yes, ship it.");
    fireEvent.click(screen.getByTestId("composer-send"));
    await waitFor(() => expect(input().value).toBe("Yes, ship it."));
    expect(useZenStore.getState().outbox).toEqual([]);
    expect(screen.getByTestId("composer-label").textContent).toBe("That message is gone");
    expect(screen.queryByTestId("reply-chip")).toBeNull();
    // Sent again, it is a plain message.
    vi.mocked(postThread).mockReset();
    vi.mocked(postThread).mockReturnValue(new Promise(() => {}));
    fireEvent.click(screen.getByTestId("composer-send"));
    await waitFor(() => expect(postThread).toHaveBeenCalled());
    expect(vi.mocked(postThread).mock.calls[0].slice(1)).toEqual(["aspen", "Yes, ship it."]);
  });

  it("a Thread that refuses replyTo (a ticket's discussion: usage) gets the text format", async () => {
    vi.mocked(postThread)
      .mockResolvedValueOnce({ ok: false, status: 400, error: "a ticket's discussion doesn't take replyTo", code: "usage" } as never)
      .mockReturnValue(new Promise(() => {}));
    render(<ThreadPane />);
    replyToFirst();
    type("Yes.");
    fireEvent.click(screen.getByTestId("composer-send"));
    await waitFor(() => expect(postThread).toHaveBeenCalledTimes(2));
    expect(vi.mocked(postThread).mock.calls[0].slice(1)).toEqual(["aspen", "Yes.", undefined, undefined, 42]);
    expect(vi.mocked(postThread).mock.calls[1].slice(1)).toEqual(["aspen", "↩ #42 aspen:\n> Ship it?\n> All green.\n\nYes."]);
  });

  it("gone while words are already in the field: the bubble stays, holding the words alone", async () => {
    let answer: (v: unknown) => void = () => {};
    vi.mocked(postThread).mockReturnValue(new Promise((r) => (answer = r)) as never);
    render(<ThreadPane />);
    replyToFirst();
    type("Yes, ship it.");
    fireEvent.click(screen.getByTestId("composer-send"));
    await waitFor(() => expect(postThread).toHaveBeenCalled());
    type("Something else");
    await act(async () => answer({ ok: false, status: 404, error: "deleted", code: "reply_deleted" }));
    await waitFor(() => expect(useZenStore.getState().outbox[0]?.status).toBe("failed"));
    const out = useZenStore.getState().outbox[0];
    expect(out.text).toBe("Yes, ship it.");
    expect(out.replyTo).toBeUndefined();
    expect(out.error).toBe("That message is gone");
    expect(input().value).toBe("Something else");
  });
});

describe("a live frame", () => {
  it("lands with its replyTo, and a changed replyTo replaces it", () => {
    useZenStore.getState().ingestThreadRaw({
      id: "m3",
      seq: 43,
      doc: { id: "m3", seq: 43, from: "aspen", body: "↩ #42 aspen:\n> Ship it?\n\n  Done.", created_at: 1_760_000_100, replyTo: { seq: 42 } },
    } as never);
    expect(useZenStore.getState().thread.find((m) => m.id === "m3")?.replyTo).toEqual({ seq: 42 });
    useZenStore.getState().ingestThreadRaw({
      id: "m3",
      seq: 43,
      doc: { id: "m3", seq: 43, from: "aspen", body: "↩ #42 aspen:\n> Ship it?\n\n  Done.", created_at: 1_760_000_100, replyTo: { seq: 42, cardId: "c-1" } },
    } as never);
    expect(useZenStore.getState().thread.find((m) => m.id === "m3")?.replyTo).toEqual({ seq: 42, cardId: "c-1" });
  });
});

describe("a part reply's strip", () => {
  it("replyTo.part draws the part, with the stored quote", () => {
    useZenStore.setState({
      thread: [
        agentMsg("m1", 42, "Ship it? All green."),
        agentMsg("m2", 43, "↩ part of #42 aspen:\n> All green.\n\n  Good.", {
          mine: true,
          from: "bob",
          replyTo: { seq: 42, part: true, quote: "All green." },
        }),
      ],
    });
    render(<ThreadPane />);
    const strip = screen.getByTestId("reply-quote");
    expect(strip.textContent).toBe("aspen (part): All green.");
    expect(strip.getAttribute("aria-label")).toBe("Reply to part of aspen: All green.. Show the original");
  });
});

describe("jumping", () => {
  it("the strip jumps by the doc's replyTo.seq over the header's #N", () => {
    useZenStore.setState({
      thread: [
        agentMsg("m0", 41, "Ship it?"),
        agentMsg("m2", 43, "↩ #42 aspen:\n> Ship it?\n\n  Yes.", { mine: true, from: "bob", replyTo: { seq: 41 } }),
      ],
    });
    render(<ThreadPane />);
    const setState = vi.spyOn(useZenStore, "setState");
    fireEvent.click(screen.getByTestId("reply-quote"));
    expect(setState).toHaveBeenCalledWith({ threadFocusSeq: 41 });
    setState.mockRestore();
  });

  it("a #N naming a loaded message is a link that jumps; another #N is text", () => {
    useZenStore.setState({
      thread: [agentMsg("m1", 42, "Ship it?"), agentMsg("m2", 43, "As in #42, not #7.")],
    });
    render(<ThreadPane />);
    const link = screen.getByTestId("thread-ref-link");
    expect(link.textContent).toBe("#42");
    expect(screen.getAllByTestId("thread-ref-link")).toHaveLength(1);
    const setState = vi.spyOn(useZenStore, "setState");
    fireEvent.click(link);
    expect(setState).toHaveBeenCalledWith({ threadFocusSeq: 42 });
    setState.mockRestore();
  });

});
