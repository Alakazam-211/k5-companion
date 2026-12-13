// A Home chat message's files, under its bubble, in the Thread's look
// (ThreadImages' tiles, ThreadFiles' chips):
//   - PNG, JPEG, GIF and WebP with a thumb or preview: inline pictures (one
//     at its own shape, more in a grid of squares); a tap opens the full
//     picture (HomeChatImageSheet);
//   - every other file, and a picture with no variant (`no_variant`): a
//     file tile with its name, size and Download, and "Files aren't
//     virus-scanned" where a download is offered;
//   - `media_pending`: a placeholder until `attachments_updated` lands.
// The bytes come through Tauri HTTP with the Bearer login and draw from
// blob URLs, revoked when the tile goes (homeChatThumbs.ts). An unsent
// message draws the picked pictures from the phone.

import { memo, useEffect, useRef, useState } from "react";
import type { ServerScope } from "../../api/scope";
import { homeChatAttachmentLook, type HomeChatAttachment } from "../../api/homeChatPure";
import { downloadHomeChatFile } from "../../api/homeChatFiles";
import { LARGE_DOWNLOAD_BYTES, formatAttachmentSize } from "../../api/threadAttachmentPure";
import { FileIcon } from "../fileIcons/EntryIcon";
import { MiddleEllipsis } from "../MiddleEllipsis";
import { shareOrSaveBytes } from "../files/shareFile";
import { GRID_TILE, IMAGE_PLACEHOLDER, fitImage } from "../ThreadImages";
import { loadHomeChatThumb, thumbBlobUrl } from "./homeChatThumbs";
import { localPreviewOf } from "./homeChatAttach";

/** Said wherever a download is offered (K2 doesn't scan files). */
export const NOT_SCANNED_TEXT = "Files aren't virus-scanned";

const TILE_STYLE = {
  background: "var(--color-bg-elevated)",
  border: "1px solid var(--color-wash-2)",
  boxShadow: "var(--tile-sheen)",
  borderRadius: "var(--radius-group)",
} as const;

/** Start loading this far before a tile scrolls into view. */
const LOAD_MARGIN = "800px";

function useNearView(ref: React.RefObject<HTMLElement | null>): boolean {
  const [near, setNear] = useState(() => typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (near) return;
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) setNear(true);
    }, { rootMargin: LOAD_MARGIN });
    io.observe(el);
    return () => io.disconnect();
  }, [near, ref]);
  return near;
}

/** The picture a tile draws: its own local copy, else the server's thumb
 *  (a blob URL this hook revokes). `fallback` when there's none. */
