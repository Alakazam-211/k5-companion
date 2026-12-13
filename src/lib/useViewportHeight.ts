// Slice C2 — the ChatSession keyboard-height idiom, adapted for FIXED
// full-screen overlays (the project chat screen).
//
// iOS WKWebView never resizes the layout viewport when the keyboard
// opens (docs/ios-keyboard-layout.md); with native scrolling disabled,
// a composer view must SIZE ITSELF: the native injection fires a
// `k2-viewport-resize` CustomEvent (visualViewport resize where it
// works), and the view sets an explicit pixel height so the composer
// sits above the keyboard.
//
// Returns the height for a viewport-anchored (fixed, top:0) container:
// keyboard OPEN → the visible height above the keyboard; keyboard
// CLOSED → the full window height (safe areas are the container's own
// padding + the shared `.input-bar` bottom-inset CSS).
//
// Resume case (IMG_0844): the app comes back from the background with
// the composer still focused, iOS re-shows the keyboard and pans the
// page up to "reveal" the input (visualViewport.offsetTop ≈ keyboard
// height). No focusin fires (the input never lost focus) and the pan is
// a visualViewport `scroll`, not a `resize`, so nothing re-pinned the
// scroll: the fixed column slid up under the status bar with a black
// gap above the keyboard. So every re-measure:
//   - runs on visibilitychange / pageshow / window focus / resize,
//     visualViewport resize AND scroll, focus transitions, and the native
//     `k2-viewport-resize` / `k2-viewport-resync` pings;
//   - resets document scroll (`scrollTo(0,0)` + scrollingElement);
//   - re-reads the full (keyboard-closed) height instead of a mount-time
//     capture, which was stale if the screen mounted with the keyboard up;
//   - reports any `offsetTop` iOS refuses to give back, so a fixed
//     container can translate down by it (`useViewport().offsetTop`).
// One shared store: every mounted screen reads the same measurement and
// the listeners are installed once, coalesced to an animation frame.
//
// Keyboard motion (iOS): the native shell forwards UIKeyboardWill{Show,
// Hide,ChangeFrame} (src-tauri/src/lib.rs → `window.__k2KeyboardWill` →
// `k2-keyboard-will`) with the keyboard's overlap, animation duration and
// curve. The store jumps straight to the height the keyboard is heading
// for and publishes `motion` ({ms, easing, elapsed, from, to}). The
// Thread plays it on the compositor (ThreadPane's FLIP: final layout +
// a transform eased on the keyboard's own duration and curve, no
// per-frame layout); simpler screens may still `transition:
// viewportTransition(motion)` their height (the chats list).
// Until the keyboard lands, measurements may reset the page pan and
// report offsetTop but do not move the height (they would fight the
// glide); once it has, a normal re-measure settles it. Reduced motion:
// the same final height at once, no motion. Android never sends the
// event: the visualViewport path is unchanged there.
//
// Interactive dismiss (iOS, iMessage-style): dragging the native-scrolling
// Thread list down into the keyboard moves the keyboard with the finger,
// and the list scrolls with the same finger in the UI process, in the
// same frame. Anything the page does per frame (IPC + rAF) trails it, so
// the composer is not moved per frame at all: at the moment the keyboard
// starts to follow the finger the Thread puts a stand-in of the composer
// INTO the scrolled content (src/zen/keyboardDragDock.ts) and native
// scrolling carries it in lockstep with the keyboard. This store's part:
//   - `beginKeyboardDrag()`: once, columns (`useViewportTrackRef`) go to
//     full height and pads (`useViewportPadRef`, the scroller's tail) grow
//     by the keyboard's height — the scroller reaches the screen bottom
//     (the stand-in is not clipped) and nothing on screen moves;
//     `interactive` flips (one render) so the Thread stops re-pinning;
//   - the shell samples the keyboard only during a dismiss drag (a pan
//     that began with the keyboard up, and only once the keyboard has left
//     its rest: a few frames, then one ~100ms later):
//     `window.__k2KeyboardSample({top, scrollY, t})` (→ `k2-keyboard-
//     sample`) goes to the registered drag handler, which uses it to put
//     the stand-in exactly on the keyboard and as a fallback trigger;
//     (`__k2KeyboardTrack(overlap)`, the older shell's "started moving"
//     signal, still works as a fallback trigger);
//   - on release iOS posts WillHide / WillShow: the stand-in goes, pads
//     clear, and the motion starts at the keyboard's begin frame (else
//     the stand-in's bottom): hide — the columns go final at once and the
//     Thread FLIPs the composer down from there; spring back — the columns
//     hold the dragged height while the composer plays up, then commit.
//     No height transition. Scroll momentum carries on without it.
//
// Leaving with the keyboard up (Home, app switcher, lock): iOS hides it
// as the app goes (a Will*Hide with `active:false`) and puts it back
// when the app returns. A native app comes back as it was left, so the
// columns hold the keyboard's height while the app is away (no
// measurement moves them) and the returning WillShow finds them already
// there. If no keyboard comes back within RETURN_HOLD_MS of the return,
// they play the hide then (the composer's blur waits the same time).
//
// The shell's ping (`window.__k2ViewportPing({why, active, overlap, held})`
// → `k2-viewport-ping`): how the app and the keyboard stand now, as the app
// is left, when it is active again, a second later, and when the keyboard
// did show / hide (keyboardTruth.ts). "Active again" is the only sign of a
// return from something that covers the app without hiding the page
// (Control Center, Notification Center, a call): no visibilitychange then.
//
// The one rule (return fix, `checkDrawn`): on every return, once its window
// is over, and after the screen changes, what is drawn is compared with what
// is true. App active, no keyboard: the columns are full height, no drag is
// left over (no stand-in), no transform is left on a box, nothing is held.
// Each screen's own parts answer `k2-viewport-check` the same way (the kit's
// hooks, the swipe back). Idempotent: when all is well nothing moves. It
// never changes focus (a hardware keyboard keeps its field).

