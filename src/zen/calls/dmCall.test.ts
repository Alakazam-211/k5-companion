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

const api = vi.hoisted(() => ({
  gate: { offered: true, feature: true, refusal: null as null | { kind: string }, flags: { callCancel: true } },
  homeChatGateNow: vi.fn(),
  homeChatGateStale: vi.fn((..._a: unknown[]) => false),
  refreshHomeChatGate: vi.fn(),
  cancelDmCall: vi.fn(),
  declineDmCall: vi.fn(),
  ringDmCallAgain: vi.fn(),
  fetchHomeChatPeople: vi.fn(async (..._a: unknown[]) => ({
    ok: true,
    me: { ext: "k2:owner", memberId: "100" },
    people: [{ ext: "k2:connect:a", username: "alex", displayName: "Alex Kim", picture: null, role: null, ready: true, memberId: "200" }],
  })),
  openHomeChatDm: vi.fn(),
}));
vi.mock("../../api/homeChat", () => ({
  homeChatGateNow: (...a: unknown[]) => api.homeChatGateNow(...a),
  homeChatGateStale: (...a: unknown[]) => api.homeChatGateStale(...a),
  refreshHomeChatGate: (...a: unknown[]) => api.refreshHomeChatGate(...a),
  cancelDmCall: (...a: unknown[]) => api.cancelDmCall(...a),
  declineDmCall: (...a: unknown[]) => api.declineDmCall(...a),
  ringDmCallAgain: (...a: unknown[]) => api.ringDmCallAgain(...a),
  fetchHomeChatPeople: (...a: unknown[]) => api.fetchHomeChatPeople(...a),
  openHomeChatDm: (...a: unknown[]) => api.openHomeChatDm(...a),
}));

import { parseCall, parseRing, type HomeChatCall, type HomeChatRing } from "../../api/homeChatCallsPure";
import { __resetScopesForTests, noteBootStatus } from "../../api/scope";
import type { CallShim } from "../voice/callShim";
import { FEATURE_DM_CALL_VOICE_SESSION } from "./dmCallGate";
import {
  __resetVoiceCallForTests,
  __setCallShimForTests,
  __setSessionLeaverForTests,
  setPhoneVoiceEngine,
  useVoiceCall,
  type EngineEvents,
  type PhoneVoiceEngine,
} from "../voice/voiceCall";
import { invoke } from "@tauri-apps/api/core";
import {
  ADOPT_GIVE_UP_MS,
  CALL_ENDED_SHOW_MS,
  RING_AGAIN_MAX,
  __resetDmCallsForTests,
  __setDmIdsSourceForTests,
  acceptRing,
  adoptAnsweredDmCall,
  GENERIC_RESOLVE_MS,
  resolveGenericRing,
  callAgainDmCall,
  callPersonFromRow,
  canRingAgain,
  cancelOutgoingDmCall,
  declineRing,
  noteCallPush,
  onHomeChatCallFrame,
  phaseFromCall,
  routeCallTap,
  startDmCall,
  useDmCalls,
} from "./dmCall";
import { __resetHomeChatOpenForTests, useHomeChatOpenRequest } from "./homeChatOpen";
import { callBack } from "./DmCallButton";

// ─── Fakes ───

const order: string[] = [];

function shim(): CallShim {
  return {
    label: () => {},
    start: vi.fn(async () => null),
    report: () => {},
    setMuted: () => {},
    setTitle: () => {},
    end: () => {},
    setSpeaker: async () => null,
    microphone: vi.fn(async () => "granted" as const),
    listen: () => () => {},
  };
}

let events: EngineEvents | null = null;
let refuseWith: unknown = null;
const engine: PhoneVoiceEngine & { joins: Array<[string, string]> } = {
  available: true,
  drivesSystemCall: true,
  joins: [],
  join: vi.fn(async (serverId: string, roomId: string, e: EngineEvents) => {
    order.push(`join:${roomId}`);
    engine.joins.push([serverId, roomId]);
    events = e;
    if (refuseWith) throw refuseWith;
  }),
  leave: vi.fn(async () => {
    order.push("leave");
  }),
  // The native join's ids as the engine reads them (Rust's `voice_dm_call`).
  callId: async () => (nativeIds?.callId ? { room: nativeIds.room, callId: nativeIds.callId } : null),
  setMuted: () => {},
  system: () => {},
};

let nativeIds: { room: string; dm: string; callId: string | null; sewCallId: string | null } | null = null;
/** `session/leave` as the voice store sends it: `[serverId, callId]`. */
const k2Leaves: Array<[string, string]> = [];

function ring(over: Partial<Record<string, unknown>> = {}): HomeChatRing {
  return parseRing({
    call_id: "4455",
    channel_id: "900",
    started_by: "200",
    ringing: true,
    silent: false,
    expires_at: new Date(Date.now() + 45_000).toISOString(),
    ...over,
  })!;
}

function call(over: Partial<Record<string, unknown>> = {}): HomeChatCall {
  return parseCall({
    call: {
      id: "4455",
      channel_id: "900",
      started_by: "100",
      state: "ringing",
      participant_ids: ["100"],
      rings: [{ member_id: "200", state: "ringing" }],
      ...over,
    },
  })!;
}

