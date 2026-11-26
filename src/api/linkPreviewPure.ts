// Link previews on agent Thread messages (K2 0.46.19 `link-preview-v1`).
// Pure (no React, no fetch) so it tests on its own; `linkPreview.ts` moves
// the bytes and `zen/LinkPreviewCard.tsx` draws the card.
//
//   doc.linkPreview = {url, canonicalUrl?, title? (≤200), siteName? (≤80),
//                      description? (≤300), image? {ref: "lp:sha256-<hex>",
//                      width 1-600, height 1-600, mime jpeg|png|webp}}
//   POST /cli/link-preview/fetch {url}  → the same shape, maybe image.base64
//   GET  /cli/thread/link-preview-image?addr&id → {ok, mime, width, height, ref, base64}
//   POST /cli/thread/post {…, linkPreview}  (never image.base64); its answer
//        may carry linkPreviewRefused {code} / linkPreviewImageDropped {code}
//
// Receiver rules: the card always names the REAL host, read off `url`;
// `siteName` and `title` are extra words, never the host. A tap opens
// `url` (`canonicalUrl` only on exactly the same host). Nothing here ever
// fetches the site or loads a remote image.

/** The `/boot-status` key. Without it: plain links, no chip, no card. */
export const FEATURE_LINK_PREVIEW = "link-preview-v1" as const;

export const LINK_PREVIEW_FETCH_PATH = "/cli/link-preview/fetch";
export const LINK_PREVIEW_IMAGE_PATH = "/cli/thread/link-preview-image";

export const TITLE_MAX = 200;
export const SITE_NAME_MAX = 80;
export const DESCRIPTION_MAX = 300;
export const IMAGE_DIM_MAX = 600;
/** Longer than this is not a URL we keep. */
export const URL_MAX = 2048;
/** An image's bytes as base64 (a 600×600 picture is far under this). */
export const IMAGE_BASE64_MAX = 2 * 1024 * 1024;
/** Send with no card shown: the fetch on Send waits at most this long. */
export const LINK_PREVIEW_SEND_CAP_MS = 2500;

export const LINK_PREVIEW_MIMES = ["image/jpeg", "image/png", "image/webp"] as const;
export type LinkPreviewMime = (typeof LINK_PREVIEW_MIMES)[number];

export type LinkPreviewImage = {
  ref: string;
  width: number;
  height: number;
  mime: LinkPreviewMime;
  /** Only in a fetch answer (drawn in the composer's card); never posted,
   *  never on a doc. */
  base64?: string;
};

export type LinkPreview = {
  url: string;
  canonicalUrl?: string;
  title?: string;
  siteName?: string;
  description?: string;
  image?: LinkPreviewImage;
};

/** What a send carries (`OutgoingMessage.linkPreview`): the card the
 *  composer showed, or the URL to fetch on Send (capped). */
export type LinkPreviewIntent = { kind: "card"; preview: LinkPreview } | { kind: "auto"; url: string };

const REF_RE = /^lp:sha256-[0-9a-f]{64}$/;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

function isObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

/** An http(s) URL with a host, at most URL_MAX long; else null. */
export function webUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  if (!s || s.length > URL_MAX) return null;
  try {
    const u = new URL(s);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    if (!u.hostname) return null;
    return s;
  } catch {
    return null;
  }
}

