// @vitest-environment jsdom
// A K2 notice's row: the chip and words, the kind's tone, and its buttons.
// Send again posts `{thread, doc}` to /cli/thread/resend on the Thread's
// server (busy, then a quiet done line; a 409 says why; any other failure
// shows an error line and keeps the button). Open its terminal opens this
// chat's agent; a desktop-only step says so instead of a dead button.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("./zenScope", async () => (await import("../test/zenScopeMock")).zenScopeModule);
vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/client")>();
  return { ...actual, postNoticeAction: vi.fn() };
});

import { postNoticeAction } from "../api/client";
import { ThreadSystemNoticeRow, type NoticeTerminal } from "./ThreadSystemNotice";
import { parseSystemNotice, type SystemNotice } from "./systemNotice";
import { ACTION_NOTICES, AGENT, DELIVERY_NOTICES, INFO_NOTICES, UNKNOWN_CODE_NOTICE, resendAction } from "./systemNotice.fixtures";
import { useZenStore } from "./zenStore";
import { fakeScope } from "../test/fakeScope";
import { setZenScope } from "../test/zenScopeMock";
import type { ThreadItem } from "../api/client";

const post = vi.mocked(postNoticeAction);
const notice = (it: ThreadItem): SystemNotice => parseSystemNotice((it as { doc: unknown }).doc)!;
const here = (open: (() => void) | null = vi.fn()): NoticeTerminal => ({ addr: AGENT, open, none: false });

function draw(n: SystemNotice, terminal: NoticeTerminal = here()) {
  return render(<ThreadSystemNoticeRow notice={n} holdId="n" terminal={terminal} />);
}

let refresh: ReturnType<typeof vi.fn>;
beforeEach(() => {
  setZenScope(fakeScope({ id: "s1", username: "me", features: ["thread-system-notice-v1"] }));
  post.mockReset();
  refresh = vi.fn(async () => {});
  useZenStore.setState({ refreshOpenThread: refresh } as never);
});
afterEach(() => cleanup());

describe("the notice row", () => {
  it("is a row, not a bubble: the K2 label, the words without the lead, no picture", () => {
    draw(notice(INFO_NOTICES.jobRemoved));
    const row = screen.getByTestId("thread-system-notice");
    expect(row.getAttribute("data-notice-kind")).toBe("info");
    expect(row.getAttribute("data-notice-code")).toBe("job.removed");
    expect(row.textContent).toContain("K2 · system");
    expect(row.querySelector("[data-notice-text]")?.textContent).toBe("job nightly-backup removed by pat.");
    expect(row.textContent).not.toContain("K2: ");
    expect(row.querySelector('[data-testid="thread-bubble"]')).toBeNull();
    expect(row.querySelector('[data-testid="thread-msg-picture"]')).toBeNull();
    // Info is quiet: no warning mark, no buttons.
    expect(row.querySelector('[data-notice-icon="warn"]')).toBeNull();
    expect(row.querySelector("[data-notice-action]")).toBeNull();
  });

  it("a delivery notice stands out: the warning mark and its two buttons, each at least 44pt", () => {
    draw(notice(DELIVERY_NOTICES.neverReadIn));
    const row = screen.getByTestId("thread-system-notice");
    expect(row.getAttribute("data-notice-kind")).toBe("delivery");
    expect(row.querySelector('[data-notice-icon="warn"]')).not.toBeNull();
    const buttons = Array.from(row.querySelectorAll<HTMLButtonElement>("[data-notice-action]"));
    expect(buttons.map((b) => b.textContent)).toEqual(["Send again", "Open its terminal"]);
    for (const b of buttons) expect(parseInt(b.style.minHeight, 10)).toBeGreaterThanOrEqual(44);
    // Send again is the one to press.
    expect(buttons[0].hasAttribute("data-primary")).toBe(true);
    expect(buttons[1].hasAttribute("data-primary")).toBe(false);
  });

  it("draws an unknown code by its kind", () => {
    draw(notice(UNKNOWN_CODE_NOTICE));
    const row = screen.getByTestId("thread-system-notice");
    expect(row.getAttribute("data-notice-kind")).toBe("delivery");
    expect(row.textContent).toContain("something new happened.");
  });
});

