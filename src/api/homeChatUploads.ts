// Files into a Home chat DM or channel (`home-chat-attachments-v1`): the
// daemon proxies every byte to Sew, so a file goes up in pieces through
// these routes on the chat's own server, with this person's own login:
//
//   POST /cli/home-chat/uploads/create {conv, filename, size, contentType?}
//     → {upload: {id, committed, complete, chunkBytes, maxRequestBytes, …}}
//   POST /cli/home-chat/uploads/data?id=   raw bytes, `Content-Range:
//     bytes a-b/total`, starting at `committed`, a whole number of
//     `chunkBytes` except the last, at most `maxRequestBytes`, an exact
//     Content-Length (never chunked) → {upload: {committed, complete}}
//   GET  /cli/home-chat/uploads/status?id=   resume after a cut
//   POST /cli/home-chat/uploads/abort {id}   one the person dropped
//
// Rules kept here:
//   - after a cut (a network error, a 429 / 503, or one of Sew's range
//     refusals) ask `status` and go on from `committed`: never from zero;
//   - an upload that's gone (`upload_not_found`: expired or aborted) is made
//     again once;
//   - the file is read a piece at a time (`File.slice`), never whole.
// Every function answers `{ok: true, …}` or a HomeChatRefusal, never throws.

import type { ServerScope } from "./scope";
import { homeChatCall } from "./homeChat";
import {
  HOME_CHAT_CHUNK_BYTES,
  HOME_CHAT_MAX_REQUEST_BYTES,
  clientRefusal,
  filesDenied,
  isArchivedRefusal,
  isSewId,
  obj,
  str,
  type HomeChatRefusal,
  type HomeChatResult,
} from "./homeChatPure";

export const UPLOADS_PATH = "/cli/home-chat/uploads";

/** One upload as the daemon tells it. */
export interface HomeChatUpload {
  id: string;
  conv: string | null;
  filename: string;
  size: number;
  committed: number;
  complete: boolean;
  chunkBytes: number;
  maxRequestBytes: number;
  expiresAt: string | null;
}

/** Bytes per data request: 4 MiB (four chunks), so progress moves often
 *  and a cut costs little; never more than the server's `maxRequestBytes`. */
export const UPLOAD_REQUEST_BYTES = 4 * HOME_CHAT_CHUNK_BYTES;
/** Pauses before each try again after a cut; then the upload stops (its id
 *  is kept: a Retry resumes it). */
export const UPLOAD_RETRY_MS: readonly number[] = [1_000, 2_000, 4_000, 8_000];
/** A data request's wait for an answer (the body goes up first). */
export const UPLOAD_DATA_TIMEOUT_MS = 120_000;

function num(v: unknown, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : fallback;
}

/** `{upload: {…}}` (or a bare upload) → the upload; null without an id. */
export function parseHomeChatUpload(v: unknown): HomeChatUpload | null {
  const root = obj(v);
  const u = obj(root?.upload) ?? root;
  const id = u && typeof u.id === "string" && u.id.trim() ? u.id.trim() : typeof u?.id === "number" ? String(u.id) : null;
  if (!u || !id) return null;
  const size = num(u.size, 0);
  return {
    id,
    conv: typeof u.conv === "string" || typeof u.conv === "number" ? String(u.conv) : null,
    filename: str(u.filename),
    size,
    committed: Math.min(num(u.committed, 0), size || Number.MAX_SAFE_INTEGER),
    complete: u.complete === true,
    chunkBytes: num(u.chunkBytes, 0) || HOME_CHAT_CHUNK_BYTES,
    maxRequestBytes: num(u.maxRequestBytes, 0) || HOME_CHAT_MAX_REQUEST_BYTES,
    expiresAt: typeof u.expiresAt === "string" ? u.expiresAt : null,
  };
}

/** The next request's end (exclusive): from `committed`, a whole number of
 *  chunks (at least one), at most `maxRequestBytes` and `want`, clipped to
 *  the size (the last piece may be short). */
