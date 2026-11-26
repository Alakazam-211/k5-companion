// @vitest-environment jsdom
// The DM header's Call button against the real startDmCall: it calls on
// every server, whether or not `/boot-status` lists
// dm-call-voice-session-v1 (K2 0.46.18), and before it has been read.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), addPluginListener: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("../../api/scope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/scope")>()),
  scopeFor: (id: string) => ({ id, label: `box-${id}` }),
}));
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
  join.mockClear();
  useVoiceCall.setState({ join: join as unknown as typeof realJoin });
});

afterEach(() => {
  cleanup();
  useVoiceCall.setState({ join: realJoin });
  __setDmIdsSourceForTests(null);
  __setRingToneForTests(null);
  __resetDmCallsForTests();
  __resetScopesForTests();
});

describe.each([
  ["without dm-call-voice-session-v1", false as boolean | null],
  ["with dm-call-voice-session-v1", true as boolean | null],
  ["not read yet", null as boolean | null],
])("DmCallButton on a server %s", (_label, dmCalls) => {
  it("is a normal Call button, and a tap calls", async () => {
    if (dmCalls !== null) bootFeatures("s1", dmCalls);
    draw();
    const b = screen.getByTestId("dm-call-button");
    expect(b.getAttribute("aria-label")).toBe("Call Alex");
    expect(b.getAttribute("data-state")).toBe("idle");
    expect(b.hasAttribute("aria-describedby")).toBe(false);
    expect(b.style.opacity).toBe("");
    expect(b.hasAttribute("disabled")).toBe(false);
    await tap();
    expect(join).toHaveBeenCalledTimes(1);
    expect(join.mock.calls[0][0]).toMatchObject({ serverId: "s1", roomId: "dm:900", roomName: "Alex", limit: 2 });
    expect(useDmCalls.getState().active).toMatchObject({ serverId: "s1", conv: "900", role: "caller", phase: "ringing" });
    expect(useDmCalls.getState().notice).toBeNull();
    expect(screen.getByTestId("dm-call-button").getAttribute("data-state")).toBe("calling");
  });
});
