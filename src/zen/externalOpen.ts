// "A notification is opening a chat": heard by every screen that can cover
// the chat or the list under it, so each closes its own sheets (they are
// component state). Announced by pushReturn.ts, synchronously, right before
// the chat opens.

import { useEffect, useRef } from "react";
import type { ListTab } from "./homes";

export interface ExternalOpen {
  /** The chat it names is the one already open: only what covers that chat
   *  goes away; the list under it stays as it was. */
  sameChat: boolean;
  /** The list Back lands on; null leaves the tab alone. */
  tab: ListTab | null;
}

const listeners = new Set<(e: ExternalOpen) => void>();

export function announceExternalOpen(e: ExternalOpen): void {
  for (const fn of [...listeners]) fn(e);
}

/** Hear each external open while mounted (the latest closure). */
export function useOnExternalOpen(fn: (e: ExternalOpen) => void): void {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    const l = (e: ExternalOpen) => ref.current(e);
    listeners.add(l);
    return () => void listeners.delete(l);
  }, []);
}
