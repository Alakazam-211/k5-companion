// Scroll hitch log (diagnostics; temporary). The agent lists (Home and
// Agents, both in ChatsList's `data-hitch-list` scroller) show short,
// occasional hitches while scrolling that we can't reproduce without live
// servers. While one of them scrolls (and 500 ms after its last scroll
// event) this measures frames with requestAnimationFrame; a frame-to-frame
// gap over 25 ms (a pause a 120 Hz screen shows), and over 1.6 of the
// page's own frame times (Low Power Mode caps rAF at 30 fps; such lines end
// `beat 33ms`), writes ONE line to the keyboard log (kbMark) saying what
// ran during that gap:
//
//   hitch 83ms · list=agents · late 2ms · react: ChatsList 2 (31ms),
//   HomeList 0 · store: zen 3, turnMarks 0, unread 1 · frames: activity 4,
//   thread_read 1 · fix: check 0, soon 0, vp 1 · longtask 72ms ·
//   load: dom 2140, anims 9, running 9, imgs 31
//
// - late: how long after the frame's own timestamp our rAF callback ran.
// - react: commits of the probed components and their time (render start
//   in the body → their layout effect, so a parent's time includes its
//   children's). React's <Profiler> times nothing in a production build
//   (that needs react-dom/profiling), so this is the counter version.
// - store: zustand setState calls (store.subscribe): zen, turnMarks and
//   unread always, any other watched store when it wrote.
// - why (only when there is one): which ChatsList inputs (its state and
//   store reads, `useHitchWhy`) changed for its renders in the gap, so a
//   commit with no store write still names its cause.
// - frames: events-hub frames received, by kind ("_changed" dropped).
// - fix: the return fix's checkDrawn / checkDrawnSoon calls and viewport
//   measure runs (useViewportHeight).
// - longtask: main-thread long tasks in the gap, where the WebView reports
//   them ("n/a" where it doesn't).
// - load: what the page holds when the line is written (read then, never
//   per frame): elements, animations (and how many run), images. The
//   hitches grow with use, so this shows what piles up.
//
// WebKit's performance.now() counts whole milliseconds, so times are
// summed over the gap per component and printed as whole ms (a single
// small commit reads 0 or 1).
//
// Counts and timings only: nothing a person wrote, no names, no servers.
// At most 60 lines a minute. Nothing runs outside a list scroll except the
// counters' one boolean check. Remove this module (and its few hooks) once
// the hitch is found.

import { useLayoutEffect, useRef } from "react";

export const HITCH_GAP_MS = 25;
/** A gap is a hitch only past this many of the page's own frame times
 *  ("beat": the middle one of the recent gaps). Low Power Mode caps rAF at
 *  30 fps, so every 33 ms frame would otherwise read as a hitch. Not the
 *  shortest gap: one early frame then made the next 20 normal ones read
 *  as hitches. */
export const HITCH_BEATS = 1.6;
const BEAT_WINDOW = 20;
/** Frame times above this mean a capped page (60 Hz is 16.7 ms). */
const THROTTLED_BEAT_MS = 20;
/** The longest gap that can be a frame time (30 fps is 33.3 ms). */
const MAX_BEAT_MS = 40;
export const HITCH_IDLE_MS = 500;
export const HITCH_LINES_PER_MIN = 60;
const MINUTE_MS = 60_000;
const MAX_FRAME_KINDS = 6;
const MAX_WHYS = 8;

const REACT_NAMES = ["ChatsList", "HomeList"] as const;
const STORE_NAMES = ["zen", "turnMarks", "unread"] as const;
const FIX_NAMES = ["check", "soon", "vp"] as const;

export type HitchFix = (typeof FIX_NAMES)[number];

export type LongTask = { startTime: number; duration: number };

/** The page's load when a line is written. Null: the WebView can't say. */
export type HitchLoad = { dom: number; anims: number | null; running: number | null; imgs: number };

