// The files picked for the next message, above the composer's field: one
// chip each ("name ×"), a tap removes it. Every chat that takes files draws
// these (attachFlow.ts); the send flies from them when there are no words.

import { PillCurve } from "./PillCurve";
import type { Ref } from "react";
import { uploadFilename } from "./composerAttach";

export function AttachChips({
  files,
  onRemove,
  chipsRef,
}: {
  files: readonly File[];
  onRemove: (index: number) => void;
  chipsRef?: Ref<HTMLDivElement>;
}) {
  if (!files.length) return null;
  return (
    <div ref={chipsRef} className="flex flex-wrap gap-1.5 mb-1.5" data-testid="attach-chips">
      {files.map((f, i) => (
        <button
          key={`${f.name}-${i}`}
          type="button"
          data-testid="attach-chip"
          className="k2-pill-fit text-[12px] px-2 py-1 rounded-pill bg-[var(--color-bg-surface)] text-[var(--color-text-primary)]"
          style={{ ["--k2-fill" as string]: "var(--color-bg-surface)", ["--k2-edge" as string]: "transparent" }}
          onClick={() => onRemove(i)}
          aria-label={`Remove ${uploadFilename(f)}`}
        >
          <PillCurve />
          {uploadFilename(f)} ×
        </button>
      ))}
    </div>
  );
}
