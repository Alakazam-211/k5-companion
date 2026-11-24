// The shared attach flow: the pick → chips limits, uploads in order that
// skip what's done and stop at a failure, and the agent chat's own target
// (still `/cli/fs/upload-binary` into the workspace).
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ServerScope } from "../api/scope";

const client = vi.hoisted(() => ({ uploadFsBinary: vi.fn() }));
vi.mock("../api/client", () => client);

import { addAttachments, agentAttachUpload, uploadAttachments, type AttachUpload } from "./attachFlow";

const f = (name: string, size: number, type = "image/png") => new File([new Uint8Array(size)], name, { type });

beforeEach(() => client.uploadFsBinary.mockReset());

describe("addAttachments", () => {
  it("leaves out files over the size limit, with the limit in words", () => {
    const r = addAttachments([], [f("a.png", 5), f("big.png", 20)], { maxBytes: 10, maxLabel: "10 B" });
    expect(r.next.map((x) => x.name)).toEqual(["a.png"]);
    expect(r.error).toBe('"big.png" is too large (10 B max)');
  });

  it("skips a repeat and stops at the per-message count", () => {
    const a = f("a.png", 1);
    const picked = [f("a.png", 1), f("b.png", 1), f("c.png", 1), f("d.png", 1)];
    const r = addAttachments([a], picked, { maxBytes: null, maxLabel: "", perMessage: 3 });
    expect(r.next.map((x) => x.name)).toEqual(["a.png", "b.png", "c.png"]);
    expect(r.error).toBe("Up to 3 files on one message (1 left out)");
  });

  it("without a known limit everything goes", () => {
    const r = addAttachments([], [f("a.bin", 10 ** 9)], { maxBytes: null, maxLabel: "" });
    expect(r).toEqual({ next: [expect.any(File)], error: null });
  });
});

describe("uploadAttachments", () => {
  it("uploads in order, skips the files already done, reports progress by bytes", async () => {
    const files = [f("a", 100), f("b", 300), f("c", 100)];
    const upload = vi.fn<AttachUpload<string>>(async (file, _i, progress) => {
      progress(file.size, file.size);
      return { ok: true, ref: `id-${file.name}` };
    });
    const fractions: number[] = [];
    const saved: (string | null)[][] = [];
    const r = await uploadAttachments(files, [null, "kept", null], upload, {
      onProgress: (p) => fractions.push(p.fraction),
      onUploaded: (_i, refs) => saved.push(refs),
    });
    expect(r).toEqual({ ok: true, refs: ["id-a", "kept", "id-c"] });
    expect(upload.mock.calls.map((c) => c[0].name)).toEqual(["a", "c"]);
    expect(saved).toEqual([["id-a", "kept", null], ["id-a", "kept", "id-c"]]);
    expect(fractions[fractions.length - 1]).toBe(1);
    expect(fractions).toContain(0.2);
  });

  it("stops at the first failure, keeping its code; `before` can stop it too", async () => {
    const upload: AttachUpload<string> = async (file) =>
      file.name === "b" ? { ok: false, error: "nope", code: "too_large", final: true } : { ok: true, ref: file.name };
    const r = await uploadAttachments([f("a", 1), f("b", 1), f("c", 1)], [], upload);
    expect(r).toEqual({ ok: false, error: "nope", code: "too_large", final: true });
    const stopped = await uploadAttachments([f("a", 1)], [], upload, { before: () => "Not sent" });
    expect(stopped).toEqual({ ok: false, error: "Not sent" });
  });
});

describe("the agent chat's target", () => {
  it("still uploads to the workspace's folder with /cli/fs/upload-binary and answers the path", async () => {
    client.uploadFsBinary.mockResolvedValue({ ok: true, data: { path: "/w/.k2/downloads/a.png" } });
    const scope = { id: "s1" } as unknown as ServerScope;
    const r = await agentAttachUpload(scope, "w", "/w/.k2/downloads")(f("a.png", 3), 0, () => {});
    expect(r).toEqual({ ok: true, ref: "/w/.k2/downloads/a.png" });
    expect(client.uploadFsBinary).toHaveBeenCalledWith(scope, "w", "/w/.k2/downloads", "a.png", "AAAA");
    client.uploadFsBinary.mockResolvedValue({ ok: false, error: "disk full" });
    expect(await agentAttachUpload(scope, "w", "/w/.k2/downloads")(f("a.png", 3), 0, () => {})).toEqual({ ok: false, error: "disk full" });
  });
});
