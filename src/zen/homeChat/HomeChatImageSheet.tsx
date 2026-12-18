// A Home chat picture, opened: the Thread attachment sheet's look (name
// top-left, Share and a glass ✕ top-right, the file viewer's ImageView with
// pinch zoom). The bytes are the original's (PNG, JPEG, GIF, WebP are served
// inline), through Tauri HTTP with the Bearer login; the cached thumb shows
// first. Share hands the bytes to the Share sheet, with the "not scanned"
// note under the header.

import { useCallback, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ServerScope } from "../../api/scope";
import type { HomeChatAttachment } from "../../api/homeChatPure";
import { downloadHomeChatFile, homeChatFilePath } from "../../api/homeChatFiles";
import { useBackHandler } from "../../lib/androidBack";
import { useSwipeBack } from "../../lib/useSwipeBack";
import { useOnExternalOpen } from "../externalOpen";
import { FileIcon } from "../fileIcons/EntryIcon";
import { MiddleEllipsis } from "../MiddleEllipsis";
import { FileBytesSourceContext, type FileBytesLoader } from "../files/bytesSource";
import { ImageView } from "../files/ImageView";
import { shareOrSaveBytes } from "../files/shareFile";
import { NOT_SCANNED_TEXT } from "./HomeChatAttachments";
import "../files/fileViewer.css";

export type OpenHomeChatImage = { scope: ServerScope; file: HomeChatAttachment };

/** The viewer's name for the bytes: an image extension it can sniff by. */
function viewName(a: HomeChatAttachment): string {
  return /\.(png|jpe?g|gif|webp)$/i.test(a.filename) ? a.filename : `${a.filename}.jpg`;
}

export function HomeChatImageSheet({ open, onClose }: { open: OpenHomeChatImage; onClose: () => void }) {
  const { scope, file } = open;
  const [bytes, setBytes] = useState<Uint8Array | null>(null);
  const [shareNote, setShareNote] = useState<string | null>(null);
  const swipeRef = useSwipeBack(onClose);
  // A notification for this chat: show the chat.
  useOnExternalOpen(onClose);
  useBackHandler(true, onClose);
  const held = useRef<Uint8Array | null>(null);
  const loader = useMemo<FileBytesLoader>(
    () => async (_path, opts) => {
      const path = file.url ?? homeChatFilePath(file.id, "original");
      const r = await downloadHomeChatFile(scope, path, file.size, {
        inline: true,
        cancelled: opts.isCancelled,
        onProgress: (done, total) => total > 0 && opts.onProgress(done / total),
      });
      if (!r.ok) throw new Error(r.code === "file_not_found" ? "This picture is gone." : "Couldn't load the picture.");
      held.current = r.bytes;
      setBytes(r.bytes);
      return r.bytes;
    },
    [scope, file]
  );
  const onShare = useCallback(async () => {
    const b = held.current;
    if (!b) return;
    setShareNote(null);
    if ((await shareOrSaveBytes(b, file.filename, file.contentType || "image/jpeg")) === "failed") setShareNote("Could not save the file.");
  }, [file]);

  const sheet = (
    <div
      ref={swipeRef}
      className="fixed inset-0 flex flex-col bg-[var(--color-bg)] fv-root"
      style={{ zIndex: 60 }}
      role="dialog"
      aria-modal="true"
      aria-label={file.filename}
      data-testid="home-chat-image-sheet"
    >
      <header className="relative flex items-center gap-2 shrink-0 px-3" style={{ paddingTop: "calc(env(safe-area-inset-top) + 8px)", paddingBottom: 10 }}>
        <div className="flex min-w-0 flex-1 flex-col items-start">
          <span className="flex w-full min-w-0 items-center gap-1 text-[16px] font-semibold text-[var(--color-text-primary)]">
            <span className="shrink-0 flex">
              <FileIcon name={file.filename} size={18} />
            </span>
            <MiddleEllipsis text={file.filename} testId="home-chat-image-sheet-name" className="flex-1" />
          </span>
          <span className="text-[11px] text-[var(--color-text-muted)]">{NOT_SCANNED_TEXT}</span>
        </div>
        {bytes ? (
          <button
            type="button"
            className="flex items-center justify-center shrink-0 zen-glass zen-glass-pill"
            style={{ width: 34, height: 34, color: "var(--color-text-primary)" }}
            onClick={() => void onShare()}
            aria-label="Share"
            data-testid="home-chat-image-share"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 15V3" />
              <polyline points="7.5 7.5 12 3 16.5 7.5" />
              <path d="M8 11H6a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6a2 2 0 0 0-2-2h-2" />
            </svg>
          </button>
        ) : null}
        <button
          type="button"
          className="flex items-center justify-center shrink-0 zen-glass zen-glass-pill"
          style={{ width: 34, height: 34, color: "var(--color-text-primary)" }}
          onClick={onClose}
          aria-label="Close"
          data-testid="home-chat-image-close"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round" aria-hidden>
            <line x1="18" y1="6" x2="6" y2="18" />
            <line x1="6" y1="6" x2="18" y2="18" />
          </svg>
        </button>
      </header>
      <div className="relative flex-1 min-h-0">
        <FileBytesSourceContext.Provider value={loader}>
          <ImageView path={viewName(file)} name={file.filename} />
        </FileBytesSourceContext.Provider>
        {shareNote ? (
          <div className="absolute left-0 right-0 top-1 text-center text-[12px] text-[var(--color-status-warn-text)] pointer-events-none">{shareNote}</div>
        ) : null}
      </div>
    </div>
  );
  if (typeof document === "undefined") return null;
  return createPortal(sheet, document.body);
}
