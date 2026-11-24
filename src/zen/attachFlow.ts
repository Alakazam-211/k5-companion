// The composer's attach flow, shared by every chat that takes files: the
// agent Thread (and project chats) and Home chat DMs and channels. One `＋`
// (GlassComposer + AttachMenu: camera, photo library, files), one chip row
// (AttachChips), one send motion (the mobile chat kit). What differs is
// only where the bytes go, an `AttachUpload`:
//
//   - an agent: `POST /cli/fs/upload-binary` into the workspace's
//     `.k2/downloads/` (agentAttachUpload) → the path it wrote;
//   - a DM or channel: the chunked `/cli/home-chat/uploads/*` routes
//     (zen/homeChat/homeChatAttach.ts) → the finished upload's id.
//
// `addAttachments` is the pick → chips rule (size and count limits, no
// repeats); `uploadAttachments` uploads what a send has left, in order,
// keeping each finished one (a Retry skips them).

import { uploadFsBinary } from "../api/client";
import type { ServerScope } from "../api/scope";
import { fileToBase64, uploadFilename } from "./composerAttach";

export interface AttachLimits {
  /** Largest file, in bytes; null: no limit known here. */
  maxBytes: number | null;
  /** How the limit reads in an error ("50 MB"). */
  maxLabel: string;
  /** Most files on one message; null: no limit. */
  perMessage?: number | null;
}

/** Picked files onto the chips already there: too large ones left out
 *  (the error names the last), a repeat (same name, size, type) skipped,
 *  past `perMessage` left out. */
export function addAttachments(
  prev: readonly File[],
  picked: readonly File[],
  limits: AttachLimits
): { next: File[]; error: string | null } {
  const next = [...prev];
  let error: string | null = null;
  let over = 0;
  for (const f of picked) {
    if (limits.maxBytes != null && f.size > limits.maxBytes) {
      error = `"${uploadFilename(f)}" is too large (${limits.maxLabel} max)`;
      continue;
    }
    if (next.some((x) => x.name === f.name && x.size === f.size && x.type === f.type)) continue;
    if (limits.perMessage != null && next.length >= limits.perMessage) {
      over += 1;
      continue;
    }
    next.push(f);
  }
  if (over && limits.perMessage != null) {
    error = `Up to ${limits.perMessage} files on one message${over ? ` (${over} left out)` : ""}`;
  }
  return { next, error };
}

/** A failed upload: its words, the target's code, and whether a Retry
 *  can't help (`final`). */
export type AttachFailure = { ok: false; error: string; code?: string; final?: boolean };

/** One file's upload to its chat's target: the ref the send takes. */
export type AttachUpload<R> = (
  file: File,
  index: number,
  progress: (sent: number, total: number) => void
) => Promise<{ ok: true; ref: R } | AttachFailure>;

/** Where a send's uploads are: file `index` of `count`, and the share of
 *  all their bytes sent (0–1). */
export type AttachProgress = { index: number; count: number; fraction: number };

/** Upload the files of one send that have no ref yet, in order. `done`
 *  holds the refs already made (a Retry). Stops at the first failure.
 *  `stillWanted` is asked before each file ("Not sent" when it says no). */
export async function uploadAttachments<R>(
  files: readonly File[],
  done: readonly (R | null | undefined)[],
  upload: AttachUpload<R>,
  hooks: {
    /** Null to go on, else why the send stops (its words). */
    before?: (index: number) => string | null;
    onUploaded?: (index: number, refs: (R | null)[]) => void;
    onProgress?: (p: AttachProgress) => void;
  } = {}
): Promise<{ ok: true; refs: R[] } | AttachFailure> {
  const refs: (R | null)[] = files.map((_, i) => (done[i] ?? null) as R | null);
  const total = files.reduce((n, f) => n + Math.max(1, f.size), 0) || 1;
  const sizeBefore = (i: number) => files.slice(0, i).reduce((n, f) => n + Math.max(1, f.size), 0);
  for (let i = 0; i < files.length; i++) {
    if (refs[i] != null) continue;
    const stop = hooks.before?.(i);
    if (stop) return { ok: false, error: stop };
    const base = sizeBefore(i);
    hooks.onProgress?.({ index: i, count: files.length, fraction: base / total });
    let r: Awaited<ReturnType<AttachUpload<R>>>;
    try {
      r = await upload(files[i], i, (sent) =>
        hooks.onProgress?.({ index: i, count: files.length, fraction: Math.min(1, (base + sent) / total) })
      );
    } catch (e) {
      r = { ok: false, error: e instanceof Error ? e.message : `Could not upload ${uploadFilename(files[i])}` };
    }
    if (!r.ok) return r;
    refs[i] = r.ref;
    hooks.onUploaded?.(i, [...refs]);
  }
  hooks.onProgress?.({ index: files.length, count: files.length, fraction: 1 });
  return { ok: true, refs: refs as R[] };
}

/** An agent's target: the workspace's upload folder, one request a file
 *  (base64; 50 MB a file). The ref is the path the daemon wrote. */
export function agentAttachUpload(scope: ServerScope, workspace: string, dir: string): AttachUpload<string> {
  return async (file) => {
    const filename = uploadFilename(file);
    const r = await uploadFsBinary(scope, workspace, dir, filename, await fileToBase64(file));
    if (!r.ok || !r.data?.path) return { ok: false, error: r.error || `Could not upload ${filename}` };
    return { ok: true, ref: r.data.path };
  };
}
