// A Home chat file's bytes (`home-chat-attachments-v1`):
//
//   GET /cli/home-chat/file?id=<attachment>&v=original|thumb|preview|poster[&dl=1]
//
// on the chat's own server, with the Bearer login in a header (never a
// token in a URL). The WebView can't put that header on an <img>, so the
// bytes come through Tauri HTTP and are drawn from a blob URL.
//   - Every variant sends an ETag and answers If-None-Match with 304; thumb
//     and preview are the same bytes for as long as the id lives, so the
//     phone keeps them (zen/thumbCache.ts) and asks again only with
//     If-None-Match after a long while.
//   - 404 `no_variant`: no thumbnail / preview / poster (HEIC, AVIF, SVG):
//     a file tile. 404 `file_not_found`: gone, or not readable by this login.
//   - Downloads are served as attachments with nosniff; only PNG, JPEG,
//     GIF and WebP (and the variants) are drawn inline.
// Never throws.

import { scopedFetch, NOT_CONNECTED } from "./scopedFetch";
import type { ServerScope } from "./scope";
import { clientRefusal, parseHomeChatRefusal, type HomeChatRefusal } from "./homeChatPure";
import { endedSessionHint } from "../lib/endedSession";

export const HOME_CHAT_FILE_PATH = "/cli/home-chat/file";

export type HomeChatFileVariant = "original" | "thumb" | "preview" | "poster";

export type HomeChatFileAnswer =
  | { ok: true; status: 200 | 206; bytes: Uint8Array; etag: string | null; contentType: string }
  | { ok: true; status: 304; etag: string | null }
  | HomeChatRefusal;

/** The route for an attachment and variant (the message's own URL when it
 *  has one, else built from the id). */
export function homeChatFilePath(id: string, v: HomeChatFileVariant): string {
  return `${HOME_CHAT_FILE_PATH}?id=${encodeURIComponent(id)}&v=${v}`;
}

export async function fetchHomeChatFile(
  scope: ServerScope,
  path: string,
  opts: { ifNoneMatch?: string | null; download?: boolean; range?: { start: number; end: number }; timeoutMs?: number } = {}
): Promise<HomeChatFileAnswer> {
  if (!path.startsWith(HOME_CHAT_FILE_PATH)) return clientRefusal("usage", "not a Home chat file path");
  const headers: Record<string, string> = {};
  if (opts.ifNoneMatch) headers["If-None-Match"] = opts.ifNoneMatch;
  if (opts.range) headers.Range = `bytes=${opts.range.start}-${opts.range.end - 1}`;
  let out;
  try {
    out = await scopedFetch(scope, path, {
      query: opts.download ? { dl: "1" } : undefined,
      headers,
      binary: true,
      priority: "user",
      timeoutMs: opts.timeoutMs ?? 60_000,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg === NOT_CONNECTED) return clientRefusal("not_connected", msg);
    return clientRefusal("network", msg);
  }
  if (!out || typeof out.status !== "number") return clientRefusal("bad_response", "no answer");
  const etag = out.etag ?? null;
  if (out.status === 304) return { ok: true, status: 304, etag };
  if (!out.ok) {
    const r = parseHomeChatRefusal(out.status, out.text);
    return { ...r, hint: endedSessionHint(scope.id, r) };
  }
  return {
    ok: true,
    status: out.status === 206 ? 206 : 200,
    bytes: out.bytes ?? new Uint8Array(0),
    etag,
    contentType: (out.contentType ?? "").toLowerCase().split(";")[0].trim(),
  };
}

/** Bytes a download reads per request (its progress moves per piece). */
export const DOWNLOAD_PIECE_BYTES = 4 * 1024 * 1024;

/** The whole original, in Range pieces (`dl=1`: served as a download).
 *  `size` is the attachment's. */
export async function downloadHomeChatFile(
  scope: ServerScope,
  path: string,
  size: number,
  opts: { onProgress?: (done: number, total: number) => void; cancelled?: () => boolean; inline?: boolean } = {}
): Promise<{ ok: true; bytes: Uint8Array } | HomeChatRefusal> {
  if (!(size > DOWNLOAD_PIECE_BYTES)) {
    const r = await fetchHomeChatFile(scope, path, { download: !opts.inline });
    if (!r.ok) return r;
    if (r.status === 304) return clientRefusal("bad_response", "no bytes");
    opts.onProgress?.(r.bytes.length, r.bytes.length);
    return { ok: true, bytes: r.bytes };
  }
  const out = new Uint8Array(size);
  let at = 0;
  while (at < size) {
    if (opts.cancelled?.()) return clientRefusal("usage", "cancelled");
    const end = Math.min(size, at + DOWNLOAD_PIECE_BYTES);
    const r = await fetchHomeChatFile(scope, path, { download: !opts.inline, range: { start: at, end } });
    if (!r.ok) return r;
    if (r.status === 304 || !r.bytes.length) return clientRefusal("bad_response", "no bytes");
    if (r.status === 200) {
      // The server sent the whole file (no ranges): take it.
      opts.onProgress?.(r.bytes.length, r.bytes.length);
      return { ok: true, bytes: r.bytes };
    }
    out.set(r.bytes.subarray(0, Math.min(r.bytes.length, size - at)), at);
    at += r.bytes.length;
    opts.onProgress?.(Math.min(at, size), size);
  }
  return { ok: true, bytes: out };
}
