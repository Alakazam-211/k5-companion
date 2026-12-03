import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn(async (_cmd: string, _args?: Record<string, unknown>): Promise<unknown> => null);
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args?: Record<string, unknown>) => invoke(cmd, args),
}));

import {
  VOIP_TOKEN_FIELD,
  endNativeRing,
  isFieldRefusal,
  parseVoipAnswer,
  parseVoipGeneric,
  readVoipToken,
  resolveVoipGeneric,
  takeVoipAnswer,
  takeVoipState,
} from "./voipPush";

const HEX = "ab".repeat(32);

beforeEach(() => {
  invoke.mockReset();
});

describe("readVoipToken", () => {
  it("reads PushKit's token from the native side", async () => {
    invoke.mockResolvedValue({ ok: true, token: HEX.toUpperCase() });
    expect(await readVoipToken()).toBe(HEX);
    expect(invoke).toHaveBeenCalledWith("plugin:k2-push|call_op", { op: "voipToken" });
  });

  it("is \"\" while PushKit has none (sent: it clears the server's), and for junk", async () => {
    invoke.mockResolvedValue({ ok: true, token: null });
    expect(await readVoipToken()).toBe("");
    invoke.mockResolvedValue({ ok: true, token: "not hex at all" });
    expect(await readVoipToken()).toBe("");
    invoke.mockResolvedValue({ ok: true, token: "abcd" });
    expect(await readVoipToken()).toBe("");
  });

  it("is null on a build without the native ring (the field is left out)", async () => {
    invoke.mockRejectedValue(new Error("callOp: unknown op voipToken"));
    expect(await readVoipToken()).toBeNull();
    invoke.mockResolvedValue(null);
    expect(await readVoipToken()).toBeNull();
    invoke.mockResolvedValue({ ok: false, error: "ios_too_old" });
    expect(await readVoipToken()).toBeNull();
  });
});

describe("the field", () => {
  it("is named voipToken (K2 to confirm)", () => {
    expect(VOIP_TOKEN_FIELD).toBe("voipToken");
  });

  it("counts only a 400 or 422 as a refusal of the field", () => {
    expect(isFieldRefusal(new Error("/cli/push/register-device -> 400"))).toBe(true);
    expect(isFieldRefusal(new Error("/cli/push/register-device -> 422"))).toBe(true);
    expect(isFieldRefusal(new Error("/cli/push/register-device -> 401"))).toBe(false);
    expect(isFieldRefusal(new Error("/cli/push/register-device -> 502"))).toBe(false);
    expect(isFieldRefusal(new Error("network down"))).toBe(false);
    expect(isFieldRefusal("-> 400")).toBe(false);
  });
});

describe("an answer from CallKit", () => {
  const answer = { server: "s1", conv: "900", callId: "4455", title: "Alex", at: 1 };

  it("parses the native side's answer", () => {
    expect(parseVoipAnswer(answer)).toEqual({ server: "s1", conv: "900", callId: "4455", title: "Alex" });
    expect(parseVoipAnswer({ ...answer, video: true, title: "Incoming call" })).toEqual({
      server: "s1",
      conv: "900",
      callId: "4455",
      title: "",
    });
  });

  it("reads the app's own name, old or new, as no caller name", () => {
    expect(parseVoipAnswer({ ...answer, title: "K2" })?.title).toBe("");
    expect(parseVoipAnswer({ ...answer, title: "K5" })?.title).toBe("");
  });

  it("refuses an answer without a server or with ids that aren't Sew's", () => {
    expect(parseVoipAnswer(null)).toBeNull();
    expect(parseVoipAnswer({ ...answer, server: "" })).toBeNull();
    expect(parseVoipAnswer({ ...answer, conv: "dm:900" })).toBeNull();
    expect(parseVoipAnswer({ ...answer, callId: "vc_abc" })).toBeNull();
  });

  it("takes a waiting answer once (cold start), null on other builds", async () => {
    invoke.mockResolvedValueOnce({ ok: true, answer });
    expect(await takeVoipAnswer()).toMatchObject({ conv: "900", callId: "4455" });
    expect(invoke).toHaveBeenCalledWith("plugin:k2-push|call_op", { op: "voipTake" });
    invoke.mockResolvedValueOnce({ ok: true, answer: null });
    expect(await takeVoipAnswer()).toBeNull();
    invoke.mockRejectedValueOnce(new Error("no plugin"));
    expect(await takeVoipAnswer()).toBeNull();
  });

  it("ends CallKit's ring for a call, report only", () => {
    invoke.mockResolvedValue({ ok: true });
    endNativeRing("4455");
    expect(invoke).toHaveBeenCalledWith("plugin:k2-push|call_op", { op: "voipEnd", callId: "4455", reason: "ended" });
    invoke.mockClear();
    endNativeRing("vc_abc");
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe("a ring with no ids", () => {
  const raw = {
    uuid: "6B320CA1-1000-0000-0000-000000004455",
    title: "Incoming call",
    subdomain: "riley",
    badgeKey: "bk1",
    instanceId: "iid",
  };

  it("parses the native side's generic ring", () => {
    expect(parseVoipGeneric(raw)).toEqual({
      uuid: raw.uuid,
      title: "",
      callId: null,
      conv: null,
      server: null,
      subdomain: "riley",
      badgeKey: "bk1",
      instanceId: "iid",
    });
    expect(parseVoipGeneric({ ...raw, callId: "4455", conv: "900", server: "s1", title: "Alex" })).toMatchObject({
      callId: "4455",
      conv: "900",
      server: "s1",
      title: "Alex",
    });
    expect(parseVoipGeneric({ ...raw, uuid: "nope" })).toBeNull();
  });

  it("hands the ids found back, or nothing (the call ends)", () => {
    invoke.mockResolvedValue({ ok: true });
    resolveVoipGeneric(raw.uuid, { callId: "4455", conv: "900", server: "s1", caller: "Alex" });
    expect(invoke).toHaveBeenLastCalledWith("plugin:k2-push|call_op", {
      op: "voipResolve",
      uuid: raw.uuid,
      callId: "4455",
      conv: "900",
      server: "s1",
      title: "Alex",
    });
    resolveVoipGeneric(raw.uuid, null);
    expect(invoke).toHaveBeenLastCalledWith("plugin:k2-push|call_op", { op: "voipResolve", uuid: raw.uuid });
  });

  it("at start: the waiting answer and the generic rings", async () => {
    invoke.mockResolvedValueOnce({ ok: true, answer: null, generic: [raw, { uuid: "bad" }] });
    const st = await takeVoipState();
    expect(st.answer).toBeNull();
    expect(st.generic.map((g) => g.uuid)).toEqual([raw.uuid]);
    invoke.mockRejectedValueOnce(new Error("no plugin"));
    expect(await takeVoipState()).toEqual({ answer: null, generic: [] });
  });
});
