// Files to a DM or channel: the send body (ids in the order picked, text
// may be empty), a Retry that keeps its nonce and ids and resumes a cut
// upload, aborts on a dropped send and on a refusal for good, the limits,
// HEIC → JPEG before create, and `attachments_updated`.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ServerScope } from "../../api/scope";
import type { HomeChatAttachment, HomeChatMessage } from "../../api/homeChatPure";

const api = vi.hoisted(() => ({
  sendHomeChatMessage: vi.fn(),
  openHomeChatDm: vi.fn(),
  fetchHomeChatMembers: vi.fn(),
  homeChatGateNow: vi.fn(() => ({ files: null as null | Record<string, unknown> })),
}));
vi.mock("../../api/homeChat", () => ({ ...api, HOME_CHAT_PAGE_DEFAULT: 50, HOME_CHAT_PAGE_MAX: 100 }));
const up = vi.hoisted(() => ({ uploadHomeChatFile: vi.fn(), abortHomeChatUpload: vi.fn(async (_scope: unknown, _id: string) => ({ ok: true })) }));
vi.mock("../../api/homeChatUploads", async (orig) => ({ ...(await orig<typeof import("../../api/homeChatUploads")>()), ...up }));

import { applyHomeChatFrame, dropHomeChatSend, retryHomeChatSend, sendHomeChat, __resetHomeChatActionsForTests } from "./homeChatActions";
import { resetHomeChatStore, useHomeChatStore } from "./homeChatStore";
import { convKey } from "./homeChatModel";
import { FILES_NOT_ALLOWED, __resetLocalPreviewsForTests, homeChatAttachLimits, homeChatAttachUpload } from "./homeChatAttach";
import { clientRefusal, parseHomeChatRefusal } from "../../api/homeChatPure";
import type { ImageCodec } from "../imagePrep";

const scope = { id: "s1", username: () => "sam" } as unknown as ServerScope;
const KEY = convKey("s1", "9");
const file = (name: string, size = 4, type = "image/png") => new File([new Uint8Array(size)], name, { type });
const sends = () => Object.values(useHomeChatStore.getState().sends[KEY] ?? {});
const messages = () => useHomeChatStore.getState().convs[KEY]?.messages ?? [];

/** uploadHomeChatFile answering `u-<name>` and saying it was created. */
function uploadsOk() {
  up.uploadHomeChatFile.mockImplementation(async (_s, _c, _f: File, name: string, o: { onCreated?: (id: string) => void }) => {
    o.onCreated?.(`u-${name}`);
    return { ok: true, id: `u-${name}` };
  });
}

beforeEach(() => {
  resetHomeChatStore();
  __resetHomeChatActionsForTests();
  __resetLocalPreviewsForTests();
  for (const f of [...Object.values(api), ...Object.values(up)]) f.mockReset();
  api.homeChatGateNow.mockReturnValue({ files: null });
  api.fetchHomeChatMembers.mockResolvedValue({ ok: false, kind: "network", code: "network", hint: "", status: null });
  up.abortHomeChatUpload.mockResolvedValue({ ok: true });
  useHomeChatStore.getState().setPeople("s1", { me: { ext: "k2:owner", memberId: "1" }, people: [] });
  useHomeChatStore.getState().patchConv(KEY, { messages: [], loaded: true });
});

