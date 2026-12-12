import type { CSSProperties } from "react";
import { activityColor, type RowActivity } from "./agentActivity";

/* An agent's state mark, the one shape for every list.
 *
 * Working (green, pulsing) and Monitoring (blue) are dots, exactly as
 * before. Needs you is a filled warning triangle with the "!" cut out,
 * matching the desktop, where each state has its own shape.
 *
 * Retune here: the triangle's geometry, sizes and nudge are the named
 * constants below. Call sites only pass a size, a ring and a corner. */

/** Mark sizes (px): the box the dot fills and the triangle's icon box. */
export const ROW_MARK_PX = 14;
export const PIN_MARK_PX = 20;
export const SESSION_MARK_PX = 8;

/** The cutout ring that separates a mark from an avatar (px). */
export const MARK_RING_PX = 2.5;

/** The triangle's viewBox. The path is drawn in these units. */
export const TRIANGLE_VIEWBOX = 24;

/**
 * Filled warning triangle with the "!" punched out (fill-rule evenodd),
 * in lucide's TriangleAlert proportions on its 24-unit grid: the outline
 * is TriangleAlert's (rounded r=2 corners), the stem and dot are its "!"
 * at its 2-unit weight. Swap in the desktop's exact path here.
 *
 * All three subpaths wind the same way, so under fill-rule nonzero the
 * "!" fills in (the solid look used below TRIANGLE_SOLID_BELOW_PX). A
 * swapped path that winds its holes the other way just keeps its cutout.
 */
export const TRIANGLE_PATH =
  "M21.73 18l-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3z" +
  "M13 9a1 1 0 0 0-2 0v4a1 1 0 0 0 2 0z" +
  "M13 17a1 1 0 0 0-2 0a1 1 0 0 0 2 0z";

/** Below this size (px) the "!" is sub-pixel, so the triangle is solid. */
export const TRIANGLE_SOLID_BELOW_PX = 10;

/** Moves the triangle (not the dot) within its corner, in px. */
export const TRIANGLE_NUDGE = { x: 0, y: 0 };

export type MarkShape = "triangle" | "dot";

export function activityShape(a: RowActivity): MarkShape {
  return a.display === "waiting" ? "triangle" : "dot";
}

/**
 * The mark itself. `className` carries positioning ("absolute", or
 * "relative inline-block shrink-0" inline); `style` carries the corner
 * offsets. Aria-hidden: the row's label or word already says the state.
 */
export function ActivityMark({
  activity,
  size,
  ring = 0,
  testId,
  className = "",
  style,
}: {
  activity: RowActivity;
  size: number;
  /** Cutout ring width in px (avatar badges); 0 = none. */
  ring?: number;
  testId: string;
  className?: string;
  style?: CSSProperties;
}) {
  const color = activityColor(activity);
  if (activityShape(activity) === "triangle") {
    const nudge = TRIANGLE_NUDGE.x || TRIANGLE_NUDGE.y;
    return (
      <span
        aria-hidden
        data-testid={testId}
        data-shape="triangle"
        className={className}
        style={{
          ...style,
          width: size,
          height: size,
          color,
          transform: nudge ? `translate(${TRIANGLE_NUDGE.x}px, ${TRIANGLE_NUDGE.y}px)` : undefined,
        }}
      >
        <svg
          width={size}
          height={size}
          viewBox={`0 0 ${TRIANGLE_VIEWBOX} ${TRIANGLE_VIEWBOX}`}
          style={{ display: "block", overflow: "visible" }}
        >
          {ring > 0 ? (
            // The cutout ring: the same shape in the background colour,
            // stroked `ring` px past its edge (and over the "!", so the
            // "!" reads in the background colour, not the picture).
            <path
              data-part="ring"
              d={TRIANGLE_PATH}
              fill="var(--color-bg)"
              stroke="var(--color-bg)"
              strokeWidth={(2 * ring * TRIANGLE_VIEWBOX) / size}
              strokeLinejoin="round"
            />
          ) : null}
          <path
            data-part="mark"
            d={TRIANGLE_PATH}
            fill="currentColor"
            fillRule={size < TRIANGLE_SOLID_BELOW_PX ? "nonzero" : "evenodd"}
          />
        </svg>
      </span>
    );
  }
  return (
    <span
      aria-hidden
      data-testid={testId}
      data-shape="dot"
      className={`${className} rounded-circle${activity.display === "working" ? " k2-pulse" : ""}`}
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
