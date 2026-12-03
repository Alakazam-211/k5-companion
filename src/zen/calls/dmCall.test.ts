import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), addPluginListener: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("../../api/scope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/scope")>()),
  scopeFor: (id: string) => ({ id, label: `box-${id}` }),
}));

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
import { OWNER_KEEP_SHORT } from "../../lib/ownerKeep";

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
  // No /boot-status read: DM calls don't wait on one.
  __resetScopesForTests();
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
    expect(useDmCalls.getState().notice?.text).toMatch(/older K5 that can't make calls/);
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

  it("K2 0.46.19: a gate closed for a phone the owner must keep says Keep, never sign in; no join", async () => {
    const keep = {
      ok: false,
      kind: "auth",
      code: "device_session_ended",
      hint: "x",
      status: 403,
      reason: "owner_keep_required",
      details: { reason: "owner_keep_required" },
    };
    api.gate = { offered: false, feature: true, refusal: keep as { kind: string }, flags: { callCancel: false } };
    const out = await startDmCall("s1", "900", { name: "Alex" });
    expect(out).toMatchObject({ ok: false, raw: "owner_keep_required" });
    expect(engine.join).not.toHaveBeenCalled();
    expect(useDmCalls.getState().notice).toEqual({ text: OWNER_KEEP_SHORT, retry: null });
    // A session that really ended (no reason) is as before.
    const ended = { ok: false, kind: "auth", code: "device_session_ended", hint: "x", status: 403 };
    api.gate = { offered: false, feature: true, refusal: ended as { kind: string }, flags: { callCancel: false } };
    await startDmCall("s1", "900", { name: "Alex" });
    expect(useDmCalls.getState().notice?.text).toBe("Sign in to box-s1 again to call.");
  });

  it("K2 0.46.19: the native join's keep refusal reads as the Keep line", async () => {
    refuseWith = { code: "owner_keep_required", hint: "", raw: "device_session_ended" };
    const out = await startDmCall("s1", "900", { name: "Alex" });
    expect(out).toMatchObject({ ok: false, code: "owner_keep_required" });
    expect(useDmCalls.getState().notice).toEqual({ text: OWNER_KEEP_SHORT, retry: null });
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
    await routeCallTap({ kind: "call", callId: "4455", conversationId: "900", callState: "missed", k2ServerId: "s1", k2KeyId: "k1" }, async () => null, known);
    expect(useHomeChatOpenRequest.getState().pending).toMatchObject({ serverId: "s1", conversationId: "900", from: "call-push" });
    expect(engine.join).not.toHaveBeenCalled();
  });

  it("Accept joins {dm}, named by the notification's title", async () => {
    await routeCallTap(
      { kind: "call", callId: "4455", conversationId: "900", callState: "ringing", k2ServerId: "s1", k2KeyId: "k1", action: "accept", title: "Alex" },
      async () => null,
      known
    );
    expect(engine.joins).toEqual([["s1", "dm:900"]]);
    expect(useVoiceCall.getState().room?.roomName).toBe("Alex");
  });

  it("a decline the native side couldn't send is sent here; a clear push's server comes from the resolver", async () => {
    const resolve = vi.fn(async () => "s1");
    // A clear push's own k2ServerId (no k2KeyId: not sealed) is ignored.
    await routeCallTap({ kind: "call", callId: "4455", conversationId: "900", k2ServerId: "s1", action: "decline" }, resolve, () => true);
    expect(resolve).toHaveBeenCalled();
    expect(api.declineDmCall).toHaveBeenCalledWith(expect.objectContaining({ id: "s1" }), "900", "4455");
  });

  it("a sealed push whose saved server is gone fails closed: no resolver, no decline, nothing opened", async () => {
    const resolve = vi.fn(async () => "s1");
    await routeCallTap({ kind: "call", callId: "4455", conversationId: "900", k2ServerId: "gone", k2KeyId: "k1", action: "decline" }, resolve, known);
    await routeCallTap({ kind: "call", callId: "4455", conversationId: "900", k2ServerId: "gone", k2KeyId: "k1" }, resolve, known);
    expect(resolve).not.toHaveBeenCalled();
    expect(api.declineDmCall).not.toHaveBeenCalled();
    expect(useHomeChatOpenRequest.getState().pending).toBeNull();
  });

  it("a push in the foreground puts a card up, and its replacement takes it down", () => {
    noteCallPush({ kind: "call", callId: "4455", conversationId: "900", callState: "ringing", k2ServerId: "s1", k2KeyId: "k1", title: "Alex" }, known);
    expect(useDmCalls.getState().rings[0]).toMatchObject({ callerName: "Alex", key: "s1|4455" });
    noteCallPush({ kind: "call", callId: "4455", conversationId: "900", callState: "answered", k2ServerId: "s1", k2KeyId: "k1" }, known);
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

// ─── DM calls on every server (dm-call-voice-session-v1 isn't a gate) ───
// The refusals once blamed on a server without the key were Sew's cap on
// call devices; DM calls work there. Every way in calls or answers, with
// the key, without it, and before /boot-status has been read.

describe.each([
  ["without dm-call-voice-session-v1", false as boolean | null],
  ["with dm-call-voice-session-v1", true as boolean | null],
  ["not read yet", null as boolean | null],
])("a server %s", (_label, dmCalls) => {
  const knownIds = (id: string) => id === "s1";
  const ops = (op: string) =>
    vi.mocked(invoke).mock.calls.filter(([, a]) => (a as { op?: string } | undefined)?.op === op).map(([, a]) => a);

  beforeEach(() => {
    if (dmCalls !== null) bootFeatures("s1", dmCalls);
    vi.mocked(invoke).mockClear();
    vi.mocked(invoke).mockResolvedValue({ ok: true });
  });

  it("startDmCall calls", async () => {
    expect(await startDmCall("s1", "900", { name: "Alex" })).toEqual({ ok: true });
    expect(engine.joins).toEqual([["s1", "dm:900"]]);
    expect(useDmCalls.getState().active).toMatchObject({ role: "caller", phase: "ringing" });
    expect(useDmCalls.getState().notice).toBeNull();
  });

  it("Call back calls", async () => {
    expect(await callBack("s1", "900", "Alex")).toEqual({ ok: true });
    expect(engine.joins).toEqual([["s1", "dm:900"]]);
    expect(useDmCalls.getState().notice).toBeNull();
  });

  it("a row's call opens the DM and calls", async () => {
    api.openHomeChatDm.mockResolvedValue({ ok: true, conv: "900", created: false });
    await callPersonFromRow("s1", { ext: "k2:connect:a", displayName: "Alex" });
    expect(api.openHomeChatDm).toHaveBeenCalled();
    expect(engine.joins).toEqual([["s1", "dm:900"]]);
    expect(useDmCalls.getState().notice).toBeNull();
  });

  it("a ring card's Accept joins (no decline)", async () => {
    onHomeChatCallFrame("s1", { type: "call_ring", conv: "900", ring: ring() });
    await flush();
    await acceptRing("s1|4455");
    expect(engine.joins).toEqual([["s1", "dm:900"]]);
    expect(api.declineDmCall).not.toHaveBeenCalled();
    expect(useDmCalls.getState().active).toMatchObject({ role: "answerer", phase: "connected" });
    expect(useDmCalls.getState().notice).toBeNull();
  });

  it("a call push's Accept joins (no decline)", async () => {
    await routeCallTap(
      { kind: "call", callId: "4455", conversationId: "900", callState: "ringing", k2ServerId: "s1", k2KeyId: "k1", action: "accept", title: "Alex" },
      async () => null,
      knownIds
    );
    expect(engine.joins).toEqual([["s1", "dm:900"]]);
    expect(api.declineDmCall).not.toHaveBeenCalled();
    expect(useDmCalls.getState().notice).toBeNull();
  });

  it("a ring answered in CallKit is adopted and stays adopted", async () => {
    onHomeChatCallFrame("s1", { type: "call_ring", conv: "900", ring: ring() });
    expect(adoptAnsweredDmCall({ server: "s1", conv: "900", callId: "4455", title: "Alex" }, knownIds)).toBe(true);
    await flush();
    expect(useDmCalls.getState().active).toMatchObject({ serverId: "s1", conv: "900", role: "answerer", phase: "joining" });
    expect(ops("answerFailed")).toEqual([]);
    expect(engine.leave).not.toHaveBeenCalled();
    expect(useDmCalls.getState().notice).toBeNull();
  });

  it("a generic CallKit ring is handed its ids", async () => {
    const g = {
      uuid: "6B320CA1-1000-0000-0000-000000000001",
      title: "Alex",
      callId: "4455",
      conv: "900",
      server: "s1",
      subdomain: "",
      badgeKey: "",
      instanceId: "",
    };
    expect(await resolveGenericRing(g, knownIds, async () => null)).toBe(true);
    expect(ops("voipResolve")).toEqual([{ op: "voipResolve", uuid: g.uuid, callId: "4455", conv: "900", server: "s1", title: "Alex" }]);
    expect(useDmCalls.getState().notice).toBeNull();
  });
});
