// The plumbing for groupSwipe.ts: touch listeners on the Home list and on
// the group bar, and a pager (owner 4.3.2: "the swipe isn't revealing the
// other group"). Once a swipe locks sideways, the host draws the previous
// and / or next group's list beside the current one (`onPeek`), at -100 %
// and +100 % of the width, inside the one element that slides
// (`slideRef`). That element is the track: the three move together with
// the finger (compositor-only transforms). Past the first or last group
// there is no panel and the list resists (groupSwipe's rubber band).
//
// On release: a glide back (the panels unmount after it), or a glide on
// until the neighbour fills the view, then the switch in one synchronous
// step before the next paint: the group changes, the panels go, the list
// opens at the top (where the panel showed it) and the track returns to 0.
// The host keys each page by its group id, so the panel's DOM becomes the
// current list as it was: nothing moves or re-enters on screen. The bar's
// accent blend reads `useGroupSwipeStore`.

import { useEffect, useRef, type RefObject } from "react";
import { flushSync } from "react-dom";
import { velocityFromSamples } from "../../lib/swipeBack";
import { chatterSwipeIgnores } from "../chatterSwipe";
import {
  GLIDE_EASE,
  canArmGroupSwipe,
  glideMs,
  groupSwipeOffset,
  groupSwipePhase,
  groupSwipeProgress,
  groupSwipeRelease,
  swipeDirection,
  useGroupSwipeStore,
  type GroupSwipeDirection,
  type GroupSwipePhase,
} from "./groupSwipe";

/** What the pager draws while a swipe is under way. */
export interface GroupPeek {
  /** A panel for the group before / after the current one (only where
   *  there is one). */
  prev: boolean;
  next: boolean;
  /** The list's scroll offset when the swipe locked: a panel sits this far
   *  down the track, so it shows its group from the top. */
  top: number;
  /** The list's visible height below its top inset: a panel's clip (0:
   *  not measured, no clip). */
  height: number;
}

export interface GroupSwipeOptions {
  /** The scrolling Home list: a swipe may start here, away from the left
   *  edge. */
  listRef: RefObject<HTMLElement | null>;
  /** The group bar: a swipe may start anywhere on it. */
  barRef: RefObject<HTMLElement | null>;
  /** The track: holds the current list and, during a swipe, the
   *  neighbours' panels. */
  slideRef: RefObject<HTMLElement | null>;
  /** Listeners attach while true (the Home tab on screen). */
  active: boolean;
  /** Changes when the list or bar element may have been swapped (they
   *  re-attach). */
  rebindKey?: string;
  /** Read at each touch start: nothing on top, not searching, not
   *  rearranging, more than one group. */
  canStart: () => boolean;
  /** Is there a group before / after the current one? (No wrap.) */
  neighbours: () => { prev: boolean; next: boolean };
  /** A committed swipe: select the group that way. */
  onCommit: (direction: GroupSwipeDirection) => void;
  /** Draw the neighbours' panels (a swipe locked sideways), or take them
   *  away (null: after the settle). */
  onPeek?: (peek: GroupPeek | null) => void;
}

