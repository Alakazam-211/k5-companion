// Link preview calls (K2 0.46.19 `link-preview-v1`) on the scope they are
// given: the server that owns the Thread. Parsing: `linkPreviewPure.ts`.
// The phone never fetches the site and never loads a remote image: the
// server fetches, and its image route hands the picture's bytes.

import { scopedFetch } from "./scopedFetch";
import type { ServerScope } from "./scope";
import {
  LINK_PREVIEW_FETCH_PATH,
  LINK_PREVIEW_IMAGE_PATH,
  imageDataUrl,
  parseFetchAnswer,
  parseImageAnswer,
  type LinkPreview,
  type LinkPreviewIntent,
} from "./linkPreviewPure";

const FETCH_TIMEOUT_MS = 10_000;
const IMAGE_TIMEOUT_MS = 15_000;
/** Pictures kept in memory, by ref (least recently used goes first). */
export const IMAGE_CACHE_MAX = 50;
/** A picture that could not be had is not asked again for this long. */
const IMAGE_RETRY_MS = 60_000;

// ─── The fetch (the chip's tap, or Send with no card) ───

const fetches = new Map<string, Promise<LinkPreview | null>>();

/** `POST /cli/link-preview/fetch {url}`. Null on any refusal, error or
 *  unreadable answer (never throws). One call per server and URL at a
 *  time: Send right after the chip's tap waits on the same call. A
 *  picture in the answer is kept by its ref (so the sent card draws it). */
export function fetchLinkPreview(scope: ServerScope, url: string): Promise<LinkPreview | null> {
  const key = `${scope.id}|${url}`;
  const running = fetches.get(key);
  if (running) return running;
  const p = (async (): Promise<LinkPreview | null> => {
    try {
      const out = await scopedFetch(scope, LINK_PREVIEW_FETCH_PATH, {
        method: "POST",
        body: JSON.stringify({ url }),
        timeoutMs: FETCH_TIMEOUT_MS,
        priority: "user",
      });
      if (!out.ok) return null;
      let body: unknown;
      try {
        body = JSON.parse(out.text);
      } catch {
        return null;
      }
      const preview = parseFetchAnswer(body);
      const data = imageDataUrl(preview?.image);
      if (preview?.image && data) rememberImage(scope.id, preview.image.ref, data);
      return preview;
    } catch {
      return null;
    }
  })().finally(() => fetches.delete(key));
  fetches.set(key, p);
  return p;
}

/** What a send posts as `linkPreview`: the card's preview, or a fetch on
 *  Send for `auto` that waits at most `capMs` (null on a timeout, a
 *  refusal or an error: the message goes without). Never throws. */
export async function resolveSendPreview(
  scope: ServerScope,
  intent: LinkPreviewIntent | undefined,
  capMs: number
): Promise<LinkPreview | null> {
  if (!intent) return null;
  if (intent.kind === "card") return intent.preview;
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      fetchLinkPreview(scope, intent.url),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), capMs);
      }),
    ]);
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// ─── The picture (`GET /cli/thread/link-preview-image`) ───

const images = new Map<string, string>();
const misses = new Map<string, number>();
const imageLoads = new Map<string, Promise<string | null>>();

function imageKey(scopeId: string, ref: string): string {
  return `${scopeId}|${ref}`;
}

function rememberImage(scopeId: string, ref: string, dataUrl: string): void {
  const key = imageKey(scopeId, ref);
  images.delete(key);
  images.set(key, dataUrl);
  misses.delete(key);
  while (images.size > IMAGE_CACHE_MAX) {
    const oldest = images.keys().next().value;
    if (oldest === undefined) break;
    images.delete(oldest);
  }
}

/** A kept picture's data URL (marks it recently used), else null. */
export function peekLinkPreviewImage(scopeId: string, ref: string): string | null {
  const key = imageKey(scopeId, ref);
  const hit = images.get(key);
  if (hit === undefined) return null;
  images.delete(key);
  images.set(key, hit);
  return hit;
}

/** A message's preview picture as a data URL: memory first, else the
 *  image route with the Thread's addr and the message's id. Null on any
 *  failure (the card draws without a picture). Never throws. */
export function loadLinkPreviewImage(
  scope: ServerScope,
  addr: string,
  messageId: string,
  ref: string
): Promise<string | null> {
  const hit = peekLinkPreviewImage(scope.id, ref);
  if (hit) return Promise.resolve(hit);
  const key = imageKey(scope.id, ref);
  const missedAt = misses.get(key);
  if (missedAt != null && Date.now() - missedAt < IMAGE_RETRY_MS) return Promise.resolve(null);
  if (!addr || !messageId) return Promise.resolve(null);
  const running = imageLoads.get(key);
  if (running) return running;
  const p = (async (): Promise<string | null> => {
    try {
      const out = await scopedFetch(scope, LINK_PREVIEW_IMAGE_PATH, {
        query: { addr, id: messageId },
        timeoutMs: IMAGE_TIMEOUT_MS,
      });
      if (!out.ok) throw new Error(String(out.status));
      const answer = parseImageAnswer(JSON.parse(out.text), ref);
      if (!answer) throw new Error("bad answer");
      rememberImage(scope.id, ref, answer.dataUrl);
      return answer.dataUrl;
    } catch {
      misses.set(key, Date.now());
      return null;
    }
  })().finally(() => imageLoads.delete(key));
  imageLoads.set(key, p);
  return p;
}

/** Tests: forget every picture and call in flight. */
export function __resetLinkPreviewForTests(): void {
  fetches.clear();
  images.clear();
  misses.clear();
  imageLoads.clear();
}