export function nextRangeEnd(
  committed: number,
  size: number,
  limits: { chunkBytes: number; maxRequestBytes: number },
  want = UPLOAD_REQUEST_BYTES
): number {
  const chunk = Math.max(1, limits.chunkBytes);
  const cap = Math.min(Math.max(chunk, limits.maxRequestBytes), Math.max(chunk, want));
  const n = Math.max(1, Math.floor(cap / chunk));
  return Math.min(size, committed + n * chunk);
}

/** `Content-Range` for bytes `[start, end)` of `total`. */
export function contentRange(start: number, end: number, total: number): string {
  return `bytes ${start}-${end - 1}/${total}`;
}

function badUpload(): HomeChatRefusal {
  return clientRefusal("bad_response", "the server's answer names no upload");
}

export async function createHomeChatUpload(
  scope: ServerScope,
  req: { conv: string; filename: string; size: number; contentType?: string }
): Promise<HomeChatResult<{ upload: HomeChatUpload }>> {
  if (!isSewId(req.conv)) return clientRefusal("usage", "conv is a Sew id (digits)");
  if (!(req.size >= 1)) return clientRefusal("usage", "the file is empty");
  const body: Record<string, unknown> = { conv: req.conv, filename: req.filename, size: req.size };
  if (req.contentType) body.contentType = req.contentType;
  const r = await homeChatCall(scope, `${UPLOADS_PATH}/create`, { method: "POST", body, priority: "user" });
  if (!r.ok) return r;
  const upload = parseHomeChatUpload(r.body);
  return upload ? { ok: true, upload } : badUpload();
}

/** One piece: `bytes` are the file's `[start, start + bytes.length)`. */
export async function putHomeChatUploadData(
  scope: ServerScope,
  id: string,
  bytes: Uint8Array,
  start: number,
  total: number
): Promise<HomeChatResult<{ upload: HomeChatUpload }>> {
  if (!bytes.length) return clientRefusal("usage", "no bytes");
  const r = await homeChatCall(scope, `${UPLOADS_PATH}/data`, {
    method: "POST",
    query: { id },
    bytes,
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Range": contentRange(start, start + bytes.length, total),
    },
    priority: "user",
    timeoutMs: UPLOAD_DATA_TIMEOUT_MS,
  });
  if (!r.ok) return r;
  const upload = parseHomeChatUpload(r.body);
  return upload ? { ok: true, upload } : badUpload();
}

export async function fetchHomeChatUploadStatus(
  scope: ServerScope,
  id: string
): Promise<HomeChatResult<{ upload: HomeChatUpload }>> {
  const r = await homeChatCall(scope, `${UPLOADS_PATH}/status`, { query: { id }, priority: "user" });
  if (!r.ok) return r;
  const upload = parseHomeChatUpload(r.body);
  return upload ? { ok: true, upload } : badUpload();
}

export async function abortHomeChatUpload(scope: ServerScope, id: string): Promise<HomeChatResult<object>> {
  const r = await homeChatCall(scope, `${UPLOADS_PATH}/abort`, { method: "POST", body: { id } });
  return r.ok ? { ok: true } : r;
}

/** A refusal worth asking `status` about and going on: a cut, the
 *  server's "try again", or one of Sew's range refusals passed through. */
export function resumable(r: HomeChatRefusal): boolean {
  if (r.kind === "network" || r.kind === "retry") return true;
  // Never worth resuming: the chat is archived or files aren't allowed.
  if (isArchivedRefusal(r) || filesDenied(r)) return false;
  if (r.status === 416 || r.status === 409) return true;
  return !!r.details && "sew" in r.details && r.code !== "chunk_too_large" && r.code !== "too_large";
}

/** A refusal that ends the upload for good: abort it. */
export function uploadFailsForGood(r: HomeChatRefusal): boolean {
  if (resumable(r)) return false;
  return r.kind !== "not_connected" && r.kind !== "removed" && r.kind !== "auth" && r.kind !== "server";
}

let sleep = (ms: number) => new Promise<void>((res) => setTimeout(res, ms));

