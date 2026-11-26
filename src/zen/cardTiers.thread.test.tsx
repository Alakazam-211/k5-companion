// @vitest-environment jsdom
// Permission card tiers (K2 0.46.19/20, `cards=3`) on the open Thread: plain
// choice cards (general kinds draw from their prompt and options), secret
// cards and the read-only stub. Every answer echoes the drawn doc's
// `shownSha256`; a 409 `card_changed` redraws from the doc in its body and
// says so; a 403 `card_not_for_you` says whose it is; `canAnswer: false`
// draws read-only with one line why.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const tauriFetch = vi.fn();
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: (...a: unknown[]) => tauriFetch(...a) }));
vi.mock("./zenScope", async () => (await import("../test/zenScopeMock")).zenScopeModule);
vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/client")>();
  return {
    ...actual,
    postThread: vi.fn(),
    getThread: vi.fn(),
    voidThreadCard: vi.fn(),
    answerThread: vi.fn(),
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

import { answerThread } from "../api/client";
import { CARD_CHANGED_TEXT, CARD_NOT_FOR_YOU_TEXT } from "../api/permissionCards";
import { ThreadPane, messageMenuText } from "./ThreadPane";
import { useZenStore } from "./zenStore";
import { pool } from "./multi/pool";
import { cardFallback, normaliseThreadItem, type ThreadMessage } from "./threadModel";
import { fakeScope } from "../test/fakeScope";
import { setZenScope } from "../test/zenScopeMock";

const T0 = 1_700_000_000;
const VALUE = "sk_live_tiers-value-never-kept-42";

const msg = (doc: Record<string, unknown>, seq: number): ThreadMessage =>
  normaliseThreadItem({ id: doc.id, seq, doc } as never, "bob")!;

/** A plain choice card under cards=3 (a general kind, for a person). */
function choiceDoc(over: Record<string, unknown> = {}, choice: Record<string, unknown> = {}) {
  return {
    id: "ch1",
    kind: "choice",
    from: "aspen",
    to: "aspen",
    created_at: T0,
    body: "Share the Q3 report with Sam?",
    cardTier: "general",
    cardKind: "share",
    shownSha256: "sha-choice-1",
    cardFor: { kind: "person", id: "u_sam", name: "Sam" },
    canAnswer: true,
    choice: {
      prompt: "Share the Q3 report with Sam?",
      options: [{ label: "Share" }, { label: "Not now" }],
      status: "pending",
      general: { kind: "share", what: "Q3 report", someFieldThisBuildDoesNotKnow: 1 },
      ...choice,
    },
    ...over,
  };
}

function secretDoc(over: Record<string, unknown> = {}, secret: Record<string, unknown> = {}) {
  return {
    id: "sec1",
    kind: "secret",
    from: "aspen",
    to: "aspen",
    created_at: T0,
    body: "Paste the Stripe key.",
    via: "card",
    cardTier: "general",
    cardKind: "secret",
    shownSha256: "sha-secret-1",
    cardFor: null,
    canAnswer: true,
    secret: {
      name: "STRIPE_KEY",
      status: "pending",
      prompt: "Paste the Stripe key.",
      scope: "workspace",
      hosts: ["https://api.stripe.com:443"],
      delivery: "fetch",
      inject: { dst: "header:Authorization", fmt: "Bearer {}" },
      expiresAt: Math.floor(Date.now() / 1000) + 86400,
      ...secret,
    },
    ...over,
  };
}

function openRoom(thread: ThreadMessage[]) {
  useZenStore.setState({
    agentSource: "live",
    threadSource: "live",
    threadError: null,
    threadAddr: "aspen",
    threadGroupId: null,
    threadConversationId: "conv-1",
    agentId: "aspen",
    agents: [{ id: "aspen", name: "aspen", initial: "A", path: "/home/bob/aspen", addr: "aspen" }],
    thread,
    outbox: [],
    landedKeys: {},
    sending: false,
    sendError: null,
    answeringId: null,
    answerError: null,
    answerErrorId: null,
  });
}

function reply(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, headers: { get: () => "application/json" }, text: async () => JSON.stringify(body) };
}

function answerWith(...replies: ReturnType<typeof reply>[]) {
  const queue = [...replies];
  tauriFetch.mockImplementation(async (url: unknown) =>
    String(url).includes("/cli/thread/answer") ? queue.shift() ?? reply(500, {}) : reply(200, {})
  );
}

function answers() {
  return tauriFetch.mock.calls
    .filter((c) => String(c[0]).includes("/cli/thread/answer"))
    .map((c) => JSON.parse(String((c[1] as RequestInit).body)) as Record<string, unknown>);
}

beforeEach(() => {
  setZenScope(fakeScope({ id: "s1", username: "bob", base: "https://s1.k2.example" }));
  pool.store.setState({ entries: {} });
  vi.mocked(answerThread).mockReset();
});

afterEach(() => {
  cleanup();
  tauriFetch.mockReset();
  vi.restoreAllMocks();
});

