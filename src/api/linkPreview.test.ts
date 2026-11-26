// Link preview calls (K2 0.46.19 `link-preview-v1`): the fetch, Send's cap,
// and the picture route (addr + id, kept in memory by ref, bounded).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const scoped = vi.hoisted(() => vi.fn());
vi.mock("./scopedFetch", () => ({ NOT_CONNECTED: "Not connected", scopedFetch: (...a: unknown[]) => scoped(...a) }));

import {
  IMAGE_CACHE_MAX,
  __resetLinkPreviewForTests,
  fetchLinkPreview,
  loadLinkPreviewImage,
  peekLinkPreviewImage,
  resolveSendPreview,
} from "./linkPreview";
import { LINK_PREVIEW_SEND_CAP_MS } from "./linkPreviewPure";
import { fakeScope } from "../test/fakeScope";

const REF = `lp:sha256-${"ab".repeat(32)}`;
const refN = (n: number) => `lp:sha256-${n.toString(16).padStart(64, "0")}`;
const B64 = "iVBORw0KGgo=";
const ok = (body: unknown) => ({ status: 200, ok: true, text: JSON.stringify(body) });
const scope = fakeScope({ id: "s1", features: ["link-preview-v1"] });

beforeEach(() => {
  __resetLinkPreviewForTests();
  scoped.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("fetchLinkPreview", () => {
  it("POSTs the URL once; Send while it runs waits on the same call", async () => {
    let answer!: (v: unknown) => void;
    scoped.mockReturnValue(new Promise((r) => (answer = r)));
    const a = fetchLinkPreview(scope, "https://a.example/x");
    const b = resolveSendPreview(scope, { kind: "auto", url: "https://a.example/x" }, LINK_PREVIEW_SEND_CAP_MS);
    expect(scoped).toHaveBeenCalledTimes(1);
    const [, path, opts] = scoped.mock.calls[0] as [unknown, string, { method: string; body: string }];
    expect(path).toBe("/cli/link-preview/fetch");
    expect(opts.method).toBe("POST");
    expect(JSON.parse(opts.body)).toEqual({ url: "https://a.example/x" });
    answer(ok({ ok: true, url: "https://a.example/x", title: "X", image: { ref: REF, width: 10, height: 10, mime: "image/png", base64: B64 } }));
    expect((await a)?.title).toBe("X");
    expect((await b)?.title).toBe("X");
    // Its picture is kept by ref: the sent card draws it without a read.
    expect(peekLinkPreviewImage("s1", REF)).toBe(`data:image/png;base64,${B64}`);
  });

  it("a refusal or an error is null, never a throw", async () => {
    scoped.mockResolvedValueOnce({ status: 403, ok: false, text: JSON.stringify({ ok: false, error: { code: "blocked_host" } }) });
    expect(await fetchLinkPreview(scope, "https://a.example/x")).toBeNull();
    scoped.mockRejectedValueOnce(new Error("Request timed out"));
    expect(await fetchLinkPreview(scope, "https://a.example/x")).toBeNull();
  });
});

describe("resolveSendPreview", () => {
  it("a card goes as it is (no fetch)", async () => {
    const preview = { url: "https://a.example/x", title: "X" };
    expect(await resolveSendPreview(scope, { kind: "card", preview }, 2500)).toBe(preview);
    expect(scoped).not.toHaveBeenCalled();
  });

  it("no card: waits at most the cap, then sends without", async () => {
    vi.useFakeTimers();
    scoped.mockReturnValue(new Promise(() => {}));
    let done: unknown = "pending";
    void resolveSendPreview(scope, { kind: "auto", url: "https://a.example/x" }, LINK_PREVIEW_SEND_CAP_MS).then((v) => (done = v));
    await vi.advanceTimersByTimeAsync(LINK_PREVIEW_SEND_CAP_MS - 1);
    expect(done).toBe("pending");
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBeNull();
  });
});

describe("loadLinkPreviewImage", () => {
  it("asks the image route with the Thread's addr and the message id, then keeps it by ref", async () => {
    scoped.mockResolvedValue(ok({ ok: true, mime: "image/jpeg", width: 600, height: 315, ref: REF, base64: B64 }));
    const url = await loadLinkPreviewImage(scope, "aspen", "m1", REF);
    expect(url).toBe(`data:image/jpeg;base64,${B64}`);
    expect(scoped).toHaveBeenCalledTimes(1);
    const [, path, opts] = scoped.mock.calls[0] as [unknown, string, { query: Record<string, string> }];
    expect(path).toBe("/cli/thread/link-preview-image");
    expect(opts.query).toEqual({ addr: "aspen", id: "m1" });
    // Another message with the same picture: from memory.
    expect(await loadLinkPreviewImage(scope, "aspen", "m2", REF)).toBe(url);
    expect(scoped).toHaveBeenCalledTimes(1);
  });

  it("a failure is null (the card draws without), and is not asked again at once", async () => {
    scoped.mockResolvedValue({ status: 404, ok: false, text: "{}" });
    expect(await loadLinkPreviewImage(scope, "aspen", "m1", REF)).toBeNull();
    expect(await loadLinkPreviewImage(scope, "aspen", "m1", REF)).toBeNull();
    expect(scoped).toHaveBeenCalledTimes(1);
  });

  it("memory is bounded: the least recently used picture goes first", async () => {
    scoped.mockImplementation(async (_s: unknown, _p: string, o: { query: { id: string } }) =>
      ok({ ok: true, mime: "image/png", width: 1, height: 1, ref: refN(Number(o.query.id)), base64: B64 })
    );
    for (let i = 0; i <= IMAGE_CACHE_MAX; i++) await loadLinkPreviewImage(scope, "aspen", String(i), refN(i));
    expect(peekLinkPreviewImage("s1", refN(0))).toBeNull();
    expect(peekLinkPreviewImage("s1", refN(1))).not.toBeNull();
    expect(peekLinkPreviewImage("s1", refN(IMAGE_CACHE_MAX))).not.toBeNull();
  });
});