export type HitchDeps = {
  /** performance.now() (the rAF timestamps' clock). */
  now: () => number;
  raf: (cb: (t: number) => void) => unknown;
  mark: (line: string) => void;
  /** The long tasks seen lately, or null where the WebView has none. */
  longTasks?: () => readonly LongTask[] | null;
  /** Read only when a line is written. */
  load?: () => HitchLoad | null;
  /** One line as each scroll ends: `scroll home 3.2s · 97 frames · beat
   *  33ms · longest 47ms · hitches 0`, so two scrolls can be compared. */
  summary?: (line: string) => void;
};

export type HitchMeter = {
  /** A scroll in one of the lists (`list`: home / agents / …). */
  scrolled: (list: string) => void;
  measuring: () => boolean;
  commit: (name: string, ms: number) => void;
  store: (name: string) => void;
  /** A component re-rendered with this input changed (`useHitchWhy`). */
  why: (name: string) => void;
  frame: (frame: unknown) => void;
  fix: (kind: HitchFix) => void;
};

function ms(n: number): number {
  return Math.max(0, Math.round(n));
}

function safeWord(s: string, max = 24): string {
  return /^[a-z0-9_]+$/i.test(s) && s.length <= max ? s : "other";
}

function frameKind(frame: unknown): string {
  const k = frame && typeof frame === "object" ? (frame as { kind?: unknown }).kind : undefined;
  if (typeof k !== "string" || !k) return "other";
  return safeWord(k.replace(/_changed$/, ""));
}

