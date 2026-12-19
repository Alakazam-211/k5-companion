// @vitest-environment jsdom
// A password sign-in that names this phone (`login-as-device-v1`, K2
// 0.47.1+): the answer is the phone's own 30-day session. Named only when
// the server says it takes it; a password is never sent twice except after
// a refusal over the device itself; the server stays a password one.
import { beforeEach, describe, expect, it, vi } from "vitest";

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: fetchMock }));
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(async () => {
    throw new Error("no tauri");
  }),
}));
vi.mock("../zen/phoneDevice", () => ({ phoneDevice: async () => ({ id: "install-1", name: "iPhone" }) }));

import {
  commitPasswordSession,
  hasDeviceSession,
  isPairedServer,
  loginAndSaveServer,
  loginToServer,
  signOutServer,
  useServersStore,
  type ServerEntry,
} from "./servers";
import { noteBootStatus, __resetScopesForTests } from "../api/scope";
import { endedSessionCode, endedSessionHint } from "../lib/endedSession";

type Answer = { status: number; body: unknown; headers?: Record<string, string> };
const DEVICE = { id: "install-1", name: "iPhone" };
const NEW_BOOT = { view: "public", phase: "ready", signInFeatures: ["session-end-reason-v1", "login-as-device-v1"] };
const OLD_BOOT = { view: "compat", phase: "ready", version: "0.47.0", features: ["companion-pairing-v1"] };
const DEVICE_ANSWER = {
  ok: true,
  token: "dev-sess",
  username: "ada",
  role: "member",
  expiresAt: "2027-01-16T18:00:00+00:00",
  maxExpiresAt: "2027-06-15T18:00:00+00:00",
  slidingDays: 30,
  maxDays: 180,
  mustChangePassword: false,
  device: { sessionId: "s-1", ...DEVICE },
};
const PLAIN_ANSWER = { token: "plain-sess", username: "ada", expiresAt: "2026-12-25T18:00:00+00:00", mustChangePassword: false };

function reply(a: Answer) {
  const text = typeof a.body === "string" ? a.body : JSON.stringify(a.body);
  return {
    ok: a.status >= 200 && a.status < 300,
    status: a.status,
    headers: { get: (k: string) => a.headers?.[k.toLowerCase()] ?? null },
    text: async () => text,
    json: async () => JSON.parse(text),
  };
}

/** A server: `boot` is its `/boot-status` (null: no answer); `login`
 *  answers each login, else by whether it named a device. */
function box(boot: unknown | null, login?: (body: Record<string, unknown>, n: number) => Answer | Promise<never>) {
  let n = 0;
  fetchMock.mockImplementation(async (url: string, init?: { body?: string }) => {
    const p = new URL(url).pathname;
    if (p === "/boot-status") {
      if (boot === null) throw new Error("Load failed");
      return reply({ status: 200, body: boot });
    }
    if (p === "/cli/auth/login") {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      if (login) return reply(await login(body, ++n));
      return reply({ status: 200, body: body.device ? DEVICE_ANSWER : PLAIN_ANSWER });
    }
    if (p === "/cli/auth/whoami") return reply({ status: 200, body: { username: "ada", role: "member" } });
    return reply({ status: 200, body: { success: true } });
  });
}

const urls = () => fetchMock.mock.calls.map((c) => String(c[0]));
const logins = () =>
  fetchMock.mock.calls.filter(([u]) => String(u).endsWith("/cli/auth/login")).map(([, i]) => JSON.parse(i.body) as Record<string, unknown>);

function entry(over: Partial<ServerEntry>): ServerEntry {
  return { id: "a", nickname: "A", url: "https://alice.k2.dev", username: "ada", rememberPassword: false, ...over };
}
const signIn = (over: Partial<Parameters<typeof loginAndSaveServer>[0]> = {}) =>
  loginAndSaveServer({ nickname: "", url: "alice.k2.dev", username: "ada", password: "pw", rememberPassword: false, ...over });
