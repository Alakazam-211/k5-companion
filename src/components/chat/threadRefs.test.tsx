// @vitest-environment jsdom
// `#N` links in a Thread message (K2 thread-reply-to-v1): which `#N` is a
// candidate, which candidate is a link (in memory; older than what is
// loaded and confirmed by one server read; else plain), and the jump.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { ThreadMessageBody, ThreadReplyJumpContext } from "../../zen/ThreadMessageBody";
import {
  THREAD_REF_MAX_PROBES,
  THREAD_REF_PROBE_CONCURRENCY,
  ThreadRefProvider,
  ThreadRefResolver,
  findThreadRefs,
  resetThreadRefAnswers,
  type ThreadRefProbe,
} from "./threadRefs";

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i++) await act(async () => {});
}

const links = () => screen.queryAllByTestId("thread-ref-link").map((el) => el.textContent);

function Thread({
  seqs,
  hasMore = false,
  probe = null,
  jump = () => {},
  threadKey = "s1\naspen\nc1",
  children,
}: {
  seqs: number[];
  hasMore?: boolean;
  probe?: ThreadRefProbe | null;
  jump?: (seq: number) => void;
  threadKey?: string;
  children: ReactNode;
}) {
  return (
    <ThreadRefProvider threadKey={threadKey} seqs={seqs} hasMore={hasMore} probe={probe} jump={jump}>
      {children}
    </ThreadRefProvider>
  );
}

beforeEach(() => {
  resetThreadRefAnswers();
});

afterEach(() => {
  cleanup();
});

describe("which #N is a candidate", () => {
  it("a #N in prose, at the start, after a space or punctuation", () => {
    expect(findThreadRefs("#12 and (#13), see #14.").map((r) => r.seq)).toEqual([12, 13, 14]);
    const [r] = findThreadRefs("see #42");
    expect(r).toEqual({ start: 4, end: 7, seq: 42 });
  });

  it("never after a letter, digit, _, &, #, / or \\, nor before a letter, digit or _", () => {
    for (const text of ["GH#22", "a1#22", "x_#22", "&#22", "##22", "path/#22", "back\\#22", "#22a", "#22_x", "#2b", "#0"]) {
      expect(findThreadRefs(text)).toEqual([]);
    }
  });
});