describe("sending files", () => {
  it("uploads in the order picked, then sends their ids with the words (which may be empty)", async () => {
    uploadsOk();
    api.sendHomeChatMessage.mockResolvedValue({ ok: true, message: null });
    let nonce = "";
    const ok = await sendHomeChat(scope, "9", { text: "", files: [file("b.png"), file("a.pdf", 9, "application/pdf")] }, { onQueued: (n) => (nonce = n) });
    expect(ok).toBe(true);
    expect(up.uploadHomeChatFile.mock.calls.map((c) => c[3])).toEqual(["b.png", "a.pdf"]);
    expect(api.sendHomeChatMessage).toHaveBeenCalledWith(scope, {
      conv: "9",
      text: "",
      nonce,
      replyTo: null,
      attachments: ["u-b.png", "u-a.pdf"],
    });
    expect(sends()).toHaveLength(0);
  });

  it("the unsent bubble shows the files at once (pictures from the phone)", async () => {
    up.uploadHomeChatFile.mockReturnValue(new Promise(() => {}));
    void sendHomeChat(scope, "9", { text: "look", files: [file("p.png"), file("d.pdf", 3, "application/pdf")] });
    const m = messages()[0] as HomeChatMessage;
    expect(m.id.startsWith("~")).toBe(true);
    const att = m.attachments as HomeChatAttachment[];
    expect(att.map((a) => a.filename)).toEqual(["p.png", "d.pdf"]);
    expect(att[0].localUrl).toMatch(/^blob:/);
    expect(att[1].localUrl).toBeUndefined();
  });

  it("a Retry keeps its nonce and its finished uploads, and resumes the one that was cut", async () => {
    up.uploadHomeChatFile.mockImplementation(async (_s, _c, _f: File, name: string, o: { onCreated?: (id: string) => void }) => {
      o.onCreated?.(`u-${name}`);
      return name === "b.png" ? clientRefusal("network", "lost") : { ok: true, id: `u-${name}` };
    });
    let nonce = "";
    expect(await sendHomeChat(scope, "9", { text: "x", files: [file("a.png"), file("b.png")] }, { onQueued: (n) => (nonce = n) })).toBe(false);
    expect(sends()[0]).toMatchObject({ status: "failed" });
    expect(sends()[0].final).toBeUndefined();
    expect(api.sendHomeChatMessage).not.toHaveBeenCalled();
    // A cut is not for good: nothing aborted.
    expect(up.abortHomeChatUpload).not.toHaveBeenCalled();

    up.uploadHomeChatFile.mockReset();
    uploadsOk();
    api.sendHomeChatMessage.mockResolvedValue({ ok: true, message: null });
    expect(await retryHomeChatSend(scope, "9", nonce)).toBe(true);
    // Only b again, resumed from its upload.
    expect(up.uploadHomeChatFile).toHaveBeenCalledTimes(1);
    expect(up.uploadHomeChatFile.mock.calls[0][3]).toBe("b.png");
    expect(up.uploadHomeChatFile.mock.calls[0][4]).toMatchObject({ uploadId: "u-b.png" });
    expect(api.sendHomeChatMessage).toHaveBeenCalledWith(scope, expect.objectContaining({ nonce, attachments: ["u-a.png", "u-b.png"] }));
  });

  it("a send that failed after its uploads goes again with the same nonce and ids", async () => {
    uploadsOk();
    api.sendHomeChatMessage.mockResolvedValueOnce(clientRefusal("network", "lost")).mockResolvedValue({ ok: true, message: null });
    let nonce = "";
    await sendHomeChat(scope, "9", { text: "", files: [file("a.png")] }, { onQueued: (n) => (nonce = n) });
    await retryHomeChatSend(scope, "9", nonce);
    expect(up.uploadHomeChatFile).toHaveBeenCalledTimes(1);
    const bodies = api.sendHomeChatMessage.mock.calls.map((c) => c[1]);
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toEqual(bodies[0]);
    expect(bodies[1]).toMatchObject({ nonce, attachments: ["u-a.png"] });
  });

  it("a dropped send (Edit) aborts its uploads and gives the files back", async () => {
    uploadsOk();
    api.sendHomeChatMessage.mockResolvedValue(clientRefusal("network", "lost"));
    let nonce = "";
    const files = [file("a.png"), file("b.png")];
    await sendHomeChat(scope, "9", { text: "", files }, { onQueued: (n) => (nonce = n) });
    const p = dropHomeChatSend("s1", "9", nonce, scope);
    expect(p?.files?.map((f) => f.name)).toEqual(["a.png", "b.png"]);
    expect(up.abortHomeChatUpload.mock.calls.map((c) => c[1])).toEqual(["u-a.png", "u-b.png"]);
    expect(messages()).toHaveLength(0);
  });

  it("missing ATTACH_FILES (64) is for good: Not sent with no Retry, uploads aborted, no ＋ here", async () => {
    up.uploadHomeChatFile.mockImplementation(async (_s, _c, _f, _n, o: { onCreated?: (id: string) => void }) => {
      o.onCreated?.("u-1");
      return parseHomeChatRefusal(
        403,
        JSON.stringify({ code: "missing_permission", hint: "no ATTACH_FILES", details: { missing: "64" } })
      );
    });
    expect(await sendHomeChat(scope, "9", { text: "", files: [file("a.png")] })).toBe(false);
    expect(sends()[0]).toMatchObject({ status: "failed", final: true, error: FILES_NOT_ALLOWED });
    expect(up.abortHomeChatUpload).toHaveBeenCalledWith(scope, "u-1");
    expect(useHomeChatStore.getState().noFiles[KEY]).toBe(FILES_NOT_ALLOWED);
  });

  it("missing_permission that isn't files (can't post: 4 too) keeps the server's words and the ＋", async () => {
    up.uploadHomeChatFile.mockImplementation(async () =>
      parseHomeChatRefusal(403, JSON.stringify({ code: "missing_permission", hint: "You can't post here.", details: { missing: "68" } }))
    );
    expect(await sendHomeChat(scope, "9", { text: "", files: [file("a.png")] })).toBe(false);
    expect(sends()[0]).toMatchObject({ status: "failed", error: "You can't post here." });
    expect(useHomeChatStore.getState().noFiles[KEY]).toBeUndefined();
  });

  it("channel_archived on the send is for good and aborts the uploads", async () => {
    uploadsOk();
    api.sendHomeChatMessage.mockResolvedValue(parseHomeChatRefusal(409, JSON.stringify({ code: "channel_archived" })));
    expect(await sendHomeChat(scope, "9", { text: "", files: [file("a.png")] })).toBe(false);
    expect(sends()[0]).toMatchObject({ final: true, error: "This channel is archived." });
    expect(up.abortHomeChatUpload).toHaveBeenCalledWith(scope, "u-a.png");
  });
});

