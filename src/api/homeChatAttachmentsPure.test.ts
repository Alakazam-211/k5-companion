// Home chat files on the wire: message.attachments (daemon paths only),
// status.files, the attachments_updated frame, the file-tile vs inline
// rules, the send body and the error codes.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ServerScope } from "./scope";

const http = vi.hoisted(() => ({ scopedFetch: vi.fn() }));
vi.mock("./scopedFetch", () => ({ ...http, NOT_CONNECTED: "Not connected" }));

import {
  attachmentsLine,
  homeChatAttachmentLook,
  parseHomeChatMessage,
  parseHomeChatRefusal,
  parseHomeChatStatus,
} from "./homeChatPure";
import { parseHomeChatFrame } from "./homeChatEvents";
import { sendHomeChatMessage } from "./homeChat";
import { fetchHomeChatFile } from "./homeChatFiles";

const scope = { id: "s1", supports: () => true } as unknown as ServerScope;

const sewAttachment = (over: Record<string, unknown> = {}) => ({
  id: "77",
  filename: "photo.png",
  content_type: "image/png",
  size: 1234,
  kind: "image",
  width: 800,
  height: 600,
  inline: true,
  animated: false,
  media_pending: false,
  url: "/cli/home-chat/file?id=77",
  thumbnail_url: "/cli/home-chat/file?id=77&v=thumb",
  ...over,
});

beforeEach(() => http.scopedFetch.mockReset());

describe("message.attachments", () => {
  it("reads Sew's object with daemon paths; a non-daemon URL is dropped", () => {
    const m = parseHomeChatMessage({
      id: "5",
      channel_id: "9",
      author_id: "2",
      body: "",
      attachments: [sewAttachment({ preview_url: "https://sew.local/x", poster_url: null }), { filename: "no id" }],
    });
    expect(m?.attachments).toEqual([
      {
        id: "77",
        filename: "photo.png",
        contentType: "image/png",
        size: 1234,
        kind: "image",
        width: 800,
        height: 600,
        inline: true,
        animated: false,
        mediaPending: false,
        url: "/cli/home-chat/file?id=77",
        thumbnailUrl: "/cli/home-chat/file?id=77&v=thumb",
        previewUrl: null,
        posterUrl: null,
      },
    ]);
    // No files: no field at all.
    expect(parseHomeChatMessage({ id: "6", channel_id: "9", body: "hi" })).not.toHaveProperty("attachments");
  });

  it("inline only for PNG / JPEG / GIF / WebP with a variant; else a file tile; pending is a placeholder", () => {
    const look = (over: Record<string, unknown>) => homeChatAttachmentLook(parseHomeChatMessage({ id: "1", channel_id: "9", attachments: [sewAttachment(over)] })!.attachments![0]);
    expect(look({})).toBe("image");
    expect(look({ content_type: "image/webp", thumbnail_url: null, preview_url: "/cli/home-chat/file?id=77&v=preview" })).toBe("image");
    expect(look({ content_type: "image/svg+xml" })).toBe("file");
    expect(look({ content_type: "image/heic" })).toBe("file");
    expect(look({ content_type: "application/pdf", thumbnail_url: null })).toBe("file");
    expect(look({ content_type: "video/mp4", poster_url: "/cli/home-chat/file?id=77&v=poster" })).toBe("file");
    // no_variant: a safe image with no thumb or preview.
    expect(look({ thumbnail_url: null })).toBe("file");
    expect(look({ media_pending: true, thumbnail_url: null })).toBe("pending");
  });

  it("a line for a message of files only", () => {
    const a = (filename: string, contentType: string) => ({ filename, contentType });
    expect(attachmentsLine([a("x.png", "image/png")])).toBe("Photo");
    expect(attachmentsLine([a("x.png", "image/png"), a("y.jpg", "image/jpeg")])).toBe("2 photos");
    expect(attachmentsLine([a("report.pdf", "application/pdf")])).toBe("File: report.pdf");
    expect(attachmentsLine([a("x.png", "image/png"), a("r.pdf", "application/pdf")])).toBe("2 files");
  });
});

