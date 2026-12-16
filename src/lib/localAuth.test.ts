import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn(async (_cmd: string, _args?: Record<string, unknown>): Promise<unknown> => null);
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args?: Record<string, unknown>) => invoke(cmd, args),
}));

import { confirmWithDevice, deviceCheckText } from "./localAuth";

// Braces: a function returned from beforeEach runs as its teardown.
beforeEach(() => {
  invoke.mockReset();
});

describe("confirmWithDevice", () => {
  it("asks the plugin with the reason; ok only when the check passed", async () => {
    invoke.mockResolvedValue({ ok: true, code: "ok" });
    expect(await confirmWithDevice("Turn off Let this agent manage DNS for Alpha")).toBe("ok");
    expect(invoke).toHaveBeenCalledWith("plugin:k2-push|local_auth", { reason: "Turn off Let this agent manage DNS for Alpha" });
  });

  it("cancelled, unavailable and failed come through; anything odd is failed", async () => {
    for (const code of ["cancelled", "unavailable", "failed"]) {
      invoke.mockResolvedValue({ ok: false, code });
      expect(await confirmWithDevice("r")).toBe(code);
    }
    invoke.mockResolvedValue({ ok: false, code: "ok" });
    expect(await confirmWithDevice("r")).toBe("failed");
    invoke.mockResolvedValue({ ok: true, code: "weird" });
    expect(await confirmWithDevice("r")).toBe("failed");
    invoke.mockResolvedValue(null);
    expect(await confirmWithDevice("r")).toBe("failed");
  });

  it("no command (not iOS, an older build): unavailable", async () => {
    invoke.mockImplementation(async () => {
      throw new Error("not found");
    });
    expect(await confirmWithDevice("r")).toBe("unavailable");
  });

  it("plain lines", () => {
    expect(deviceCheckText("unavailable")).toBe("This phone needs Face ID or a passcode to change permissions.");
    expect(deviceCheckText("cancelled")).toBe("Not changed: Face ID was canceled.");
  });

  it("no Face ID words on Android", () => {
    vi.stubGlobal("document", { documentElement: { classList: { contains: (c: string) => c === "platform-android" } } });
    try {
      expect(deviceCheckText("unavailable")).toBe("This phone needs a screen lock to change permissions.");
      for (const code of ["cancelled", "failed"] as const) expect(deviceCheckText(code)).not.toMatch(/Face ID/);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