const flush = () => new Promise((r) => setTimeout(r, 0));

/** What `serverId`'s `/boot-status` said (K2 0.46.18 lists the DM call
 *  session key; an older one doesn't). */
function bootFeatures(serverId: string, dmCalls: boolean): void {
  noteBootStatus(serverId, {
    phase: "ready",
    features: ["home-chat-v1", ...(dmCalls ? [FEATURE_DM_CALL_VOICE_SESSION] : [])],
  });
}

beforeEach(() => {
  __resetScopesForTests();
  boot.onRead = null;
  boot.reads.length = 0;
  bootFeatures("s1", true);
  bootFeatures("s2", true);
  order.length = 0;
  events = null;
  refuseWith = null;
  engine.joins = [];
  nativeIds = { room: "dm:900", dm: "900", callId: "vc_abc", sewCallId: "4455" };
  __resetVoiceCallForTests();
  __setCallShimForTests(shim());
  setPhoneVoiceEngine(engine);
  __resetDmCallsForTests();
  __resetHomeChatOpenForTests();
  __setDmIdsSourceForTests({ read: async () => nativeIds, listen: () => () => {} });
  api.gate = { offered: true, feature: true, refusal: null, flags: { callCancel: true } };
  api.homeChatGateNow.mockImplementation(() => api.gate);
  api.refreshHomeChatGate.mockImplementation(async () => api.gate);
  api.cancelDmCall.mockReset().mockImplementation(async () => {
    order.push("cancel");
    return { ok: true, cancelled: true, via: "cancel", callId: "4455", hint: null };
  });
  api.declineDmCall.mockReset().mockResolvedValue({ ok: true, declined: true });
  api.ringDmCallAgain.mockReset().mockResolvedValue({ ok: true, rung: true });
  k2Leaves.length = 0;
  __setSessionLeaverForTests((serverId, callId) => {
    order.push(`k2leave:${callId}`);
    k2Leaves.push([serverId, callId]);
  });
  api.openHomeChatDm.mockReset();
  vi.mocked(engine.join).mockClear();
  vi.mocked(engine.leave).mockClear();
});

afterEach(() => {
  vi.useRealTimers();
  __setDmIdsSourceForTests(null);
});

// ─── Calling ───

