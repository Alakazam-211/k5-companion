import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useBackHandler } from "../../lib/androidBack";
import { BookmarkIcon } from "../icons";
import { STASH_MAX, stashAge, stashPreview, stashSourceLabel } from "./stashModel";
import { useLiveStash, useStashStore } from "./stashStore";
import { useStashSyncStore } from "./stashSync";

// The stash list (phone): a bottom sheet over the Thread, newest first.
// Each is a card: a preview, where it came from, its age and a files badge;
// a tap puts it in the composer (the Thread inserts it below any text),
// ✕ deletes it; the header's X closes it. Opened from the bookmark in an
// empty message field.

const MUTED = "var(--color-text-muted)";
/** Under the words of an empty sheet: theirs, then the screen's. */
const EMPTY_BOTTOM = "calc(2rem + max(12px, var(--safe-bottom)))";

export function StashSheet({ onChoose, onClose }: { onChoose: (id: string) => void; onClose: () => void }) {
  useBackHandler(true, onClose);
  const hydrate = useStashStore((s) => s.hydrate);
  const remove = useStashStore((s) => s.remove);
  const items = useLiveStash();
  const unavailable = useStashStore((s) => s.unavailable);
  // Refused by the sync server (most often: its stash is full).
  const unsynced = useStashSyncStore((s) => s.unsynced);
  // Ages are read once a minute while the sheet is up.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    void hydrate();
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, [hydrate]);

  return createPortal(
    <div
      className="fixed inset-0 flex items-end justify-center"
      style={{ background: "var(--color-scrim)", zIndex: 60, fontFamily: "var(--zen-font)" }}
      data-testid="stash-sheet"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Stash"
        className="w-full k2-tile k2-tile-sheet flex flex-col"
        data-radius="sheet"
        style={{
          borderTopLeftRadius: "var(--radius-sheet)",
          borderTopRightRadius: "var(--radius-sheet)",
          // The list runs to the screen's edge and ends clear of it.
          padding: "14px 0 0",
          maxHeight: "75vh",
          color: "var(--color-text-primary)",
        }}
      >
        <div className="flex items-center px-4 pb-2" style={{ gap: 8 }}>
          <h2 className="flex-1 text-[17px] font-semibold">Stash</h2>
          <span className="text-[13px] tabular-nums" style={{ color: MUTED }} data-testid="stash-sheet-count">
            {items.length} of {STASH_MAX}
          </span>
          <button
            type="button"
            onClick={onClose}
            className="flex items-center justify-center shrink-0 zen-glass zen-glass-pill"
            style={{ width: 30, height: 30, color: "var(--color-text-primary)" }}
            aria-label="Close"
            data-testid="stash-sheet-close"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round" aria-hidden>
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
        {items.length === 0 && unavailable ? (
          <p className="text-[14px] text-center px-8 pt-8 leading-snug" style={{ color: MUTED, paddingBottom: EMPTY_BOTTOM }} role="alert" data-testid="stash-unavailable">
            Your stash isn't available on this phone right now. Try again in a moment.
          </p>
        ) : items.length === 0 ? (
          <div className="flex flex-col items-center text-center px-8 pt-8" style={{ gap: 10, color: MUTED, paddingBottom: EMPTY_BOTTOM }} data-testid="stash-empty">
            <BookmarkIcon size={28} strokeWidth={1.5} />
            <p className="text-[14px] leading-snug">
              Nothing stashed yet. While you type, tap ＋ and choose Save to stash to keep the message for later. Or hold an agent's message and choose Save to stash.
            </p>
          </div>
        ) : (
          <ul
            className="flex flex-col overflow-y-auto overscroll-contain"
            style={{ WebkitOverflowScrolling: "touch", gap: 10, padding: "4px 12px max(16px, calc(var(--safe-bottom) + 4px))" }}
            data-testid="stash-list"
          >
            {items.map((item) => {
              const source = stashSourceLabel(item.source);
              const files = item.attachments.length;
              return (
                <li key={item.id} className="flex items-stretch shrink-0 k2-tile k2-tile-raised" data-radius="card" style={{ borderRadius: "var(--radius-card)" }}>
                  <button
                    type="button"
                    className="flex-1 min-w-0 text-left pl-3.5 py-3"
                    data-testid="stash-item"
                    onClick={() => onChoose(item.id)}
                  >
                    {/* No `block`: it would undo the clamp's own display. */}
                    <span className="text-[15px] leading-snug line-clamp-3 break-words">{stashPreview(item)}</span>
                    <span className="flex items-center gap-1.5 mt-1 text-[12px]" style={{ color: MUTED }}>
                      {source ? <span className="min-w-0 truncate">{source}</span> : null}
                      {source ? <span aria-hidden="true">·</span> : null}
                      <span className="flex-none tabular-nums">{stashAge(item.created_at, now)}</span>
                      {unsynced[item.id] ? (
                        <span className="flex-none" style={{ color: "var(--color-status-warn-text)" }} data-testid="stash-item-unsynced">
                          {unsynced[item.id] === "too_large" ? "Too long to sync" : "Not synced"}
                        </span>
                      ) : null}
                      {files ? (
                        <span
                          className="k2-pill-line flex-none rounded-pill px-1.5"
                          style={{ ["--k2-pill-pad" as string]: "0px", background: "var(--color-wash-2)", color: "var(--color-text-primary)" }}
                          data-testid="stash-item-files"
                        >
                          {files === 1 ? "1 file" : `${files} files`}
                        </span>
                      ) : null}
                    </span>
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete "${stashPreview(item).slice(0, 40)}"`}
                    className="flex-none flex items-center justify-center text-[15px]"
                    style={{ width: 48, color: MUTED }}
                    data-testid="stash-item-delete"
                    onClick={() => void remove(item.id)}
                  >
                    ✕
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>,
    document.body
  );
}

/** "Your stash is full (50). Remove the oldest?" Nothing is dropped
 *  without this. */
export function StashFullDialog({ onReplace, onCancel }: { onReplace: () => void; onCancel: () => void }) {
  useBackHandler(true, onCancel);
  return createPortal(
    <div
      className="fixed inset-0 flex items-center justify-center px-8"
      style={{ background: "var(--color-scrim)", zIndex: 65, fontFamily: "var(--zen-font)" }}
      data-testid="stash-full"
      onClick={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div role="alertdialog" aria-modal="true" aria-label="Stash full" className="w-full k2-tile k2-tile-sheet text-center" data-radius="group" style={{ maxWidth: 300, borderRadius: "var(--radius-group)", color: "var(--color-text-primary)" }}>
        <p className="text-[15px] leading-snug px-4 pt-4 pb-3">
          Your stash is full ({STASH_MAX}). Remove the oldest?
        </p>
        <div className="flex" style={{ borderTop: "0.5px solid var(--color-wash-2)" }}>
          <button type="button" className="flex-1 py-2.5 text-[16px]" style={{ color: "var(--color-accent-text)" }} onClick={onCancel} data-testid="stash-full-cancel">
            Cancel
          </button>
          <button
            type="button"
            className="flex-1 py-2.5 text-[16px] font-semibold"
            style={{ color: "var(--color-status-error-text)", borderLeft: "0.5px solid var(--color-wash-2)" }}
            onClick={onReplace}
            data-testid="stash-full-replace"
          >
            Remove oldest
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