export function createHitchMeter(deps: HitchDeps): HitchMeter {
  let on = false;
  let list = "list";
  let lastScroll = 0;
  let prevT: number | null = null;
  const gaps: number[] = [];
  const react = new Map<string, { n: number; ms: number }>();
  const stores = new Map<string, number>();
  const frames = new Map<string, number>();
  const fixes = new Map<string, number>();
  const whys = new Map<string, number>();
  // This scroll's own, for its summary line.
  let run = { from: 0, gaps: [] as number[], hitches: 0 };
  let written: number[] = [];
  let dropped = 0;

  const bump = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1);

  function reset(): void {
    react.clear();
    stores.clear();
    frames.clear();
    fixes.clear();
    whys.clear();
  }

  function longTaskPart(from: number, to: number): string {
    const tasks = deps.longTasks?.() ?? null;
    if (tasks === null) return "longtask n/a";
    let total = 0;
    for (const t of tasks) {
      const overlap = Math.min(to, t.startTime + t.duration) - Math.max(from, t.startTime);
      if (overlap > 0) total += overlap;
    }
    return total > 0 ? `longtask ${ms(total)}ms` : "longtask 0";
  }

  function loadPart(): string | null {
    if (!deps.load) return null;
    let l: HitchLoad | null = null;
    try {
      l = deps.load();
    } catch {
      l = null;
    }
    if (!l) return "load n/a";
    const n = (v: number | null) => (v === null ? "n/a" : String(Math.max(0, Math.round(v))));
    return `load: dom ${n(l.dom)}, anims ${n(l.anims)}, running ${n(l.running)}, imgs ${n(l.imgs)}`;
  }

  function line(gap: number, late: number, from: number, to: number): string {
    const reactPart = REACT_NAMES.map((n) => {
      const c = react.get(n);
      return c ? `${n} ${c.n} (${ms(c.ms)}ms)` : `${n} 0`;
    }).join(", ");
    // The three named stores always; any other watched store when it wrote.
    const storePart = [
      ...STORE_NAMES.map((n) => `${n} ${stores.get(n) ?? 0}`),
      ...[...stores].filter(([n]) => !(STORE_NAMES as readonly string[]).includes(n)).map(([n, c]) => `${n} ${c}`),
    ].join(", ");
    const framePart = frames.size ? [...frames].map(([k, n]) => `${k} ${n}`).join(", ") : "0";
    const fixPart = FIX_NAMES.map((n) => `${n} ${fixes.get(n) ?? 0}`).join(", ");
    const parts = [
      `hitch ${ms(gap)}ms`,
      `list=${list}`,
      `late ${ms(late)}ms`,
      `react: ${reactPart}`,
      `store: ${storePart}`,
      `frames: ${framePart}`,
      `fix: ${fixPart}`,
      longTaskPart(from, to),
    ];
    const load = loadPart();
    if (load) parts.push(load);
    if (whys.size) {
      const top = [...whys].sort((a, b) => b[1] - a[1]).slice(0, MAX_WHYS);
      parts.push(`why: ${top.map(([k, n]) => `${k} ${n}`).join(", ")}`);
    }
    if (dropped) parts.push(`dropped ${dropped}`);
    // A capped page (Low Power Mode: 30 fps) says so.
    const b = beat();
    if (b !== null && b > THROTTLED_BEAT_MS) parts.push(`beat ${ms(b)}ms`);
    return parts.join(" · ");
  }

  function report(gap: number, from: number, to: number): void {
    const now = deps.now();
    written = written.filter((t) => now - t < MINUTE_MS);
    if (written.length >= HITCH_LINES_PER_MIN) {
      dropped += 1;
      return;
    }
    const text = line(gap, now - to, from, to);
    dropped = 0;
    written.push(now);
    deps.mark(text);
  }

  function median(of: number[]): number | null {
    if (!of.length) return null;
    const sorted = [...of].sort((a, b) => a - b);
    return sorted[(sorted.length - 1) >> 1];
  }

  /** The page's frame time lately (the median recent gap), or null. */
  function beat(): number | null {
    return median(gaps);
  }

  function summarize(to: number): void {
    const mid = median(run.gaps);
    if (mid === null || !deps.summary) return;
    deps.summary(
      [
        `scroll ${list} ${((to - run.from) / 1000).toFixed(1)}s`,
        `${run.gaps.length} frames`,
        `beat ${ms(mid)}ms`,
        `longest ${ms(Math.max(...run.gaps))}ms`,
        `hitches ${run.hitches}`,
      ].join(" · ")
    );
  }

  function tick(t: number): void {
    if (prevT !== null) {
      const gap = t - prevT;
      const b = beat();
      // No beat yet (the first gap since launch): a frame time can't be
      // told from a pause, so only a long one counts.
      const over = b === null ? Math.max(HITCH_GAP_MS, MAX_BEAT_MS) : Math.max(HITCH_GAP_MS, b * HITCH_BEATS);
      run.gaps.push(gap);
      if (gap > over) {
        run.hitches += 1;
        report(gap, prevT, t);
      }
      // Only a real frame time can set the beat (a run of hitches can't).
      if (gap <= MAX_BEAT_MS) {
        gaps.push(gap);
        if (gaps.length > BEAT_WINDOW) gaps.shift();
      }
    } else run = { from: t, gaps: [], hitches: 0 };
    reset();
    prevT = t;
    if (deps.now() - lastScroll > HITCH_IDLE_MS) {
      on = false;
      prevT = null;
      summarize(t);
      return;
    }
    deps.raf(tick);
  }

  return {
    scrolled(which) {
      list = safeWord(which, 12);
      lastScroll = deps.now();
      if (on) return;
      on = true;
      prevT = null;
      reset();
      deps.raf(tick);
    },
    measuring: () => on,
    commit(name, took) {
      if (!on) return;
      const c = react.get(name);
      if (c) {
        c.n += 1;
        c.ms += took;
      } else react.set(name, { n: 1, ms: took });
    },
    store(name) {
      if (on) bump(stores, name);
    },
    why(name) {
      if (on) bump(whys, safeWord(name));
    },
    frame(f) {
      if (!on) return;
      const k = frameKind(f);
      bump(frames, frames.has(k) || frames.size < MAX_FRAME_KINDS ? k : "other");
    },
    fix(kind) {
      if (on) bump(fixes, kind);
    },
  };
}

// ── The app's one meter ──────────────────────────────────────────────────

let meter: HitchMeter | null = null;
let teardown: (() => void) | null = null;