describe("startDmCall", () => {
  it("joins the DM as the room dm:<conv> and keeps K2's and Sew's ids apart", async () => {
    const out = await startDmCall("s1", "900", { name: "Alex" });
    expect(out).toEqual({ ok: true });
    expect(engine.joins).toEqual([["s1", "dm:900"]]);
    expect(useVoiceCall.getState().room).toMatchObject({ roomId: "dm:900", roomName: "Alex", dm: { conv: "900" } });
    const a = useDmCalls.getState().active!;
    expect(a).toMatchObject({ role: "caller", phase: "ringing", k2CallId: "vc_abc", sewCallId: "4455", serverLabel: "box-s1" });
  });

  it("refuses swapped ids from the native side", async () => {
    nativeIds = { room: "dm:900", dm: "900", callId: "4455", sewCallId: "vc_abc" };
    await startDmCall("s1", "900", { name: "Alex" });
    expect(useDmCalls.getState().active).toMatchObject({ k2CallId: null, sewCallId: null });
    // Sew's id then comes from the first call_updated.
    onHomeChatCallFrame("s1", { type: "call_updated", conv: "900", call: call() });
    expect(useDmCalls.getState().active?.sewCallId).toBe("4455");
  });

  it("follows the other side: busy, then answered", async () => {
    await startDmCall("s1", "900", { name: "Alex" });
    onHomeChatCallFrame("s1", { type: "call_updated", conv: "900", call: call({ rings: [{ member_id: "200", state: "busy" }] }) });
    expect(useDmCalls.getState().active?.phase).toBe("busy");
    onHomeChatCallFrame("s1", { type: "call_updated", conv: "900", call: call({ state: "active", participant_ids: ["100", "200"] }) });
    expect(useDmCalls.getState().active?.phase).toBe("connected");
  });

  it("a server that doesn't offer Home chat gets a line, and no join", async () => {
    api.gate = { offered: false, feature: false, refusal: null, flags: { callCancel: false } };
    const out = await startDmCall("s1", "900", { name: "Alex" });
    expect(out).toMatchObject({ ok: false, raw: "not_supported" });
    expect(engine.join).not.toHaveBeenCalled();
    expect(useDmCalls.getState().notice?.text).toMatch(/older K2 that can't make calls/);
  });

  it.each([
    ["host_not_pro", "Calls need the Pro plan on that server.", false],
    ["voice_unavailable", "Calls on box-s1 are restarting. Try again in a moment.", true],
    ["chat_unavailable", "Calls aren't available on box-s1 right now.", false],
    ["dm_not_found", "Your conversation with Alex isn't on box-s1.", false],
  ])("the gate %s reads as a plain line", async (raw, text, retry) => {
    refuseWith = { code: raw === "host_not_pro" || raw === "voice_unavailable" ? raw : "unknown", hint: "", raw };
    const out = await startDmCall("s1", "900", { name: "Alex" });
    expect(out).toMatchObject({ ok: false, raw });
    expect(useDmCalls.getState().active).toBeNull();
    const n = useDmCalls.getState().notice!;
    expect(n.text).toBe(text);
    expect(n.retry).toEqual(retry ? { serverId: "s1", conv: "900", name: "Alex" } : null);
    // Said once, where the person is: not again on the call screen.
    expect(useVoiceCall.getState().notice).toBeNull();
  });

  it("ends a voice room you're in first (one voice entry per person)", async () => {
    await useVoiceCall.getState().join({ serverId: "s1", serverLabel: "box", roomId: "room-1", roomName: "Standup", limit: 9 });
    order.length = 0;
    await startDmCall("s1", "900", { name: "Alex" });
    expect(order).toEqual(["leave", "join:dm:900"]);
  });

  it("calling the same DM again while it rings changes nothing", async () => {
    await startDmCall("s1", "900", { name: "Alex" });
    await startDmCall("s1", "900", { name: "Alex" });
    expect(engine.join).toHaveBeenCalledTimes(1);
  });

  it("a bad conversation id never reaches the engine", async () => {
    await startDmCall("s1", "vc_1", { name: "Alex" });
    expect(engine.join).not.toHaveBeenCalled();
  });
});

describe("the caller's Cancel and Call again", () => {
  it("cancels with Sew's id, then lets the media go", async () => {
    await startDmCall("s1", "900", { name: "Alex" });
    order.length = 0;
    await cancelOutgoingDmCall();
    expect(api.cancelDmCall).toHaveBeenCalledWith(expect.objectContaining({ id: "s1" }), "900", "4455");
    // Cancel first: a leave first would read as an unanswered call. K2's
    // record after the media (session/leave, the voice store's).
    expect(order).toEqual(["cancel", "leave", "k2leave:vc_abc"]);
    expect(useDmCalls.getState().active?.phase).toBe("cancelled");
    expect(useDmCalls.getState().notice).toBeNull();
  });

  it("without Sew's callCancel the server left instead: the line says they'll see a missed call", async () => {
    api.cancelDmCall.mockResolvedValue({ ok: true, cancelled: false, via: "leave", callId: "4455", hint: "no cancel" });
    await startDmCall("s1", "900", { name: "Alex" });
    await cancelOutgoingDmCall();
    expect(useDmCalls.getState().notice?.text).toMatch(/Alex will see a missed call/);
  });

  it("rings again with Sew's id, three times at most", async () => {
    await startDmCall("s1", "900", { name: "Alex" });
    for (let i = 0; i < RING_AGAIN_MAX; i++) {
      expect(canRingAgain(useDmCalls.getState().active)).toBe(true);
      await callAgainDmCall();
    }
    expect(api.ringDmCallAgain).toHaveBeenCalledTimes(RING_AGAIN_MAX);
    expect(api.ringDmCallAgain).toHaveBeenLastCalledWith(expect.anything(), "900", "4455");
    expect(canRingAgain(useDmCalls.getState().active)).toBe(false);
    await callAgainDmCall();
    expect(api.ringDmCallAgain).toHaveBeenCalledTimes(RING_AGAIN_MAX);
  });

  it("a decline ends the media and shows 'declined' with Call again for a moment", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
    await startDmCall("s1", "900", { name: "Alex" });
    events!.onState("connected");
    onHomeChatCallFrame("s1", { type: "call_updated", conv: "900", call: call({ state: "ended", end_reason: "declined" }) });
    expect(useDmCalls.getState().active?.phase).toBe("declined");
    expect(engine.leave).toHaveBeenCalled();
    expect(canRingAgain(useDmCalls.getState().active)).toBe(true);
    await vi.advanceTimersByTimeAsync(CALL_ENDED_SHOW_MS + 10);
    expect(useDmCalls.getState().active).toBeNull();
  });

  it("an unanswered call reads as missed; an older call's end is ignored", async () => {
    await startDmCall("s1", "900", { name: "Alex" });
    onHomeChatCallFrame("s1", { type: "call_updated", conv: "900", call: call({ id: "1111", state: "ended", end_reason: "no_answer" }) });
    expect(useDmCalls.getState().active?.phase).toBe("ringing");
    onHomeChatCallFrame("s1", { type: "call_updated", conv: "900", call: call({ state: "ended", end_reason: "no_answer" }) });
    expect(useDmCalls.getState().active?.phase).toBe("missed");
  });

  it("hanging up a connected call: the engine's leave, then session/leave with K2's vc_ id", async () => {
    await startDmCall("s1", "900", { name: "Alex" });
    events!.onState("connected");
    onHomeChatCallFrame("s1", { type: "call_updated", conv: "900", call: call({ state: "active", participant_ids: ["100", "200"] }) });
    order.length = 0;
    await useVoiceCall.getState().leave();
    expect(order).toEqual(["leave", "k2leave:vc_abc"]);
    expect(k2Leaves).toEqual([["s1", "vc_abc"]]);
    expect(useDmCalls.getState().active).toBeNull();
  });
});