describe("#N in a Thread message", () => {
  it("one of this Thread's messages in memory is a link; the tap jumps to it", () => {
    const jump = vi.fn();
    render(
      <Thread seqs={[40, 41, 42]} jump={jump}>
        <ThreadMessageBody text="Look at #42 again." />
      </Thread>
    );
    expect(links()).toEqual(["#42"]);
    fireEvent.click(screen.getByTestId("thread-ref-link"));
    expect(jump).toHaveBeenCalledWith(42);
    fireEvent.keyDown(screen.getByTestId("thread-ref-link"), { key: "Enter" });
    expect(jump).toHaveBeenCalledTimes(2);
  });

  it("never in code, a fenced block or a link", () => {
    render(
      <Thread seqs={[42]}>
        <ThreadMessageBody text={"`#42` and [see #42](https://example.com/#42)\n\n```\n#42\n```"} />
      </Thread>
    );
    expect(links()).toEqual([]);
  });

  it("not after a letter, digit, _, &, #, / or \\", () => {
    render(
      <Thread seqs={[42]}>
        <ThreadMessageBody text={"GH#42 a1#42 x_#42 ##42 path/#42 back\\\\#42 ok #42"} />
      </Thread>
    );
    expect(links()).toEqual(["#42"]);
  });

  it("a seq that isn't a message here stays plain text, until it arrives", () => {
    const { rerender } = render(
      <Thread seqs={[40, 41]}>
        <ThreadMessageBody text="See #43 and #39." />
      </Thread>
    );
    expect(links()).toEqual([]);
    expect(document.body.textContent).toContain("See #43 and #39.");
    rerender(
      <Thread seqs={[40, 41, 43]}>
        <ThreadMessageBody text="See #43 and #39." />
      </Thread>
    );
    expect(links()).toEqual(["#43"]);
  });

  it("no provider (the corpus, Home chat, a project chat): plain text, no marks", () => {
    render(<ThreadMessageBody text="See #42." />);
    expect(links()).toEqual([]);
    expect(document.querySelector("[data-thread-ref]")).toBeNull();
  });

  it("a project chat (`off`): plain text", () => {
    render(
      <ThreadRefProvider threadKey="k" seqs={[42]} hasMore={false} probe={null} jump={() => {}} off>
        <ThreadMessageBody text="See #42." />
      </ThreadRefProvider>
    );
    expect(links()).toEqual([]);
  });

  it("older than everything loaded while more history exists: one read, then a link", async () => {
    const probe = vi.fn(async (seq: number) => seq === 7);
    render(
      <Thread seqs={[40, 41]} hasMore probe={probe}>
        <ThreadMessageBody text="Back in #7 and #8, and again #7." />
        <ThreadMessageBody text="Also #7." />
      </Thread>
    );
    expect(links()).toEqual([]);
    await flush();
    expect(probe.mock.calls.map((c) => c[0]).sort()).toEqual([7, 8]);
    expect(links()).toEqual(["#7", "#7", "#7"]);
  });

  it("no more history, or newer than the newest: never asked", async () => {
    const probe = vi.fn(async () => true);
    render(
      <Thread seqs={[40, 41]} hasMore={false} probe={probe}>
        <ThreadMessageBody text="#7 #99" />
      </Thread>
    );
    await flush();
    expect(probe).not.toHaveBeenCalled();
    expect(links()).toEqual([]);
  });

  it("the answer is kept per Thread and seq: opening the Thread again doesn't ask", async () => {
    const probe = vi.fn(async () => true);
    const view = render(
      <Thread seqs={[40]} hasMore probe={probe}>
        <ThreadMessageBody text="#7" />
      </Thread>
    );
    await flush();
    expect(probe).toHaveBeenCalledTimes(1);
    view.unmount();
    const again = vi.fn(async () => true);
    render(
      <Thread seqs={[40]} hasMore probe={again}>
        <ThreadMessageBody text="#7" />
      </Thread>
    );
    await flush();
    expect(again).not.toHaveBeenCalled();
    expect(links()).toEqual(["#7"]);
    cleanup();
    // Another Thread asks for itself.
    const other = vi.fn(async () => false);
    render(
      <Thread seqs={[40]} hasMore probe={other} threadKey="s1\nops\nc2">
        <ThreadMessageBody text="#7" />
      </Thread>
    );
    await flush();
    expect(other).toHaveBeenCalledTimes(1);
    expect(links()).toEqual([]);
  });

  it("a read that fails: plain text, and not kept", async () => {
    const probe = vi.fn(async () => {
      throw new Error("offline");
    });
    const view = render(
      <Thread seqs={[40]} hasMore probe={probe}>
        <ThreadMessageBody text="#7" />
      </Thread>
    );
    await flush();
    expect(links()).toEqual([]);
    view.unmount();
    const again = vi.fn(async () => true);
    render(
      <Thread seqs={[40]} hasMore probe={again}>
        <ThreadMessageBody text="#7" />
      </Thread>
    );
    await flush();
    expect(again).toHaveBeenCalledTimes(1);
    expect(links()).toEqual(["#7"]);
  });

  it("a reply's quote strip and words: the strip jumps by replyTo.seq over the header's #N", () => {
    const jump = vi.fn();
    render(
      <ThreadReplyJumpContext.Provider value={jump}>
        <ThreadMessageBody text={"↩ #42 aspen:\n> Ship it?\n\n  Yes."} replyTo={{ seq: 41 }} />
      </ThreadReplyJumpContext.Provider>
    );
    const strip = screen.getByTestId("reply-quote");
    expect(strip.getAttribute("data-reply-seq")).toBe("41");
    fireEvent.click(strip);
    expect(jump).toHaveBeenCalledWith(41);
  });

  it("without replyTo the strip jumps by the header's #N", () => {
    const jump = vi.fn();
    render(
      <ThreadReplyJumpContext.Provider value={jump}>
        <ThreadMessageBody text={"↩ #42 aspen:\n> Ship it?\n\nYes."} />
      </ThreadReplyJumpContext.Provider>
    );
    fireEvent.click(screen.getByTestId("reply-quote"));
    expect(jump).toHaveBeenCalledWith(42);
  });
});

describe("the resolver's reads", () => {
  it("at most one read in flight per seq, a few at once, a cap per open", async () => {
    const waiting: Array<(v: boolean) => void> = [];
    const probe = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          waiting.push(resolve);
        })
    );
    const a = new ThreadRefResolver("t1", probe);
    const b = new ThreadRefResolver("t1", probe);
    a.setLoaded([100], true);
    b.setLoaded([100], true);
    expect(a.resolves(5)).toBe("ask");
    a.request(5);
    a.request(5);
    b.request(5);
    expect(a.resolves(5)).toBe("pending");
    expect(b.resolves(5)).toBe("pending");
    for (const s of [6, 7, 8]) a.request(s);
    await Promise.resolve();
    expect(probe).toHaveBeenCalledTimes(THREAD_REF_PROBE_CONCURRENCY);
    waiting.shift()?.(true);
    await vi.waitFor(() => expect(probe).toHaveBeenCalledTimes(THREAD_REF_PROBE_CONCURRENCY + 1));
    expect(a.resolves(5)).toBe(true);
    await vi.waitFor(() => expect(b.resolves(5)).toBe(true));
    // Every seq asked once only.
    while (waiting.length) {
      waiting.shift()?.(false);
      await new Promise((r) => setTimeout(r, 0));
    }
    expect(probe.mock.calls.map((c) => (c as unknown[])[0])).toEqual([5, 6, 7, 8]);
    expect(a.resolves(6)).toBe(false);

    const capped = new ThreadRefResolver("t2", async () => true);
    capped.setLoaded([10_000], true);
    for (let s = 1; s <= THREAD_REF_MAX_PROBES; s++) capped.request(s);
    expect(capped.resolves(THREAD_REF_MAX_PROBES + 1)).toBe(false);
  });
});