describe("plain choice cards under cards=3", () => {
  it("a general kind draws from its prompt and options, with its For line and no Admin mark", () => {
    const m = msg(choiceDoc(), 3);
    expect(m.choice?.general).toEqual({ kind: "share" });
    expect(m.tiers).toMatchObject({ tier: "general", cardKind: "share", shownSha256: "sha-choice-1", canAnswer: true });
    openRoom([m]);
    render(<ThreadPane />);
    expect(screen.getByText("Share the Q3 report with Sam?")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Share" })).toHaveProperty("disabled", false);
    expect(screen.getByRole("button", { name: "Not now" })).toBeTruthy();
    expect(screen.getByTestId("card-for").textContent).toBe("For Sam");
    expect(screen.queryByTestId("card-admin-mark")).toBeNull();
    expect(screen.queryByTestId("card-read-only")).toBeNull();
    // 44pt hit areas on the options.
    expect((screen.getByRole("button", { name: "Share" }) as HTMLElement).style.minHeight).toBe("44px");
  });

  it("a general kind this build doesn't know still draws its prompt and options", () => {
    openRoom([msg(choiceDoc({ cardKind: "teleport" }, { general: { kind: "teleport" } }), 3)]);
    render(<ThreadPane />);
    expect(screen.getByText("Share the Q3 report with Sam?")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Share" })).toBeTruthy();
    expect(screen.queryByTestId("card-fallback")).toBeNull();
  });

  it("an admin-tier choice shows the Admin mark", () => {
    openRoom([msg(choiceDoc({ cardTier: "admin", cardFor: null }), 3)]);
    render(<ThreadPane />);
    expect(screen.getByTestId("card-admin-mark").textContent).toBe("Admin");
    expect(screen.queryByTestId("card-for")).toBeNull();
  });

  it("the answer echoes shownSha256", async () => {
    vi.mocked(answerThread).mockResolvedValue({ ok: true, data: {} });
    openRoom([msg(choiceDoc(), 3)]);
    render(<ThreadPane />);
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    await waitFor(() =>
      expect(answerThread).toHaveBeenCalledWith(expect.anything(), "aspen", "ch1", "Share", { shownSha256: "sha-choice-1" })
    );
  });

  it("canAnswer false: no live options, no Dismiss, one line why", () => {
    for (const [why, text] of [
      ["not_for_you", "This is for someone else."],
      ["admin_only", "Only an admin can answer this."],
      ["closed", "This request is closed."],
      ["answered", "Already answered."],
    ]) {
      openRoom([msg(choiceDoc({ canAnswer: false, canAnswerWhy: why }), 3)]);
      render(<ThreadPane />);
      expect(screen.getByRole("button", { name: "Share" }), why).toHaveProperty("disabled", true);
      expect(screen.getByRole("button", { name: "Not now" }), why).toHaveProperty("disabled", true);
      expect(screen.queryByTestId("thread-card-dismiss"), why).toBeNull();
      expect(screen.getByTestId("card-read-only").textContent, why).toBe(text);
      cleanup();
    }
  });

  it("canAnswer false never posts, even if asked", async () => {
    openRoom([msg(choiceDoc({ canAnswer: false, canAnswerWhy: "not_for_you" }), 3)]);
    await useZenStore.getState().answerChoice("ch1", "Share");
    expect(answerThread).not.toHaveBeenCalled();
  });

  it("a 409 card_changed redraws from the doc in its body and shows the line; nothing is resent", async () => {
    const current = choiceDoc({ shownSha256: "sha-choice-2", body: "Share the Q4 report with Sam?" }, { prompt: "Share the Q4 report with Sam?" });
    vi.mocked(answerThread).mockResolvedValue({ ok: false, status: 409, code: "card_changed", error: "the card changed", cardDoc: current });
    openRoom([msg(choiceDoc(), 3)]);
    render(<ThreadPane />);
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    await waitFor(() => expect(screen.getByTestId("choice-error").textContent).toBe(CARD_CHANGED_TEXT));
    expect(screen.getByText("Share the Q4 report with Sam?")).toBeTruthy();
    const m = useZenStore.getState().thread[0];
    expect(m.seq).toBe(3);
    expect(m.tiers?.shownSha256).toBe("sha-choice-2");
    expect(answerThread).toHaveBeenCalledTimes(1);
    // Answering again echoes the new sha.
    vi.mocked(answerThread).mockResolvedValue({ ok: true, data: {} });
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    await waitFor(() =>
      expect(answerThread).toHaveBeenLastCalledWith(expect.anything(), "aspen", "ch1", "Share", { shownSha256: "sha-choice-2" })
    );
  });

  it("a 403 card_not_for_you shows its line", async () => {
    vi.mocked(answerThread).mockResolvedValue({ ok: false, status: 403, code: "card_not_for_you", error: "not yours" });
    openRoom([msg(choiceDoc(), 3)]);
    render(<ThreadPane />);
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    await waitFor(() => expect(screen.getByTestId("choice-error").textContent).toBe(CARD_NOT_FOR_YOU_TEXT));
  });

  it("a cards=2 choice answers exactly as before (no sha, no marks)", async () => {
    vi.mocked(answerThread).mockResolvedValue({ ok: true, data: {} });
    const plain = choiceDoc();
    for (const k of ["cardTier", "cardKind", "shownSha256", "cardFor", "canAnswer"]) delete (plain as Record<string, unknown>)[k];
    const m = msg(plain, 3);
    expect(m.tiers).toBeUndefined();
    openRoom([m]);
    render(<ThreadPane />);
    expect(screen.queryByTestId("card-tier-header")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    await waitFor(() => expect(answerThread).toHaveBeenCalledWith(expect.anything(), "aspen", "ch1", "Share"));
  });
});

describe("the read-only stub", () => {
  const stub = {
    canAnswer: false,
    canAnswerWhy: "admin_only",
    cardTier: "admin",
    createdAt: T0,
    id: "st1",
    kind: "card_stub",
    required: "admin",
    state: "waiting",
    text: "Waiting on an administrator.",
  };

  it("draws K2's words, the Admin mark and the line; no buttons, no fallback, no menu", () => {
    const m = msg(stub, 5);
    expect(cardFallback(m)).toBe(false);
    expect(messageMenuText(m)).toBe("");
    openRoom([m]);
    render(<ThreadPane />);
    expect(screen.getByTestId("card-stub-text").textContent).toBe("Waiting on an administrator.");
    expect(screen.getByTestId("card-admin-mark")).toBeTruthy();
    expect(screen.getByTestId("card-read-only").textContent).toBe("Only an admin can answer this.");
    expect(screen.queryByTestId("card-fallback")).toBeNull();
    expect(screen.getByTestId("card-stub").querySelectorAll("button")).toHaveLength(0);
  });
});

describe("secret cards under cards=3", () => {
  const field = () => screen.getByTestId("secret-field") as HTMLInputElement;

  it("Save echoes shownSha256 with client phone", async () => {
    answerWith(reply(200, { ok: true, status: "set", ref: "k2v://ws/aspen/STRIPE_KEY" }));
    openRoom([msg(secretDoc(), 4)]);
    render(<ThreadPane />);
    fireEvent.change(field(), { target: { value: VALUE } });
    await act(async () => {
      fireEvent.click(screen.getByTestId("secret-save"));
    });
    expect(answers()).toHaveLength(1);
    expect(answers()[0]).toMatchObject({ addr: "aspen", id: "sec1", secret: VALUE, client: "phone", shownSha256: "sha-secret-1" });
  });

  it("a 409 card_changed redraws from the body, empties the field and says so; nothing is resent", async () => {
    const current = secretDoc({ shownSha256: "sha-secret-2" }, { prompt: "Paste the Stripe live key." });
    answerWith(reply(409, { ok: false, error: { code: "card_changed", hint: "the card changed" }, card: current }));
    openRoom([msg(secretDoc(), 4)]);
    render(<ThreadPane />);
    fireEvent.change(field(), { target: { value: VALUE } });
    await act(async () => {
      fireEvent.click(screen.getByTestId("secret-save"));
    });
    await waitFor(() => expect(screen.getByTestId("secret-error").textContent).toBe(CARD_CHANGED_TEXT));
    expect(screen.getByTestId("secret-prompt").textContent).toContain("Paste the Stripe live key.");
    expect(useZenStore.getState().thread[0].tiers?.shownSha256).toBe("sha-secret-2");
    expect(useZenStore.getState().thread[0].seq).toBe(4);
    expect(field().value).toBe("");
    expect(answers()).toHaveLength(1);
    expect(JSON.stringify(useZenStore.getState().thread)).not.toContain(VALUE);
  });

  it("a 403 card_not_for_you shows its line", async () => {
    answerWith(reply(403, { ok: false, error: { code: "card_not_for_you", hint: "not yours" } }));
    openRoom([msg(secretDoc(), 4)]);
    render(<ThreadPane />);
    fireEvent.change(field(), { target: { value: VALUE } });
    await act(async () => {
      fireEvent.click(screen.getByTestId("secret-save"));
    });
    await waitFor(() => expect(screen.getByTestId("secret-error").textContent).toBe(CARD_NOT_FOR_YOU_TEXT));
  });

  it("canAnswer false: no field, no buttons, one line why", () => {
    openRoom([msg(secretDoc({ canAnswer: false, canAnswerWhy: "not_for_you", cardFor: { kind: "agent", id: "sales", name: "sales" } }), 4)]);
    render(<ThreadPane />);
    expect(screen.getByTestId("secret-header")).toBeTruthy();
    expect(screen.queryByTestId("secret-field")).toBeNull();
    expect(screen.queryByTestId("secret-save")).toBeNull();
    expect(screen.queryByTestId("secret-reopen")).toBeNull();
    expect(screen.getByTestId("card-for").textContent).toBe("For the agent sales");
    expect(screen.getByTestId("card-read-only").textContent).toBe("This is for someone else.");
  });
});