// K2's answers §4: session/leave after ANY leave of the engine, with K2's id.
describe("K2's record after a DM call's media goes", () => {
  it("the other side ended it: the media goes, then K2's record", async () => {
    await startDmCall("s1", "900", { name: "Alex" });
    events!.onState("connected");
    onHomeChatCallFrame("s1", { type: "call_updated", conv: "900", call: call({ state: "active", participant_ids: ["100", "200"] }) });
    order.length = 0;
    onHomeChatCallFrame("s1", { type: "call_updated", conv: "900", call: call({ state: "ended", end_reason: "ended" }) });
    await flush();
    expect(order).toEqual(["leave", "k2leave:vc_abc"]);
    expect(useDmCalls.getState().active).toBeNull();
  });

  it("a drop (the engine ended on its own) leaves K2's record too, once", async () => {
    await startDmCall("s1", "900", { name: "Alex" });
    events!.onState("connected");
    events!.onState("ended", "network");
    expect(k2Leaves).toEqual([["s1", "vc_abc"]]);
    expect(useDmCalls.getState().notice?.text).toBe("The call with Alex dropped: the connection was lost.");
  });

  it("never without K2's id", async () => {
    nativeIds = { room: "dm:900", dm: "900", callId: null, sewCallId: "4455" };
    await startDmCall("s1", "900", { name: "Alex" });
    events!.onState("connected");
    await useVoiceCall.getState().leave();
    expect(k2Leaves).toEqual([]);
  });
});

// K2's answers §1 with Sew's (0.10.2): the engine's own re-join never rings
// (`join.ring: false`, Rust voice.rs `join_body`); one that found the call
// over (a new call it left at once, or `call_not_active` twice) ends the
// engine with `call_ended` (voice.rs `rejoin_step`).
describe("a re-join that found the call over", () => {
  it("says 'Call ended' and leaves K2's record (the old one and the re-join's)", async () => {
    await startDmCall("s1", "900", { name: "Alex" });
    events!.onState("connected");
    onHomeChatCallFrame("s1", { type: "call_updated", conv: "900", call: call({ state: "active", participant_ids: ["100", "200"] }) });
    events!.onState("reconnecting");
    events!.onState("ended", "call_ended");
    expect(useDmCalls.getState().active).toBeNull();
    expect(useDmCalls.getState().notice).toEqual({ text: "Call ended", retry: null });
    expect(k2Leaves).toEqual([["s1", "vc_abc"]]);
  });

  it("a join refused with Sew's call_not_active reads 'Call ended', with no Try again", async () => {
    refuseWith = { code: "unknown", hint: "refused", raw: "call_not_active" };
    const out = await startDmCall("s1", "900", { name: "Alex" });
    expect(out).toMatchObject({ ok: false, raw: "call_not_active" });
    expect(useDmCalls.getState().notice).toEqual({ text: "Call ended", retry: null });
  });
});

describe("phaseFromCall", () => {
  it("reads the other person's ring for the caller, and 'connected' for the answerer", () => {
    expect(phaseFromCall(call(), "caller")).toBe("ringing");
    expect(phaseFromCall(call({ rings: [{ member_id: "200", state: "declined" }] }), "caller")).toBe("declined");
    expect(phaseFromCall(call(), "answerer")).toBe("connected");
    expect(phaseFromCall(call({ state: "ended", end_reason: "cancelled" }), "caller")).toBe("cancelled");
  });
});

// ─── Rings ───