import { useCallback, useRef, useSyncExternalStore } from "react";
import {
  KEYBOARD_SLOP,
  appInactive,
  forgetKeyboardTruth,
  keyboardTruth,
  nativeKeyboard,
  noteKeyboardWill,
  notePing,
  readPing,
  type KeyboardPing,
} from "./keyboardTruth";
import { returnFixOn } from "./returnFix";
import { noteHitchFix } from "./scrollHitch";

/** The iOS keyboard is animating: the keyboard's top (as a column
 *  height) goes `from` → `to`. Hide: `height` is already `to`; show:
 *  `height` is `to` too, but a screen that animates on the compositor
 *  (Zen's Thread, FLIP) keeps its column at `from` until the motion
 *  clears, so nothing is clipped while the keyboard rises. */
export type ViewportMotion = {
  /** Full keyboard animation duration (ms). */
  ms: number;
  /** CSS timing function matching the keyboard's curve. */
  easing: string;
  /** How far into the animation the page heard about it (ms): the
   *  bridge hop. A negative transition-delay starts mid-curve, in step. */
  elapsed: number;
  /** Column height (keyboard top) where the animation starts / ends. */
  from: number;
  to: number;
};

/** Wall-clock ms with sub-ms precision (performance.timeOrigin + now),
 *  to compare with the shell's timestamps; Date.now() as a fallback. */
export function nowEpochMs(): number {
  try {
    const o = performance.timeOrigin;
    if (typeof o === "number" && Number.isFinite(o) && o > 0) return o + performance.now();
  } catch {
    /* no performance */
  }
  return Date.now();
}

/** CSS transition for a FLIP transform play on the keyboard's timing. */
export function keyboardFlipTransition(motion: ViewportMotion): string {
  const delay = motion.elapsed > 0 ? ` -${Math.round(motion.elapsed * 10) / 10}ms` : "";
  return `transform ${Math.round(motion.ms)}ms ${motion.easing}${delay}`;
}

export type ViewportState = {
  /** Height for a fixed, top:0 container. */
  height: number;
  /** visualViewport.offsetTop still left after the scroll reset. A
   *  fixed container sets `top` to this so it tracks the visible area. */
  offsetTop: number;
  /** Set while the keyboard animates the height (iOS). */
  motion: ViewportMotion | null;
  /** The keyboard follows a finger (interactive dismiss, iOS). `height`
   *  holds its pre-drag value; tracked columns are sized directly. */
  interactive: boolean;
};

/** What the native shell sends on UIKeyboardWill{Show,Hide,ChangeFrame}. */
export type KeyboardWill = {
  /** Keyboard overlap of the web view's bottom (px); 0 when hiding. */
  height: number;
  /** Animation duration (ms). */
  duration: number;
  /** UIViewAnimationCurve (7 = the keyboard's own curve). */
  curve?: number;
  show: boolean;
  /** Date.now() when UIKit posted it. */
  at?: number;
  /** The keyboard's top (viewport px) per its begin frame. After an
   *  interactive drag iOS may report the resting frame here: only a
   *  fallback for where the composer is. */
  fromTop?: number;
  /** The dragged list's contentOffset.y in the same native frame (a
   *  dismiss drag was sampled): places the stand-in exactly. */
  scrollY?: number | null;
  /** The app is active (false: Home / switcher / lock is taking it away). */
  active?: boolean;
};

/** UIKit's private keyboard curve (UIViewAnimationCurve 7). */
export const KEYBOARD_EASING = "cubic-bezier(0.38, 0.7, 0.125, 1)";
/** The keyboard's usual duration (ms), until the shell reports one. */
export const KEYBOARD_MS = 250;
/** After the keyboard's animation: when the re-measure takes over. */
const SETTLE_SLOP_MS = 60;

