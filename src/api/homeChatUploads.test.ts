// Home chat uploads: pieces aligned to chunkBytes with Content-Range, at
// most maxRequestBytes; resume from `committed` after a cut (never from
// zero); a resumed upload by status; an expired one made again once.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ServerScope } from "./scope";

const hc = vi.hoisted(() => ({ homeChatCall: vi.fn() }));
vi.mock("./homeChat", () => hc);

import {
  __setUploadSleepForTests,
  contentRange,
  nextRangeEnd,
  parseHomeChatUpload,
  resumable,
  uploadFailsForGood,
  uploadHomeChatFile,
} from "./homeChatUploads";
import { clientRefusal, parseHomeChatRefusal } from "./homeChatPure";

const MiB = 1_048_576;
const scope = { id: "s1" } as unknown as ServerScope;

function blobOf(n: number): Blob {
  const b = new Uint8Array(n);
  for (let i = 0; i < n; i++) b[i] = i % 251;
  return new Blob([b]);
}

type Call = { path: string; opts: { method?: string; query?: Record<string, string>; body?: Record<string, unknown>; bytes?: Uint8Array; headers?: Record<string, string> } };
const calls = (): Call[] => hc.homeChatCall.mock.calls.map(([, path, opts]) => ({ path, opts: opts ?? {} }));
const dataCalls = () => calls().filter((c) => c.path.endsWith("/data"));

/** A server holding one upload: answers create, data (in order) and status. */
function server(opts: { size: number; chunkBytes?: number; maxRequestBytes?: number; failDataAt?: number[]; committedAfterCut?: number } = { size: 0 }) {
  let committed = 0;
  let dataN = 0;
  const limits = { chunkBytes: opts.chunkBytes ?? MiB, maxRequestBytes: opts.maxRequestBytes ?? 8 * MiB };
  const up = () => ({ ok: true, body: { upload: { id: "u1", conv: "9", filename: "f.bin", size: opts.size, committed, complete: committed >= opts.size, ...limits, expiresAt: "x" } } });
  hc.homeChatCall.mockImplementation(async (_s: unknown, path: string, o: Call["opts"]) => {
    if (path.endsWith("/create")) return up();
    if (path.endsWith("/status")) return up();
    if (path.endsWith("/data")) {
      dataN += 1;
      if (opts.failDataAt?.includes(dataN)) {
        // The cut landed part of it on the server.
        if (opts.committedAfterCut != null) committed = opts.committedAfterCut;
        return clientRefusal("network", "connection lost");
      }
      const m = /bytes (\d+)-(\d+)\/(\d+)/.exec(o.headers?.["Content-Range"] ?? "");
      if (!m || Number(m[1]) !== committed) return parseHomeChatRefusal(416, JSON.stringify({ code: "usage", details: { sew: {} } }));
      committed = Number(m[2]) + 1;
      return up();
    }
    return { ok: true, body: {} };
  });
}

beforeEach(() => {
  hc.homeChatCall.mockReset();
  __setUploadSleepForTests(async () => {});
});

describe("ranges", () => {
  it("whole chunks from committed, at most the request size and maxRequestBytes; the last may be short", () => {
    const L = { chunkBytes: MiB, maxRequestBytes: 8 * MiB };
    expect(nextRangeEnd(0, 10 * MiB, L)).toBe(4 * MiB);
    expect(nextRangeEnd(8 * MiB, 10 * MiB, L)).toBe(10 * MiB);
    expect(nextRangeEnd(0, 10 * MiB, { chunkBytes: MiB, maxRequestBytes: 2 * MiB })).toBe(2 * MiB);
    // A request never goes past maxRequestBytes, even when asked for more.
    expect(nextRangeEnd(0, 100 * MiB, L, 64 * MiB)).toBe(8 * MiB);
    // At least one chunk.
    expect(nextRangeEnd(0, 3 * MiB, { chunkBytes: 2 * MiB, maxRequestBytes: MiB })).toBe(2 * MiB);
    expect(contentRange(0, 4 * MiB, 10 * MiB)).toBe(`bytes 0-${4 * MiB - 1}/${10 * MiB}`);
  });

  it("reads the upload answer (wrapped or bare)", () => {
    expect(parseHomeChatUpload({ ok: true, upload: { id: "u1", size: 5, committed: 2, complete: false } })).toMatchObject({
      id: "u1",
      size: 5,
      committed: 2,
      chunkBytes: MiB,
      maxRequestBytes: 8 * MiB,
    });
    expect(parseHomeChatUpload({ upload: {} })).toBeNull();
  });
});

