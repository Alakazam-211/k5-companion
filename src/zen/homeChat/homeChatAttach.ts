// Files to a DM or a channel: the Home chat target of the shared attach
// flow (zen/attachFlow.ts). The ＋, the pickers, the chips and the send
// motion are the agent chat's; only this part differs:
//
//   - the gate: `home-chat-attachments-v1` on the server, and not refused
//     for this conversation (403 `missing_permission` hides the ＋ there);
//   - the limits before anything is created: `status.files.maxBytes` (when
//     known) and `perMessage` (10);
//   - HEIC, HEIF and AVIF (and pictures over 4096 px) become JPEG on the
//     phone first (imagePrep.ts, the share sheet's rule);
//   - the bytes go up in pieces, resumed after a cut
//     (api/homeChatUploads.ts); the ref is the finished upload's id;
//   - an upload the person drops, or that fails for good, is aborted.
//
// The unsent bubble draws the picked pictures from the phone (object URLs,
// kept per send until the server's copy has had time to draw its own).

import type { ServerScope } from "../../api/scope";
import { HOME_CHAT_FILES_PER_MESSAGE, type HomeChatFileLimits, type HomeChatRefusal } from "../../api/homeChatPure";
import { abortHomeChatUpload, uploadFailsForGood, uploadHomeChatFile } from "../../api/homeChatUploads";
import { formatAttachmentSize } from "../../api/threadAttachmentPure";
import type { PendingSend } from "../../api/homeChatHelpers";
import { uploadFilename } from "../composerAttach";
import type { AttachLimits, AttachUpload } from "../attachFlow";
import { prepareImageForUpload, type ImageCodec } from "../imagePrep";

/** The composer's limits on a server (its status's `files`, when read). */
export function homeChatAttachLimits(files: HomeChatFileLimits | null | undefined): AttachLimits {
  const max = files?.maxBytes ?? null;
  return {
    maxBytes: max,
    maxLabel: max != null ? formatAttachmentSize(max).replace(/\.0 /, " ").replace(/\.00 /, " ") : "",
    perMessage: files?.perMessage ?? HOME_CHAT_FILES_PER_MESSAGE,
  };
}

/** The words for an upload's refusal. */
export function uploadRefusalText(r: HomeChatRefusal, filename: string): string {
  if (r.kind === "network" || r.kind === "not_connected") return "Can't reach the server";
  switch (r.code) {
    case "too_large": {
      const max = typeof r.details?.max === "number" ? formatAttachmentSize(r.details.max as number) : "";
      return `"${filename}" is too large${max ? ` (${max} max)` : ""}`;
    }
    case "too_many_files":
      return `Up to ${HOME_CHAT_FILES_PER_MESSAGE} files on one message`;
    case "missing_permission":
      return FILES_NOT_ALLOWED;
    case "channel_archived":
      return "This channel is archived.";
    case "rate_limited":
      return "Too many uploads at once. Try again in a moment.";
    case "chat_unavailable":
      return "Chat isn't available on this server right now";
    default:
      return r.hint.trim() || `Could not upload ${filename}`;
  }
}

/** A conversation where this login may not add files. */
export const FILES_NOT_ALLOWED = "You can't send files in this conversation.";

/** The codes that mean "this login may not add files here" (a missing
 *  ATTACH_FILES). Sew's own code passes through K2 unchanged; the older
 *  draft named it `missing_permission`. Add Sew's code here once known.
 *  Any other 403 (not a member any more, can't post, a session problem)
 *  is NOT this: it shows the server's own words and leaves the + alone. */
export const FILES_DENIED_CODES: ReadonlySet<string> = new Set(["missing_permission"]);

/** Is this refusal "you may not add files here"? Only by its code. */
export function filesDenied(r: { status?: number | null; code?: string | null }): boolean {
  return !!r.code && FILES_DENIED_CODES.has(r.code);
}

/** What a failed upload says back to the send: its words, the code, and
 *  whether a Retry can't help (abort it). */
export type HomeChatUploadFailure = { ok: false; error: string; code?: string; final?: boolean };