describe("ring cards", () => {
  it("call_ring puts a card up with the caller's name, and ringing:false takes it down", async () => {
    onHomeChatCallFrame("s1", { type: "call_ring", conv: "900", ring: ring() });
    expect(useDmCalls.getState().rings).toHaveLength(1);
    await flush();
    expect(useDmCalls.getState().rings[0]).toMatchObject({ callerName: "Alex Kim", silent: false, busy: null, callId: "4455" });
    for (const reason of ["accepted", "declined", "timeout", "call_ended", "cancelled"]) {
      onHomeChatCallFrame("s1", { type: "call_ring", conv: "900", ring: ring() });
      onHomeChatCallFrame("s1", { type: "call_ring", conv: "900", ring: ring({ ringing: false, reason }) });
      expect(useDmCalls.getState().rings).toHaveLength(0);
    }
  });

  it("keeps a silent ring silent, and drops it when it times out", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
    onHomeChatCallFrame("s1", { type: "call_ring", conv: "900", ring: ring({ silent: true, expires_at: new Date(Date.now() + 1000).toISOString() }) });
    expect(useDmCalls.getState().rings[0].silent).toBe(true);
    await vi.advanceTimersByTimeAsync(1100);
    expect(useDmCalls.getState().rings).toHaveLength(0);
  });

  it("hello replaces the server's cards with the rings going now", () => {
    onHomeChatCallFrame("s1", { type: "call_ring", conv: "900", ring: ring({ call_id: "1" }) });
    onHomeChatCallFrame("s1", { type: "hello", chat: "live", flags: {} as never, rings: [ring({ call_id: "2" })], calls: [] });
    expect(useDmCalls.getState().rings.map((r) => r.callId)).toEqual(["2"]);
  });

  it("an ended call takes its card down", () => {
    onHomeChatCallFrame("s1", { type: "call_ring", conv: "900", ring: ring() });
    onHomeChatCallFrame("s1", { type: "call_updated", conv: "900", call: call({ state: "ended", end_reason: "cancelled" }) });
    expect(useDmCalls.getState().rings).toHaveLength(0);
  });

  it("Accept joins {dm} (that join answers the ring)", async () => {
    onHomeChatCallFrame("s1", { type: "call_ring", conv: "900", ring: ring() });
    await flush();
    const key = useDmCalls.getState().rings[0].key;
    await acceptRing(key);
    expect(engine.joins).toEqual([["s1", "dm:900"]]);
    expect(useDmCalls.getState().rings).toHaveLength(0);
    expect(useDmCalls.getState().active).toMatchObject({ role: "answerer", phase: "connected", name: "Alex Kim" });
  });

  it("Decline sends decline {dm, callId} with Sew's id", async () => {
    onHomeChatCallFrame("s1", { type: "call_ring", conv: "900", ring: ring() });
    await declineRing("s1|4455");
    expect(api.declineDmCall).toHaveBeenCalledWith(expect.objectContaining({ id: "s1" }), "900", "4455");
    expect(useDmCalls.getState().rings).toHaveLength(0);
    expect(engine.join).not.toHaveBeenCalled();
  });

  it("a failed decline keeps the card to try again", async () => {
    api.declineDmCall.mockResolvedValue({ ok: false, kind: "network", code: "network", hint: "", status: null });
    onHomeChatCallFrame("s1", { type: "call_ring", conv: "900", ring: ring() });
    await declineRing("s1|4455");
    expect(useDmCalls.getState().rings[0]).toMatchObject({ busy: null });
    expect(useDmCalls.getState().notice?.text).toMatch(/Couldn't decline/);
  });
});

// ─── Push and the Home row ───

describe("push and rows", () => {
  const known = (id: string) => id === "s1";

  it("a tap opens the DM by conversationId on the push's own server", async () => {
    await routeCallTap({ kind: "call", callId: "4455", conversationId: "900", callState: "missed", k2ServerId: "s1" }, async () => null, known);
    expect(useHomeChatOpenRequest.getState().pending).toMatchObject({ serverId: "s1", conversationId: "900", from: "call-push" });
    expect(engine.join).not.toHaveBeenCalled();
  });

  it("Accept joins {dm}, named by the notification's title", async () => {
    await routeCallTap(
      { kind: "call", callId: "4455", conversationId: "900", callState: "ringing", k2ServerId: "s1", action: "accept", title: "Alex" },
      async () => null,
      known
    );
    expect(engine.joins).toEqual([["s1", "dm:900"]]);
    expect(useVoiceCall.getState().room?.roomName).toBe("Alex");
  });

  it("a decline the native side couldn't send is sent here; an unknown server falls back to the resolver", async () => {
    const resolve = vi.fn(async () => "s1");
    await routeCallTap({ kind: "call", callId: "4455", conversationId: "900", k2ServerId: "gone", action: "decline" }, resolve, known);
    expect(resolve).toHaveBeenCalled();
    expect(api.declineDmCall).toHaveBeenCalledWith(expect.objectContaining({ id: "s1" }), "900", "4455");
  });

  it("a push in the foreground puts a card up, and its replacement takes it down", () => {
    noteCallPush({ kind: "call", callId: "4455", conversationId: "900", callState: "ringing", k2ServerId: "s1", title: "Alex" }, known);
    expect(useDmCalls.getState().rings[0]).toMatchObject({ callerName: "Alex", key: "s1|4455" });
    noteCallPush({ kind: "call", callId: "4455", conversationId: "900", callState: "answered", k2ServerId: "s1" }, known);
    expect(useDmCalls.getState().rings).toHaveLength(0);
  });

  it("a person's row opens the DM first when it doesn't know it", async () => {
    api.openHomeChatDm.mockResolvedValue({ ok: true, conv: "900", created: false });
    await callPersonFromRow("s1", { ext: "k2:connect:a", displayName: "Alex Kim" });
    expect(api.openHomeChatDm).toHaveBeenCalledWith(expect.objectContaining({ id: "s1" }), "k2:connect:a");
    expect(engine.joins).toEqual([["s1", "dm:900"]]);
    expect(useDmCalls.getState().active?.name).toBe("Alex Kim");
  });

  it("a row that can't open its DM says why", async () => {
    api.openHomeChatDm.mockResolvedValue({ ok: false, kind: "plan", code: "host_not_pro", hint: "", status: 403 });
    await callPersonFromRow("s1", { ext: "k2:connect:a", displayName: "Alex Kim" });
    expect(engine.join).not.toHaveBeenCalled();
    expect(useDmCalls.getState().notice?.text).toBe("Calls need the Pro plan on that server.");
  });
});

// ─── Answered in CallKit (VoIP ring) ───