/** CSS timing function for a UIViewAnimationCurve. */
export function keyboardEasing(curve?: number): string {
  switch (curve) {
    case 0:
      return "ease-in-out";
    case 1:
      return "ease-in";
    case 2:
      return "ease-out";
    case 3:
      return "linear";
    default:
      return KEYBOARD_EASING;
  }
}

/** A `transition` for a keyboard-driven change of `prop` (none at rest). */
export function viewportTransition(
  motion: ViewportMotion | null,
  prop = "height"
): string | undefined {
  if (!motion || motion.ms <= 0) return undefined;
  const delay = motion.elapsed > 0 ? ` -${Math.round(motion.elapsed * 10) / 10}ms` : "";
  return `${prop} ${Math.round(motion.ms)}ms ${motion.easing}${delay}`;
}

function reducedMotion(): boolean {
  try {
    return (
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    );
  } catch {
    return false;
  }
}

/** Re-measures after a focus change / resume: the keyboard animates in
 *  (and iOS pans the page) after the triggering event. */
const FOCUS_IN_DELAYS = [100, 300, 500];
const FOCUS_OUT_DELAYS = [100, 300];
const RESUME_DELAYS = [100, 300, 600];
/** Back from the background with the keyboard's height held: how long iOS
 *  gets to bring the keyboard back before the hide plays (ms). */
export const RETURN_HOLD_MS = 700;

/** The keyboard-closed height, read fresh. iOS does not shrink the layout
 *  viewport for the keyboard, so these stay full height while it is up;
 *  on a WebView that does shrink them, the visible height is right anyway. */
function fullHeight(): number {
  const de = typeof document !== "undefined" ? document.documentElement : null;
  return Math.max(window.innerHeight || 0, de?.clientHeight || 0);
}

function heightFor(visible: number): number {
  const full = fullHeight();
  return visible < full - KEYBOARD_SLOP ? visible : full;
}

function resetScroll(): void {
  try {
    // Unconditional: the keyboard pan can show only as
    // visualViewport.offsetTop with scrollY already 0.
    window.scrollTo(0, 0);
  } catch {
    /* jsdom: not implemented */
  }
  const se = typeof document !== "undefined" ? document.scrollingElement : null;
  if (se && se.scrollTop !== 0) se.scrollTop = 0;
}

let state: ViewportState = {
  height: typeof window !== "undefined" ? window.innerHeight : 0,
  offsetTop: 0,
  motion: null,
  interactive: false,
};
const subscribers = new Set<() => void>();
let teardown: (() => void) | null = null;
let frame: number | null = null;
const timers = new Set<ReturnType<typeof setTimeout>>();
/** The keyboard is animating: hold the height it is heading for. */
let animating = false;
let settleTimer: ReturnType<typeof setTimeout> | null = null;
/** Last keyboard duration the shell reported (ms). */
let keyboardMs = KEYBOARD_MS;
/** Interactive dismiss: viewport-sized columns (full height while the
 *  finger drags the keyboard). */
const trackEls = new Set<HTMLElement>();
/** Scroller tails that keep the scroll range while the column is full. */
const padEls = new Set<HTMLElement>();
/** Last keyboard overlap the shell signalled (px). */
let latestOverlap = 0;
/** The keyboard went with the app (Home / switcher / lock): the columns
 *  keep its height until it comes back or RETURN_HOLD_MS after the return. */
let heldForReturn = false;
let holdTimer: ReturnType<typeof setTimeout> | null = null;

/** One reading from the shell during a dismiss drag, all in the same
 *  native frame: the keyboard's top (viewport px), the panning scroll
 *  view's contentOffset.y (null if unknown), wall-clock ms. */
export type KeyboardSample = { top: number; scrollY: number | null; t: number };

/** The screen whose composer rides an interactive dismiss (the Thread). */
export type KeyboardDragHandler = {
  /** A sample from the shell (only while a dismiss drag moves it). */
  keyboardSample(sample: KeyboardSample): void;
  /** The shell saw the keyboard start moving with no Will* (fallback
   *  trigger when touch events did not catch the crossing). `moved` is
   *  how far (px) it had gone when sampled. */
  keyboardMoved(moved: number): void;
  /** Viewport y (px) of the stand-in's bottom as drawn — at the native
   *  frame of `nativeScrollY` (the list's offset) when given, else as the
   *  page sees it now. */
  draggedBottom(nativeScrollY?: number): number | null;
  /** Drop the stand-in and show the real composer again. With `drawnAt`
   *  (viewport y of the stand-in's bottom at a release), the real
   *  composer is first translated there — in the same style commit as it
   *  is shown — so no frame shows it at its layout spot. */
  detach(drawnAt?: number): void;
  /** A Will* release is handing off (before `draggedBottom`/`detach`);
   *  `keyboardTop` = the shell's begin frame, if known. */
  released?(keyboardTop: number | null): void;
};
let dragHandler: KeyboardDragHandler | null = null;

export function setKeyboardDragHandler(h: KeyboardDragHandler | null): void {
  dragHandler = h;
}

