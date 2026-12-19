// The open chat's stand-in for a live line that won't open: read what is
// new over HTTP. Speed PRD A5: it backs off 2 → 4 → 8 s (it was ~1 request
// a second on a bad link). The reads themselves run one at a time (the
// store's and the pane's single flights), so a tick while one hangs never
// adds another request.

export const OVERLAY_POLL_MS = 2000;
export const OVERLAY_POLL_MAX_MS = 8000;

export interface FallbackPoll {
  /** No-op while it runs. */
  start(): void;
  stop(): void;
  running(): boolean;
}

export function createFallbackPoll(read: () => void): FallbackPoll {
  let timer: ReturnType<typeof setTimeout> | null = null;
  return {
    start() {
      if (timer) return;
      let delay = OVERLAY_POLL_MS;
      const tick = () => {
        delay = Math.min(OVERLAY_POLL_MAX_MS, delay * 2);
        // Before the read: it may stop the poll.
        timer = setTimeout(tick, delay);
        if (typeof document === "undefined" || document.visibilityState !== "hidden") read();
      };
      timer = setTimeout(tick, delay);
    },
    stop() {
      if (timer) clearTimeout(timer);
      timer = null;
    },
    running: () => timer !== null,
  };
}
