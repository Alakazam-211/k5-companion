// MA22 / MS33: what may delete a token.
//   - whoami 401, or 403 with the token-gate body, seen TWICE ≥ 1 s apart;
//   - any other 403 (an edge page, role_required) is not proof;
//   - a background caller (socket, pool) never deletes — it only says
//     signin-required;
//   - MS29: an accepted server clears its recovery state and backoff.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: fetchMock }));
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(async () => {
    throw new Error("no tauri");
  }),
}));

import {
  __resetReviveForTests,
  __setDeadRecheckMsForTests,
  isPossibleAuthFailure,
  noteServerAccepted,
  revive,
  reviveBackoffPending,
} from "./revive";
import { useServersStore } from "../stores/servers";
import { scopedFetch } from "../api/scopedFetch";
import type { ServerScope } from "../api/scope";

const res = (status: number, body: unknown) => ({
  status,
  ok: status >= 200 && status < 300,
  text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
});
const GATE = { error: "Invalid or missing auth token" };

beforeEach(() => {
  vi.useFakeTimers();
  fetchMock.mockReset();
  __resetReviveForTests();
  __setDeadRecheckMsForTests(1000);
  useServersStore.setState({
    hydrated: true,
    servers: [
      { id: "a", nickname: "A", url: "https://a.k2.dev", username: "u", rememberPassword: false },
      { id: "b", nickname: "B", url: "https://b.k2.dev", username: "u", rememberPassword: false },
    ],
    activeServerId: "a",
    tokens: { a: "tok-a", b: "tok-b" },
    recovery: { a: "connected", b: "connected" },
  });
});
afterEach(() => {
  __setDeadRecheckMsForTests(null);
  vi.useRealTimers();
});

describe("token deletion (MA22)", () => {
  it("one dead whoami is not enough: a live second look keeps the token", async () => {
    fetchMock.mockResolvedValueOnce(res(403, GATE)).mockResolvedValueOnce(res(200, {}));
    const p = revive({ id: "b" });
    await vi.advanceTimersByTimeAsync(1000);
    expect(await p).toBe("still-valid");
    expect(useServersStore.getState().tokens.b).toBe("tok-b");
  });

  it("dead twice, at least 1 s apart, deletes it (foreground)", async () => {
    fetchMock.mockResolvedValue(res(401, {}));
    const p = revive({ id: "b" });
    await vi.advanceTimersByTimeAsync(999);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(await p).toBe("signin-required");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(useServersStore.getState().tokens.b).toBeUndefined();
    expect(useServersStore.getState().tokens.a).toBe("tok-a");
    expect(useServersStore.getState().recovery.b).toBe("signin-required");
  });

  it("a background caller never deletes, even when dead twice", async () => {
    fetchMock.mockResolvedValue(res(403, GATE));
    const p = revive({ id: "b" }, { background: true });
    await vi.advanceTimersByTimeAsync(1000);
    expect(await p).toBe("signin-required");
    expect(useServersStore.getState().tokens.b).toBe("tok-b");
    expect(useServersStore.getState().recovery.b).toBe("signin-required");
  });

  it("a 403 that is not the daemon's token gate is a blip, never dead", async () => {
    fetchMock.mockResolvedValue(res(403, "<html>Forbidden by the edge</html>"));
    expect(await revive({ id: "b" })).toBe("unreachable");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(useServersStore.getState().tokens.b).toBe("tok-b");
  });

  it("password_change_required is a live token (rotate, never dead)", async () => {
    fetchMock.mockResolvedValue(res(403, { error: { code: "password_change_required" } }));
    expect(await revive({ id: "b" })).toBe("still-valid");
    expect(useServersStore.getState().tokens.b).toBe("tok-b");
  });

  it("a sign-in that lands between the two looks wins", async () => {
    fetchMock.mockResolvedValue(res(401, {}));
    const p = revive({ id: "b" });
    useServersStore.getState().setToken("b", "fresh");
    await vi.advanceTimersByTimeAsync(1000);
    expect(await p).toBe("still-valid");
    expect(useServersStore.getState().tokens.b).toBe("fresh");
  });
});

describe("MS29: clear recovery on accept", () => {
  it("resets that server's recovery and revive backoff only", async () => {
    fetchMock.mockRejectedValue(new Error("offline"));
    expect(await revive({ id: "b" })).toBe("unreachable");
    expect(useServersStore.getState().recovery.b).toBe("reconnecting");
    expect(reviveBackoffPending("b")).toBe(true);
    useServersStore.getState().setRecovery("a", "reconnecting");
    noteServerAccepted("b");
    expect(useServersStore.getState().recovery.b).toBe("connected");
    expect(reviveBackoffPending("b")).toBe(false);
    expect(useServersStore.getState().recovery.a).toBe("reconnecting");
  });
});