const saved = (id: string) => useServersStore.getState().servers.find((s) => s.id === id)!;

beforeEach(() => {
  localStorage.clear();
  fetchMock.mockReset();
  __resetScopesForTests();
  useServersStore.setState({ hydrated: true, servers: [], activeServerId: null, tokens: {}, recovery: {} });
});

describe("a server that takes a device login", () => {
  it("hosted: a bare read, then one login through the edge that names this phone", async () => {
    box(NEW_BOOT);
    const r = await signIn();
    expect(r.ok).toBe(true);
    expect(urls()).toEqual([
      "https://alice.k2.dev/boot-status",
      "https://alice.app.k2.dev/cli/auth/login",
      "https://alice.k2.dev/cli/auth/whoami",
    ]);
    expect(fetchMock.mock.calls[0][1].headers).toBeUndefined();
    expect(fetchMock.mock.calls[0][1].credentials).toBe("omit");
    expect(logins()).toEqual([{ username: "ada", password: "pw", device: DEVICE }]);
    // Its own session, and still a password server (its form stays).
    const e = saved(r.ok ? r.id : "");
    expect(e.deviceLogin).toEqual({ maxExpiresAt: "2027-06-15T18:00:00+00:00" });
    expect(isPairedServer(e)).toBe(false);
    expect(hasDeviceSession(e)).toBe(true);
    expect(useServersStore.getState().tokens[e.id]).toBe("dev-sess");
  });

  it("LAN and self-hosted: at the host itself, from the read it already makes", async () => {
    for (const url of ["http://192.168.1.50:60710", "https://box.home.example"]) {
      fetchMock.mockReset();
      box(NEW_BOOT);
      const r = await loginToServer({ url, username: "ada" }, "pw");
      expect(r).toMatchObject({ ok: true, device: { maxExpiresAt: "2027-06-15T18:00:00+00:00" } });
      expect(urls()).toEqual([`${url}/boot-status`, `${url}/cli/auth/login`]);
      expect(logins()[0].device).toEqual(DEVICE);
    }
  });

  it("already known this launch for a saved server: no read first", async () => {
    useServersStore.setState({ servers: [entry({})], tokens: {}, recovery: {} });
    noteBootStatus("a", { view: "full", phase: "ready", features: ["login-as-device-v1"] });
    box(null);
    expect(await signIn()).toEqual({ ok: true, id: "a" });
    expect(urls()[0]).toBe("https://alice.app.k2.dev/cli/auth/login");
    expect(hasDeviceSession(saved("a"))).toBe(true);
  });

  it("a saved server without one gets it at its next sign-in", async () => {
    useServersStore.setState({ servers: [entry({})], tokens: { a: "old" }, recovery: { a: "connected" } });
    expect(hasDeviceSession(saved("a"))).toBe(false);
    box(NEW_BOOT);
    await signIn();
    expect(hasDeviceSession(saved("a"))).toBe(true);
    // Signing in again keeps naming the phone (the server replaces its own).
    await signIn();
    expect(logins().map((b) => b.device)).toEqual([DEVICE, DEVICE]);
  });

  it("a temporary password: the restricted session, nothing saved, as before", async () => {
    box(NEW_BOOT, () => ({ status: 200, body: { ...DEVICE_ANSWER, token: "restricted", mustChangePassword: true } }));
    expect(await signIn()).toMatchObject({ ok: false, mustChange: { token: "restricted" } });
    expect(useServersStore.getState().servers).toEqual([]);
  });

  it("an answer without a device session is a plain one", async () => {
    box(NEW_BOOT, () => ({ status: 200, body: PLAIN_ANSWER }));
    const r = await signIn();
    expect(saved(r.ok ? r.id : "").deviceLogin).toBeUndefined();
  });
});