describe("adoptAnsweredDmCall", () => {
  const knownIds = (id: string) => id === "s1";
  const answer = { server: "s1", conv: "900", callId: "4455", title: "Alex" };

  afterEach(() => {
    delete (engine as Partial<PhoneVoiceEngine>).resync;
  });

  it("makes the answered ring this phone's DM call without a second join, and its card goes", async () => {
    onHomeChatCallFrame("s1", { type: "call_ring", conv: "900", ring: ring() });
    expect(useDmCalls.getState().rings).toHaveLength(1);
    vi.mocked(invoke).mockClear();
    vi.mocked(invoke).mockResolvedValue({ ok: true });
    expect(adoptAnsweredDmCall(answer, knownIds)).toBe(true);
    expect(useDmCalls.getState().rings).toHaveLength(0);
    expect(useDmCalls.getState().active).toMatchObject({
      serverId: "s1",
      conv: "900",
      role: "answerer",
      phase: "joining",
      sewCallId: "4455",
    });
    // The card going tells CallKit too (a no-op natively for an answered call).
    expect(invoke).toHaveBeenCalledWith("plugin:k2-push|call_op", { op: "voipEnd", callId: "4455", reason: "ended" });
    await flush();
    // Rust joins natively: nothing joins from the webview.
    expect(engine.join).not.toHaveBeenCalled();
  });

  it("takes the media back from the engine and is connected once it is", async () => {
    const follow: { e: EngineEvents | null } = { e: null };
    let engineNow: { state: "idle" | "connecting" | "connected"; serverId?: string; roomId?: string } = { state: "idle" };
    engine.resync = vi.fn(async (e: EngineEvents) => {
      follow.e = e;
      return { ...engineNow, muted: false, consent: null };
    });
    vi.useFakeTimers();
    adoptAnsweredDmCall(answer, knownIds);
    // Rust's join hasn't started yet: the engine is idle.
    await vi.advanceTimersByTimeAsync(0);
    expect(useVoiceCall.getState().phase).toBe("idle");
    engineNow = { state: "connecting", serverId: "s1", roomId: "dm:900" };
    await vi.advanceTimersByTimeAsync(700);
    expect(useVoiceCall.getState().room).toMatchObject({ serverId: "s1", roomId: "dm:900", roomName: "Alex", dm: { conv: "900" } });
    expect(useDmCalls.getState().active?.phase).toBe("joining");
    follow.e!.onState("connected");
    await vi.advanceTimersByTimeAsync(0);
    expect(useDmCalls.getState().active).toMatchObject({ phase: "connected", k2CallId: "vc_abc" });
    expect(engine.join).not.toHaveBeenCalled();
  });

  it("lets go when the media never comes", async () => {
    vi.useFakeTimers();
    adoptAnsweredDmCall(answer, knownIds);
    await vi.advanceTimersByTimeAsync(ADOPT_GIVE_UP_MS + 10);
    expect(useDmCalls.getState().active).toBeNull();
    expect(useDmCalls.getState().notice?.text).toBe("Couldn't join the call from Alex.");
  });

  it("ignores an answer from a server this phone doesn't have", () => {
    expect(adoptAnsweredDmCall({ ...answer, server: "gone" }, knownIds)).toBe(false);
    expect(useDmCalls.getState().active).toBeNull();
  });

  it("a second answer for the call it already follows changes nothing", () => {
    adoptAnsweredDmCall(answer, knownIds);
    const first = useDmCalls.getState().active;
    expect(adoptAnsweredDmCall(answer, knownIds)).toBe(true);
    expect(useDmCalls.getState().active).toBe(first);
  });
});

describe("a ring card that goes", () => {
  it("takes CallKit's ring for the same call with it (declined here)", async () => {
    onHomeChatCallFrame("s1", { type: "call_ring", conv: "900", ring: ring() });
    vi.mocked(invoke).mockClear();
    vi.mocked(invoke).mockResolvedValue({ ok: true });
    await declineRing("s1|4455");
    expect(api.declineDmCall).toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledWith("plugin:k2-push|call_op", { op: "voipEnd", callId: "4455", reason: "ended" });
  });
});

