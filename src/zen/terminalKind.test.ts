import { describe, expect, it } from "vitest";
import {
  classifyTerminal,
  isKnownLlmHarness,
  needsPresets,
  presetHarnessSet,
} from "./terminalKind";
import { parseActiveLlms } from "./llmPresets";

const shellTab = { agentName: "tab-1b2c", isMainChat: false, command: null };

describe("isKnownLlmHarness", () => {
  it("knows the vendored marks, resume grammars and sidecar hosts, agy included", () => {
    for (const h of ["claude", "codex", "gemini", "grok", "cursor", "pi", "hermes", "agy", "aider", "goose", "opencode", "copilot", "ollama", "interpreter"]) {
      expect(isKnownLlmHarness(h)).toBe(true);
    }
  });

  it("does not take every program for an LLM", () => {
    for (const h of ["vim", "python", "htop", "node", "api", "", null, undefined]) {
      expect(isKnownLlmHarness(h)).toBe(false);
    }
  });
});

describe("classifyTerminal", () => {
  it("unknown while the sessions list hasn't shown the PTY", () => {
    expect(classifyTerminal({})).toBe("unknown");
    expect(classifyTerminal({ session: null })).toBe("unknown");
  });

  it("a listed plain tab with no agent signal is a shell", () => {
    expect(classifyTerminal({ session: shellTab })).toBe("shell");
    expect(classifyTerminal({ session: { ...shellTab, command: "/bin/zsh" } })).toBe("shell");
    expect(classifyTerminal({ session: { ...shellTab, command: "-zsh" } })).toBe("shell");
    expect(classifyTerminal({ session: { agentName: "shell", command: "bash -l" } })).toBe("shell");
    expect(classifyTerminal({ session: { agentName: "terminal-ab12" } })).toBe("shell");
    // No fields at all (a very old row): listed, so a shell.
    expect(classifyTerminal({ session: {} })).toBe("shell");
  });

  it("a known LLM in the command is an agent (agy too)", () => {
    expect(classifyTerminal({ session: { ...shellTab, command: "claude" } })).toBe("agent");
    expect(classifyTerminal({ session: { ...shellTab, command: "/opt/bin/codex --yolo" } })).toBe("agent");
    expect(classifyTerminal({ session: { ...shellTab, command: "agy" } })).toBe("agent");
    expect(classifyTerminal({ session: { ...shellTab, command: "cursor-agent" } })).toBe("agent");
  });

  it("the main chat is an agent whatever it runs", () => {
    expect(classifyTerminal({ session: { ...shellTab, isMainChat: true } })).toBe("agent");
  });

  it("an agent-named PTY is an agent: sidecar, main chat key, heartbeat", () => {
    expect(classifyTerminal({ session: { ...shellTab, agentName: "1" } })).toBe("agent");
    expect(classifyTerminal({ session: { ...shellTab, agentName: "reviewer" } })).toBe("agent");
    expect(
      classifyTerminal({ session: { command: null, agentName: "6fe8c8c6-a207-4612-930c-efa5c8051931" } })
    ).toBe("agent");
    expect(classifyTerminal({ session: { ...shellTab, agentName: "k2:hb:daily" } })).toBe("agent");
  });

  it("the activity snapshot's harness makes a shell an agent (claude started by hand)", () => {
    expect(classifyTerminal({ session: shellTab, activityHarness: "claude" })).toBe("agent");
    expect(classifyTerminal({ session: shellTab, activityHarness: "" })).toBe("shell");
    expect(classifyTerminal({ session: shellTab, activityHarness: "zsh" })).toBe("shell");
    // Even before the sessions list lands.
    expect(classifyTerminal({ activityHarness: "grok" })).toBe("agent");
  });

  it("opened as an agent's own terminal is an agent", () => {
    expect(classifyTerminal({ session: shellTab, agentTerminal: true })).toBe("agent");
    expect(classifyTerminal({ agentTerminal: true })).toBe("agent");
  });

  it("an unknown program waits for the presets, then follows them", () => {
    const session = { ...shellTab, command: "clawg --fast" };
    expect(needsPresets({ session })).toBe(true);
    expect(classifyTerminal({ session, presetHarnesses: null })).toBe("unknown");
    const llms = parseActiveLlms([{ id: "c", name: "Clawg", command: "clawg --fast" }]);
    expect(classifyTerminal({ session, presetHarnesses: presetHarnessSet(llms) })).toBe("agent");
    expect(classifyTerminal({ session, presetHarnesses: new Set() })).toBe("shell");
    expect(classifyTerminal({ session: { ...shellTab, command: "vim" }, presetHarnesses: new Set() })).toBe("shell");
  });

  it("presets are only asked for an unknown program with no other signal", () => {
    expect(needsPresets({ session: shellTab })).toBe(false);
    expect(needsPresets({ session: { ...shellTab, command: "claude" } })).toBe(false);
    expect(needsPresets({ session: { ...shellTab, command: "clawg" }, activityHarness: "claude" })).toBe(false);
    expect(needsPresets({ session: { ...shellTab, command: "clawg", isMainChat: true } })).toBe(false);
    expect(needsPresets({})).toBe(false);
  });
});