function useTileSrc(
  scope: ServerScope,
  a: HomeChatAttachment,
  local: string | null,
  near: boolean
): { src: string | null; size: { w: number; h: number } | null; fallback: boolean; failed: boolean } {
  const [state, setState] = useState<{ src: string | null; size: { w: number; h: number } | null; fallback: boolean; failed: boolean }>({
    src: null,
    size: null,
    fallback: false,
    failed: false,
  });
  const key = `${scope.id}|${a.id}|${a.thumbnailUrl ?? ""}|${a.previewUrl ?? ""}`;
  useEffect(() => {
    if (a.localUrl || !near || a.mediaPending) return;
    if (!a.thumbnailUrl && !a.previewUrl) return;
    let live = true;
    let made: string | null = null;
    void loadHomeChatThumb(scope, a).then((o) => {
      if (!live) return;
      if (o.kind === "ok") {
        made = thumbBlobUrl(o.thumb);
        const w = o.thumb.width || a.width || 0;
        const h = o.thumb.height || a.height || 0;
        setState({ src: made, size: w && h ? { w, h } : null, fallback: false, failed: !made });
      } else if (o.kind === "no_variant") {
        setState((s) => ({ ...s, fallback: true }));
      } else {
        setState((s) => ({ ...s, failed: true }));
      }
    });
    return () => {
      live = false;
      if (made) URL.revokeObjectURL(made);
    };
    // `key` is the file's identity; `a` itself changes per render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, near, a.mediaPending, a.localUrl]);
  if (a.localUrl) return { src: a.localUrl, size: null, fallback: false, failed: false };
  return { ...state, src: state.src ?? local };
}

function ImageTile({
  scope,
  a,
  local,
  grid,
  onOpen,
  onFallback,
}: {
  scope: ServerScope;
  a: HomeChatAttachment;
  local: string | null;
  grid: boolean;
  onOpen?: (a: HomeChatAttachment) => void;
  onFallback: (id: string) => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const near = useNearView(ref);
  const { src, size, fallback, failed } = useTileSrc(scope, a, local, near);
  useEffect(() => {
    if (fallback) onFallback(a.id);
  }, [fallback, a.id, onFallback]);
  const w = size?.w ?? a.width ?? 0;
  const h = size?.h ?? a.height ?? 0;
  const box = grid ? { w: GRID_TILE, h: GRID_TILE } : w && h ? fitImage(w, h) : { ...IMAGE_PLACEHOLDER };
  const pending = a.mediaPending && !src;
  return (
    <button
      ref={ref}
      type="button"
      className="k2-edge relative block overflow-hidden shrink-0"
      data-radius="box"
      style={{ ["--k2-edge" as string]: "var(--color-wash-2)", width: box.w, height: box.h, maxWidth: "100%", borderRadius: "var(--radius-box)", background: "var(--color-bg-elevated)", border: "1px solid var(--color-wash-2)" }}
      onClick={() => onOpen?.(a)}
      disabled={!onOpen}
      aria-label={pending ? `${a.filename}, still processing` : `Open image ${a.filename}`}
      data-testid="home-chat-image"
      data-pending={pending ? "" : undefined}
      data-loaded={src ? "true" : "false"}
    >
      {src ? (
        <img src={src} alt="" draggable={false} className="block w-full h-full" style={{ objectFit: "cover" }} data-testid="home-chat-image-img" />
      ) : pending ? (
        <span className="absolute inset-0 flex items-center justify-center text-[11px] text-[var(--color-text-muted)]" data-testid="home-chat-image-pending">
          Processing…
        </span>
      ) : failed ? (
        <span className="absolute inset-0 flex items-center justify-center text-[var(--color-text-muted)]" aria-hidden>
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <rect x="3" y="4" width="18" height="16" rx="2" />
            <circle cx="9" cy="10" r="1.6" />
            <path d="m21 16-5-5-9 9" />
          </svg>
        </span>
      ) : null}
    </button>
  );
}

type Saving = { k: "idle" } | { k: "confirm" } | { k: "loading"; pct: number | null } | { k: "error"; text: string };

/** A file: icon, name, size, and Download (the Share sheet / Save). */
export function HomeChatFileTile({ scope, a, sent }: { scope: ServerScope; a: HomeChatAttachment; sent: boolean }) {
  const [saving, setSaving] = useState<Saving>({ k: "idle" });
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const path = a.url;
  const canDownload = sent && !!path;
  const pending = a.mediaPending && a.kind !== "file";
  async function download() {
    if (!path) return;
    setSaving({ k: "loading", pct: null });
    const r = await downloadHomeChatFile(scope, path, a.size, {
      cancelled: () => !alive.current,
      onProgress: (done, total) => {
        if (alive.current && total > 0) setSaving({ k: "loading", pct: Math.round((done / total) * 100) });
      },
    });
    if (!alive.current) return;
    if (!r.ok) {
      setSaving({ k: "error", text: r.code === "file_not_found" ? "This file is gone." : "Couldn't download it. Try again." });
      return;
    }
    const out = await shareOrSaveBytes(r.bytes, a.filename, a.contentType || "application/octet-stream");
    if (!alive.current) return;
    setSaving(out === "failed" ? { k: "error", text: "Couldn't save the file." } : { k: "idle" });
  }
  const size = formatAttachmentSize(a.size);
  return (
    <div
      className="flex flex-col gap-1 min-w-0 px-2.5 py-1.5"
      data-radius="group"
      style={{ ...TILE_STYLE, maxWidth: "min(280px, 100%)", minWidth: 0 }}
      data-testid="home-chat-file"
      data-content-type={a.contentType || undefined}
    >
      <div className="flex items-center gap-2 min-w-0">
        <span className="flex items-center justify-center shrink-0" style={{ width: 24, height: 24, color: "var(--color-text-muted)" }}>
          <FileIcon name={a.filename} size={20} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col items-start text-left">
          <MiddleEllipsis text={a.filename} className="w-full text-[14px] leading-[18px]" style={{ color: "var(--color-text-primary)" }} testId="home-chat-file-name" />
          <span className="text-[11px] leading-[14px] text-[var(--color-text-muted)]" data-testid="home-chat-file-size">
            {[size, pending ? "Processing…" : "", saving.k === "loading" && saving.pct != null ? `${saving.pct}%` : ""].filter(Boolean).join(" · ")}
          </span>
        </span>
        {canDownload ? (
          <button
            type="button"
            className="shrink-0 flex items-center justify-center zen-glass zen-glass-pill"
            style={{ width: 32, height: 32, color: "var(--color-text-primary)" }}
            aria-label={`Download ${a.filename}`}
            data-testid="home-chat-file-download"
            disabled={saving.k === "loading"}
            onClick={(e) => {
              e.stopPropagation();
              if (a.size > LARGE_DOWNLOAD_BYTES && saving.k !== "confirm") setSaving({ k: "confirm" });
              else void download();
            }}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M12 3v12" />
              <polyline points="7.5 10.5 12 15 16.5 10.5" />
              <path d="M5 21h14" />
            </svg>
          </button>
        ) : null}
      </div>
      {saving.k === "confirm" ? (
        <span className="text-[11px] text-[var(--color-text-muted)]" data-testid="home-chat-file-confirm">
          This file is {size}. Tap Download again to get it.
        </span>
      ) : null}
      {saving.k === "error" ? (
        <span className="text-[11px] text-[var(--color-status-warn-text)]" role="alert" data-testid="home-chat-file-error">
          {saving.text}
        </span>
      ) : null}
      {canDownload ? (
        <span className="text-[10px] leading-[13px] text-[var(--color-text-muted)]" data-testid="home-chat-not-scanned">
          {NOT_SCANNED_TEXT}
        </span>
      ) : null}
    </div>
  );
}

/** The files under one message, on its side: pictures first, then files. */
export const HomeChatAttachments = memo(function HomeChatAttachments({
  scope,
  attachments,
  nonce,
  mine,
  hasBubble,
  sent,
  onOpenImage,
}: {
  scope: ServerScope;
  attachments: readonly HomeChatAttachment[];
  /** The message's nonce: a just-sent one draws the phone's copies while
   *  the server's thumbnails load. */
  nonce: string | null;
  mine: boolean;
  hasBubble: boolean;
  /** On the server (not an unsent copy): downloads and opening. */
  sent: boolean;
  onOpenImage?: (a: HomeChatAttachment, pictures: readonly HomeChatAttachment[]) => void;
}) {
  const [noVariant, setNoVariant] = useState<ReadonlySet<string>>(() => new Set());
  const onFallback = useRef((id: string) => setNoVariant((prev) => (prev.has(id) ? prev : new Set(prev).add(id)))).current;
  if (!attachments.length) return null;
  const look = (a: HomeChatAttachment) => (noVariant.has(a.id) ? "file" : homeChatAttachmentLook(a));
  const pictures = attachments.filter((a) => look(a) !== "file");
  const files = attachments.filter((a) => look(a) === "file");
  const grid = pictures.length > 1;
  return (
    <div
      className={`flex flex-col gap-1 min-w-0 max-w-full ${mine ? "items-end" : "items-start"} ${hasBubble ? "mt-1" : ""}`}
      data-testid="home-chat-files"
    >
      {pictures.length ? (
        <div className={`${grid ? "grid grid-cols-2 gap-1" : "flex"} min-w-0 max-w-full`} data-testid="home-chat-images">
          {pictures.map((a) => (
            <ImageTile
              key={a.id}
              scope={scope}
              a={a}
              local={localPreviewOf(nonce, attachments.indexOf(a))}
              grid={grid}
              onFallback={onFallback}
              onOpen={sent && onOpenImage ? (x) => onOpenImage(x, pictures) : undefined}
            />
          ))}
        </div>
      ) : null}
      {files.map((a) => (
        <HomeChatFileTile key={a.id} scope={scope} a={a} sent={sent} />
      ))}
    </div>
  );
});
