// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

let platform = "apns";
let voip: unknown = { ok: true, token: "cd".repeat(32) };
const invoke = vi.fn(async (cmd: string, args?: Record<string, unknown>): Promise<unknown> => {
  if (cmd === "plugin:k2-push|is_available") return { available: true, platform: "ios" };
  if (cmd === "plugin:k2-push|request_permission") return { granted: true };
  if (cmd === "plugin:k2-push|get_token") return { token: "tok", platform };
  if (cmd === "plugin:k2-push|call_op" && args?.op === "voipToken") {
    if (voip instanceof Error) throw voip;
    return voip;
  }
  if (cmd === "aps_environment") return "production";
  throw new Error(`unexpected ${cmd}`);
});
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args?: Record<string, unknown>) => invoke(cmd, args),
  addPluginListener: vi.fn(async () => ({ unregister: vi.fn() })),
}));
const tauriFetch = vi.fn();
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: (...a: unknown[]) => tauriFetch(...a) }));
const pushStore: Record<string, unknown> = { enabled: true, deviceId: "dev-1" };
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(async () => ({
    get: async (k: string) => pushStore[k],
    set: async (k: string, v: unknown) => {
      pushStore[k] = v;
    },
    save: async () => {},
    delete: async () => {},
  })),
}));
vi.mock("./revive", () => ({ connectServer: vi.fn() }));
vi.mock("../api/client", () => ({
  FEATURE_THREAD_PUSH: "thread-push-v1",
  getBootStatus: vi.fn(async () => ({ features: ["thread-push-v1"] })),
  serverHasFeature: vi.fn(),
}));

import { useServersStore, type ServerEntry } from "../stores/servers";
import { registerAllSignedIn, reregisterAllSignedIn, resetPushRegisterState } from "./push";
import { CALL_RING_KEY } from "../zen/calls/callRing";

const srv = (id: string, url: string): ServerEntry => ({ id, nickname: id, url, username: "u", rememberPassword: false });
const HOME = srv("s1", "https://riley.k2.dev");
const WORK = srv("s2", "https://work.k2.dev");

const posts = () =>
  tauriFetch.mock.calls.map(([url, o]) => ({
    url: String(url),
    body: JSON.parse((o as { body: string }).body) as Record<string, unknown>,
  }));
const registers = (host: string) => posts().filter((p) => p.url.includes(host) && p.url.includes("/register-device"));

const reply = (status = 200) => ({ ok: status < 300, status, text: async () => JSON.stringify({ ok: status < 300 }) });

beforeEach(() => {
  platform = "apns";
  voip = { ok: true, token: "cd".repeat(32) };
  tauriFetch.mockReset();
  tauriFetch.mockResolvedValue(reply());
  resetPushRegisterState();
  localStorage.clear();
  useServersStore.setState({
    servers: [HOME, WORK],
    activeServerId: "s1",
    tokens: { s1: "t1", s2: "t2" },
    recovery: {},
  });
});

describe("register-device voipToken", () => {
  it("goes to every server with the device registration when the phone has one", async () => {
    await registerAllSignedIn();
    for (const host of ["riley", "work"]) {
      expect(registers(host)).toHaveLength(1);
      expect(registers(host)[0].body).toEqual({ deviceId: "dev-1", platform: "apns", token: "tok", voipToken: "cd".repeat(32) });
    }
  });

  it("is sent as \"\" while PushKit has none, which clears the server's", async () => {
    voip = { ok: true, token: null };
    await registerAllSignedIn();
    expect(registers("riley")[0].body).toEqual({ deviceId: "dev-1", platform: "apns", token: "tok", voipToken: "" });
  });

  it("is \"\" while Ring for incoming calls is off (no VoIP ring, so CallKit never rings), the token again once on", async () => {
    localStorage.setItem(CALL_RING_KEY, "off");
    await registerAllSignedIn();
    for (const host of ["riley", "work"]) expect(registers(host)[0].body.voipToken).toBe("");
    tauriFetch.mockClear();
    localStorage.setItem(CALL_RING_KEY, "on");
    await reregisterAllSignedIn();
    for (const host of ["riley", "work"]) expect(registers(host)[0].body.voipToken).toBe("cd".repeat(32));
  });

  it("a change made while a registration runs is sent by the next one", async () => {
    let release: () => void = () => {};
    tauriFetch.mockImplementationOnce(() => new Promise((r) => (release = () => r(reply()))));
    const first = registerAllSignedIn();
    await vi.waitFor(() => expect(tauriFetch).toHaveBeenCalled());
    localStorage.setItem(CALL_RING_KEY, "off");
    const again = reregisterAllSignedIn();
    release();
    await first;
    await again;
    const riley = registers("riley");
    const last = riley[riley.length - 1];
    expect(last.body.voipToken).toBe("");
  });

  it("is left out on a build without the native ring", async () => {
    voip = new Error("callOp: unknown op voipToken");
    await registerAllSignedIn();
    expect(registers("riley")[0].body).toEqual({ deviceId: "dev-1", platform: "apns", token: "tok" });
  });

  it("is never sent with an FCM registration", async () => {
    platform = "fcm";
    await registerAllSignedIn();
    expect(registers("riley")[0].body).not.toHaveProperty("voipToken");
  });

  it("a daemon that rejects it gets the registration again without it; every register tries it again", async () => {
    tauriFetch.mockImplementation(async (url: string, o: { body: string }) =>
      url.includes("riley") && "voipToken" in JSON.parse(o.body) ? reply(400) : reply()
    );
    await registerAllSignedIn();
    const riley = registers("riley");
    expect(riley).toHaveLength(2);
    expect(riley[0].body).toHaveProperty("voipToken");
    expect(riley[1].body).toEqual({ deviceId: "dev-1", platform: "apns", token: "tok" });
    // The other server took it.
    expect(registers("work")).toHaveLength(1);
    expect(registers("work")[0].body).toHaveProperty("voipToken");
    // K2: the field on every register (an updated daemon takes it then).
    tauriFetch.mockClear();
    await registerAllSignedIn();
    expect(registers("riley")[0].body).toHaveProperty("voipToken");
  });

  it("any other failure is not retried without it", async () => {
    tauriFetch.mockImplementation(async (url: string) => (url.includes("riley") ? reply(502) : reply()));
    await registerAllSignedIn();
    expect(registers("riley")).toHaveLength(1);
  });
});