export function useGroupSwipe(opts: GroupSwipeOptions): void {
  const optsRef = useRef(opts);
  optsRef.current = opts;

  useEffect(() => {
    const list = opts.listRef.current;
    const bar = opts.barRef.current;
    if (!opts.active || (!list && !bar)) return;
    let phase: GroupSwipePhase | null = null;
    let x0 = 0;
    let y0 = 0;
    let dx = 0;
    let width = 1;
    let can = { prev: false, next: false };
    let samples: { t: number; x: number }[] = [];
    let busy = false;
    let peeking = false;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const later = (fn: () => void, ms: number) => {
      timers.push(setTimeout(fn, ms));
    };

    const slide = () => optsRef.current.slideRef.current;
    const place = (px: number, ms = 0) => {
      const el = slide();
      if (!el) return;
      el.style.transition = ms > 0 ? `transform ${ms}ms ${GLIDE_EASE}` : "none";
      el.style.transform = px === 0 && ms === 0 ? "" : `translate3d(${px}px, 0, 0)`;
    };

    const showPeek = () => {
      if (peeking || (!can.prev && !can.next)) return;
      peeking = true;
      let top = 0;
      let height = 0;
      if (list) {
        top = Math.max(0, list.scrollTop);
        const pad = parseFloat(getComputedStyle(list).paddingTop) || 0;
        height = Math.max(0, list.clientHeight - pad);
      }
      optsRef.current.onPeek?.({ prev: can.prev, next: can.next, top, height });
    };
    const hidePeek = () => {
      if (!peeking) return;
      peeking = false;
      optsRef.current.onPeek?.(null);
    };

    const start = (onBar: boolean) => (e: TouchEvent) => {
      phase = null;
      if (busy || e.touches.length !== 1) return;
      const o = optsRef.current;
      if (!o.canStart()) return;
      const t = e.touches[0];
      if (!canArmGroupSwipe(t.clientX, onBar)) return;
      const root = onBar ? bar : list;
      if (!onBar && chatterSwipeIgnores(e.target, root)) return;
      if (e.target instanceof Element && e.target.closest("[data-no-group-swipe]")) return;
      x0 = t.clientX;
      y0 = t.clientY;
      dx = 0;
      // The track's own width: a committed glide ends exactly one panel
      // over.
      width = Math.max(1, slide()?.offsetWidth || (list ?? bar)?.clientWidth || window.innerWidth || 1);
      can = o.neighbours();
      samples = [{ t: e.timeStamp || Date.now(), x: x0 }];
      phase = "armed";
    };

    const move = (e: TouchEvent) => {
      if (!phase || phase === "rejected") return;
      const t = e.touches[0];
      if (!t) return;
      dx = t.clientX - x0;
      phase = groupSwipePhase(phase, dx, t.clientY - y0);
      if (phase !== "tracking") return;
      if (e.cancelable) e.preventDefault();
      // Locked sideways: the neighbours come into the track (once).
      showPeek();
      samples.push({ t: e.timeStamp || Date.now(), x: t.clientX });
      if (samples.length > 20) samples.shift();
      place(groupSwipeOffset(dx, width, can));
      const progress = groupSwipeProgress(dx, width, can);
      useGroupSwipeStore.getState().set(progress > 0 ? { progress, direction: swipeDirection(dx) } : null);
    };

    const end = () => {
      if (phase !== "tracking") {
        phase = null;
        return;
      }
      phase = null;
      const v = velocityFromSamples(samples);
      const at = groupSwipeOffset(dx, width, can);
      const r = groupSwipeRelease(dx, v, width, can);
      busy = true;
      if (r.outcome === "cancel") {
        const ms = glideMs(Math.abs(at) / width);
        place(0, ms);
        useGroupSwipeStore.getState().set(null);
        later(() => {
          place(0);
          hidePeek();
          busy = false;
        }, ms);
        return;
      }
      // On until the neighbour's panel fills the view…
      const out = r.direction === "next" ? -width : width;
      const msOut = glideMs(1 - Math.abs(at) / width);
      place(out, msOut);
      useGroupSwipeStore.getState().set({ progress: 1, direction: r.direction });
      later(() => {
        // …then the switch, all before the next paint: the panel's page
        // becomes the current list (same DOM, keyed by group), the other
        // panel goes, and the track is back at 0 with the list at its top,
        // which is where the panel showed it. No jump, no glide in.
        flushSync(() => {
          optsRef.current.onCommit(r.direction);
          hidePeek();
          useGroupSwipeStore.getState().set(null);
        });
        if (list) list.scrollTop = 0;
        place(0);
        busy = false;
      }, msOut);
    };

    const cancel = () => {
      if (phase === "tracking") {
        dx = 0;
        phase = "tracking";
        end();
      } else phase = null;
    };

    const bind = (el: HTMLElement | null, onBar: boolean) => {
      if (!el) return () => {};
      const s = start(onBar);
      el.addEventListener("touchstart", s, { passive: true });
      el.addEventListener("touchmove", move, { passive: false });
      el.addEventListener("touchend", end, { passive: true });
      el.addEventListener("touchcancel", cancel, { passive: true });
      return () => {
        el.removeEventListener("touchstart", s);
        el.removeEventListener("touchmove", move);
        el.removeEventListener("touchend", end);
        el.removeEventListener("touchcancel", cancel);
      };
    };
    const offList = bind(list, false);
    const offBar = bind(bar, true);
    return () => {
      offList();
      offBar();
      for (const t of timers) clearTimeout(t);
      place(0);
      hidePeek();
      useGroupSwipeStore.getState().set(null);
    };
  }, [opts.active, opts.rebindKey, opts.listRef, opts.barRef]);
}
