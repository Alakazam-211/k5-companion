import { useLayoutEffect, useRef } from "react";
import { renderGlassMasks, shapeFromRect, type GlassMaskStyle, type GlassShape } from "./glassMerge";
import { PRESSING_CLASS } from "../lib/usePressSpring";
import { CORNER_CURVE_ATTR, CORNER_ENGINE_ATTR, CORNER_K, CORNERS_ATTR } from "../theme/corners";

/** Decode a mask image before it is shown: a new data URL set straight
 *  onto mask-image is decoded asynchronously by WebKit, and the merged
 *  glass shows unmasked for that frame (the flash on Back from Chatter,
 *  the owner 2026-11-16). Resolves even when decoding isn't available. */
function decoded(url: string): Promise<void> {
  if (typeof Image === "undefined") return Promise.resolve();
  const img = new Image();
  img.src = url;
  return typeof img.decode === "function" ? img.decode().catch(() => undefined) : Promise.resolve();
}

/** Mask pairs kept for reuse: every chat opens the same header (same
 *  size, pieces, palette), so its masks are drawn once, not on every open
 *  (each drawing made two new full-header PNGs at up to 3x, and WebKit
 *  holds what it decoded of them). A few, for the header's states (Done
 *  vs back, search open, another agent's name). */
const MASK_CACHE_MAX = 4;
const maskCache = new Map<string, { fill: string; rim: string }>();

/** renderGlassMasks, from the cache when the very same drawing was made
 *  before (the key is every input, unrounded: the same pixels). */
function glassMasks(
  width: number,
  height: number,
  dpr: number,
  buttons: GlassShape[],
  pill: GlassShape | null,
  style: GlassMaskStyle
): { fill: string; rim: string } | null {
  const key = JSON.stringify([width, height, dpr, buttons, pill, style]);
  const hit = maskCache.get(key);
  if (hit) {
    // Most recently used goes last.
    maskCache.delete(key);
    maskCache.set(key, hit);
    return hit;
  }
  const masks = renderGlassMasks(width, height, dpr, buttons, pill, undefined, style);
  if (!masks) return null;
  maskCache.set(key, masks);
  while (maskCache.size > MASK_CACHE_MAX) maskCache.delete(maskCache.keys().next().value as string);
  return masks;
}

/** Tests only: forget the kept masks. */
export function __clearGlassMaskCacheForTests(): void {
  maskCache.clear();
}

/** The squircle the pieces are drawn with, or undefined under Round. The
 *  outline is worked out here, not by CSS, so every engine gets the true
 *  curve, old iPhones too. */
function squircleStrength(): number | undefined {
  const root = document.documentElement;
  if (root.getAttribute(CORNERS_ATTR) !== "squircle") return undefined;
  return Number(root.getAttribute(CORNER_CURVE_ATTR)) || CORNER_K;
}

/** Marks a glass piece of the chat header: `button` pieces keep their own
 *  outline among themselves; the `pill` (agent name) melts into them. */
export const GLASS_SHAPE_ATTR = "data-glass-shape";
/** Set on the header once the merged layer is drawn: the pieces drop their
 *  own glass (CSS `[data-glass-merged] [data-glass-shape]`). Until then,
 *  or without a canvas, each keeps its `.zen-glass`. */
export const GLASS_MERGED_ATTR = "data-glass-merged";
/** A piece's height, for the corner of what it still draws itself under
 *  Squircle (index.css): CSS can't read it. */
const GLASS_HEIGHT_VAR = "--k2-glass-h";
/** On a header part that is hidden for now (search open): its pieces are
 *  left out of the merged outline until it comes back. */
export const GLASS_HIDDEN_ATTR = "data-glass-hidden";

/**
 * The chat header's merged glass (glassMerge.ts): a frosted fill and a rim
 * layer under the header's pieces, masked to their merged outline. Redrawn
 * when a piece's size changes (another agent's name, the server line, the
 * back button's unread count), the header resizes, or the palette or Corner
 * shape changes, never per frame: the keyboard and swipe-back move the
 * whole header.
 *
 * The host is this layer's own parent (the header grid), read from the
 * fill's DOM node: a parent's React ref is attached only AFTER its
 * children's layout effects run, so a ref passed down is still null here
 * on first mount (4.1.0 build 202610221908 never merged because of it).
 */
