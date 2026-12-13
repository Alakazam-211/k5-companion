// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import {
  ActivityMark,
  BADGE_PATH,
  TRIANGLE_SCALE,
  TRIANGLE_STROKE,
  activityShape,
  CHECK_PATH,
  CROSS_PATH,
  DONE_COLOR,
  FAILED_COLOR,
  MARK_RING_PX,
  PIN_MARK_PX,
  ROW_MARK_PX,
  SESSION_MARK_PX,
  TRIANGLE_PATH,
  MARK_VIEWBOX,
  turnMarkWord,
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
    expect(Number(ring.getAttribute("stroke-width"))).toBeCloseTo(TRIANGLE_STROKE + (2 * MARK_RING_PX * MARK_VIEWBOX) / ROW_MARK_PX / TRIANGLE_SCALE);
    // The desktop's weight: the outline is stroked, round joins (Glass).
    expect(Number(mark.getAttribute("stroke-width"))).toBe(TRIANGLE_STROKE);
    expect(mark.getAttribute("stroke-linejoin")).toBe("round");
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

  it("ranks: needs you > failed > done > working > monitoring; nothing = no mark", () => {
    expect(activityShape(waiting, "failed")).toBe("triangle");
    expect(activityShape(working, "failed")).toBe("cross");
    expect(activityShape(null, "failed")).toBe("cross");
    expect(activityShape(working, "done")).toBe("check");
    expect(activityShape(monitoring, "done")).toBe("check");
    expect(activityShape(monitoring, null)).toBe("dot");
    expect(activityShape(null, null)).toBeNull();
    expect(turnMarkWord(waiting, "done")).toBeNull();
    expect(turnMarkWord(null, "done")).toBe("Done");
    expect(turnMarkWord(working, "failed")).toBe("Failed");
  });

  it("done is a green filled circle with a check cut out, ringed, not pulsing", () => {
    render(<ActivityMark activity={null} turn="done" size={ROW_MARK_PX} ring={MARK_RING_PX} testId="m" className="absolute" />);
    const m = screen.getByTestId("m");
    expect(m.getAttribute("data-shape")).toBe("check");
    expect(m.getAttribute("aria-hidden")).toBe("true");
    expect(m.className).not.toContain("k2-pulse");
    expect(m.style.color).toBe(DONE_COLOR);
    expect(m.style.width).toBe(`${ROW_MARK_PX}px`);
    const mark = m.querySelector("[data-part='mark']")!;
    expect(mark.getAttribute("d")).toBe(BADGE_PATH);
    // The desktop's check, cut out of the badge through a mask.
    const glyph = m.querySelector("[data-part='glyph']")!;
    expect(glyph.getAttribute("d")).toBe(CHECK_PATH);
    expect(glyph.getAttribute("stroke-linecap")).toBe("square");
    const maskId = glyph.closest("mask")!.getAttribute("id");
    expect(mark.getAttribute("mask")).toBe(`url(#${maskId})`);
    expect(m.querySelector("[data-part='ring']")).not.toBeNull();
  });

  it("failed is a red filled circle with an x cut out, even over a working dot", () => {
    render(<ActivityMark activity={working} turn="failed" size={PIN_MARK_PX} ring={MARK_RING_PX} testId="m" />);
    const m = screen.getByTestId("m");
    expect(m.getAttribute("data-shape")).toBe("cross");
    expect(m.className).not.toContain("k2-pulse");
    expect(m.style.color).toBe(FAILED_COLOR);
    expect(m.querySelector("[data-part='mark']")!.getAttribute("d")).toBe(BADGE_PATH);
    expect(m.querySelector("[data-part='glyph']")!.getAttribute("d")).toBe(CROSS_PATH);
  });

  it("no state and no turn end draws nothing", () => {
    const { container } = render(<ActivityMark activity={null} turn={null} size={ROW_MARK_PX} testId="m" />);
    expect(container.innerHTML).toBe("");
  });
});