describe("a server that doesn't, or can't be asked", () => {
  it.each([
    ["an older server", OLD_BOOT],
    ["the key only in `features` of a body with no signInFeatures", { ...OLD_BOOT, features: ["login-as-device-v1"] }],
    ["no answer to the read", null],
  ])("%s: today's login, and it works", async (_what, boot) => {
    box(boot);
    const r = await signIn();
    expect(r.ok).toBe(true);
    expect(logins()).toEqual([{ username: "ada", password: "pw" }]);
    expect(hasDeviceSession(saved(r.ok ? r.id : ""))).toBe(false);
  });

  it("today's login still rides out a dead connection", async () => {
    box(OLD_BOOT, (_b, n) => (n === 1 ? Promise.reject(new Error("Load failed")) : { status: 200, body: PLAIN_ANSWER }));
    expect((await signIn()).ok).toBe(true);
    expect(logins()).toHaveLength(2);
  });
});

describe("when a login that named this phone fails", () => {
  it.each([
    ["400 usage", 400, { ok: false, error: { code: "usage", hint: "device.id" } }],
    ["403 device_pairing_not_from_browser", 403, { ok: false, error: { code: "device_pairing_not_from_browser", hint: "x" } }],
  ])("%s: once more without it, and only once", async (_what, status, body) => {
    box(NEW_BOOT, (b) => (b.device ? { status, body } : { status: 200, body: PLAIN_ANSWER }));
    expect((await signIn()).ok).toBe(true);
    expect(logins()).toEqual([
      { username: "ada", password: "pw", device: DEVICE },
      { username: "ada", password: "pw" },
    ]);
    fetchMock.mockClear();
    box(NEW_BOOT, () => ({ status, body }));
    expect((await signIn()).ok).toBe(false);
    expect(logins()).toHaveLength(2);
    // The second one's lost answer isn't sent again either.
    fetchMock.mockClear();
    box(NEW_BOOT, (b) => (b.device ? { status, body } : Promise.reject(new Error("Load failed"))));
    expect((await signIn()).ok).toBe(false);
    expect(logins()).toHaveLength(2);
  });

  it.each<[string, () => Answer | Promise<never>]>([
    ["a wrong password", () => ({ status: 401, body: { error: "invalid username or password" } })],
    ["a lockout", () => ({ status: 423, body: { error: "Too many tries.", code: "signin_locked", retryAfterSecs: 900 } })],
    ["a rate limit", () => ({ status: 429, body: { error: "rate_limited" }, headers: { "retry-after": "300" } })],
    ["web access off", () => ({ status: 403, body: { error: { code: "WEB_CLIENT_DISABLED", message: "x" } } })],
    ["a 400 that isn't about the device", () => ({ status: 400, body: { error: "bad request" } })],
    ["a server error", () => ({ status: 500, body: { error: "x" } })],
    ["a lost answer", () => Promise.reject(new Error("Load failed"))],
    ["an answer cut short", () => ({ status: 200, body: "{\"tok" })],
  ])("%s: the password goes out once", async (_what, answer) => {
    box(NEW_BOOT, answer);
    expect((await signIn()).ok).toBe(false);
    expect(logins()).toHaveLength(1);
    expect(logins()[0].device).toEqual(DEVICE);
    expect(useServersStore.getState().servers).toEqual([]);
  });
});