/** An interactive dismiss drag is in progress. */
export function viewportInteractiveNow(): boolean {
  return state.interactive;
}

/** The keyboard's top (viewport px) while it is up, else null. */
export function keyboardTopNow(): number | null {
  const full = fullHeight();
  if (state.height >= full - KEYBOARD_SLOP) return null;
  return state.offsetTop + state.height;
}

/** The keyboard's height is held while the app is away (or just back). */
export function keyboardHeldNow(): boolean {
  return heldForReturn;
}

/** The keyboard-closed height (px), read fresh. */
export function fullViewportHeight(): number {
  return fullHeight();
}

/** No keyboard motion and no drag: whatever moves a box is done. */
export function viewportAtRest(): boolean {
  return !animating && state.motion == null && !state.interactive;
}

/** For the keyboard log: this store's state as drawn. */
export function viewportDrawn(): { height: number; full: number; held: boolean; dragging: boolean; motion: boolean } {
  return {
    height: state.height,
    full: fullHeight(),
    held: heldForReturn,
    dragging: state.interactive,
    motion: state.motion != null || animating,
  };
}

/** Start a drag: columns full, pads take the keyboard's height (one
 *  layout; nothing on screen moves). False when no keyboard is up. */
export function beginKeyboardDrag(): boolean {
  if (state.interactive) return true;
  const full = fullHeight();
  const k = full - state.height;
  if (k <= KEYBOARD_SLOP) return false;
  clearSettle();
  animating = false;
  latestOverlap = k;
  for (const el of trackEls) {
    el.style.transition = "none";
    el.style.height = `${full}px`;
    // A list's content keeps min-height 100% minus this (the kit's
    // CHAT_CONTENT_MIN_HEIGHT), so a short list does not move.
    el.style.setProperty("--mchat-drag-pad", `${k}px`);
    el.style.setProperty("--mchat-content-ms", "0ms");
  }
  for (const el of padEls) el.style.height = `${k}px`;
  set({ ...state, motion: null, interactive: true });
  return true;
}

/** End a drag: in one frame the stand-in goes and the columns take its
 *  bottom as their height (no visible change), then go to `target` with
 *  `transition` (the keyboard's, or none). */
function finishDrag(
  target: number,
  keyboardTop?: number,
  animate = false,
  release = false,
  nativeScrollY?: number | null
): number | null {
  if (!state.interactive) return null;
  const known =
    typeof keyboardTop === "number" && Number.isFinite(keyboardTop) && keyboardTop > 0
      ? Math.min(fullHeight(), keyboardTop)
      : null;
  if (release) dragHandler?.released?.(known);
  // Where the composer IS on screen: the stand-in (it coasts with the
  // list's momentum between the lift and this Will*). Not the shell's
  // begin frame: after an interactive dismiss iOS can report the
  // keyboard's resting (keyboard-up) frame there, and starting the
  // composer from it showed it snap up, then down (TestFlight 1320).
  // The begin frame only stands in when there is no stand-in.
  const drawn =
    dragHandler?.draggedBottom(
      typeof nativeScrollY === "number" && Number.isFinite(nativeScrollY) ? nativeScrollY : undefined
    ) ?? null;
  const bottom = drawn ?? known;
  for (const el of padEls) el.style.height = "";
  // The pad goes unanimated; the content's gap ease comes back next frame.
  for (const el of trackEls) el.style.removeProperty("--mchat-drag-pad");
  const eased = [...trackEls];
  const restoreEase = () => {
    for (const el of eased) el.style.removeProperty("--mchat-content-ms");
  };
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(restoreEase);
  else restoreEase();
  let from: number | null = null;
  for (const el of trackEls) {
    const top = el.getBoundingClientRect().top;
    const h =
      bottom != null && Number.isFinite(bottom)
        ? bottom - top
        : fullHeight() - Math.max(0, latestOverlap) - top;
    const dragged = Math.round(Math.max(0, h));
    if (from == null) from = dragged;
    // The final layout now (hide), or held at the dragged height while
    // the keyboard springs back (show; the screen plays it by transform
    // and the column takes `target` when the motion clears). No height
    // transition: no per-frame layout.
    el.style.transition = "";
    el.style.height = `${animate && target < dragged ? dragged : target}px`;
  }
  if (from == null && bottom != null && Number.isFinite(bottom)) {
    from = Math.round(bottom - state.offsetTop);
  }
  // Layout final (or held); now swap the stand-in for the real composer,
  // drawn where the stand-in was (release) — one style commit.
  dragHandler?.detach(release && animate && bottom != null ? bottom : undefined);
  return from;
}

/** The finger went back above the keyboard (it is fully up again) or
 *  let go without a Will*: hand everything back, unanimated. */
export function endKeyboardDrag(): void {
  if (!state.interactive) {
    // An orphaned stand-in (no drag in the store): show the real composer.
    dragHandler?.detach();
    return;
  }
  finishDrag(state.height);
  set({ ...state, interactive: false });
}

