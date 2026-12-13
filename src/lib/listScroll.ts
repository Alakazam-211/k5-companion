// "A list is scrolling" (the agent lists' scroller, ChatsList's
// `data-hitch-list`), and work held until it stops.
//
// A list re-render that lands while the list scrolls is drawn inside the
// very scroll frame, and a busy agent's activity used to re-render both
// lists every few seconds: visible pauses while scrolling. Writes that
// only change the lists' activity marks go through `afterListScroll`:
// right away at rest, else once the list has been still for
// LIST_SCROLL_IDLE_MS (the latest write per key wins). A new "needs you"
// waits that long too; that is a few hundred ms.
//
// The list's scroll handler calls `noteListScroll` on every scroll event
// (momentum scrolling sends them too). No timer is restarted per event:
// one timer re-arms itself until the list has been still long enough.

export const LIST_SCROLL_IDLE_MS = 300;

type Listener = (scrolling: boolean) => void;

let scrolling = false;
let lastAt = 0;
let timer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<Listener>();
const held = new Map<string, () => void>();

function emit(v: boolean): void {
  for (const fn of [...listeners]) {
    try {
      fn(v);
    } catch {
      /* one listener's failure is not the others' */
    }
  }
}

function arm(wait: number): void {
  timer = setTimeout(() => {
    timer = null;
    const left = lastAt + LIST_SCROLL_IDLE_MS - Date.now();
    if (left > 0) arm(left);
    else settleListScroll();
  }, wait);
}

/** A list scrolled (call from its scroll handler, every event). */
export function noteListScroll(): void {
  lastAt = Date.now();
  if (!timer) arm(LIST_SCROLL_IDLE_MS);
  if (scrolling) return;
  scrolling = true;
  emit(true);
}

/** The list is still (the idle timer), or gone: run what was held. Safe to
 *  call any time; a no-op at rest. */
export function settleListScroll(): void {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  if (!scrolling) return;
  scrolling = false;
  emit(false);
  // In the order they were first held; each runs once.
  const run = [...held.values()];
  held.clear();
  for (const fn of run) {
    try {
      fn();
    } catch {
      /* keep flushing the rest */
    }
  }
}

export function isListScrolling(): boolean {
  return scrolling;
}

/** `fn(true)` when a list starts scrolling, `fn(false)` when it settles. */
export function onListScroll(fn: Listener): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** Run `apply` now, or (while a list scrolls) once it settles. A later
 *  call with the same key replaces a held one: only the latest runs. */
export function afterListScroll(key: string, apply: () => void): void {
  if (!scrolling) {
    held.delete(key);
    apply();
    return;
  }
  held.set(key, apply);
}

/** Forget held work (its state was replaced or committed another way). */
export function dropHeldListWork(key: string): void {
  held.delete(key);
}

export function __resetListScrollForTests(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  scrolling = false;
  lastAt = 0;
  held.clear();
  listeners.clear();
}
