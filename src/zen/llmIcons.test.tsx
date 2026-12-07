// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { llmIconId, llmIconSvg, scopeSvgIds } from "./llmIcons";
import { LlmIcon } from "./LlmIcon";

afterEach(cleanup);

describe("llmIconId", () => {
  it.each([
    ["claude", "claude"],
    ["codex", "codex"],
    ["gemini", "gemini"],
    ["grok", "grok"],
    ["cursor", "cursor"],
    ["cursor-agent", "cursor"],
    ["Cursor Agent", "cursor"],
    ["copilot", "copilot"],
    ["goose", "goose"],
    ["ollama", "ollama"],
    ["opencode", "opencode"],
    ["OpenCode", "opencode"],
    ["interpreter", "interpreter"],
    ["hermes", "hermes"],
    ["aider", "aider"],
    ["pi", "pi"],
    ["Claude Code", "claude"],
  ])("%s → %s", (harness, id) => {
    expect(llmIconId(harness)).toBe(id);
    expect(llmIconSvg(harness)).toMatch(/^<svg/);
  });

  it("falls back to null for shells, unknown programs and pi look-alikes", () => {
    for (const h of [null, undefined, "", "zsh", "shell", "clawg", "api", "gemmapi", "spike"]) {
      expect(llmIconId(h)).toBeNull();
      expect(llmIconSvg(h)).toBeNull();
    }
  });
});

describe("LlmIcon", () => {
  it("inlines the mark at 20px", () => {
    render(<LlmIcon harness="grok" />);
    const el = screen.getByTestId("llm-icon");
    expect(el.getAttribute("data-llm")).toBe("grok");
    expect(el.style.width).toBe("20px");
    expect(el.querySelector("svg")).not.toBeNull();
  });

  it("shows >_ when there is no mark", () => {
    render(<LlmIcon harness={null} />);
    const el = screen.getByTestId("llm-icon");
    expect(el.getAttribute("data-llm")).toBe("shell");
    expect(el.querySelector("polyline")).not.toBeNull();
  });

  it("shows a custom preset's emoji", () => {
    render(<LlmIcon harness="clawg" emoji="🦀" />);
    const el = screen.getByTestId("llm-icon");
    expect(el.getAttribute("data-llm")).toBe("emoji");
    expect(el.textContent).toBe("🦀");
  });
});

describe("Antigravity (agy)", () => {
  it.each([
    "agy",
    "AGY",
    "agy --dangerously-skip-permissions",
    "/home/u/.local/bin/agy",
    "/home/u/.local/bin/agy --dangerously-skip-permissions",
    "C:\\Users\\u\\agy.exe",
    "agy.exe",
    "Antigravity",
    "antigravity",
    // A label naming both stays Antigravity.
    "Antigravity (Gemini)",
  ])("%s → the Antigravity mark", (h) => {
    expect(llmIconId(h)).toBe("agy");
    expect(llmIconSvg(h)).toMatch(/^<svg/);
    expect(llmIconSvg(h)).toContain("<title>Antigravity</title>");
  });

  it("agy must stand alone", () => {
    for (const h of ["stagy", "agyx", "magyar", "agy-cli2", "xagy"]) expect(llmIconId(h)).not.toBe("agy");
    // Gemini keeps its own mark.
    expect(llmIconId("gemini")).toBe("gemini");
  });

  it("renders in LlmIcon with data-llm=agy", () => {
    render(<LlmIcon harness="agy" />);
    const el = screen.getByTestId("llm-icon");
    expect(el.getAttribute("data-llm")).toBe("agy");
    expect(el.querySelector("svg mask")).not.toBeNull();
  });
});

describe("scopeSvgIds", () => {
  it("suffixes ids and the references to them, and leaves id-less markup alone", () => {
    const svg = '<svg><mask id="m"></mask><g mask="url(#m)" filter="url(#other)"><use href="#m"/></g></svg>';
    expect(scopeSvgIds(svg, "x1")).toBe(
      '<svg><mask id="m-x1"></mask><g mask="url(#m-x1)" filter="url(#other)"><use href="#m-x1"/></g></svg>'
    );
    expect(scopeSvgIds("<svg><path/></svg>", "x1")).toBe("<svg><path/></svg>");
    expect(scopeSvgIds(svg, "")).toBe(svg);
  });

  it("two Antigravity icons on one page share no id, and each mask points at its own copy", () => {
    render(
      <div>
        <LlmIcon harness="agy" />
        <LlmIcon harness="agy" />
      </div>
    );
    const icons = screen.getAllByTestId("llm-icon");
    const idsOf = (el: Element) => Array.from(el.querySelectorAll("[id]")).map((n) => n.id);
    const a = idsOf(icons[0]);
    const b = idsOf(icons[1]);
    expect(a.length).toBeGreaterThan(0);
    expect(a.filter((id) => b.includes(id))).toEqual([]);
    for (const icon of icons) {
      const own = new Set(idsOf(icon));
      const refs = Array.from(icon.innerHTML.matchAll(/url\(#([^)]+)\)/g), (m) => m[1]);
      expect(refs.length).toBeGreaterThan(0);
      for (const r of refs) expect(own.has(r)).toBe(true);
    }
  });
});