describe("resolveGenericRing", () => {
  const knownIds = (id: string) => id === "s1" || id === "s2";
  const g = {
    uuid: "6B320CA1-1000-0000-0000-000000000001",
    title: "",
    callId: null,
    conv: null,
    server: null,
    subdomain: "box",
    badgeKey: "bk",
    instanceId: "",
  };
  const resolves = () =>
    vi.mocked(invoke).mock.calls.filter(([, a]) => (a as { op?: string } | undefined)?.op === "voipResolve").map(([, a]) => a);

  beforeEach(() => {
    vi.mocked(invoke).mockClear();
    vi.mocked(invoke).mockResolvedValue({ ok: true });
  });

  it("finds the one ringing call on the push's server and hands its ids back", async () => {
    onHomeChatCallFrame("s1", { type: "call_ring", conv: "900", ring: ring() });
    expect(await resolveGenericRing(g, knownIds, async () => "s1")).toBe(true);
    expect(resolves()).toHaveLength(1);
    expect(resolves()[0]).toMatchObject({ op: "voipResolve", uuid: g.uuid, callId: "4455", conv: "900", server: "s1" });
  });

  it("waits for the socket's ring when it isn't there yet", async () => {
    vi.useFakeTimers();
    const out = resolveGenericRing(g, knownIds, async () => "s1");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(resolves()).toEqual([]);
    onHomeChatCallFrame("s1", { type: "call_ring", conv: "900", ring: ring() });
    expect(await out).toBe(true);
    expect(resolves()[0]).toMatchObject({ callId: "4455", conv: "900", server: "s1" });
  });

  it("nothing found in time: nothing is handed back (the call ends)", async () => {
    vi.useFakeTimers();
    const out = resolveGenericRing(g, knownIds, async () => "s1");
    await vi.advanceTimersByTimeAsync(GENERIC_RESOLVE_MS + 10);
    expect(await out).toBe(false);
    expect(resolves()).toEqual([{ op: "voipResolve", uuid: g.uuid }]);
  });

  it("two rings at once on that server can't be told apart", async () => {
    vi.useFakeTimers();
    onHomeChatCallFrame("s1", { type: "call_ring", conv: "900", ring: ring() });
    onHomeChatCallFrame("s1", { type: "call_ring", conv: "901", ring: ring({ call_id: "4456", channel_id: "901" }) });
    const out = resolveGenericRing(g, knownIds, async () => "s1");
    await vi.advanceTimersByTimeAsync(GENERIC_RESOLVE_MS + 10);
    expect(await out).toBe(false);
  });

  it("a ring on another server isn't it", async () => {
    vi.useFakeTimers();
    onHomeChatCallFrame("s2", { type: "call_ring", conv: "900", ring: ring() });
    const out = resolveGenericRing(g, knownIds, async () => "s1");
    await vi.advanceTimersByTimeAsync(GENERIC_RESOLVE_MS + 10);
    expect(await out).toBe(false);
  });

  it("a clear ring whose ids came but not its server: the server is all it needs", async () => {
    expect(await resolveGenericRing({ ...g, callId: "4455", conv: "900", title: "Alex" }, knownIds, async () => "s1")).toBe(true);
    expect(resolves()).toEqual([{ op: "voipResolve", uuid: g.uuid, callId: "4455", conv: "900", server: "s1", title: "Alex" }]);
  });
});

// ─── The DM call gate (K2 0.46.18, dm-call-voice-session-v1) ───
// Without it K2 joins a DM call under another Sew session, Sew refuses the
// phone's enrolment, and the call always ends "the secure connection
// failed": nothing joins, and a plain line says why.