describe("uploadHomeChatFile", () => {
  it("creates, then sends raw pieces with Content-Range from committed, and answers the id", async () => {
    const size = 10 * MiB + 5;
    server({ size });
    const seen: number[] = [];
    const r = await uploadHomeChatFile(scope, "9", blobOf(size), "f.bin", { contentType: "application/pdf", onProgress: (s) => seen.push(s) });
    expect(r).toEqual({ ok: true, id: "u1" });
    const create = calls()[0];
    expect(create.path).toBe("/cli/home-chat/uploads/create");
    expect(create.opts.body).toEqual({ conv: "9", filename: "f.bin", size, contentType: "application/pdf" });
    const d = dataCalls();
    expect(d.map((c) => c.opts.headers?.["Content-Range"])).toEqual([
      `bytes 0-${4 * MiB - 1}/${size}`,
      `bytes ${4 * MiB}-${8 * MiB - 1}/${size}`,
      `bytes ${8 * MiB}-${size - 1}/${size}`,
    ]);
    expect(d.map((c) => c.opts.bytes?.length)).toEqual([4 * MiB, 4 * MiB, 2 * MiB + 5]);
    expect(d[0].opts.query).toEqual({ id: "u1" });
    expect(d[0].opts.headers?.["Content-Type"]).toBe("application/octet-stream");
    // The bytes are the file's own, at that offset.
    expect(d[1].opts.bytes?.[0]).toBe((4 * MiB) % 251);
    expect(seen[seen.length - 1]).toBe(size);
  });

  it("keeps each request within the server's maxRequestBytes", async () => {
    server({ size: 5 * MiB, maxRequestBytes: 2 * MiB });
    await uploadHomeChatFile(scope, "9", blobOf(5 * MiB), "f.bin");
    expect(dataCalls().map((c) => c.opts.bytes?.length)).toEqual([2 * MiB, 2 * MiB, MiB]);
  });

  it("after a cut asks status and goes on from committed, never from zero", async () => {
    const size = 10 * MiB;
    // The second piece is cut after the server took 6 MiB of it.
    server({ size, failDataAt: [2], committedAfterCut: 6 * MiB });
    const r = await uploadHomeChatFile(scope, "9", blobOf(size), "f.bin");
    expect(r).toEqual({ ok: true, id: "u1" });
    const starts = dataCalls().map((c) => Number(/bytes (\d+)-/.exec(c.opts.headers?.["Content-Range"] ?? "")?.[1]));
    expect(starts).toEqual([0, 4 * MiB, 6 * MiB]);
    expect(calls().some((c) => c.path.endsWith("/status"))).toBe(true);
    expect(calls().filter((c) => c.path.endsWith("/create"))).toHaveLength(1);
  });

  it("resumes an earlier upload by status (no new create)", async () => {
    const size = 6 * MiB;
    server({ size, failDataAt: [], committedAfterCut: 0 });
    // The server already holds 4 MiB of it.
    let committed = 4 * MiB;
    hc.homeChatCall.mockImplementation(async (_s: unknown, path: string, o: Call["opts"]) => {
      const up = { ok: true, body: { upload: { id: "u7", size, committed, complete: committed >= size, chunkBytes: MiB, maxRequestBytes: 8 * MiB } } };
      if (path.endsWith("/data")) {
        const m = /bytes (\d+)-(\d+)/.exec(o.headers?.["Content-Range"] ?? "")!;
        committed = Number(m[2]) + 1;
      }
      return up;
    });
    const created = vi.fn();
    const r = await uploadHomeChatFile(scope, "9", blobOf(size), "f.bin", { uploadId: "u7", onCreated: created });
    expect(r).toEqual({ ok: true, id: "u7" });
    expect(calls()[0].path).toBe("/cli/home-chat/uploads/status");
    expect(calls().some((c) => c.path.endsWith("/create"))).toBe(false);
    expect(created).not.toHaveBeenCalled();
    expect(dataCalls()[0].opts.headers?.["Content-Range"]).toBe(`bytes ${4 * MiB}-${6 * MiB - 1}/${size}`);
  });

  it("an expired upload (upload_not_found) is made again", async () => {
    const size = MiB;
    server({ size });
    const base = hc.homeChatCall.getMockImplementation()!;
    hc.homeChatCall.mockImplementation(async (s: unknown, path: string, o: Call["opts"]) =>
      path.endsWith("/status") ? parseHomeChatRefusal(404, JSON.stringify({ code: "upload_not_found" })) : base(s, path, o)
    );
    const created = vi.fn();
    const r = await uploadHomeChatFile(scope, "9", blobOf(size), "f.bin", { uploadId: "gone", onCreated: created });
    expect(r).toEqual({ ok: true, id: "u1" });
    expect(created).toHaveBeenCalledWith("u1");
  });

  it("stops between pieces when the send is dropped", async () => {
    server({ size: 10 * MiB });
    let n = 0;
    const r = await uploadHomeChatFile(scope, "9", blobOf(10 * MiB), "f.bin", { cancelled: () => ++n > 1 });
    expect(r.ok).toBe(false);
    expect(dataCalls()).toHaveLength(1);
  });

  it("a refusal for good is not resumed", async () => {
    hc.homeChatCall.mockResolvedValue(parseHomeChatRefusal(413, JSON.stringify({ code: "too_large", details: { max: 10 } })));
    const r = await uploadHomeChatFile(scope, "9", blobOf(20), "f.bin");
    expect(r).toMatchObject({ ok: false, code: "too_large" });
    expect(uploadFailsForGood(r as never)).toBe(true);
    expect(resumable(clientRefusal("network", "x"))).toBe(true);
    expect(uploadFailsForGood(clientRefusal("network", "x"))).toBe(false);
    expect(resumable(parseHomeChatRefusal(429, JSON.stringify({ code: "rate_limited" })))).toBe(true);
    expect(uploadFailsForGood(parseHomeChatRefusal(403, JSON.stringify({ code: "missing_permission" })))).toBe(true);
  });
});
