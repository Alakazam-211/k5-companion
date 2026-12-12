// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import {
  ActivityMark,
  activityShape,
  MARK_RING_PX,
  PIN_MARK_PX,
  ROW_MARK_PX,
  SESSION_MARK_PX,
  TRIANGLE_PATH,
  TRIANGLE_VIEWBOX,
} from "./ActivityMark";
import type { RowActivity } from "./agentActivity";

afterEach(cleanup);

const counts = { subagents: 0, tools: 0, commands: 0 };
const waiting: RowActivity = { display: "waiting", counts };
const working: RowActivity = { display: "working", counts };
const monitoring: RowActivity = { display: "monitoring", counts };

describe("ActivityMark", () => {
  it("needs you is a triangle; working and monitoring stay dots", () => {
    expect(activityShape(waiting)).toBe("triangle");
    expect(activityShape(working)).toBe("dot");
    expect(activityShape(monitoring)).toBe("dot");
  });

  it("draws a filled amber triangle with the ! cut out, in the dot's box, ringed on avatars", () => {
    render(<ActivityMark activity={waiting} size={ROW_MARK_PX} ring={MARK_RING_PX} testId="m" className="absolute" style={{ right: -1, bottom: -1 }} />);
    const m = screen.getByTestId("m");
    expect(m.getAttribute("data-shape")).toBe("triangle");
    expect(m.getAttribute("aria-hidden")).toBe("true");
    expect(m.className).toBe("absolute");
    expect(m.className).not.toContain("k2-pulse");
    expect(m.style.width).toBe(`${ROW_MARK_PX}px`);
    expect(m.style.height).toBe(`${ROW_MARK_PX}px`);
    expect(m.style.right).toBe("-1px");
    expect(m.style.color).toBe("var(--warning)");
    const mark = m.querySelector("[data-part='mark']")!;
    expect(mark.getAttribute("d")).toBe(TRIANGLE_PATH);
    expect(mark.getAttribute("fill")).toBe("currentColor");
    expect(mark.getAttribute("fill-rule")).toBe("evenodd");
    const ring = m.querySelector("[data-part='ring']")!;
    expect(ring.getAttribute("stroke")).toBe("var(--color-bg)");
    // 2.5px past the edge: twice that in viewBox units, centred on the edge.
    expect(Number(ring.getAttribute("stroke-width"))).toBeCloseTo((2 * MARK_RING_PX * TRIANGLE_VIEWBOX) / ROW_MARK_PX);
  });

  it("the pin triangle is 20px; with no ring there is no ring path", () => {
    render(<ActivityMark activity={waiting} size={PIN_MARK_PX} testId="m" />);
    const m = screen.getByTestId("m");
    expect(m.style.width).toBe("20px");
    expect(m.querySelector("[data-part='ring']")).toBeNull();
  });

  it("at 8px the triangle is solid (the ! would be sub-pixel)", () => {
    render(<ActivityMark activity={waiting} size={SESSION_MARK_PX} testId="m" className="relative inline-block shrink-0" />);
    const mark = screen.getByTestId("m").querySelector("[data-part='mark']")!;
    expect(mark.getAttribute("fill-rule")).toBe("nonzero");
  });

  it("working is today's pulsing dot, with the cutout border", () => {
    render(<ActivityMark activity={working} size={ROW_MARK_PX} ring={MARK_RING_PX} testId="m" className="absolute" />);
    const m = screen.getByTestId("m");
    expect(m.getAttribute("data-shape")).toBe("dot");
    expect(m.className).toContain("rounded-circle");
    expect(m.className).toContain("k2-pulse");
    expect(m.style.background).toBe("var(--success)");
    expect(m.style.border).toMatch(/2.5px solid/);
    expect(m.style.getPropertyValue("--k2-pulse-edge")).toBe("2.5px");
    expect(m.querySelector("svg")).toBeNull();
  });

  it("monitoring is a still blue dot; no ring means no border", () => {
    render(<ActivityMark activity={monitoring} size={SESSION_MARK_PX} testId="m" />);
    const m = screen.getByTestId("m");
    expect(m.getAttribute("data-shape")).toBe("dot");
    expect(m.className).not.toContain("k2-pulse");
    expect(m.style.background).toBe("var(--accent)");
    expect(m.style.border).toBe("");
  });
});