describe("a server without dm-call-voice-session-v1", () => {
  const LINE = "Calls with Alex need box-s1 to update K2.";
  const knownIds = (id: string) => id === "s1";
  const ops = (op: string) =>
    vi.mocked(invoke).mock.calls.filter(([, a]) => (a as { op?: string } | undefined)?.op === op).map(([, a]) => a);

  beforeEach(() => {
    bootFeatures("s1", false);
    vi.mocked(invoke).mockClear();
    vi.mocked(invoke).mockResolvedValue({ ok: true });
  });

  afterEach(() => {
    delete (engine as Partial<PhoneVoiceEngine>).resync;
  });

  it("startDmCall says so, and never joins", async () => {
    const out = await startDmCall("s1", "900", { name: "Alex" });
    expect(out).toEqual({ ok: false, code: "gate", raw: "dm_call_needs_update", hint: "" });
    expect(engine.join).not.toHaveBeenCalled();
    expect(useDmCalls.getState().active).toBeNull();
    expect(useDmCalls.getState().notice).toEqual({ text: LINE, retry: null });
  });

  it("Call back refuses; with the key it calls", async () => {
    await callBack("s1", "900", "Alex");
    expect(engine.join).not.toHaveBeenCalled();
    expect(useDmCalls.getState().notice?.text).toBe(LINE);
    bootFeatures("s1", true);
    expect(await callBack("s1", "900", "Alex")).toEqual({ ok: true });
    expect(engine.joins).toEqual([["s1", "dm:900"]]);
  });

  it("a row's call refuses before any DM is opened; with the key it calls", async () => {
    api.openHomeChatDm.mockResolvedValue({ ok: true, conv: "900", created: false });
    const out = await callPersonFromRow("s1", { ext: "k2:connect:a", displayName: "Alex" });
    expect(out).toMatchObject({ ok: false, code: "gate", raw: "dm_call_needs_update" });
    expect(api.openHomeChatDm).not.toHaveBeenCalled();
    expect(engine.join).not.toHaveBeenCalled();
    expect(useDmCalls.getState().notice?.text).toBe(LINE);
    bootFeatures("s1", true);
    await callPersonFromRow("s1", { ext: "k2:connect:a", displayName: "Alex" });
    expect(engine.joins).toEqual([["s1", "dm:900"]]);
  });

  it("a server that just updated: an old 'no' is read again before refusing", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 60_000);
    boot.onRead = (id) => bootFeatures(id, true);
    expect(await startDmCall("s1", "900", { name: "Alex" })).toEqual({ ok: true });
    expect(boot.reads).toEqual(["s1"]);
    expect(engine.joins).toEqual([["s1", "dm:900"]]);
  });

  it("a ring card's Accept declines with Sew's id instead of joining", async () => {
    onHomeChatCallFrame("s1", { type: "call_ring", conv: "900", ring: ring() });
    await flush();
    const out = await acceptRing("s1|4455");
    expect(out).toMatchObject({ ok: false, raw: "dm_call_needs_update" });
    expect(engine.join).not.toHaveBeenCalled();
    expect(api.declineDmCall).toHaveBeenCalledWith(expect.objectContaining({ id: "s1" }), "900", "4455");
    expect(useDmCalls.getState().rings).toHaveLength(0);
    expect(useDmCalls.getState().notice?.text).toBe("Calls with Alex Kim need box-s1 to update K2.");
    // CallKit's ring for it goes with the card.
    expect(ops("voipEnd")).toEqual([{ op: "voipEnd", callId: "4455", reason: "ended" }]);
  });

  it("a call push's Accept declines instead of joining", async () => {
    await routeCallTap(
      { kind: "call", callId: "4455", conversationId: "900", callState: "ringing", k2ServerId: "s1", action: "accept", title: "Alex" },
      async () => null,
      knownIds
    );
    expect(engine.join).not.toHaveBeenCalled();
    expect(api.declineDmCall).toHaveBeenCalledWith(expect.objectContaining({ id: "s1" }), "900", "4455");
    expect(useDmCalls.getState().notice?.text).toBe(LINE);
  });

  it("a ring answered in CallKit isn't adopted: the system call ends and the media Rust joined is let go", async () => {
    let engineNow: { state: "idle" | "connecting"; serverId?: string; roomId?: string } = { state: "idle" };
    engine.resync = vi.fn(async () => ({ ...engineNow, muted: false, consent: null }));
    vi.useFakeTimers();
    onHomeChatCallFrame("s1", { type: "call_ring", conv: "900", ring: ring() });
    expect(adoptAnsweredDmCall({ server: "s1", conv: "900", callId: "4455", title: "Alex" }, knownIds)).toBe(true);
    expect(useDmCalls.getState().active).toBeNull();
    expect(useDmCalls.getState().rings).toHaveLength(0);
    expect(useDmCalls.getState().notice?.text).toBe(LINE);
    expect(ops("answerFailed")).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(engine.leave).not.toHaveBeenCalled();
    // Rust's join shows up: it's left at once.
    engineNow = { state: "connecting", serverId: "s1", roomId: "dm:900" };
    await vi.advanceTimersByTimeAsync(700);
    expect(engine.leave).toHaveBeenCalledTimes(1);
    expect(useVoiceCall.getState().phase).toBe("idle");
    expect(engine.join).not.toHaveBeenCalled();
    // K2's record of it goes too (session/leave with its vc_ id).
    expect(k2Leaves).toContainEqual(["s1", "vc_abc"]);
    // Never taken as this phone's DM call, nor "Couldn't join" later.
    await vi.advanceTimersByTimeAsync(ADOPT_GIVE_UP_MS + 10);
    expect(useDmCalls.getState().active).toBeNull();
    expect(useDmCalls.getState().notice?.text).toBe(LINE);
  });

  it("an answer on a server not read yet (a cold launch) is adopted, then let go once it reads without the key", async () => {
    __resetScopesForTests();
    boot.onRead = (id) => bootFeatures(id, false);
    adoptAnsweredDmCall({ server: "s1", conv: "900", callId: "4455", title: "Alex" }, knownIds);
    expect(useDmCalls.getState().active).toMatchObject({ role: "answerer", phase: "joining" });
    await flush();
    expect(boot.reads).toEqual(["s1"]);
    expect(useDmCalls.getState().active).toBeNull();
    expect(useDmCalls.getState().notice?.text).toBe(LINE);
    expect(ops("answerFailed")).toHaveLength(1);
  });

  it("one read with the key stays adopted", async () => {
    __resetScopesForTests();
    boot.onRead = (id) => bootFeatures(id, true);
    adoptAnsweredDmCall({ server: "s1", conv: "900", callId: "4455", title: "Alex" }, knownIds);
    await flush();
    expect(useDmCalls.getState().active).toMatchObject({ role: "answerer", phase: "joining" });
    expect(ops("answerFailed")).toEqual([]);
  });

  it("a generic CallKit ring isn't handed its ids (it ends before anything joins)", async () => {
    onHomeChatCallFrame("s1", { type: "call_ring", conv: "900", ring: ring() });
    await flush();
    const g = {
      uuid: "6B320CA1-1000-0000-0000-000000000001",
      title: "",
      callId: null,
      conv: null,
      server: "s1",
      subdomain: "",
      badgeKey: "",
      instanceId: "",
    };
    expect(await resolveGenericRing(g, knownIds, async () => null)).toBe(false);
    expect(ops("voipResolve")).toEqual([{ op: "voipResolve", uuid: g.uuid }]);
    expect(useDmCalls.getState().notice?.text).toBe("Calls with Alex Kim need box-s1 to update K2.");
    expect(engine.join).not.toHaveBeenCalled();
  });

  it("another server with the key still calls", async () => {
    expect(await startDmCall("s2", "900", { name: "Alex" })).toEqual({ ok: true });
    expect(engine.joins).toEqual([["s2", "dm:900"]]);
  });
});