/** The Home chat target: one file into `conv`, resumed from an upload made
 *  for it earlier. */
export function homeChatAttachUpload(
  scope: ServerScope,
  conv: string,
  opts: {
    limits: AttachLimits;
    /** The upload made for file `i` before (a Retry), if any. */
    existing: (i: number) => string | null;
    onCreated: (i: number, id: string) => void;
    cancelled?: () => boolean;
    codec?: ImageCodec;
  }
): AttachUpload<string> {
  return async (picked, i, progress) => {
    const file = await prepareImageForUpload(picked, opts.codec);
    const filename = uploadFilename(file);
    if (opts.limits.maxBytes != null && file.size > opts.limits.maxBytes) {
      const fail: HomeChatUploadFailure = {
        ok: false,
        error: `"${filename}" is too large (${opts.limits.maxLabel} max)`,
        code: "too_large",
        final: true,
      };
      return fail;
    }
    const r = await uploadHomeChatFile(scope, conv, file, filename, {
      uploadId: opts.existing(i),
      contentType: file.type || undefined,
      onCreated: (id) => opts.onCreated(i, id),
      onProgress: progress,
      cancelled: opts.cancelled,
    });
    if (r.ok) return { ok: true, ref: r.id };
    const denied = filesDenied(r);
    const fail: HomeChatUploadFailure = {
      ok: false,
      error: denied ? FILES_NOT_ALLOWED : uploadRefusalText(r, filename),
      code: denied ? "missing_permission" : r.code,
      final: denied || uploadFailsForGood(r),
    };
    return fail;
  };
}

/** Abort every upload a send made (dropped, or failed for good). */
export function abortSendUploads(scope: ServerScope, pending: Pick<PendingSend, "uploads">): void {
  for (const u of pending.uploads ?? []) if (u?.id) void abortHomeChatUpload(scope, u.id);
}

/** The send with file `i`'s upload set. */
export function withUpload(p: PendingSend, i: number, u: { id: string; done: boolean } | null): PendingSend {
  const uploads = [...(p.uploads ?? (p.files ?? []).map(() => null))];
  uploads[i] = u;
  return { ...p, uploads };
}

// ─── The unsent bubble's pictures ───

/** How long a confirmed send keeps its local pictures (the server's copy
 *  draws its own thumbnails by then). */
export const LOCAL_PREVIEW_KEEP_MS = 120_000;

const previews = new Map<string, (string | null)[]>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();

function objectUrl(f: File): string | null {
  if (!(f.type || "").startsWith("image/")) return null;
  try {
    return typeof URL.createObjectURL === "function" ? URL.createObjectURL(f) : null;
  } catch {
    return null;
  }
}

/** The send's pictures as object URLs (made once per send). */
export function localPreviews(nonce: string, files: readonly File[]): (string | null)[] {
  const held = previews.get(nonce);
  if (held) return held;
  const made = files.map(objectUrl);
  previews.set(nonce, made);
  return made;
}

/** A send's local pictures, if it still has them (the confirmed copy's
 *  placeholder while its own thumbnail loads). */
export function localPreviewOf(nonce: string | null | undefined, i: number): string | null {
  return nonce ? (previews.get(nonce)?.[i] ?? null) : null;
}

/** Let a send's local pictures go now (`afterMs`: later). */
export function releaseLocalPreviews(nonce: string, afterMs = 0): void {
  const run = () => {
    timers.delete(nonce);
    const urls = previews.get(nonce);
    previews.delete(nonce);
    for (const u of urls ?? []) {
      if (!u) continue;
      try {
        URL.revokeObjectURL(u);
      } catch {
        /* already gone */
      }
    }
  };
  const t = timers.get(nonce);
  if (t) clearTimeout(t);
  if (afterMs > 0) timers.set(nonce, setTimeout(run, afterMs));
  else run();
}

/** Tests only. */
export function __resetLocalPreviewsForTests(): void {
  for (const t of timers.values()) clearTimeout(t);
  timers.clear();
  previews.clear();
}