export interface UploadFileOpts {
  /** An upload made earlier for this file (a Retry): resumed by status. */
  uploadId?: string | null;
  contentType?: string;
  /** The id once the upload exists (keep it: a Retry resumes it). */
  onCreated?: (id: string) => void;
  onProgress?: (sent: number, total: number) => void;
  /** Stop between pieces (the send was dropped). */
  cancelled?: () => boolean;
}

/** Send the whole of `file` into `conv`: create (or resume `uploadId`),
 *  then the pieces from `committed`. The finished upload's id. */
export async function uploadHomeChatFile(
  scope: ServerScope,
  conv: string,
  file: Blob & { name?: string },
  filename: string,
  opts: UploadFileOpts = {}
): Promise<HomeChatResult<{ id: string }>> {
  const size = file.size;
  if (!(size >= 1)) return clientRefusal("usage", `${filename} is empty`);
  let up: HomeChatUpload | null = null;
  let remade = false;

  const create = async (): Promise<HomeChatRefusal | null> => {
    const c = await createHomeChatUpload(scope, { conv, filename, size, contentType: opts.contentType });
    if (!c.ok) return c;
    up = c.upload;
    opts.onCreated?.(up.id);
    return null;
  };

  /** Where the server is now (after a cut); a refusal when it can't say. */
  const refresh = async (id: string): Promise<HomeChatRefusal | null> => {
    const s = await fetchHomeChatUploadStatus(scope, id);
    if (s.ok) {
      up = s.upload;
      return null;
    }
    return s;
  };

  if (opts.uploadId) {
    const r = await refresh(opts.uploadId);
    if (r && r.code !== "upload_not_found") return r;
    // A different file under that id: start this one afresh.
    const held = up as HomeChatUpload | null;
    if (held && held.size !== size) {
      void abortHomeChatUpload(scope, held.id);
      up = null;
    }
  }
  if (!up) {
    const r = await create();
    if (r) return r;
  }

  let misses = 0;
  for (;;) {
    const cur = up as unknown as HomeChatUpload;
    opts.onProgress?.(Math.min(cur.committed, size), size);
    if (cur.complete || cur.committed >= size) {
      if (cur.complete) return { ok: true, id: cur.id };
      // Every byte is there but the server hasn't said complete: ask.
      const r = await refresh(cur.id);
      if (r) return r;
      if ((up as unknown as HomeChatUpload).complete) return { ok: true, id: cur.id };
      return clientRefusal("bad_response", "the upload didn't finish");
    }
    if (opts.cancelled?.()) return clientRefusal("usage", "cancelled");
    const start = cur.committed;
    const end = nextRangeEnd(start, size, cur);
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await file.slice(start, end).arrayBuffer());
    } catch {
      return clientRefusal("usage", `${filename} couldn't be read`);
    }
    const r = await putHomeChatUploadData(scope, cur.id, bytes, start, size);
    if (r.ok) {
      misses = 0;
      // The answer's own fields; the limits stay from create / status.
      up = { ...cur, committed: r.upload.committed, complete: r.upload.complete };
      continue;
    }
    if (r.code === "upload_not_found" && !remade) {
      // Expired or aborted under us: one fresh upload.
      remade = true;
      const again = await create();
      if (again) return again;
      continue;
    }
    if (!resumable(r)) return r;
    // A cut: wait, then go on from what the server holds.
    if (misses >= UPLOAD_RETRY_MS.length) return r;
    await sleep(r.retryAfterMs ?? UPLOAD_RETRY_MS[misses]);
    misses += 1;
    for (;;) {
      if (opts.cancelled?.()) return clientRefusal("usage", "cancelled");
      const s = await refresh(cur.id);
      if (!s) break;
      if (s.code === "upload_not_found" && !remade) {
        remade = true;
        const again = await create();
        if (again) return again;
        break;
      }
      if (!resumable(s) || misses >= UPLOAD_RETRY_MS.length) return s;
      await sleep(s.retryAfterMs ?? UPLOAD_RETRY_MS[misses]);
      misses += 1;
    }
  }
}

/** Tests only: the wait between tries. */
export function __setUploadSleepForTests(fn: (ms: number) => Promise<void>): void {
  sleep = fn;
}