describe("a paired server (K2 0.46.4 companion-pairing-v1)", () => {
  const pairB = () =>
    useServersStore.setState((s) => ({
      servers: s.servers.map((x) => (x.id === "b" ? { ...x, auth: "paired" as const } : x)),
    }));

  it("403 device_session_ended twice ends it: Pair again", async () => {
    pairB();
    fetchMock.mockResolvedValue(res(403, { ok: false, error: { code: "device_session_ended" } }));
    const p = revive({ id: "b" });
    await vi.advanceTimersByTimeAsync(1000);
    expect(await p).toBe("signin-required");
    expect(useServersStore.getState().recovery.b).toBe("signin-required");
  });

  it("a 401 is a blip there, never a sign-in", async () => {
    pairB();
    fetchMock.mockResolvedValue(res(401, {}));
    expect(await revive({ id: "b" })).toBe("unreachable");
    expect(useServersStore.getState().tokens.b).toBe("tok-b");
  });
});

describe("a password sign-in that named this phone (login-as-device-v1)", () => {
  beforeEach(() =>
    useServersStore.setState((s) => ({
      servers: s.servers.map((x) => (x.id === "b" ? { ...x, deviceLogin: { maxExpiresAt: null } } : x)),
    }))
  );

  it("ends on 403 device_session_ended, twice; a 401 is a blip", async () => {
    fetchMock.mockResolvedValueOnce(res(401, {}));
    expect(await revive({ id: "b" })).toBe("unreachable");
    __resetReviveForTests();
    fetchMock.mockResolvedValue(res(403, { ok: false, error: { code: "device_session_ended" } }));
    const p = revive({ id: "b" });
    await vi.advanceTimersByTimeAsync(1000);
    expect(await p).toBe("signin-required");
    expect(useServersStore.getState().tokens.b).toBeUndefined();
  });

  it("a sign-in that lands during the second look keeps its new session", async () => {
    const ended = res(403, { ok: false, error: { code: "device_session_ended" } });
    fetchMock.mockResolvedValueOnce(ended).mockImplementationOnce(async () => {
      useServersStore.getState().setToken("b", "fresh");
      return ended;
    });
    const p = revive({ id: "b" });
    await vi.advanceTimersByTimeAsync(1000);
    expect(await p).toBe("still-valid");
    expect(useServersStore.getState().tokens.b).toBe("fresh");
    expect(useServersStore.getState().recovery.b).toBe("connected");
  });
});

describe("a phone the owner must keep (K2 0.46.19 owner_keep_required)", () => {
  const pairB = () =>
    useServersStore.setState((s) => ({
      servers: s.servers.map((x) => (x.id === "b" ? { ...x, auth: "paired" as const } : x)),
    }));
  const KEEP = {
    ok: false,
    code: "device_session_ended",
    details: { reason: "owner_keep_required" },
    error: { code: "device_session_ended", hint: "keep", details: { reason: "owner_keep_required" } },
  };
  const ENDED = { ok: false, error: { code: "device_session_ended", hint: "pair again" } };
  const scopeB = {
    id: "b",
    httpBase: () => "https://b.k2.dev",
    token: () => "tok-b",
    username: () => "u",
  } as unknown as ServerScope;

  it("is not an auth failure; a plain device_session_ended still is", () => {
    expect(isPossibleAuthFailure(403, JSON.stringify(KEEP))).toBe(false);
    expect(isPossibleAuthFailure(403, JSON.stringify(ENDED))).toBe(true);
  });

  it("a route's keep 403 never probes or revives: token and state stand", async () => {
    vi.useRealTimers();
    pairB();
    fetchMock.mockResolvedValue(res(403, KEEP));
    const out = await scopedFetch(scopeB, "/cli/home-chat/status");
    expect(out.status).toBe(403);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(useServersStore.getState().tokens.b).toBe("tok-b");
    expect(useServersStore.getState().recovery.b).toBe("connected");
  });

  it("a plain device_session_ended on a route still goes to the whoami probe", async () => {
    vi.useRealTimers();
    pairB();
    fetchMock.mockResolvedValueOnce(res(403, ENDED)).mockResolvedValue(res(200, { username: "u" }));
    await scopedFetch(scopeB, "/cli/home-chat/status");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[1][0])).toContain("/cli/auth/whoami");
    expect(useServersStore.getState().tokens.b).toBe("tok-b");
  });

  it("a revive while whoami answers alive keeps the token and the server connected", async () => {
    pairB();
    fetchMock.mockResolvedValue(res(200, { username: "u" }));
    expect(await revive({ id: "b" })).toBe("still-valid");
    expect(useServersStore.getState().tokens.b).toBe("tok-b");
    expect(useServersStore.getState().recovery.b).toBe("connected");
  });

  it("even a whoami answering the keep 403 is never dead (foreground: nothing dropped)", async () => {
    pairB();
    fetchMock.mockResolvedValue(res(403, KEEP));
    expect(await revive({ id: "b" })).toBe("unreachable");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(useServersStore.getState().tokens.b).toBe("tok-b");
    expect(useServersStore.getState().recovery.b).not.toBe("signin-required");
  });
});
