// The working pulse rests while an agent list scrolls.
//
// The working dot's ring (`.k2-pulse::after`, keyframes `k2-pulse`) runs
// every frame, and on the Home grid it runs under a glass chip
// (`backdrop-filter`), so each frame dirties that chip's blur: paint and
// compositing cost during the scroll, with no script running at all.
//
// While a list scrolls (lib/listScroll) this pauses those animations
// through the Web Animations API and plays them again once the list is
// still. It never sets a class or a custom property on the list or an
// ancestor (that restyles the whole list). At rest nothing changes: the
// ring looks exactly as before. Pulses that mount mid-scroll keep running
// (they are few). Reduce Motion (`animation: none`) leaves no animation to
// pause. A WebView without `document.getAnimations` does nothing.

import { onListScroll } from "./listScroll";

export const PULSE_ANIMATION = "k2-pulse";

type Anim = {
  animationName?: unknown;
  playState?: string;
  pause: () => void;
  play: () => void;
};

type Doc = { getAnimations?: () => readonly unknown[] };

function pulses(doc: Doc): Anim[] {
  if (typeof doc.getAnimations !== "function") return [];
  let all: readonly unknown[];
  try {
    all = doc.getAnimations();
  } catch {
    return [];
  }
  return all.filter(
    (a): a is Anim =>
      !!a && typeof a === "object" && (a as Anim).animationName === PULSE_ANIMATION
  );
}

/** Pauses the running pulses when a list starts scrolling, plays the
 *  same ones again when it settles. */
export function createPulsePause(doc: Doc): { scrolling: (on: boolean) => void } {
  let paused: Anim[] = [];
  return {
    scrolling(on) {
      if (on) {
        for (const a of pulses(doc)) {
          if (a.playState !== "running") continue;
          try {
            a.pause();
            paused.push(a);
          } catch {
            /* gone meanwhile */
          }
        }
        return;
      }
      const run = paused;
      paused = [];
      for (const a of run) {
        // Only ours, and only while still paused: one whose element left
        // (or whose animation was removed, e.g. Reduce Motion) is idle and
        // must not be started again.
        if (a.playState !== "paused") continue;
        try {
          a.play();
        } catch {
          /* gone meanwhile */
        }
      }
    },
  };
}

let off: (() => void) | null = null;

/** Once at startup. */
export function initPulsePause(): void {
  if (off || typeof document === "undefined") return;
  const doc = document as unknown as Doc;
  if (typeof doc.getAnimations !== "function") return;
  const p = createPulsePause(doc);
  off = onListScroll((on) => p.scrolling(on));
}

export function __resetPulsePauseForTests(): void {
  off?.();
  off = null;
}
