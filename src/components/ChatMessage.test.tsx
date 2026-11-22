// @vitest-environment jsdom
import { afterEach, describe, it, expect, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("../lib/clipboard", () => ({ copyPlainText: vi.fn(async () => "written") }));

import { copyPlainText } from "../lib/clipboard";
import { ChatMessage, ChatMessageBody } from "./ChatMessage";
import { FileLinkProvider } from "./chat/fileLinks";

afterEach(() => {
  cleanup();
});

describe("ChatMessageBody", () => {
  it("renders markdown lists, emphasis, and code", () => {
    render(
      <ChatMessageBody text={"**Hello**\n\n- one\n- two\n\n`code`"} />,
    );
    expect(screen.getByText("Hello").tagName).toBe("STRONG");
    expect(screen.getByText("one").closest("li")).not.toBeNull();
    expect(screen.getByText("code").tagName).toBe("CODE");
  });

  it("renders a fenced code block", () => {
    render(<ChatMessageBody text={"```\nconst x = 1\n```"} />);
    expect(screen.getByText("const x = 1")).not.toBeNull();
    expect(document.querySelector("pre")).not.toBeNull();
  });

  it("links an @file mention the server confirms, keeping the @", async () => {
    const open = vi.fn();
    const transport = vi.fn(async (_ws: string, paths: string[]) => ({
      links: paths.map((p) =>
        p === "AGENTS.md" ? { input: p, linkable: true, kind: "file" as const, rel: p, path: "/work/app/AGENTS.md" } : { input: p, linkable: false },
      ),
    }));
    render(
      <FileLinkProvider workspace="app" transport={transport} open={open}>
        <ChatMessageBody text={"look at @AGENTS.md and @notes.md"} />
      </FileLinkProvider>,
    );
    const link = await screen.findByTestId("chat-file-link");
    expect(link.textContent).toBe("AGENTS.md");
    expect(document.querySelector(".chat-markdown")?.textContent).toBe("look at @AGENTS.md and @notes.md");
    expect(transport).toHaveBeenCalledTimes(1);
    expect(transport.mock.calls[0]).toEqual(["app", ["AGENTS.md", "notes.md"]]);
    fireEvent.click(link);
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ path: "/work/app/AGENTS.md" }), undefined, undefined);
  });

  it("leaves paths plain when the server can't be reached", async () => {
    const transport = vi.fn(async () => {
      throw new Error("offline");
    });
    render(
      <FileLinkProvider workspace="app" transport={transport} open={vi.fn()}>
        <ChatMessageBody text={"see src/app.ts"} />
      </FileLinkProvider>,
    );
    await waitFor(() => expect(transport).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.queryByTestId("chat-file-link")).toBeNull();
    expect(screen.getByText("src/app.ts").getAttribute("role")).toBeNull();
  });

  it("puts a Copy button on a fenced block that copies its text", async () => {
    render(<ChatMessageBody text={"```\nline one\nline two\n```"} />);
    const button = screen.getByRole("button", { name: "Copy code" });
    fireEvent.click(button);
    await waitFor(() => expect(copyPlainText).toHaveBeenCalledWith("line one\nline two"));
    await waitFor(() => expect(button.textContent).toBe("Copied"));
  });

  it("draws an image as a link and never loads it", () => {
    render(<ChatMessageBody text={"![a cat](https://example.com/cat.png)"} />);
    expect(document.querySelector("img")).toBeNull();
    expect(screen.getByRole("link").textContent).toBe("\u{1F5BC}︎ a cat");
  });

  it("a copied selection takes drawn emoji selectors back out", () => {
    render(<ChatMessageBody text={"⏸ Paused"} />);
    const p = document.querySelector(".chat-markdown p")!;
    expect(p.textContent).toBe("⏸️ Paused");
    const range = document.createRange();
    range.selectNodeContents(p);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    const setData = vi.fn();
    const ev = new Event("copy", { bubbles: true, cancelable: true }) as Event & { clipboardData: unknown };
    ev.clipboardData = { setData };
    p.dispatchEvent(ev);
    expect(setData).toHaveBeenCalledWith("text/plain", "⏸ Paused");
    expect(ev.defaultPrevented).toBe(true);
  });
});

describe("ChatMessage", () => {
  it("labels the owner as given (You) and others by author", () => {
    const { rerender } = render(
      <ChatMessage
        author="You"
        isOwner
        timeLabel="now"
        body="mine"
      />,
    );
    expect(screen.getByText("You")).not.toBeNull();
    rerender(
      <ChatMessage
        author="k2-agent"
        isOwner={false}
        timeLabel="1m"
        body="theirs"
      />,
    );
    expect(screen.getByText("k2-agent")).not.toBeNull();
  });
});
