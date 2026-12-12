// The squircle without layers, for what can't be taken apart: a text field,
// a box that clips or scrolls what is in it, frosted glass. The element keeps
// a plain round corner that runs just outside the curve, with its own
// border, shadow, blur and clipping, and one clip-path cuts the sliver
// between the two. Everything outside the element stays open, so a shadow,
// an outline or a badge over the edge survives.
//
// Pure; its only import is squircleShape.ts, which draws the curve.

import { curveShape, DEFAULT_STRENGTH, type Length, type Radius } from "./squircleShape.ts";

/** The element's own corner, as a share of the curve's radius: outside the
 *  curve everywhere, by at most 1.8% of the radius. (For strength 1.6.) */
export const OPEN_RATIO = 0.698;
/** The round hole the curve is put back into: a little outside that. */
const HOLE_RATIO = 0.685;
/** How far around the element stays open, px: further than any shadow. (A
 *  huge number breaks drawing beside a blur in Chromium.) */
const AROUND_PX = 140;

const corners = (radius: Radius) => (Array.isArray(radius) ? radius : [radius, radius, radius, radius]) as readonly Length[];
const len = (r: Length) => (typeof r === "number" ? `${r}px` : r);

/** A plain round box, corner radius r·ratio less `less`, as one outline. */
function roundBox(radius: Radius, ratio: number, less: number, start: string): string {
  const out = corners(radius).map((r, i) => {
    const size = r === 0 ? "0px" : `max(0px, ${len(r)} * ${ratio}${less ? ` - ${less}px` : ""})`;
    const far = `calc(100% - ${size})`;
    // Clockwise: [from, to] of each corner's arc.
    const [a, b] = [
      [`0px ${size}`, `${size} 0px`],
      [`${far} 0px`, `100% ${size}`],
      [`100% ${far}`, `${far} 100%`],
      [`${size} 100%`, `0px ${far}`],
    ][i];
    return `${i ? "line to" : start} ${a}${r === 0 ? "" : `, arc to ${b} of ${size} cw`}`;
  });
  return `${out.join(", ")}, close`;
}

const curve = (radius: Radius, strength: number) => curveShape({ radius, layer: { kind: "body" }, strength }).replace(/^shape\(from /, "move to ").replace(/\)$/, "");

/** The element's clip: everything but the sliver past the curve. */
export function windowShape(radius: Radius, strength = DEFAULT_STRENGTH): string {
  const o = `-${AROUND_PX}px`;
  const f = `calc(100% + ${AROUND_PX}px)`;
  return `shape(evenodd from ${o} ${o}, line to ${f} ${o}, line to ${f} ${f}, line to ${o} ${f}, close, ${roundBox(radius, HOLE_RATIO, 0, "move to")}, ${curve(radius, strength)})`;
}

/** Inside the border, what the sliver took from the rim: between the border's
 *  own round inner edge and the curve. In the box within a border `border`
 *  px wide; painted in the border's colour. */
export function windowPatch(radius: readonly [string, string, 0 | string, 0 | string] | string, border: number, strength = DEFAULT_STRENGTH): string {
  const inner = corners(radius).map((r) => (r === 0 ? 0 : `calc(${r} - ${border}px)`)) as unknown as Radius;
  return `shape(evenodd ${roundBox(radius as Radius, OPEN_RATIO, border, "from")}, ${curve(inner, strength)})`;
}