function perfNow(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

/** An events-hub frame arrived (ticketEvents). */
export function noteHitchFrame(frame: unknown): void {
  meter?.frame(frame);
}

/** The return fix / viewport ran (useViewportHeight). */
export function noteHitchFix(kind: HitchFix): void {
  meter?.fix(kind);
}

/** Times this component's commits while a list scrolls. Call it first
 *  thing in the component body (always, like any hook). */
export function useHitchProbe(name: string): void {
  const start = meter?.measuring() ? perfNow() : -1;
  useLayoutEffect(() => {
    if (start >= 0) meter?.commit(name, perfNow() - start);
  });
}

/** While a list scrolls, names which of these inputs changed since this
 *  component's last render (`why: q 1, headerPx 2` on a hitch line): the
 *  state or store value that re-rendered it. Inputs are compared by
 *  identity; call it every render, before any early return. */
export function useHitchWhy(inputs: Record<string, unknown>): void {
  const prev = useRef<Record<string, unknown> | null>(null);
  const m = meter;
  if (m?.measuring() && prev.current) {
    for (const k in inputs) if (!Object.is(inputs[k], prev.current[k])) m.why(k);
  }
  prev.current = inputs;
}

/** Elements, animations (running ones) and images on the page now. */
function pageLoad(): HitchLoad | null {
  if (typeof document === "undefined") return null;
  const doc = document as Document & { getAnimations?: () => { playState: string }[] };
  const anims = typeof doc.getAnimations === "function" ? doc.getAnimations() : null;
  let running: number | null = null;
  if (anims) {
    running = 0;
    for (const a of anims) if (a.playState === "running") running += 1;
  }
  return {
    dom: doc.getElementsByTagName("*").length,
    anims: anims ? anims.length : null,
    running,
    imgs: doc.images.length,
  };
}

type Subscribable = { subscribe: (fn: () => void) => () => void };

/** Once at startup (in the app shell only): watch scrolls in the
 *  `data-hitch-list` scrollers and count these stores' updates. */
export function initScrollHitch(opts: { mark: (line: string) => void; stores: Record<string, Subscribable> }): void {
  if (meter || typeof window === "undefined" || typeof requestAnimationFrame !== "function") return;
  if (!(window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__) return;

  // Long tasks, where WebKit reports them (feature-detected).
  let observer: PerformanceObserver | null = null;
  let tasks: LongTask[] = [];
  const keep = (list: PerformanceEntryList) => {
    if (!meter?.measuring()) return;
    for (const e of list) tasks.push({ startTime: e.startTime, duration: e.duration });
  };
  try {
    if (typeof PerformanceObserver !== "undefined" && PerformanceObserver.supportedEntryTypes?.includes("longtask")) {
      observer = new PerformanceObserver((l) => keep(l.getEntries()));
      observer.observe({ type: "longtask", buffered: false });
    }
  } catch {
    observer = null;
  }

  const m = createHitchMeter({
    now: perfNow,
    raf: (cb) => requestAnimationFrame(cb),
    mark: opts.mark,
    load: pageLoad,
    summary: opts.mark,
    longTasks: () => {
      if (!observer) return null;
      keep(observer.takeRecords());
      const cutoff = perfNow() - 2_000;
      tasks = tasks.filter((t) => t.startTime + t.duration >= cutoff);
      return tasks;
    },
  });
  meter = m;

  const unsubs = Object.entries(opts.stores).map(([name, store]) => store.subscribe(() => m.store(name)));

  // The last scroll target's list host (the same scroller shows Home and
  // Agents, so its attribute is read on every event).
  let lastTarget: EventTarget | null = null;
  let lastHost: Element | null = null;
  const onScroll = (e: Event) => {
    const t = e.target;
    if (t !== lastTarget) {
      lastTarget = t;
      lastHost = t instanceof Element ? t.closest("[data-hitch-list]") : null;
    }
    if (lastHost) m.scrolled(lastHost.getAttribute("data-hitch-list") || "list");
  };
  const listen = { capture: true, passive: true } as const;
  window.addEventListener("scroll", onScroll, listen);
  teardown = () => {
    window.removeEventListener("scroll", onScroll, listen);
    observer?.disconnect();
    for (const u of unsubs) u();
  };
}

export function __resetScrollHitchForTests(): void {
  teardown?.();
  teardown = null;
  meter = null;
}