export function HeaderGlass() {
  const fillRef = useRef<HTMLDivElement>(null);
  const rimRef = useRef<HTMLDivElement>(null);
  // Veil's two shadows under the merged outline (LiquidGlassJS's CSS
  // material: an ambient lift and a 1px contact), each masked to the fill.
  const ambientRef = useRef<HTMLSpanElement>(null);
  const contactRef = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const fill = fillRef.current;
    const rim = rimRef.current;
    const host = fill?.parentElement ?? null;
    if (!host || !fill || !rim || typeof ResizeObserver === "undefined") return;
    let frame = 0;
    let lastKey = "";
    let retry = 0;
    let generation = 0;
    const draw = () => {
      frame = 0;
      // A piece mid-press is scaled by its spring (a transform), so its rect
      // isn't its real outline: measuring it would redraw the masks twice
      // around every tap. Wait until the spring settles.
      if (host.querySelector(`[${GLASS_SHAPE_ATTR}].${PRESSING_CLASS}`)) {
        if (!retry) retry = window.setTimeout(() => {
          retry = 0;
          schedule();
        }, 120);
        return;
      }
      const base = host.getBoundingClientRect();
      const strength = squircleStrength();
      const heights: [HTMLElement, number][] = [];
      const buttons: GlassShape[] = [];
      let pill: GlassShape | null = null;
      for (const el of host.querySelectorAll<HTMLElement>(`[${GLASS_SHAPE_ATTR}]`)) {
        if (el.closest(`[${GLASS_HIDDEN_ATTR}]`)) continue;
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) continue;
        const s = shapeFromRect(r, base, strength);
        heights.push([el, r.height]);
        if (el.getAttribute(GLASS_SHAPE_ATTR) === "pill") pill = s;
        else buttons.push(s);
      }
      if (strength !== undefined) for (const [el, h] of heights) el.style.setProperty(GLASS_HEIGHT_VAR, `${h}px`);
      const dpr = Math.min(3, window.devicePixelRatio || 1);
      // Veil draws iOS's light edge in the rim (glassMerge.ts).
      const style: GlassMaskStyle = document.documentElement.getAttribute("data-scheme") === "light" ? "light" : "dark";
      const key = JSON.stringify([Math.round(base.width), Math.round(base.height), dpr, buttons, pill, style]);
      if (key === lastKey) return;
      lastKey = key;
      const masks = buttons.length || pill ? glassMasks(base.width, base.height, dpr, buttons, pill, style) : null;
      if (!masks) {
        host.removeAttribute(GLASS_MERGED_ATTR);
        return;
      }
      const apply = () => {
        fill.style.webkitMaskImage = fill.style.maskImage = `url(${masks.fill})`;
        for (const drop of [ambientRef.current, contactRef.current]) {
          if (drop) drop.style.webkitMaskImage = drop.style.maskImage = `url(${masks.fill})`;
        }
        rim.style.webkitMaskImage = rim.style.maskImage = `url(${masks.rim})`;
        host.setAttribute(GLASS_MERGED_ATTR, "1");
      };
      // The first draw shows at once (nothing to flash from); later ones
      // swap only once both images are decoded, and only if still current.
      if (!host.hasAttribute(GLASS_MERGED_ATTR)) {
        apply();
        return;
      }
      const mine = ++generation;
      void Promise.all([decoded(masks.fill), decoded(masks.rim)]).then(() => {
        if (mine === generation) apply();
      });
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(draw);
    };
    const ro = new ResizeObserver(schedule);
    const watch = () => {
      ro.disconnect();
      ro.observe(host);
      for (const el of host.querySelectorAll(`[${GLASS_SHAPE_ATTR}]`)) ro.observe(el);
    };
    watch();
    // Pieces come and go (Done vs back, a group chat's single button, the
    // parts search hides).
    const mo = new MutationObserver(() => {
      watch();
      schedule();
    });
    mo.observe(host, { childList: true, subtree: true, attributes: true, attributeFilter: [GLASS_HIDDEN_ATTR] });
    // Light <-> dark palette: the rim is drawn differently (glassMerge.ts).
    // Round <-> Squircle: the outline is.
    const look = new MutationObserver(schedule);
    look.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-scheme", CORNERS_ATTR, CORNER_ENGINE_ATTR, CORNER_CURVE_ATTR],
    });
    schedule();
    return () => {
      generation += 1;
      if (retry) window.clearTimeout(retry);
      look.disconnect();
      if (frame) cancelAnimationFrame(frame);
      ro.disconnect();
      mo.disconnect();
      host.removeAttribute(GLASS_MERGED_ATTR);
    };
  }, []);
  return (
    <>
      <div aria-hidden className="zen-glass-merged-drop zen-glass-merged-drop--ambient">
        <span ref={ambientRef} />
      </div>
      <div aria-hidden className="zen-glass-merged-drop zen-glass-merged-drop--contact">
        <span ref={contactRef} />
      </div>
      <div ref={fillRef} aria-hidden className="zen-glass-merged-fill" data-testid="header-glass-fill" />
      <div ref={rimRef} aria-hidden className="zen-glass-merged-rim" data-testid="header-glass-rim" />
    </>
  );
}
