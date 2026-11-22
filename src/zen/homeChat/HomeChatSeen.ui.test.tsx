// @vitest-environment jsdom
// The Seen line on your message (read receipts): drawn in the Thread's
// receipt line, a 1:1 tap shows the time inline, a group tap opens the
// list, and a message without a line keeps its plain status.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { parseHomeChatMessage, parseHomeChatSeenList } from "../../api/homeChatPure";
import { mountainTime } from "../threadModel";
import { HomeChatMessageRow, HomeChatSeenSheet, type HomeChatRowActions } from "./HomeChatMessageRow";
import type { SeenLine } from "./homeChatSeen";

const NO_ACTIONS: HomeChatRowActions = {
  toggleReaction: () => {},
  whoReacted: async () => null,
  jump: () => {},
  retry: () => {},
  edit: () => {},
};
const SEEN_AT = "2026-11-20T17:42:00Z";
const m = parseHomeChatMessage({ id: "5003", channel_id: "11", author_id: "100", body: "hi", created_at: SEEN_AT, seq: 3 })!;
const members = parseHomeChatSeenList([
  { memberId: "201", seenId: "5003", seenAt: SEEN_AT },
  { memberId: "202", seenId: "5003", seenAt: SEEN_AT },
]);

function row(seen: SeenLine | null, group = false, onSeenOpen?: (l: SeenLine) => void) {
  return render(
    <HomeChatMessageRow
      m={m}
      mine
      name={null}
      run={{ first: true, last: false }}
      reply={null}
      flash={false}
      held={false}
      send={null}
      readOnly={false}
      canEdit={false}
      actions={NO_ACTIONS}
      seen={seen}
      seenGroup={group}
      onSeenOpen={onSeenOpen}
    />
  );
}

afterEach(() => cleanup());

describe("the Seen line", () => {
  it("1:1: Seen in the receipt line, even mid-run; a tap shows the time, another hides it", () => {
    row({ messageId: "5003", members: members.slice(0, 1), text: "Seen" });
    const status = screen.getByTestId("home-chat-msg-status");
    expect(status.classList.contains("zen-receipt")).toBe(true);
    expect(status.getAttribute("data-receipt")).toBe("seen");
    expect(screen.getByTestId("home-chat-seen-text").textContent).toBe("Seen");
    fireEvent.click(screen.getByTestId("home-chat-seen"));
    expect(screen.getByTestId("home-chat-seen-text").textContent).toBe(`Seen ${mountainTime(Date.parse(SEEN_AT))}`);
    fireEvent.click(screen.getByTestId("home-chat-seen"));
    expect(screen.getByTestId("home-chat-seen-text").textContent).toBe("Seen");
  });

  it("group: a tap opens the list", () => {
    const open = vi.fn();
    const line = { messageId: "5003", members, text: "Seen by alice and bob" };
    row(line, true, open);
    expect(screen.getByTestId("home-chat-seen-text").textContent).toBe("Seen by alice and bob");
    fireEvent.click(screen.getByTestId("home-chat-seen"));
    expect(open).toHaveBeenCalledWith(line);
  });

  it("no line: mid-run there is no status line at all", () => {
    row(null);
    expect(screen.queryByTestId("home-chat-msg-status")).toBeNull();
    expect(screen.queryByTestId("home-chat-seen")).toBeNull();
  });

  it("the sheet lists each member with their time", () => {
    const names: Record<string, string> = { "201": "alice", "202": "bob" };
    const close = vi.fn();
    render(<HomeChatSeenSheet line={{ messageId: "5003", members, text: "Seen by alice and bob" }} nameOf={(id) => names[id]} onClose={close} />);
    const rows = screen.getAllByTestId("home-chat-seen-sheet-row");
    expect(rows.map((r) => r.textContent)).toEqual([`alice${mountainTime(Date.parse(SEEN_AT))}`, `bob${mountainTime(Date.parse(SEEN_AT))}`]);
    fireEvent.click(screen.getByTestId("home-chat-seen-sheet-done"));
    expect(close).toHaveBeenCalled();
  });
});