describe("Send again", () => {
  it("posts the notice's own body to the resend route, busy while it goes, then the done line", async () => {
    let finish!: (v: unknown) => void;
    post.mockReturnValue(new Promise((r) => (finish = r)) as never);
    draw(notice(DELIVERY_NOTICES.retryFailed));
    fireEvent.click(screen.getByTestId("notice-action-resend"));
    expect(post).toHaveBeenCalledTimes(1);
    const [scope, route, body] = post.mock.calls[0];
    expect((scope as { id: string }).id).toBe("s1");
    expect(route).toBe("thread/resend");
    expect(body).toEqual({ thread: AGENT, doc: "n-retry" });
    const busy = screen.getByTestId("notice-action-resend") as HTMLButtonElement;
    expect(busy.textContent).toBe("Sending…");
    expect(busy.disabled).toBe(true);
    expect(busy.getAttribute("aria-busy")).toBe("true");
    await act(async () => finish({ ok: true, data: { ok: true, doneAt: 5 } }));
    expect(screen.queryByTestId("notice-action-resend")).toBeNull();
    expect(screen.getByTestId("notice-done").textContent).toBe("Sent again");
    expect(refresh).toHaveBeenCalled();
  });

  it("is done from the start when the notice says so, with who pressed it", () => {
    const base = DELIVERY_NOTICES.neverReadIn as unknown as { doc: Record<string, unknown> };
    const n = parseSystemNotice({
      ...base.doc,
      systemNotice: { kind: "delivery", code: "x", actions: [resendAction("n-never", { doneAt: 9, doneBy: { kind: "user", login: "pat" } })] },
    })!;
    draw(n);
    expect(screen.queryByTestId("notice-action-resend")).toBeNull();
    expect(screen.getByTestId("notice-done").textContent).toBe("Sent again by pat");
  });

  it.each([
    ["already_resent", "Already sent again."],
    ["source_deleted", "The original message was deleted."],
    ["not_resendable", "This one can’t be sent again."],
  ])("a 409 %s says why in place of the button", async (code, words) => {
    post.mockResolvedValue({ ok: false, status: 409, code, error: "hint" });
    draw(notice(DELIVERY_NOTICES.neverReadIn));
    await act(async () => void fireEvent.click(screen.getByTestId("notice-action-resend")));
    expect(screen.queryByTestId("notice-action-resend")).toBeNull();
    expect(screen.getByTestId("notice-refused").textContent).toBe(words);
  });

  it("any other failure keeps the button and shows an error line", async () => {
    post.mockResolvedValue({ ok: false, status: 500, error: "store unavailable" });
    draw(notice(DELIVERY_NOTICES.neverReadIn));
    await act(async () => void fireEvent.click(screen.getByTestId("notice-action-resend")));
    expect(screen.getByTestId("notice-error").textContent).toBe("store unavailable");
    const again = screen.getByTestId("notice-action-resend") as HTMLButtonElement;
    expect(again.disabled).toBe(false);
    expect(again.textContent).toBe("Send again");
  });
});

describe("Open its terminal", () => {
  it("opens this chat's agent's terminal", () => {
    const open = vi.fn();
    draw(notice(DELIVERY_NOTICES.neverReadIn), here(open));
    fireEvent.click(screen.getByTestId("notice-action-open_terminal"));
    expect(open).toHaveBeenCalledTimes(1);
    expect(post).not.toHaveBeenCalled();
  });

  it("is hidden for a Voice & Chat only login (no terminals)", () => {
    draw(notice(DELIVERY_NOTICES.neverReadIn), { addr: AGENT, open: null, none: true });
    expect(screen.queryByTestId("notice-action-open_terminal")).toBeNull();
    expect(screen.queryByTestId("notice-desktop-only")).toBeNull();
    // Send again stays.
    expect(screen.getByTestId("notice-action-resend")).toBeTruthy();
  });

  it("another agent's terminal: the desktop line, not a dead button", () => {
    draw(notice(DELIVERY_NOTICES.neverReadIn), { addr: "someone-else", open: vi.fn(), none: false });
    expect(screen.queryByTestId("notice-action-open_terminal")).toBeNull();
    expect(screen.getByTestId("notice-desktop-only").textContent).toMatch(/desktop/);
  });
});