function registryRef(set: Set<HTMLElement>): (el: HTMLElement | null) => void {
  let current: HTMLElement | null = null;
  return (el) => {
    if (current && current !== el) set.delete(current);
    if (el) set.add(el);
    current = el;
  };
}

function useRegistryRef(set: Set<HTMLElement>): (el: HTMLElement | null) => void {
  const cb = useRef<((el: HTMLElement | null) => void) | null>(null);
  if (!cb.current) cb.current = registryRef(set);
  return cb.current;
}

/** Callback ref (stable) for a viewport-sized column: full height while
 *  the finger drags the keyboard, then eased from the dragged height. */
export function useViewportTrackRef(): (el: HTMLElement | null) => void {
  return useRegistryRef(trackEls);
}

/** Callback ref (stable) for an empty block at the end of a scroller in a
 *  tracked column: takes the keyboard's height during a drag. */
export function useViewportPadRef(): (el: HTMLElement | null) => void {
  return useRegistryRef(padEls);
}

/** Duration (ms) of the keyboard's animation, as last reported. Screens
 *  easing something with the keyboard (the composer's bottom gap) use it. */
export function keyboardMotionMs(): number {
  return keyboardMs;
}

function set(next: ViewportState): void {
  if (
    next.height === state.height &&
    next.offsetTop === state.offsetTop &&
    next.motion === state.motion &&
    next.interactive === state.interactive
  ) {
    return;
  }
  state = next;
  for (const fn of [...subscribers]) fn();
}

/** Measure now: reset any page pan, then size to the visible height
 *  (held while the keyboard animates). */
function measure(): void {
  resetScroll();
  const vv = window.visualViewport;
  const visible = vv ? vv.height : window.innerHeight;
  const offsetTop = vv ? Math.max(0, Math.round(vv.offsetTop || 0)) : 0;
  if (heldForReturn) return;
  if (animating || state.interactive) {
    set({ ...state, offsetTop });
    return;
  }
  set({ height: heightFor(visible), offsetTop, motion: null, interactive: false });
}

/** The shell saw the keyboard move with no Will* (interactive dismiss
 *  started): a fallback trigger for the drag handler. */
function keyboardTrack(overlap: number): void {
  if (!Number.isFinite(overlap)) return;
  const was = state.interactive ? latestOverlap : fullHeight() - state.height;
  latestOverlap = Math.max(0, overlap);
  if (!state.interactive) dragHandler?.keyboardMoved(Math.max(0, was - latestOverlap));
}

/** A native resync (keyboard did show / hide) with no Will* after a drag:
 *  hand the columns back to the published height. */
function endInteractive(): void {
  endKeyboardDrag();
}

function clearHold(): void {
  if (holdTimer !== null) clearTimeout(holdTimer);
  holdTimer = null;
}

/** The held height is let go: no keyboard came back, play the hide now. */
function playHeldHide(): void {
  clearHold();
  heldForReturn = false;
  keyboardWill({ height: 0, duration: keyboardMs, curve: 7, show: false });
}

/** …or it came back without a Will*Show (iOS restored it as it was): the
 *  columns stay where they are, on the keyboard's real top. */
function keyboardStayed(): void {
  const overlap = keyboardTruth()?.overlap ?? 0;
  clearHold();
  heldForReturn = false;
  const height = heightFor(fullHeight() - overlap);
  if (Math.abs(height - state.height) >= 1) set({ ...state, height });
}

/** After a return or a screen change, how long (ms) before what is drawn
 *  is compared with what is true: iOS has brought the keyboard back by
 *  then, or let it go (the shell's own second, FOCUS_RELEASE_S). */
export const CHECK_AFTER_MS = 1000;
/** A finger down this recently (ms) may be moving things: check later.
 *  A touch whose end never came counts for TOUCH_STALE_MS at most. */
const TOUCH_QUIET_MS = 300;
const TOUCH_STALE_MS = 10_000;
let checkTimer: ReturnType<typeof setTimeout> | null = null;
/** Checks put off in a row (motion, a finger): give up after a few. */
let checkWaits = 0;
const CHECK_WAITS_MAX = 5;
/** Back from away and not yet past the shell's second. */
let returning = false;
let fingers = 0;
let touchAt = Number.NEGATIVE_INFINITY;

function touchedNow(): boolean {
  const since = Date.now() - touchAt;
  return fingers > 0 ? since < TOUCH_STALE_MS : since < TOUCH_QUIET_MS;
}

/** `checkDrawn` in `ms` (one pending; a later call moves it). `endReturn`:
 *  the return's window is over by then whatever the shell said. */
export function checkDrawnSoon(ms = CHECK_AFTER_MS, endReturn = false): void {
  noteHitchFix("soon");
  if (!returnFixOn() || typeof window === "undefined") return;
  if (checkTimer !== null) clearTimeout(checkTimer);
  checkTimer = setTimeout(() => {
    checkTimer = null;
    if (endReturn) returning = false;
    checkDrawn();
  }, ms);
}