describe("limits and pictures", () => {
  it("a file over status.files.maxBytes is refused before any upload is created", async () => {
    api.homeChatGateNow.mockReturnValue({ files: { maxBytes: 5, perMessage: 10, chunkBytes: 1, maxRequestBytes: 8 } });
    expect(await sendHomeChat(scope, "9", { text: "", files: [file("big.bin", 6, "application/octet-stream")] })).toBe(false);
    expect(up.uploadHomeChatFile).not.toHaveBeenCalled();
    expect(sends()[0]).toMatchObject({ status: "failed", final: true });
    expect(sends()[0].error).toContain("too large");
  });

  it("the composer's limits read status.files (1 GiB reads as 1 GB; 10 a message)", () => {
    expect(homeChatAttachLimits({ maxBytes: 1024 ** 3, perMessage: 10, chunkBytes: 1, maxRequestBytes: 1 })).toEqual({
      maxBytes: 1024 ** 3,
      maxLabel: "1 GB",
      perMessage: 10,
    });
    expect(homeChatAttachLimits(null)).toMatchObject({ maxBytes: null, perMessage: 10 });
  });

  it("HEIC is converted to JPEG on the phone before the upload is created", async () => {
    const codec: ImageCodec = {
      decode: vi.fn(async () => ({
        width: 100,
        height: 80,
        draw: async () => new Blob([new Uint8Array([1, 2, 3])], { type: "image/jpeg" }),
        close: () => {},
      })),
    };
    up.uploadHomeChatFile.mockResolvedValue({ ok: true, id: "u9" });
    const upload = homeChatAttachUpload(scope, "9", { limits: homeChatAttachLimits(null), existing: () => null, onCreated: () => {}, codec });
    const r = await upload(file("IMG.HEIC", 50, "image/heic"), 0, () => {});
    expect(r).toEqual({ ok: true, ref: "u9" });
    expect(codec.decode).toHaveBeenCalled();
    const [, conv, sent, name, opts] = up.uploadHomeChatFile.mock.calls[0];
    expect(conv).toBe("9");
    expect(name).toBe("IMG.jpg");
    expect((sent as File).type).toBe("image/jpeg");
    expect(opts).toMatchObject({ contentType: "image/jpeg" });
  });
});

