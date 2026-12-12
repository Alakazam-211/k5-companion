import type { CSSProperties } from "react";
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
 * Filled warning triangle with the "!" punched out (fill-rule evenodd),
 * in lucide's TriangleAlert proportions on its 24-unit grid: the outline
 * is TriangleAlert's (rounded r=2 corners), the stem and dot are its "!"
 * at its 2-unit weight. Swap in the desktop's exact path here.
 *
 * All three subpaths wind the same way, so under fill-rule nonzero the
 * "!" fills in (the solid look used below MARK_SOLID_BELOW_PX). A
 * swapped path that winds its holes the other way just keeps its cutout.
 */
export const TRIANGLE_PATH =
  "M21.73 18l-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3z" +
  "M13 9a1 1 0 0 0-2 0v4a1 1 0 0 0 2 0z" +
  "M13 17a1 1 0 0 0-2 0a1 1 0 0 0 2 0z";

/**
 * Done: a filled circle (r 9 on the 24-unit grid) with a heavy check cut
 * out (2.8 units, mitred joins, butt ends). Swap in the desktop's path.
 */
export const CHECK_PATH =
  "M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18z" +
  "M6.61 13.39L10.73 17.51 17.51 10.36 15.49 8.44 10.67 13.49 8.59 11.41z";

/**
 * Failed: the same circle with a heavy x cut out (2.8 units, arms 4.4
 * from the centre). Swap in the desktop's path.
 */
export const CROSS_PATH =
  "M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18z" +
  "M14.12 7.90L12.00 10.02 9.88 7.90 7.90 9.88 10.02 12.00 7.90 14.12 9.88 16.10 12.00 13.98 14.12 16.10 16.10 14.12 13.98 12.00 16.10 9.88z";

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

const SHAPES: Record<Exclude<MarkShape, "dot">, { path: string; color: (a: RowActivity | null) => string }> = {
  triangle: { path: TRIANGLE_PATH, color: (a) => (a ? activityColor(a) : "var(--warning)") },
  cross: { path: CROSS_PATH, color: () => FAILED_COLOR },
  check: { path: CHECK_PATH, color: () => DONE_COLOR },
};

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
  const shape = activityShape(activity, turn);
  if (!shape) return null;
  if (shape !== "dot") {
    const { path, color } = SHAPES[shape];
    const nudge = shape === "triangle" && (TRIANGLE_NUDGE.x || TRIANGLE_NUDGE.y);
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
          {ring > 0 ? (
            // The cutout ring: the same shape in the background colour,
            // stroked `ring` px past its edge (and over the cut-out glyph,
            // so it reads in the background colour, not the picture).
            <path
              data-part="ring"
              d={path}
              fill="var(--color-bg)"
              stroke="var(--color-bg)"
              strokeWidth={(2 * ring * MARK_VIEWBOX) / size}
              strokeLinejoin="round"
            />
          ) : null}
          <path
            data-part="mark"
            d={path}
            fill="currentColor"
            fillRule={size < MARK_SOLID_BELOW_PX ? "nonzero" : "evenodd"}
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
