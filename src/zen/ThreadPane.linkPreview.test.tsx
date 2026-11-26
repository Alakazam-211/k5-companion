// @vitest-environment jsdom
// Link previews in an agent Thread (K2 0.46.19 `link-preview-v1`): the
// gate, the composer's chip (typing fetches nothing; a tap fetches once),
// Send carrying the card, and the card in a bubble naming the real host.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

vi.mock("./zenScope", async () => (await import("../test/zenScopeMock")).zenScopeModule);
vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/client")>();
  return {
    ...actual,
    postThread: vi.fn(),
    getThread: vi.fn(async () => ({ ok: true, data: { items: [] } })),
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
vi.mock("../lib/openExternal", () => ({ openExternal: vi.fn(async () => undefined) }));
const lp = vi.hoisted(() => ({ fetch: vi.fn(), image: vi.fn() }));
vi.mock("../api/linkPreview", () => ({
  fetchLinkPreview: (...a: unknown[]) => lp.fetch(...a),
  loadLinkPreviewImage: (...a: unknown[]) => lp.image(...a),
  peekLinkPreviewImage: () => null,
  resolveSendPreview: async (scope: unknown, intent: { kind: string; preview?: unknown; url?: string } | undefined) =>
    !intent ? null : intent.kind === "card" ? intent.preview : lp.fetch(scope, intent.url),
}));

import { postThread } from "../api/client";
import { openExternal } from "../lib/openExternal";
import type { DaemonFeature } from "../api/scope";
import { ThreadPane } from "./ThreadPane";
import { useZenStore } from "./zenStore";
import { useComposerDrafts } from "./composerDrafts";
import { normaliseThreadItem, type ThreadMessage } from "./threadModel";
import { fakeScope } from "../test/fakeScope";
import { setZenScope } from "../test/zenScopeMock";

const ON: DaemonFeature[] = ["link-preview-v1"];
const REF = `lp:sha256-${"ab".repeat(32)}`;
const B64 = "iVBORw0KGgo=";

function message(id: string, body: string, linkPreview: unknown, from = "aspen"): ThreadMessage {
  return normaliseThreadItem({ doc: { id, seq: 1, kind: "text", from, body, created_at: 1_800_000_000, linkPreview } }, "bob")!;
}

function setup(features: DaemonFeature[] | null, thread: ThreadMessage[] = []) {
  setZenScope(fakeScope({ id: "s1", username: "bob", features }));
  useZenStore.setState({
    agentSource: "live",
    threadSource: "live",
    threadError: null,
    threadAddr: "aspen",
    threadGroupId: null,
    threadConversationId: "conv-1",
    agentId: "aspen",
    agents: [{ id: "aspen", name: "aspen", initial: "A", path: "/Users/Bob/Aspen", addr: "aspen" }],
    thread,
    outbox: [],
    landedKeys: {},
    sending: false,
    sendError: null,
  });
  return render(<ThreadPane />);
}

const input = () => screen.getByTestId("composer-input") as HTMLTextAreaElement;
const type = (text: string) => fireEvent.change(input(), { target: { value: text } });

beforeEach(() => {
  useComposerDrafts.setState({ drafts: {} });
  lp.fetch.mockReset();
  lp.image.mockReset();
  lp.image.mockResolvedValue(null);
  vi.mocked(openExternal).mockClear();
});

afterEach(() => {
  cleanup();
  vi.mocked(postThread).mockReset();
});

describe("the composer", () => {
  it("typing a URL fetches nothing; it shows the chip", () => {
    setup(ON);
    type("see https://a.example/x");
    type("see https://a.example/xy and more");
    expect(screen.getByTestId("link-preview-chip")).toBeTruthy();
    expect(lp.fetch).not.toHaveBeenCalled();
  });

  it("no URL: no chip", () => {
    setup(ON);
    type("just words");
    expect(screen.queryByTestId("link-preview-chip")).toBeNull();
  });

  it("a tap fetches once and shows the card; Send attaches it (the client drops the bytes)", async () => {
    const preview = { url: "https://a.example/x", title: "The X", image: { ref: REF, width: 10, height: 10, mime: "image/png", base64: B64 } };
    lp.fetch.mockResolvedValue(preview);
    vi.mocked(postThread).mockReturnValue(new Promise(() => {}));
    setup(ON);
    type("see https://a.example/x");
    await act(async () => {
      fireEvent.click(screen.getByTestId("link-preview-chip"));
    });
    expect(lp.fetch).toHaveBeenCalledTimes(1);
    expect(lp.fetch.mock.calls[0][1]).toBe("https://a.example/x");
    const card = await screen.findByTestId("composer-link-preview");
    await waitFor(() => expect(card.getAttribute("data-status")).toBe("ready"));
    expect(within(card).getByTestId("link-preview-title").textContent).toBe("The X");
    expect(within(card).getByTestId("link-preview-host").textContent).toBe("a.example");
    expect(screen.queryByTestId("link-preview-chip")).toBeNull();
    await act(async () => {
      fireEvent.submit(screen.getByTestId("composer-form"));
    });
    await waitFor(() => expect(postThread).toHaveBeenCalledTimes(1));
    expect(lp.fetch).toHaveBeenCalledTimes(1);
    expect(vi.mocked(postThread).mock.calls[0][7]).toEqual(preview);
    expect(screen.queryByTestId("composer-link-preview")).toBeNull();
  });

  it("× drops the card: Send fetches nothing and carries no preview", async () => {
    lp.fetch.mockResolvedValue({ url: "https://a.example/x", title: "The X" });
    vi.mocked(postThread).mockReturnValue(new Promise(() => {}));
    setup(ON);
    type("see https://a.example/x");
    await act(async () => {
      fireEvent.click(screen.getByTestId("link-preview-chip"));
    });
    await screen.findByTestId("composer-link-preview-drop");
    fireEvent.click(screen.getByTestId("composer-link-preview-drop"));
    expect(screen.queryByTestId("composer-link-preview")).toBeNull();
    expect(screen.queryByTestId("link-preview-chip")).toBeNull();
    await act(async () => {
      fireEvent.submit(screen.getByTestId("composer-form"));
    });
    await waitFor(() => expect(postThread).toHaveBeenCalledTimes(1));
    expect(lp.fetch).toHaveBeenCalledTimes(1);
    expect(vi.mocked(postThread).mock.calls[0]).toHaveLength(3);
  });

  it("without link-preview-v1: no chip, no card, no fetch", async () => {
    vi.mocked(postThread).mockReturnValue(new Promise(() => {}));
    setup([]);
    type("see https://a.example/x");
    expect(screen.queryByTestId("link-preview-chip")).toBeNull();
    await act(async () => {
      fireEvent.submit(screen.getByTestId("composer-form"));
    });
    await waitFor(() => expect(postThread).toHaveBeenCalledTimes(1));
    expect(lp.fetch).not.toHaveBeenCalled();
    expect(vi.mocked(postThread).mock.calls[0]).toHaveLength(3);
  });
});

describe("the card in a bubble", () => {
  const spoofed = {
    url: "https://www.evil.example/login",
    canonicalUrl: "https://paypal.com/login",
    siteName: "PayPal",
    title: "paypal.com — Log in",
    description: "Sign in to your account",
    image: { ref: REF, width: 600, height: 315, mime: "image/jpeg" },
  };

  it("names url's real host whatever siteName and title say; a tap opens url (canonical on another host is ignored)", async () => {
    setup(ON, [message("m1", "check https://www.evil.example/login", spoofed)]);
    const card = await screen.findByTestId("link-preview-card");
    expect(within(card).getByTestId("link-preview-host").textContent).toBe("evil.example");
    expect(card.getAttribute("aria-label")).toContain("evil.example");
    fireEvent.click(card);
    expect(openExternal).toHaveBeenCalledWith("https://www.evil.example/login");
  });

  it("canonicalUrl on the same host is what a tap opens", async () => {
    setup(ON, [message("m1", "x https://a.example/p?utm=1", { url: "https://a.example/p?utm=1", canonicalUrl: "https://a.example/p", title: "P" })]);
    fireEvent.click(await screen.findByTestId("link-preview-card"));
    expect(openExternal).toHaveBeenCalledWith("https://a.example/p");
  });

  it("the picture comes from the image route with the Thread's addr and the message id", async () => {
    lp.image.mockResolvedValue(`data:image/jpeg;base64,${B64}`);
    setup(ON, [message("m1", "check https://www.evil.example/login", spoofed)]);
    const img = (await screen.findByTestId("link-preview-img")) as HTMLImageElement;
    expect(img.getAttribute("src")).toBe(`data:image/jpeg;base64,${B64}`);
    expect(lp.image).toHaveBeenCalledWith(expect.objectContaining({ id: "s1" }), "aspen", "m1", REF);
  });

  it("an image that can't be had: the card draws without it", async () => {
    setup(ON, [message("m1", "check https://www.evil.example/login", spoofed)]);
    await screen.findByTestId("link-preview-card");
    await waitFor(() => expect(lp.image).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId("link-preview-img")).toBeNull();
  });

  it("without link-preview-v1: plain words, no card, no image read", async () => {
    setup([], [message("m1", "check https://www.evil.example/login", spoofed)]);
    await waitFor(() => expect(screen.getAllByTestId("thread-bubble")).toHaveLength(1));
    expect(screen.queryByTestId("link-preview-card")).toBeNull();
    expect(lp.image).not.toHaveBeenCalled();
  });
});