describe("attachments_updated", () => {
  it("replaces that message's whole list", () => {
    const a = (id: string, over: Partial<HomeChatAttachment> = {}): HomeChatAttachment => ({
      id,
      filename: `${id}.png`,
      contentType: "image/png",
      size: 1,
      kind: "image",
      width: null,
      height: null,
      inline: true,
      animated: false,
      mediaPending: true,
      url: null,
      thumbnailUrl: null,
      previewUrl: null,
      posterUrl: null,
      ...over,
    });
    const m: HomeChatMessage = {
      id: "50",
      conv: "9",
      authorId: "2",
      body: "",
      createdAtMs: 1,
      seq: 1,
      reactions: [],
      replyTo: null,
      edited: false,
      editedAtMs: null,
      deleted: false,
      nonce: null,
      call: null,
      attachments: [a("1"), a("2")],
    };
    useHomeChatStore.getState().patchConv(KEY, { messages: [m] });
    const landed = a("1", { mediaPending: false, thumbnailUrl: "/cli/home-chat/file?id=1&v=thumb" });
    applyHomeChatFrame("s1", { type: "attachments_updated", conv: "9", msg: "50", threadRoot: null, attachments: [landed] });
    expect(messages()[0].attachments).toEqual([landed]);
    applyHomeChatFrame("s1", { type: "attachments_updated", conv: "9", msg: "50", threadRoot: null, attachments: [] });
    expect(messages()[0].attachments).toBeUndefined();
  });
});

describe("files denied: Sew's missing bitset, never the human text", () => {
  it("hides the + only for ATTACH_FILES without the send bit, or uploads_disabled", async () => {
    const { filesDenied, filesDeniedText, isArchivedRefusal } = await import("./homeChatAttach");
    const mp = (missing: unknown) => ({ code: "missing_permission", details: { missing } });
    // Files only: ATTACH_FILES (64) set, SEND_MESSAGES (4) clear.
    expect(filesDenied(mp("64"))).toBe(true);
    expect(filesDenied(mp(64))).toBe(true);
    // Other bits beside 64 that aren't the send bit don't matter.
    expect(filesDenied(mp("80"))).toBe(true); // 64 + CREATE_THREADS 16
    // Both missing ("68" = 64 + 4): they can't post at all, so the server's words.
    expect(filesDenied(mp("68"))).toBe(false);
    // Can't post only (4), or join-the-channel-first (no bit 64).
    expect(filesDenied(mp("4"))).toBe(false);
    expect(filesDenied({ code: "missing_permission", details: {} })).toBe(false);
    expect(filesDenied(mp("nope"))).toBe(false);
    // Older daemons wrap Sew's error: details.sew.details.missing.
    expect(filesDenied({ code: "missing_permission", details: { sew: { details: { missing: "64" } } } })).toBe(true);
    expect(filesDenied({ code: "missing_permission", details: { sew: { details: { missing: "68" } } } })).toBe(false);
    // A bitset bigger than a JS number stays exact.
    expect(filesDenied(mp("18446744073709551680"))).toBe(true); // 2^64 + 64
    // An App Space with uploads off.
    expect(filesDenied({ code: "uploads_disabled" })).toBe(true);
    expect(filesDeniedText({ code: "uploads_disabled" })).toBe("Files are off in this Space.");
    expect(filesDeniedText({ code: "missing_permission" })).toBe("You can't send files in this conversation.");
    // Not files: a missing channel, too large.
    expect(filesDenied({ code: "not_found" })).toBe(false);
    expect(filesDenied({ code: "too_large", details: { max: 10 } })).toBe(false);
    // Archived: the old code, or 422 invalid_state with that reason.
    expect(isArchivedRefusal({ code: "channel_archived" })).toBe(true);
    expect(isArchivedRefusal({ code: "invalid_state", reason: "channel_archived" })).toBe(true);
    expect(isArchivedRefusal({ code: "invalid_state", details: { reason: "channel_archived" } })).toBe(true);
    expect(isArchivedRefusal({ code: "invalid_state", reason: "other" })).toBe(false);
    expect(isArchivedRefusal({ code: "invalid_state", details: { sew: { details: { reason: "channel_archived" } } } })).toBe(true);
  });

  it("my_perms: the + shows only with ATTACH_FILES; unknown means show it", async () => {
    const { canAttachFiles } = await import("../../api/homeChatPure");
    expect(canAttachFiles("64")).toBe(true);
    expect(canAttachFiles("2147483647")).toBe(true);
    expect(canAttachFiles("4")).toBe(false);
    expect(canAttachFiles(undefined)).toBeNull();
    expect(canAttachFiles("x")).toBeNull();
  });
});
