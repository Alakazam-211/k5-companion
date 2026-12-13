import { useId, type CSSProperties } from "react";
import { activityColor, type RowActivity } from "./agentActivity";
import type { TurnMark } from "./turnMarks";

/* An agent's state mark, the one shape for every list.
 *
 * Working (green, pulsing) and Monitoring (blue) are dots, exactly as
 * before. Needs you is a filled warning triangle with the "!" cut out,
 * matching the desktop, where each state has its own shape. A turn that
 * ended while this phone wasn't looking (`turnMarks`) is a filled green
 * circle with a check cut out (done) or a filled red one with an x cut
 * out (failed).
 *
 * Ranking, the highest shows: needs you > failed > done > working >
 * monitoring.
 *
 * Retune here: the triangle's geometry, sizes and nudge are the named
 * constants below. Call sites only pass a size, a ring and a corner. */

/** Mark sizes (px): the box the dot fills and the triangle's icon box. */
export const ROW_MARK_PX = 14;
export const PIN_MARK_PX = 20;
export const SESSION_MARK_PX = 8;

/** The cutout ring that separates a mark from an avatar (px). */
export const MARK_RING_PX = 2.5;

/** The marks' viewBox. Every shape path is drawn in these units. */
export const MARK_VIEWBOX = 24;

/**
 * Needs you: the desktop's triangle (StatusGlyphs.tsx), a filled triangle
 * with the "!" cut out (fill-rule evenodd). The path is the outline inset
 * by half of TRIANGLE_STROKE; drawn with that stroke it reaches x 3.5-20.5,
 * y 5-19, as tall as the check. Keep the stroke: without it the triangle
 * reads smaller and the "!" heavier.
 *
 * All three subpaths wind the same way, so under fill-rule nonzero the
 * "!" fills in (the solid look below MARK_SOLID_BELOW_PX).
 */
export const TRIANGLE_PATH =
  "M12 6.349 L19.256 18.3 L4.744 18.3 Z M10.2 10.2 h3.6 v4.2 h-3.6 Z M10.2 14.8 h3.6 v3.2 h-3.6 Z";
/** The triangle's stroke (viewBox units), as on the desktop. */
export const TRIANGLE_STROKE = 1.4;
/** Round joins: the desktop's Glass look (its Terminal look uses miter). */
export const TRIANGLE_JOIN = "round";
/** The desktop sizes the triangle against a bare check; on the phone it
 *  sits beside ✓ / × badges (circles 18 units across), so it is scaled up
 *  about the centre to read the same size as they do (14 -> ~17 units tall). */
export const TRIANGLE_SCALE = 1.2;

/** The desktop's check and cross (StatusGlyphs.tsx): bare strokes, width
 *  GLYPH_STROKE, square caps, mitred joins. On the phone they sit on a
 *  picture, so each is cut out of a filled badge circle instead (the
 *  design owner's adaptation): the glyph is scaled by BADGE_GLYPH_SCALE
 *  about the centre and keeps BADGE_GLYPH_STROKE units of weight. */
export const CHECK_PATH = "M4.5 12.5 L9.5 17.5 L19.5 6.5";
export const CROSS_PATH = "M6.5 6.5 L17.5 17.5 M17.5 6.5 L6.5 17.5";
export const GLYPH_STROKE = 3;
/** The badge circle under ✓ / × (viewBox units). */
export const BADGE_PATH = "M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18z";
export const BADGE_GLYPH_SCALE = 0.62;
/** The cut-out glyph's weight in viewBox units, after scaling. */
export const BADGE_GLYPH_STROKE = 2.6;

/** The failed mark's colour (the danger token). */
export const FAILED_COLOR = "var(--error)";
/** The done mark's colour. */
export const DONE_COLOR = "var(--success)";

/** Below this size (px) the cut-out glyph is sub-pixel, so the shape is solid. */
export const MARK_SOLID_BELOW_PX = 10;

/** Moves the triangle (not the dot) within its corner, in px. */
export const TRIANGLE_NUDGE = { x: 0, y: 0 };

export type MarkShape = "triangle" | "cross" | "check" | "dot";

/** The mark a row shows, or null for none (the ranking above). */
export function activityShape(a: RowActivity | null, turn: TurnMark | null = null): MarkShape | null {
  if (a?.display === "waiting") return "triangle";
  if (turn === "failed") return "cross";
  if (turn === "done") return "check";
  return a ? "dot" : null;
}

/** The word for a ✓ / × the row shows (for its label), else null. The
 *  live states already say themselves. */
export function turnMarkWord(a: RowActivity | null, turn: TurnMark | null): "Done" | "Failed" | null {
  const shape = activityShape(a, turn);
  return shape === "cross" ? "Failed" : shape === "check" ? "Done" : null;
}

const SHAPES: Record<Exclude<MarkShape, "dot">, { glyph: string; color: (a: RowActivity | null) => string }> = {
  triangle: { glyph: TRIANGLE_PATH, color: (a) => (a ? activityColor(a) : "var(--warning)") },
  cross: { glyph: CROSS_PATH, color: () => FAILED_COLOR },
  check: { glyph: CHECK_PATH, color: () => DONE_COLOR },
};