describe("one box saved twice", () => {
  const K2 = entry({ id: "k2", deviceLogin: { maxExpiresAt: null } });
  const hold = (over: Partial<ServerEntry> = {}, recovery: "connected" | "signin-required" = "connected") =>
    useServersStore.setState({ servers: [{ ...K2, ...over }], tokens: { k2: "held" }, recovery: { k2: recovery } });

  it.each([
    ["a device login", {}],
    ["a pairing", { deviceLogin: undefined, auth: "paired" as const }],
  ])("the other zone's name holds %s for this login: this one is plain, so neither is signed out", async (_w, over) => {
    hold(over);
    box(NEW_BOOT);
    const r = await signIn({ url: "alice.k5.dev" });
    expect(r.ok).toBe(true);
    expect(logins()).toEqual([{ username: "ada", password: "pw" }]);
    expect(useServersStore.getState().tokens.k2).toBe("held");
    expect(JSON.stringify(fetchMock.mock.calls)).not.toContain("held");
  });

  it("another login, another box, or a session that already ended: this phone is named", async () => {
    box(NEW_BOOT);
    hold({ username: "bob" });
    await loginToServer({ url: "https://alice.k5.dev", username: "ada" }, "pw");
    hold({ url: "https://other.k2.dev" });
    await loginToServer({ url: "https://alice.k5.dev", username: "ada" }, "pw");
    hold({}, "signin-required");
    await loginToServer({ url: "https://alice.k5.dev", username: "ada" }, "pw");
    hold({ deviceLogin: undefined });
    await loginToServer({ url: "https://alice.k5.dev", username: "ada" }, "pw");
    expect(logins().map((b) => b.device)).toEqual([DEVICE, DEVICE, DEVICE, DEVICE]);
  });

  it("the box's own id finds a LAN address of the same box, and tells two boxes apart", async () => {
    hold();
    noteBootStatus("k2", { view: "full", phase: "ready", features: [], serverId: "89abcdef01234567" });
    box({ ...NEW_BOOT, serverId: "89abcdef01234567" });
    await loginToServer({ url: "http://192.168.1.50:60710", username: "ada" }, "pw");
    box({ ...NEW_BOOT, serverId: "0000000000000001" });
    await loginToServer({ url: "https://alice.k5.dev", username: "ada" }, "pw");
    expect(logins().map((b) => b.device)).toEqual([undefined, DEVICE]);
  });

  it("moving a saved server to its other name still names the phone", async () => {
    hold();
    box(NEW_BOOT);
    expect(await signIn({ id: "k2", url: "alice.k5.dev" })).toEqual({ ok: true, id: "k2" });
    expect(logins()[0].device).toEqual(DEVICE);
  });
});

describe("the way back, and signing out", () => {
  it("a paired server signed in to with a password becomes a password one", async () => {
    useServersStore.setState({ servers: [entry({ auth: "paired" })], tokens: { a: "p" }, recovery: { a: "connected" } });
    await commitPasswordSession({ id: "a", nickname: "A", url: "https://alice.k2.dev", username: "ada", token: "t", device: { maxExpiresAt: null } });
    expect(isPairedServer(saved("a"))).toBe(false);
    expect(hasDeviceSession(saved("a"))).toBe(true);
  });

  it("an ended session says sign in again, not pair again; a paired one keeps its words", () => {
    useServersStore.setState({
      servers: [entry({ id: "pw", deviceLogin: { maxExpiresAt: null } }), entry({ id: "pair", url: "https://b.k2.dev", auth: "paired" })],
    });
    const r = { code: "device_session_ended", hint: "pair it again with a new code" };
    expect(endedSessionCode("pw", r.code)).toBe("signin_required");
    expect(endedSessionHint("pw", r)).toBe("This phone was signed out of this server. Sign in again with your password.");
    for (const id of ["pair", "unknown"]) {
      expect(endedSessionCode(id, r.code)).toBe("device_session_ended");
      expect(endedSessionHint(id, r)).toBe(r.hint);
    }
    expect(endedSessionCode("pw", "network")).toBe("network");
    expect(endedSessionHint("pw", { ...r, hint: "keep", reason: "owner_keep_required" })).toBe("keep");
  });

  it("signing out ends the session on the server, with its own token", () => {
    box(NEW_BOOT);
    useServersStore.setState({ servers: [entry({ deviceLogin: { maxExpiresAt: null } })], tokens: { a: "dev-sess" }, recovery: { a: "connected" } });
    signOutServer("a");
    const out = fetchMock.mock.calls.find(([u]) => String(u) === "https://alice.k2.dev/cli/auth/logout");
    expect(out?.[1].headers.Authorization).toBe("Bearer dev-sess");
    expect(useServersStore.getState().tokens.a).toBeUndefined();
  });
});
