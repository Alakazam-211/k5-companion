// @vitest-environment jsdom
// The DM header's Call button against the real startDmCall and its gate
// (dm-call-voice-session-v1, K2 0.46.18): drawn on every server; where the
// key is missing its tap joins nothing and the layer says why.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), addPluginListener: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
// `/boot-status` reads: the boot memory as the test left it, after
// `boot.onRead` (what the server says when it is read again).
const boot = vi.hoisted(() => ({ onRead: null as null | ((serverId: string) => void), reads: [] as string[] }));
vi.mock("../../api/scope", async (importOriginal) => {
  const orig = await importOriginal<typeof import("../../api/scope")>();
  return {
    ...orig,
    scopeFor: (id: string) => ({ id, label: `box-${id}` }),
    ensureBootStatus: async (scope: { id: string }, maxAgeMs?: number) => {
      const known = orig.bootInfoFor(scope.id);
      if (known && Date.now() - known.at < (maxAgeMs ?? orig.BOOT_STATUS_MAX_AGE_MS)) return known;
      boot.reads.push(scope.id);
      boot.onRead?.(scope.id);
      return orig.bootInfoFor(scope.id);
    },
  };
});
// Home chat is offered (startDmCall's first gate).
const gate = { offered: true, feature: true, refusal: null, flags: { callCancel: true } };
vi.mock("../../api/homeChat", () => ({
  homeChatGateNow: () => gate,
  homeChatGateStale: () => false,
  refreshHomeChatGate: async () => gate,
  cancelDmCall: vi.fn(),
  declineDmCall: vi.fn(),
  ringDmCallAgain: vi.fn(),
  fetchHomeChatPeople: vi.fn(async () => ({ ok: true, me: null, people: [] })),
  openHomeChatDm: vi.fn(),
}));

import { __resetScopesForTests, noteBootStatus } from "../../api/scope";
import { useVoiceCall } from "../voice/voiceCall";
import { DmCallButton } from "./DmCallButton";
import { DmCallLayer } from "./DmCallLayer";
import { __resetDmCallsForTests, __setDmIdsSourceForTests, useDmCalls } from "./dmCall";
import { FEATURE_DM_CALL_VOICE_SESSION } from "./dmCallGate";
import { __setRingToneForTests } from "./ringTone";

const LINE = "Calls with Alex need box-s1 to update K2.";
const realJoin = useVoiceCall.getState().join;
const join = vi.fn(async (..._a: unknown[]) => ({ ok: true as const }));

function bootFeatures(serverId: string, dmCalls: boolean): void {
  noteBootStatus(serverId, {
    phase: "ready",
    features: ["home-chat-v1", ...(dmCalls ? [FEATURE_DM_CALL_VOICE_SESSION] : [])],
  });
}

const flush = () => new Promise((r) => setTimeout(r, 0));

async function tap(): Promise<void> {
  await act(async () => {
    fireEvent.click(screen.getByTestId("dm-call-button"));
    await flush();
  });
}

function draw() {
  render(
    <>
      <DmCallButton serverId="s1" conversationId="900" name="Alex" />
      <DmCallLayer />
    </>
  );
}

beforeEach(() => {
  __resetScopesForTests();
  __resetDmCallsForTests();
  __setRingToneForTests({ start: vi.fn(), stop: vi.fn() });
  __setDmIdsSourceForTests({ read: async () => null, listen: () => () => {} });
  boot.onRead = null;
  boot.reads.length = 0;
  join.mockClear();
  useVoiceCall.setState({ join: join as unknown as typeof realJoin });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  useVoiceCall.setState({ join: realJoin });
  __setDmIdsSourceForTests(null);
  __setRingToneForTests(null);
  __resetDmCallsForTests();
  __resetScopesForTests();
});

describe("DmCallButton on a server without dm-call-voice-session-v1", () => {
  it("is drawn, and a tap starts no call and shows the line", async () => {
    bootFeatures("s1", false);
    draw();
    const b = screen.getByTestId("dm-call-button");
    expect(b.getAttribute("aria-label")).toBe("Call Alex");
    expect(b.getAttribute("data-needs-update")).toBe("1");
    expect(document.getElementById(b.getAttribute("aria-describedby")!)?.textContent).toBe(LINE);
    await tap();
    expect(join).not.toHaveBeenCalled();
    expect(useDmCalls.getState().active).toBeNull();
    expect(useDmCalls.getState().notice).toEqual({ text: LINE, retry: null });
    expect(screen.getByTestId("dm-call-notice-text").textContent).toBe(LINE);
    expect(screen.getByTestId("dm-call-button").getAttribute("data-state")).toBe("idle");
  });

  it("a server not read yet (unknown) refuses the same way once its read says no", async () => {
    boot.onRead = (id) => bootFeatures(id, false);
    draw();
    expect(screen.getByTestId("dm-call-button").getAttribute("aria-label")).toBe("Call Alex");
    await tap();
    expect(join).not.toHaveBeenCalled();
    expect(screen.getByTestId("dm-call-notice-text").textContent).toBe(LINE);
  });

  it("a server that just updated: the old 'no' is read again, and the first tap calls", async () => {
    bootFeatures("s1", false);
    draw();
    expect(screen.getByTestId("dm-call-button").getAttribute("data-needs-update")).toBe("1");
    // Its "no" is older than DM_CALL_GATE_RECHECK_MS; the server now lists the key.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 60_000);
    boot.onRead = (id) => bootFeatures(id, true);
    await tap();
    expect(boot.reads).toContain("s1");
    expect(join).toHaveBeenCalledTimes(1);
    expect(join.mock.calls[0][0]).toMatchObject({ serverId: "s1", roomId: "dm:900", dm: { conv: "900" } });
    expect(useDmCalls.getState().notice).toBeNull();
    const b = screen.getByTestId("dm-call-button");
    expect(b.getAttribute("data-state")).toBe("calling");
    expect(b.hasAttribute("data-needs-update")).toBe(false);
  });
});

describe("DmCallButton on a server with dm-call-voice-session-v1", () => {
  it("calls as before", async () => {
    bootFeatures("s1", true);
    draw();
    const b = screen.getByTestId("dm-call-button");
    expect(b.hasAttribute("data-needs-update")).toBe(false);
    expect(b.hasAttribute("aria-describedby")).toBe(false);
    await tap();
    expect(join).toHaveBeenCalledTimes(1);
    expect(join.mock.calls[0][0]).toMatchObject({ serverId: "s1", roomId: "dm:900", roomName: "Alex", limit: 2 });
    expect(boot.reads).toEqual([]);
    expect(useDmCalls.getState().active).toMatchObject({ serverId: "s1", conv: "900", role: "caller", phase: "ringing" });
    expect(useDmCalls.getState().notice).toBeNull();
    expect(screen.getByTestId("dm-call-button").getAttribute("data-state")).toBe("calling");
  });
});