const C = MARK_VIEWBOX / 2;
const GLYPH_IN_BADGE = `translate(${C} ${C}) scale(${BADGE_GLYPH_SCALE}) translate(${-C} ${-C})`;
const TRIANGLE_UP = `translate(${C} ${C}) scale(${TRIANGLE_SCALE}) translate(${-C} ${-C})`;

/**
 * The mark itself. `className` carries positioning ("absolute", or
 * "relative inline-block shrink-0" inline); `style` carries the corner
 * offsets. Aria-hidden: the row's label or word already says the state.
 */
export function ActivityMark({
  activity,
  turn = null,
  size,
  ring = 0,
  testId,
  className = "",
  style,
}: {
  /** The live state, or null (idle / unknown). */
  activity: RowActivity | null;
  /** This phone's unseen turn end for the row (`turnMarks`). */
  turn?: TurnMark | null;
  size: number;
  /** Cutout ring width in px (avatar badges); 0 = none. */
  ring?: number;
  testId: string;
  className?: string;
  style?: CSSProperties;
}) {
  const maskId = `k2-mark-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const shape = activityShape(activity, turn);
  if (!shape) return null;
  if (shape !== "dot") {
    const { glyph, color } = SHAPES[shape];
    const nudge = shape === "triangle" && (TRIANGLE_NUDGE.x || TRIANGLE_NUDGE.y);
    const solid = size < MARK_SOLID_BELOW_PX;
    const ringW = (2 * ring * MARK_VIEWBOX) / size;
    const isTriangle = shape === "triangle";
    // The triangle is its own outline; ✓ / × are cut out of the badge.
    const body = isTriangle ? TRIANGLE_PATH : BADGE_PATH;
    const bodyStroke = isTriangle ? TRIANGLE_STROKE : 0;
    // Strokes inside the scaled triangle scale too: the ring keeps its px.
    const bodyScale = isTriangle ? TRIANGLE_SCALE : 1;
    const bodyTransform = isTriangle ? TRIANGLE_UP : undefined;
    return (
      <span
        aria-hidden
        data-testid={testId}
        data-shape={shape}
        className={className}
        style={{
          ...style,
          width: size,
          height: size,
          color: color(activity),
          transform: nudge ? `translate(${TRIANGLE_NUDGE.x}px, ${TRIANGLE_NUDGE.y}px)` : undefined,
        }}
      >
        <svg
          width={size}
          height={size}
          viewBox={`0 0 ${MARK_VIEWBOX} ${MARK_VIEWBOX}`}
          style={{ display: "block", overflow: "visible" }}
        >
          {!isTriangle && !solid ? (
            <defs>
              <mask id={maskId} maskUnits="userSpaceOnUse" x={-4} y={-4} width={MARK_VIEWBOX + 8} height={MARK_VIEWBOX + 8}>
                <rect x={-4} y={-4} width={MARK_VIEWBOX + 8} height={MARK_VIEWBOX + 8} fill="white" />
                <path
                  data-part="glyph"
                  d={glyph}
                  transform={GLYPH_IN_BADGE}
                  fill="none"
                  stroke="black"
                  strokeWidth={BADGE_GLYPH_STROKE / BADGE_GLYPH_SCALE}
                  strokeLinecap="square"
                  strokeLinejoin="miter"
                />
              </mask>
            </defs>
          ) : null}
          {ring > 0 ? (
            // The cutout ring: the same shape in the background colour,
            // stroked `ring` px past its edge (and over the cut-out glyph,
            // so it reads in the background colour, not the picture).
            <path
              data-part="ring"
              d={body}
              transform={bodyTransform}
              fill="var(--color-bg)"
              stroke="var(--color-bg)"
              strokeWidth={bodyStroke + ringW / bodyScale}
              strokeLinejoin="round"
            />
          ) : null}
          <path
            data-part="mark"
            d={body}
            transform={bodyTransform}
            fill="currentColor"
            fillRule={isTriangle && !solid ? "evenodd" : "nonzero"}
            stroke={isTriangle ? "currentColor" : undefined}
            strokeWidth={isTriangle ? TRIANGLE_STROKE : undefined}
            strokeLinejoin={isTriangle ? TRIANGLE_JOIN : undefined}
            mask={!isTriangle && !solid ? `url(#${maskId})` : undefined}
          />
        </svg>
      </span>
    );
  }
  const a = activity!;
  const color = activityColor(a);
  return (
    <span
      aria-hidden
      data-testid={testId}
      data-shape="dot"
      className={`${className} rounded-circle${a.display === "working" ? " k2-pulse" : ""}`}
      style={{
        ...style,
        width: size,
        height: size,
        background: color,
        color,
        ...(ring > 0
          ? {
              border: `${ring}px solid var(--color-bg)`,
              // The pulse ring starts outside the cutout border.
              ["--k2-pulse-edge" as string]: `${ring}px`,
            }
          : null),
      }}
    />
  );
}
