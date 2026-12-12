// Link preview cards in an agent Thread (K2 0.46.19 `link-preview-v1`):
// the card under a message's words (agent's and own alike), and the
// composer's "Show preview" chip and card. Contract: api/linkPreviewPure.
//
// The card names the REAL host, read off `url` (previewHost); `title` is
// extra words (`siteName` only when there is no title), never in place of
// the host. A tap opens previewTarget (canonicalUrl only on the same host)
// through the app's external-link handling. The picture is only ever the
// server's bytes (a data URL): nothing is fetched from the site.

import { createContext, memo, useContext, useEffect, useState, type CSSProperties, type MouseEvent } from "react";
import type { ServerScope } from "../api/scope";
import { loadLinkPreviewImage, peekLinkPreviewImage } from "../api/linkPreview";
import {
  imageDataUrl,
  previewHost,
  previewTarget,
  type ComposerPreview,
  type LinkPreview,
} from "../api/linkPreviewPure";
import { openExternal } from "../lib/openExternal";

/** The open Thread's server and address, provided only while the room's
 *  server lists `link-preview-v1` (agent Threads). Absent: no card. */
export type ThreadLinkPreviewSource = { scope: ServerScope; addr: string | null };

export const ThreadLinkPreviewContext = createContext<ThreadLinkPreviewSource | null>(null);

/** The picture's box (fixed; the picture covers it). */
export const LINK_PREVIEW_THUMB_PX = 64;

const CLAMP_2: CSSProperties = {
  display: "-webkit-box",
  WebkitBoxOrient: "vertical",
  WebkitLineClamp: 2,
  overflow: "hidden",
};

/** The picture for a card: the fetch answer's bytes, memory, or (a
 *  delivered message) the image route; null until then or on failure. */
function usePreviewImage(
  src: ThreadLinkPreviewSource | null,
  preview: LinkPreview,
  messageId: string | null
): string | null {
  const img = preview.image;
  const inline = imageDataUrl(img);
  const scopeId = src?.scope.id ?? "";
  const [url, setUrl] = useState<string | null>(() =>
    inline ?? (img && scopeId ? peekLinkPreviewImage(scopeId, img.ref) : null)
  );
  const ref = img?.ref ?? "";
  useEffect(() => {
    if (inline) {
      setUrl(inline);
      return;
    }
    if (!src || !ref) {
      setUrl(null);
      return;
    }
    const hit = peekLinkPreviewImage(src.scope.id, ref);
    if (hit) {
      setUrl(hit);
      return;
    }
    setUrl(null);
    if (!messageId || !src.addr) return;
    let live = true;
    void loadLinkPreviewImage(src.scope, src.addr, messageId, ref).then((d) => {
      if (live) setUrl(d);
    });
    return () => {
      live = false;
    };
  }, [src, ref, inline, messageId]);
  return url;
}

function CardBody({ preview, image }: { preview: LinkPreview; image: string | null }) {
  const host = previewHost(preview.url);
  const headline = preview.title ?? preview.siteName ?? null;
  return (
    <>
      {image ? (
        <img
          src={image}
          alt=""
          draggable={false}
          className="thread-link-card-img"
          style={{ width: LINK_PREVIEW_THUMB_PX, height: LINK_PREVIEW_THUMB_PX }}
          data-testid="link-preview-img"
        />
      ) : null}
      <span className="min-w-0 flex-1 flex flex-col justify-center gap-0.5">
        {headline ? (
          <span className="thread-link-card-title" style={CLAMP_2} data-testid="link-preview-title">
            {headline}
          </span>
        ) : null}
        <span className="thread-link-card-host truncate" data-testid="link-preview-host">
          {host}
        </span>
        {preview.description ? (
          <span className="thread-link-card-desc" style={CLAMP_2} data-testid="link-preview-desc">
            {preview.description}
          </span>
        ) : null}
      </span>
    </>
  );
}

/** The card under a message's words. `messageId` is the delivered doc's
 *  id (null while it is still this phone's own send: no image read). */
export const LinkPreviewCard = memo(function LinkPreviewCard({
  preview,
  messageId,
}: {
  preview: LinkPreview;
  messageId: string | null;
}) {
  const src = useContext(ThreadLinkPreviewContext);
  const image = usePreviewImage(src, preview, messageId);
  if (!src) return null;
  const target = previewTarget(preview);
  const host = previewHost(preview.url);
  const onClick = (e: MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();
    void openExternal(target);
  };
  return (
    <button
      type="button"
      className="thread-link-card k2-edge"
      data-testid="link-preview-card"
      data-href={target}
      aria-label={`Open ${host}${preview.title ? `: ${preview.title}` : ""}`}
      onClick={onClick}
    >
      <CardBody preview={preview} image={image} />
    </button>
  );
});

/** "Show preview": shown while the composer's words hold a URL and no
 *  card is up. Nothing is fetched until it is tapped. */
export function LinkPreviewChip({ onShow }: { onShow: () => void }) {
  return (
    <div className="flex mb-1.5">
      <button
        type="button"
        className="thread-link-chip shrink-0 text-[13px] font-semibold zen-glass zen-glass-pill"
        style={{ minHeight: 30, padding: "0 12px", color: "var(--color-text-primary)" }}
        data-testid="link-preview-chip"
        onClick={onShow}
      >
        Show preview
      </button>
    </div>
  );
}

/** The composer's card (the chip's fetch), with × to drop it. */
export function ComposerLinkPreview({ card, onDrop }: { card: ComposerPreview; onDrop: () => void }) {
  const preview: LinkPreview = card.status === "ready" ? card.preview : { url: card.url };
  const image = card.status === "ready" ? imageDataUrl(card.preview.image) : null;
  return (
    <div className="relative mb-1.5" data-testid="composer-link-preview" data-status={card.status}>
      <div className="thread-link-card k2-edge thread-link-card-composer" aria-busy={card.status === "loading" || undefined}>
        {card.status === "loading" ? (
          <span className="min-w-0 flex-1 flex flex-col justify-center gap-0.5">
            <span className="thread-link-card-title">Loading preview…</span>
            <span className="thread-link-card-host truncate">{previewHost(preview.url)}</span>
          </span>
        ) : (
          <CardBody preview={preview} image={image} />
        )}
      </div>
      <button
        type="button"
        className="thread-link-card-drop"
        aria-label="Remove link preview"
        data-testid="composer-link-preview-drop"
        onClick={onDrop}
      >
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden>
          <path d="M6 6l12 12M18 6L6 18" />
        </svg>
      </button>
    </div>
  );
}