/** What `checkDrawn` set right (for the keyboard log). */
export type DrawnCheck = { fixed: string[] };

/** Make what is drawn agree with what is true (see the header). Does
 *  nothing while the app is away or covered, a keyboard moves, a finger is
 *  down or a return is still in its window. */
export function checkDrawn(): void {
  noteHitchFix("check");
  if (!returnFixOn() || typeof document === "undefined") return;
  if (document.visibilityState === "hidden" || appInactive() || returning) return;
  if (animating || state.motion || holdTimer !== null || touchedNow()) {
    if (checkWaits++ < CHECK_WAITS_MAX) checkDrawnSoon(); // once it has settled
    return;
  }
  checkWaits = 0;
  const fixed: string[] = [];
  if (state.interactive) {
    fixed.push("drag");
    endKeyboardDrag();
  }
  const keyboard = nativeKeyboard();
  if (heldForReturn && keyboard === "up") {
    fixed.push("hold");
    keyboardStayed();
  } else if (keyboard === "none" && (heldForReturn || keyboardTopNow() != null)) {
    fixed.push(heldForReturn ? "hold" : "height");
    playHeldHide();
  }
  const detail: DrawnCheck = { fixed };
  window.dispatchEvent(new CustomEvent("k2-viewport-check", { detail }));
  window.dispatchEvent(new CustomEvent("k2-viewport-checked", { detail }));
}

/** Back in the foreground with the height held: give iOS RETURN_HOLD_MS
 *  to bring the keyboard back, else play the hide now. */
function returned(): void {
  if (!heldForReturn || document.visibilityState === "hidden") return;
  clearHold();
  holdTimer = setTimeout(() => {
    holdTimer = null;
    if (!heldForReturn) return;
    // Covered again already (the next return starts over), or the keyboard
    // is there with no Will*Show for it (the shell's next ping settles it).
    if (appInactive() || nativeKeyboard() === "up") return;
    playHeldHide();
  }, RETURN_HOLD_MS);
}

function clearSettle(): void {
  if (settleTimer !== null) clearTimeout(settleTimer);
  settleTimer = null;
}

/** UIKeyboardWill{Show,Hide,ChangeFrame}: go to where the keyboard is
 *  heading, with its timing, and hold there until it lands. */
function keyboardWill(will: KeyboardWill): void {
  if (will.show === false && will.active === false && !state.interactive && keyboardTopNow() != null) {
    // Going with the app: hold where it is (see the header).
    heldForReturn = true;
    clearHold();
    clearSettle();
    animating = false;
    // Left while the keyboard was still rising: nothing ends that motion
    // any more, so land it now (the same final picture).
    if (state.motion && returnFixOn()) set({ ...state, motion: null });
    return;
  }
  if (heldForReturn) {
    heldForReturn = false;
    clearHold();
  }
  const full = fullHeight();
  const overlap =
    will.show && Number.isFinite(will.height) ? Math.min(full, Math.max(0, will.height)) : 0;
  const target = heightFor(full - overlap);
  const ms = Number.isFinite(will.duration) ? Math.max(0, will.duration) : 0;
  if (ms > 0) {
    keyboardMs = ms;
    try {
      const root = document.documentElement.style;
      root.setProperty("--k2-kb-ms", `${Math.round(ms)}ms`);
      root.setProperty("--k2-kb-ease", keyboardEasing(will.curve));
    } catch {
      /* no document */
    }
  }
  // WillChangeFrame + WillShow/Hide both arrive for one animation.
  if (animating && target === state.height) return;
  const wasInteractive = state.interactive;
  const lag =
    typeof will.at === "number" && Number.isFinite(will.at)
      ? Math.min(ms, Math.max(0, nowEpochMs() - will.at))
      : 0;
  const remaining = ms - lag;
  const animate = remaining > 0 && !reducedMotion();
  // Released from a drag: the composer starts where the finger left it.
  const dragged = wasInteractive
    ? finishDrag(target, will.fromTop, animate, true, will.scrollY)
    : null;
  const from = dragged ?? state.height;
  const motion: ViewportMotion | null =
    animate && target !== from
      ? { ms, easing: keyboardEasing(will.curve), elapsed: lag, from, to: target }
      : null;
  resetScroll();
  animating = true;
  clearSettle();
  settleTimer = setTimeout(() => {
    settleTimer = null;
    animating = false;
    measure();
  }, remaining + SETTLE_SLOP_MS);
  set({ height: target, offsetTop: state.offsetTop, motion, interactive: false });
}

/** Coalesce bursts (keyboard animation fires resize + scroll per frame). */
function schedule(): void {
  if (frame !== null) return;
  const run = () => {
    frame = null;
    noteHitchFix("vp");
    measure();
  };
  if (typeof requestAnimationFrame === "function") {
    frame = requestAnimationFrame(run) as unknown as number;
  } else {
    frame = setTimeout(run, 0) as unknown as number;
  }
}