describe("action notices", () => {
  it("posts its own route and body (Turn it back on), then its done words", async () => {
    post.mockResolvedValue({ ok: true, data: {} });
    draw(notice(ACTION_NOTICES.heartbeatOff));
    expect(screen.getByTestId("thread-system-notice").getAttribute("data-notice-kind")).toBe("action");
    await act(async () => void fireEvent.click(screen.getByTestId("notice-action-heartbeat_enable")));
    expect(post.mock.calls[0].slice(1)).toEqual(["heartbeat/enable", { project: "/w/ledger", name: "triage", enabled: true }]);
    expect(screen.getByTestId("notice-done").textContent).toBe("Turned back on");
  });

  it("Switch posts the switch route; Add a login is a desktop step", async () => {
    post.mockResolvedValue({ ok: true, data: {} });
    draw(notice(ACTION_NOTICES.outOfTokens));
    expect(screen.getByTestId("notice-desktop-only").textContent).toBe("Add a login from K2 on your desktop.");
    await act(async () => void fireEvent.click(screen.getByTestId("notice-action-llm_switch")));
    expect(post.mock.calls[0].slice(1)).toEqual(["llm/accounts/switch", { id: "acc-2" }]);
    expect(screen.getByTestId("notice-done").textContent).toBe("Switched");
  });

  it("a calendar link request says to link it from the desktop", () => {
    draw(notice(ACTION_NOTICES.calendarLink));
    expect(screen.queryByTestId("notice-action-link_calendar")).toBeNull();
    expect(screen.getByTestId("notice-desktop-only").textContent).toBe("Link the calendar from K2 on your desktop.");
  });
});

describe("a K5 server (its /boot-status productName)", () => {
  beforeEach(() => {
    setZenScope(fakeScope({ id: "s1", username: "me", features: ["thread-system-notice-v1"], productName: "K5", cliName: "k5" }));
  });

  it('the chip reads "K5 · system", and the K5: lead is gone from the words', () => {
    const doc = { ...(INFO_NOTICES.jobRemoved as { doc: Record<string, unknown> }).doc, body: "K5: job **nightly-backup** removed by pat." };
    draw(parseSystemNotice(doc, "K5")!);
    const row = screen.getByTestId("thread-system-notice");
    expect(row.querySelector("[data-notice-label]")?.textContent).toBe("K5 · system");
    expect(row.getAttribute("aria-label")).toBe("K5 · system: job **nightly-backup** removed by pat.");
    expect(row.textContent).not.toContain("K2");
    expect(row.textContent).not.toContain("K5: ");
  });

  it("desktop steps name K5", () => {
    draw(notice(ACTION_NOTICES.outOfTokens));
    expect(screen.getByTestId("notice-desktop-only").textContent).toBe("Add a login from K5 on your desktop.");
    cleanup();
    draw(notice(DELIVERY_NOTICES.neverReadIn), { addr: "someone-else", open: vi.fn(), none: false });
    expect(screen.getByTestId("notice-desktop-only").textContent).toBe("Open its terminal from K5 on your desktop.");
  });

  it("a K2 server still reads K2 everywhere (backward compatible)", () => {
    setZenScope(fakeScope({ id: "s1", username: "me", features: ["thread-system-notice-v1"] }));
    draw(notice(ACTION_NOTICES.calendarLink));
    expect(screen.getByTestId("thread-system-notice").querySelector("[data-notice-label]")?.textContent).toBe("K2 · system");
    expect(screen.getByTestId("notice-desktop-only").textContent).toBe("Link the calendar from K2 on your desktop.");
  });
});
