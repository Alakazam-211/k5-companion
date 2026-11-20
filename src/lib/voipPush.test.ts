import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn(async (_cmd: string, _args?: Record<string, unknown>): Promise<unknown> => null);
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args?: Record<string, unknown>) => invoke(cmd, args),
}));

import {
  VOIP_TOKEN_FIELD,
  endNativeRing,
  isFieldRefusal,
  noteVoipFieldRefused,
  parseVoipAnswer,
  readVoipToken,
  resetVoipState,
  takeVoipAnswer,
  voipFieldAllowed,
} from "./voipPush";

const HEX = "ab".repeat(32);

beforeEach(() => {
  invoke.mockReset();
  resetVoipState();
});

describe("readVoipToken", () => {
  it("reads PushKit's token from the native side", async () => {
    invoke.mockResolvedValue({ ok: true, token: HEX.toUpperCase() });
    expect(await readVoipToken()).toBe(HEX);
    expect(invoke).toHaveBeenCalledWith("plugin:k2-push|call_op", { op: "voipToken" });
  });

  it("is null without one, on a build without it, or for junk", async () => {
    invoke.mockResolvedValue({ ok: true, token: null });
    expect(await readVoipToken()).toBeNull();
    invoke.mockRejectedValue(new Error("callOp: unknown op voipToken"));
    expect(await readVoipToken()).toBeNull();
    invoke.mockResolvedValue({ token: "not hex at all" });
    expect(await readVoipToken()).toBeNull();
    invoke.mockResolvedValue({ token: "abcd" });
    expect(await readVoipToken()).toBeNull();
  });
});

describe("the field", () => {
  it("is named voipToken (K2 to confirm)", () => {
    expect(VOIP_TOKEN_FIELD).toBe("voipToken");
  });

  it("is dropped for a server that refused it, this session", () => {
    expect(voipFieldAllowed("s1")).toBe(true);
    noteVoipFieldRefused("s1");
    expect(voipFieldAllowed("s1")).toBe(false);
    expect(voipFieldAllowed("s2")).toBe(true);
    resetVoipState();
    expect(voipFieldAllowed("s1")).toBe(true);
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
  const answer = { server: "s1", conv: "900", callId: "4455", title: "Alex", video: false, at: 1 };

  it("parses the native side's answer", () => {
    expect(parseVoipAnswer(answer)).toEqual({ server: "s1", conv: "900", callId: "4455", title: "Alex", video: false });
    expect(parseVoipAnswer({ ...answer, video: true, title: "K2 call" })).toMatchObject({ video: true, title: "" });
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