describe("status.files and the frame", () => {
  it("status carries the limits (maxBytes null before READY)", () => {
    expect(parseHomeChatStatus({ on: true, files: { maxBytes: null, perMessage: 10, chunkBytes: 1048576, maxRequestBytes: 8388608 } })?.files).toEqual({
      maxBytes: null,
      perMessage: 10,
      chunkBytes: 1048576,
      maxRequestBytes: 8388608,
    });
    expect(parseHomeChatStatus({ on: true })).not.toHaveProperty("files");
  });

  it("attachments_updated parses with the whole list", () => {
    const f = parseHomeChatFrame({ type: "attachments_updated", conv: "9", msg: "5", threadRoot: null, attachments: [sewAttachment()] });
    expect(f).toMatchObject({ type: "attachments_updated", conv: "9", msg: "5", threadRoot: null });
    expect(f && f.type === "attachments_updated" ? f.attachments.map((a) => a.id) : null).toEqual(["77"]);
    expect(parseHomeChatFrame({ type: "attachments_updated", conv: "9", msg: "5" })).toBeNull();
  });

  it("the new codes map to their kinds", () => {
    const kind = (status: number, code: string) => parseHomeChatRefusal(status, JSON.stringify({ ok: false, code, hint: "" })).kind;
    expect(kind(400, "too_many_files")).toBe("usage");
    expect(kind(413, "chunk_too_large")).toBe("usage");
    expect(kind(404, "upload_not_found")).toBe("not_found");
    expect(kind(404, "no_variant")).toBe("not_found");
    expect(kind(404, "file_not_found")).toBe("not_found");
    expect(kind(429, "rate_limited")).toBe("retry");
    expect(kind(403, "missing_permission")).toBe("denied");
  });
});

describe("the send body", () => {
  it("names the upload ids only when there are some; text may then be empty", async () => {
    http.scopedFetch.mockResolvedValue({ status: 200, ok: true, text: JSON.stringify({ ok: true, message: null }) });
    await sendHomeChatMessage(scope, { conv: "9", text: "", nonce: "n1", attachments: ["u1", "u2"] });
    expect(JSON.parse(http.scopedFetch.mock.calls[0][2].body)).toEqual({ conv: "9", text: "", nonce: "n1", attachments: ["u1", "u2"] });
    await sendHomeChatMessage(scope, { conv: "9", text: "hi", nonce: "n2" });
    expect(JSON.parse(http.scopedFetch.mock.calls[1][2].body)).toEqual({ conv: "9", text: "hi", nonce: "n2" });
    const empty = await sendHomeChatMessage(scope, { conv: "9", text: " ", nonce: "n3" });
    expect(empty.ok).toBe(false);
    const many = await sendHomeChatMessage(scope, { conv: "9", text: "", nonce: "n4", attachments: Array.from({ length: 11 }, (_, i) => `u${i}`) });
    expect(many).toMatchObject({ ok: false, kind: "usage" });
    expect(http.scopedFetch).toHaveBeenCalledTimes(2);
  });
});

describe("fetching a file", () => {
  it("sends If-None-Match in a header (never a token in the URL) and reads 304 and no_variant", async () => {
    http.scopedFetch.mockResolvedValueOnce({ status: 304, ok: false, text: "", etag: '"e1"' });
    const r = await fetchHomeChatFile(scope, "/cli/home-chat/file?id=77&v=thumb", { ifNoneMatch: '"e1"' });
    expect(r).toEqual({ ok: true, status: 304, etag: '"e1"' });
    const [, path, opts] = http.scopedFetch.mock.calls[0];
    expect(path).toBe("/cli/home-chat/file?id=77&v=thumb");
    expect(opts).toMatchObject({ headers: { "If-None-Match": '"e1"' }, binary: true });
    expect(JSON.stringify(opts.query ?? {})).not.toMatch(/token/);

    http.scopedFetch.mockResolvedValueOnce({ status: 404, ok: false, text: JSON.stringify({ ok: false, code: "no_variant", hint: "" }) });
    expect(await fetchHomeChatFile(scope, "/cli/home-chat/file?id=77&v=thumb")).toMatchObject({ ok: false, code: "no_variant" });

    http.scopedFetch.mockResolvedValueOnce({ status: 200, ok: true, text: "", bytes: new Uint8Array([1, 2]), etag: '"e2"', contentType: "image/jpeg" });
    expect(await fetchHomeChatFile(scope, "/cli/home-chat/file?id=77&v=original", { download: true })).toEqual({
      ok: true,
      status: 200,
      bytes: new Uint8Array([1, 2]),
      etag: '"e2"',
      contentType: "image/jpeg",
    });
    expect(http.scopedFetch.mock.calls[2][2].query).toEqual({ dl: "1" });
    expect(await fetchHomeChatFile(scope, "https://elsewhere/x")).toMatchObject({ ok: false, kind: "usage" });
  });
});