function scheduleAfter(delays: number[]): void {
  schedule();
  for (const ms of delays) {
    const t = setTimeout(() => {
      timers.delete(t);
      schedule();
    }, ms);
    timers.add(t);
  }
}

function install(): () => void {
  const vv = window.visualViewport;
  const onCustom = (e: Event) => {
    const h = (e as CustomEvent).detail?.height;
    // The native height is authoritative now (unless the keyboard is
    // still animating to a known one); still re-pin the scroll.
    if (typeof h === "number" && !animating && !state.interactive && !heldForReturn) {
      set({ height: heightFor(h), offsetTop: state.offsetTop, motion: null, interactive: false });
    }
    schedule();
  };
  const onTrack = (e: Event) => {
    const h = (e as CustomEvent<{ height?: number }>).detail?.height;
    if (typeof h === "number") keyboardTrack(h);
  };
  const onSample = (e: Event) => {
    const d = (e as CustomEvent<Partial<KeyboardSample>>).detail;
    if (!d || typeof d.top !== "number" || !Number.isFinite(d.top)) return;
    const scrollY = typeof d.scrollY === "number" && Number.isFinite(d.scrollY) ? d.scrollY : null;
    const t = typeof d.t === "number" && Number.isFinite(d.t) ? d.t : Date.now();
    dragHandler?.keyboardSample({ top: d.top, scrollY, t });
  };
  const onWill = (e: Event) => {
    const d = (e as CustomEvent<KeyboardWill>).detail;
    if (!d || typeof d !== "object") return;
    noteKeyboardWill(d);
    keyboardWill(d);
  };
  const onPing = (e: Event) => {
    const p = readPing((e as CustomEvent).detail);
    if (!p) return;
    notePing(p);
    if (!returnFixOn()) return;
    if (p.why === "leaving") {
      returning = true;
      return;
    }
    if (p.why === "active") {
      returning = true;
      endInteractive();
      returned();
      // The shell's second should end it; if it never comes, this does.
      checkDrawnSoon(CHECK_AFTER_MS * 2, true);
      return;
    }
    if (p.why === "settled" && p.active) {
      returning = false;
      checkDrawnSoon(0);
    }
    if (!heldForReturn || !p.active) return;
    if ((p.why === "shown" || p.why === "settled") && nativeKeyboard() === "up") keyboardStayed();
    // The hide came after the return, so nothing timed it.
    else if (p.why === "settled" && holdTimer === null) playHeldHide();
  };
  // Native Did* / app-active pings (and pageshow / focus).
  const onResync = () => {
    endInteractive();
    returned();
    scheduleAfter(RESUME_DELAYS);
  };
  const onVisibility = () => {
    if (document.visibilityState === "hidden") return;
    returned();
    scheduleAfter(RESUME_DELAYS);
    // No shell to say when the return is over (Android, a browser): later.
    if (keyboardTruth() == null) checkDrawnSoon();
  };
  const onTouch = (e: TouchEvent) => {
    fingers = e.touches.length;
    touchAt = Date.now();
  };
  const onFocusIn = () => scheduleAfter(FOCUS_IN_DELAYS);
  const onFocusOut = () => scheduleAfter(FOCUS_OUT_DELAYS);

  window.addEventListener("k2-viewport-resize", onCustom);
  window.addEventListener("k2-keyboard-will", onWill);
  window.addEventListener("k2-viewport-ping", onPing);
  window.addEventListener("k2-keyboard-track", onTrack);
  window.addEventListener("k2-keyboard-sample", onSample);
  window.addEventListener("k2-viewport-resync", onResync);
  window.addEventListener("pageshow", onResync);
  window.addEventListener("focus", onResync);
  window.addEventListener("resize", schedule);
  document.addEventListener("visibilitychange", onVisibility);
  document.addEventListener("focusin", onFocusIn);
  document.addEventListener("focusout", onFocusOut);
  vv?.addEventListener("resize", schedule);
  vv?.addEventListener("scroll", schedule);
  // Only whether a finger is down (start / end, never a move).
  const passive: AddEventListenerOptions = { passive: true, capture: true };
  window.addEventListener("touchstart", onTouch, passive);
  window.addEventListener("touchend", onTouch, passive);
  window.addEventListener("touchcancel", onTouch, passive);

  return () => {
    window.removeEventListener("touchstart", onTouch, passive);
    window.removeEventListener("touchend", onTouch, passive);
    window.removeEventListener("touchcancel", onTouch, passive);
    if (checkTimer !== null) clearTimeout(checkTimer);
    checkTimer = null;
    checkWaits = 0;
    returning = false;
    fingers = 0;
    touchAt = Number.NEGATIVE_INFINITY;
    window.removeEventListener("k2-viewport-resize", onCustom);
    window.removeEventListener("k2-keyboard-will", onWill);
    window.removeEventListener("k2-viewport-ping", onPing);
    forgetKeyboardTruth();
    window.removeEventListener("k2-keyboard-track", onTrack);
    window.removeEventListener("k2-keyboard-sample", onSample);
    window.removeEventListener("k2-viewport-resync", onResync);
    window.removeEventListener("pageshow", onResync);
    window.removeEventListener("focus", onResync);
    window.removeEventListener("resize", schedule);
    document.removeEventListener("visibilitychange", onVisibility);
    document.removeEventListener("focusin", onFocusIn);
    document.removeEventListener("focusout", onFocusOut);
    vv?.removeEventListener("resize", schedule);
    vv?.removeEventListener("scroll", schedule);
    for (const t of timers) clearTimeout(t);
    timers.clear();
    clearSettle();
    clearHold();
    heldForReturn = false;
    animating = false;
    if (frame !== null) {
      if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(frame);
      clearTimeout(frame as unknown as ReturnType<typeof setTimeout>);
      frame = null;
    }
  };
}

