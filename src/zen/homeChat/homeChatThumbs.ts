// Home chat pictures on the device: an attachment's thumb or preview,
// fetched through Tauri HTTP with the Bearer login (api/homeChatFiles.ts)
// and kept in the thumb cache (zen/thumbCache.ts) by server, attachment id
// and variant. They don't change for as long as the id lives, so a cached
// one is drawn at once and asked about again (If-None-Match) only after
// HC_THUMB_RECHECK_MS. Drawn from blob URLs the caller revokes.

import type { ServerScope } from "../../api/scope";
import { fetchHomeChatFile, homeChatFilePath, type HomeChatFileVariant } from "../../api/homeChatFiles";
import type { HomeChatAttachment } from "../../api/homeChatPure";
import { decodeBase64 } from "../files/fileBytes";
import { thumbCache, type CachedThumb } from "../thumbCache";

/** A cached picture older than this is checked with If-None-Match. */
export const HC_THUMB_RECHECK_MS = 7 * 24 * 60 * 60 * 1000;
/** Reads in flight at once (the per-server HTTP cap is 4). */
const CONCURRENCY = 2;

export function homeChatThumbKey(serverId: string, attachmentId: string, v: HomeChatFileVariant): string {
  return `hc|${serverId}|${attachmentId}|${v}`;
}

/** Which variant draws inline: the thumb, else the preview. Null: none. */
export function inlineVariant(a: Pick<HomeChatAttachment, "id" | "thumbnailUrl" | "previewUrl">): { v: HomeChatFileVariant; path: string } | null {
  if (a.thumbnailUrl) return { v: "thumb", path: a.thumbnailUrl };
  if (a.previewUrl) return { v: "preview", path: a.previewUrl };
  return null;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** A blob URL for a cached picture (the caller revokes it). */
export function thumbBlobUrl(t: Pick<CachedThumb, "base64" | "mime">): string | null {
  try {
    const bytes = decodeBase64(t.base64);
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    return URL.createObjectURL(new Blob([copy], { type: t.mime || "image/jpeg" }));
  } catch {
    return null;
  }
}

export type HcThumbOutcome =
  | { kind: "ok"; thumb: CachedThumb }
  /** No such variant (404 `no_variant`): a file tile. */
  | { kind: "no_variant" }
  /** Gone, or this login can't read it (404 `file_not_found`). */
  | { kind: "gone" }
  | { kind: "error" };

const inflight = new Map<string, Promise<HcThumbOutcome>>();
let running = 0;
const waiting: (() => void)[] = [];

async function slot<T>(fn: () => Promise<T>): Promise<T> {
  if (running >= CONCURRENCY) await new Promise<void>((r) => waiting.push(r));
  running += 1;
  try {
    return await fn();
  } finally {
    running -= 1;
    waiting.shift()?.();
  }
}

/** The picture for `a`'s inline variant: the device's copy, else the
 *  server's (deduped). `now` for tests. */
export function loadHomeChatThumb(
  scope: ServerScope,
  a: Pick<HomeChatAttachment, "id" | "thumbnailUrl" | "previewUrl" | "width" | "height">,
  now: () => number = Date.now
): Promise<HcThumbOutcome> {
  const pick = inlineVariant(a);
  if (!pick) return Promise.resolve({ kind: "no_variant" });
  const key = homeChatThumbKey(scope.id, a.id, pick.v);
  const running = inflight.get(key);
  if (running) return running;
  const p = (async (): Promise<HcThumbOutcome> => {
    const cache = thumbCache();
    const held = await cache.get(key);
    if (held && now() - held.savedAt < HC_THUMB_RECHECK_MS) return { kind: "ok", thumb: held };
    const r = await slot(() => fetchHomeChatFile(scope, pick.path, { ifNoneMatch: held?.etag ?? null }));
    if (r.ok && r.status === 304 && held) {
      cache.put({ key, serverId: held.serverId, mime: held.mime, width: held.width, height: held.height, base64: held.base64, ...(held.etag ? { etag: held.etag } : {}) });
      return { kind: "ok", thumb: { ...held, savedAt: now() } };
    }
    if (r.ok && r.status !== 304) {
      const t = {
        key,
        serverId: scope.id,
        mime: r.contentType.startsWith("image/") ? r.contentType : "image/jpeg",
        width: a.width ?? 0,
        height: a.height ?? 0,
        base64: bytesToBase64(r.bytes),
        ...(r.etag ? { etag: r.etag } : {}),
      };
      cache.put(t);
      return { kind: "ok", thumb: { ...t, savedAt: now(), bytes: t.base64.length } };
    }
    if (held) return { kind: "ok", thumb: held };
    if (!r.ok && r.code === "no_variant") return { kind: "no_variant" };
    if (!r.ok && r.code === "file_not_found") {
      cache.drop(key);
      return { kind: "gone" };
    }
    return { kind: "error" };
  })().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

/** Tests only. */
export function __resetHomeChatThumbsForTests(): void {
  inflight.clear();
  running = 0;
  waiting.length = 0;
}
