// Rows coming into view ask for their time and snippet (`ensureLastAt`).
// One IntersectionObserver per list, kept across renders: it observes the
// rows (`data-last-at-key`) as they appear, a row again when its key
// changes, and lets go of rows that leave. A MutationObserver sees rows
// come and go, so a render that changes no rows costs nothing.
//
// The list used to rebuild its observer on every render, which also asked
// again for every row on screen; the asks themselves are throttled (a
// snippet at most every ~30 s). `rearmIfDue` keeps that: at most once per
// `rearmMs` (called on render) the rows on screen are reported again.

export interface LastAtWatch {
  readonly root: HTMLElement;
  readonly ensure: (key: string) => void;
  /** Report every row on screen again, if `rearmMs` has passed. */
  rearmIfDue(now?: number): void;
  stop(): void;
}

export const LAST_AT_REARM_MS = 30_000;

export function watchLastAt(
  root: HTMLElement,
  ensure: (key: string) => void,
  opts: { rearmMs?: number; now?: () => number } = {}
): LastAtWatch {
  const rearmMs = opts.rearmMs ?? LAST_AT_REARM_MS;
  const clock = opts.now ?? Date.now;
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        const key = (e.target as HTMLElement).dataset.lastAtKey;
        if (key) ensure(key);
      }
    },
    { root, rootMargin: "80px" }
  );
  /** Each observed row, with the key it had when observed. */
  const observed = new Map<HTMLElement, string>();
  let armedAt = clock();
  let stopped = false;

  const sync = (fresh: boolean) => {
    if (stopped) return;
    const present = new Set<HTMLElement>();
    root.querySelectorAll<HTMLElement>("[data-last-at-key]").forEach((el) => {
      present.add(el);
      const key = el.dataset.lastAtKey ?? "";
      const had = observed.get(el);
      if (had === undefined) {
        io.observe(el);
        observed.set(el, key);
      } else if (fresh || had !== key) {
        // Observing again delivers the row's current state at once.
        io.unobserve(el);
        io.observe(el);
        observed.set(el, key);
      }
    });
    for (const el of [...observed.keys()]) {
      if (present.has(el)) continue;
      io.unobserve(el);
      observed.delete(el);
    }
  };

  sync(true);
  const mo =
    typeof MutationObserver === "undefined"
      ? null
      : new MutationObserver(() => sync(false));
  mo?.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-last-at-key"] });

  return {
    root,
    ensure,
    rearmIfDue(now = clock()) {
      if (stopped) return;
      // No MutationObserver here: pick up new rows on every render.
      if (!mo) sync(false);
      if (now - armedAt < rearmMs) return;
      armedAt = now;
      sync(true);
    },
    stop() {
      stopped = true;
      mo?.disconnect();
      io.disconnect();
      observed.clear();
    },
  };
}