function subscribe(fn: () => void): () => void {
  subscribers.add(fn);
  if (!teardown) {
    teardown = install();
    measure();
  }
  return () => {
    subscribers.delete(fn);
    if (subscribers.size === 0 && teardown) {
      teardown();
      teardown = null;
    }
  };
}

function getSnapshot(): ViewportState {
  return state;
}

// The shell's hooks (lib.rs calls them; installed here, so a reloaded page
// has them too).
if (typeof window !== "undefined") {
  const w = window as unknown as {
    __k2KeyboardWill?: (d: KeyboardWill) => void;
    __k2KeyboardTrack?: (overlap: number) => void;
    __k2KeyboardSample?: (s: KeyboardSample) => void;
    __k2ViewportPing?: (p: KeyboardPing) => void;
  };
  if (typeof w.__k2ViewportPing !== "function") {
    w.__k2ViewportPing = (p: KeyboardPing) => {
      window.dispatchEvent(new CustomEvent("k2-viewport-ping", { detail: p }));
    };
  }
  // A page reloaded after WebKit's content process ended has a new content
  // view, with the keyboard's accessory bar back: put it away again (iOS;
  // a no-op elsewhere). The script lib.rs once injected for this never ran.
  const tauri = (window as unknown as { __TAURI_INTERNALS__?: { invoke?: (cmd: string) => Promise<unknown> } })
    .__TAURI_INTERNALS__;
  if (returnFixOn() && typeof tauri?.invoke === "function") {
    try {
      void tauri.invoke("ios_strip_accessory_bar").catch(() => {});
    } catch {
      /* no shell */
    }
  }
  if (typeof w.__k2KeyboardSample !== "function") {
    w.__k2KeyboardSample = (s: KeyboardSample) => {
      window.dispatchEvent(new CustomEvent("k2-keyboard-sample", { detail: s }));
    };
  }
  if (typeof w.__k2KeyboardWill !== "function") {
    w.__k2KeyboardWill = (d: KeyboardWill) => {
      window.dispatchEvent(new CustomEvent("k2-keyboard-will", { detail: d }));
    };
  }
  if (typeof w.__k2KeyboardTrack !== "function") {
    w.__k2KeyboardTrack = (overlap: number) => {
      window.dispatchEvent(new CustomEvent("k2-keyboard-track", { detail: { height: overlap } }));
    };
  }
}

/** Height + residual offsetTop (+ keyboard motion) for a fixed,
 *  viewport-anchored column. */
export function useViewport(): ViewportState {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** `useViewport` for a view that stays mounted while hidden (the Chats
 *  list behind an open chat): while `hidden` it re-renders only when the
 *  viewport settles (no keyboard motion, no interactive drag), not on each
 *  step of a keyboard show / hide / drag. Shown, it is `useViewport`. */
export function useViewportSettledWhile(hidden: boolean): ViewportState {
  const last = useRef(state);
  const snap = useCallback(() => {
    if (!hidden) {
      last.current = state;
    } else if (!animating && !state.interactive && state.motion == null) {
      const was = last.current;
      // Settled where it was: nothing to re-render for.
      const same =
        was.height === state.height &&
        was.offsetTop === state.offsetTop &&
        was.motion == null &&
        !was.interactive;
      if (!same) last.current = state;
    }
    return last.current;
  }, [hidden]);
  return useSyncExternalStore(subscribe, snap, snap);
}

export function useViewportHeight(): number {
  return useViewport().height;
}

/** Tests only: drop listeners and re-read the window. */
export function __resetViewportForTests(): void {
  teardown?.();
  teardown = null;
  subscribers.clear();
  clearSettle();
  clearHold();
  heldForReturn = false;
  animating = false;
  keyboardMs = KEYBOARD_MS;
  trackEls.clear();
  padEls.clear();
  dragHandler = null;
  latestOverlap = 0;
  forgetKeyboardTruth();
  state = { height: window.innerHeight, offsetTop: 0, motion: null, interactive: false };
}