/** A URL's hostname, lower-cased (null when it is not a web URL). */
export function urlHostname(url: string): string | null {
  const s = webUrl(url);
  if (!s) return null;
  try {
    return new URL(s).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/** The host the card shows: always `url`'s own, lower-cased, without a
 *  leading "www.". Never `siteName`, never `title`. */
export function previewHost(url: string): string {
  const h = urlHostname(url) ?? "";
  return h.startsWith("www.") && h.length > 4 ? h.slice(4) : h;
}

/** What a tap opens: `canonicalUrl` only when its host is exactly
 *  `url`'s; otherwise `url`. */
export function previewTarget(p: Pick<LinkPreview, "url" | "canonicalUrl">): string {
  const host = urlHostname(p.url);
  if (p.canonicalUrl && host) {
    const canon = urlHostname(p.canonicalUrl);
    if (canon && canon === host) return p.canonicalUrl.trim();
  }
  return p.url.trim();
}

/** Whitespace squashed, trimmed, cut at `max` characters (code points);
 *  null when not a string or empty. */
function clampText(raw: unknown, max: number): string | null {
  if (typeof raw !== "string") return null;
  const s = raw.replace(/\s+/g, " ").trim();
  if (!s) return null;
  const chars = Array.from(s);
  return chars.length > max ? chars.slice(0, max).join("").trimEnd() : s;
}

/** Whole number in 1..IMAGE_DIM_MAX (clamped); null when not a number. */
function dim(raw: unknown): number | null {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return null;
  return Math.min(IMAGE_DIM_MAX, Math.max(1, Math.round(raw)));
}

function mimeOf(raw: unknown): LinkPreviewMime | null {
  if (typeof raw !== "string") return null;
  const m = raw.trim().toLowerCase();
  return (LINK_PREVIEW_MIMES as readonly string[]).includes(m) ? (m as LinkPreviewMime) : null;
}

/** A usable base64 payload (no data: prefix, no whitespace), else null. */
export function base64Of(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const s = raw.replace(/\s+/g, "");
  if (!s || s.length > IMAGE_BASE64_MAX || !BASE64_RE.test(s)) return null;
  return s;
}

function imageOf(raw: unknown, withBase64: boolean): LinkPreviewImage | null {
  if (!isObject(raw)) return null;
  const ref = typeof raw.ref === "string" ? raw.ref.trim() : "";
  if (!REF_RE.test(ref)) return null;
  const mime = mimeOf(raw.mime);
  const width = dim(raw.width);
  const height = dim(raw.height);
  // An unknown mime (or a size that isn't a number): a card without image.
  if (!mime || width == null || height == null) return null;
  const img: LinkPreviewImage = { ref, width, height, mime };
  if (withBase64) {
    const b64 = base64Of(raw.base64);
    if (b64) img.base64 = b64;
  }
  return img;
}

/** `doc.linkPreview` (or a fetch answer, `withBase64`), read defensively:
 *  null without a usable `url`; unknown fields ignored; wrong types
 *  dropped; long words clamped; an unknown image mime drops the image. */
export function parseLinkPreview(raw: unknown, opts: { withBase64?: boolean } = {}): LinkPreview | null {
  if (!isObject(raw)) return null;
  const url = webUrl(raw.url);
  if (!url) return null;
  const out: LinkPreview = { url };
  const canonicalUrl = webUrl(raw.canonicalUrl);
  if (canonicalUrl) out.canonicalUrl = canonicalUrl;
  const title = clampText(raw.title, TITLE_MAX);
  if (title) out.title = title;
  const siteName = clampText(raw.siteName, SITE_NAME_MAX);
  if (siteName) out.siteName = siteName;
  const description = clampText(raw.description, DESCRIPTION_MAX);
  if (description) out.description = description;
  const image = imageOf(raw.image, !!opts.withBase64);
  if (image) out.image = image;
  return out;
}

/** `POST /cli/link-preview/fetch`'s answer. K2's shape (0.46.19):
 *  `{ok:true, cached, preview:{url, canonicalUrl?, title?, siteName?,
 *  description?, image?:{ref, width, height, mime, base64}}}`: every key but
 *  `url` may be missing (an image-only link has no title). A refusal is
 *  `{ok:false, code, error, hint, reason?}` (no_preview, rate_limited, busy,
 *  timeout, previews_off, …): null, and the message goes without a preview.
 *  `linkPreview` and a bare preview are still read as fallbacks. */
export function parseFetchAnswer(body: unknown): LinkPreview | null {
  if (!isObject(body) || body.ok === false) return null;
  const inner = isObject(body.preview) ? body.preview : isObject(body.linkPreview) ? body.linkPreview : body;
  return parseLinkPreview(inner, { withBase64: true });
}

/** What `POST /cli/thread/post` carries: the preview minus image.base64. */
export function previewForPost(p: LinkPreview): LinkPreview {
  const out: LinkPreview = { url: p.url };
  if (p.canonicalUrl) out.canonicalUrl = p.canonicalUrl;
  if (p.title) out.title = p.title;
  if (p.siteName) out.siteName = p.siteName;
  if (p.description) out.description = p.description;
  if (p.image) {
    const { ref, width, height, mime } = p.image;
    out.image = { ref, width, height, mime };
  }
  return out;
}

export type LinkPreviewImageAnswer = { ref: string; mime: LinkPreviewMime; width: number; height: number; dataUrl: string };

/** The image route's answer, for the ref the doc named. A different ref,
 *  an unknown mime or no bytes: null (the card draws without a picture). */
export function parseImageAnswer(body: unknown, wantRef: string): LinkPreviewImageAnswer | null {
  if (!isObject(body) || body.ok === false) return null;
  const mime = mimeOf(body.mime);
  const b64 = base64Of(body.base64);
  if (!mime || !b64) return null;
  const ref = typeof body.ref === "string" ? body.ref.trim() : "";
  if (ref && ref !== wantRef) return null;
  const width = dim(body.width) ?? 1;
  const height = dim(body.height) ?? 1;
  return { ref: wantRef, mime, width, height, dataUrl: `data:${mime};base64,${b64}` };
}

/** A preview image's data URL from a fetch answer (composer card). */
export function imageDataUrl(img: LinkPreviewImage | undefined): string | null {
  return img?.base64 ? `data:${img.mime};base64,${img.base64}` : null;
}

const URL_IN_TEXT = /\bhttps?:\/\/[^\s<>"'`]+/i;
const TRAILING = /[.,;:!?'"*_~]+$/;

/** The first http(s) URL in typed text (trailing punctuation and an
 *  unmatched closing bracket left out); null when there is none. */
export function firstHttpUrl(text: string | null | undefined): string | null {
  if (!text) return null;
  const m = URL_IN_TEXT.exec(text);
  if (!m) return null;
  let s = m[0];
  for (;;) {
    const before = s;
    s = s.replace(TRAILING, "");
    for (const [open, close] of [["(", ")"], ["[", "]"], ["{", "}"], ["<", ">"]] as const) {
      while (s.endsWith(close) && s.split(open).length - 1 < s.split(close).length - 1) s = s.slice(0, -1);
    }
    if (s === before) break;
  }
  return webUrl(s);
}

/** The composer's card (the chip's fetch). */
export type ComposerPreview = { url: string; status: "loading" } | { url: string; status: "ready"; preview: LinkPreview };

/** What Send carries for `text`: the card the composer shows for its first
 *  URL; nothing for a URL the person dropped (×); else a capped fetch on
 *  Send. No URL: nothing. */
export function sendIntent(
  text: string,
  card: ComposerPreview | null,
  dropped: string | null
): LinkPreviewIntent | undefined {
  const url = firstHttpUrl(text);
  if (!url) return undefined;
  if (dropped && dropped === url) return undefined;
  if (card && card.url === url && card.status === "ready") return { kind: "card", preview: card.preview };
  return { kind: "auto", url };
}

/** The post answer's notes about the preview (the message went either
 *  way): a debug line, never an error. */
export function linkPreviewNotes(data: unknown): string[] {
  if (!isObject(data)) return [];
  const notes: string[] = [];
  const refused = data.linkPreviewRefused;
  if (refused != null) notes.push(`linkPreviewRefused ${isObject(refused) && typeof refused.code === "string" ? refused.code : "?"}`);
  const dropped = data.linkPreviewImageDropped;
  if (dropped != null) notes.push(`linkPreviewImageDropped ${isObject(dropped) && typeof dropped.code === "string" ? dropped.code : "?"}`);
  return notes;
}
