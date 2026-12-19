// @vitest-environment jsdom
// Signing in to a partner server (another brand's), ported from the
// desktop app's cross-brand sign-in tests: a server in this build's
// partner list signs in through its own advertised edge, or not at all.
// Hosted zones keep today's path; a host on no list keeps the direct
// sign-in after a /boot-status read. Example zones only (partner.example).
import { beforeEach, describe, expect, it, vi } from "vitest";

const { fetchMock } = vi.hoisted(() => {
  vi.stubEnv("VITE_K2_SERVED_ZONES", "partner.example");
  return { fetchMock: vi.fn() };
});
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: fetchMock }));
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(async () => {
    throw new Error("no tauri");
  }),
}));
vi.mock("../zen/phoneDevice", () => ({ phoneDevice: async () => ({ id: "install-1", name: "iPhone" }) }));

import { loginAndSaveServer, loginToServer, useServersStore, verifyMfaAndSave } from "./servers";
import { PARTNER_ZONES } from "../lib/partnerZones";
import {
  OTHER_BRAND_MESSAGE,
  PARTNER_ADDRESS_ERROR,
  PARTNER_BAD_EDGE_MESSAGE,
  PARTNER_NOT_ENABLED_MESSAGE,
  SIGN_IN_CHECK_UNREACHABLE,
} from "../lib/partnerSignIn";

type Call = [string, Record<string, unknown> | undefined];

function res(status: number, body?: unknown, headers: Record<string, string> = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k: string) => headers[k.toLowerCase()] ?? null },
    text: async () => (body === undefined ? "" : JSON.stringify(body)),
    json: async () => body,
  };
}

const ADVERT = { edge: "acme.app.partner.example", brand: "xy", productName: "Globex Desk" };
const OK_LOGIN = { ok: true, token: "partner-session", username: "ada", expiresAt: "x", mustChangePassword: false };

const calls = (): Call[] => fetchMock.mock.calls as Call[];
const urls = () => calls().map((c) => String(c[0]));
const bodyOf = (c: Call) => JSON.parse(String(c[1]?.body)) as Record<string, unknown>;

/** A partner box: its /boot-status says `boot`; logins answer `login`. */
function partnerBox(boot: unknown, login: () => ReturnType<typeof res> = () => res(200, OK_LOGIN)) {
  fetchMock.mockImplementation(async (url: string) => {
    const p = new URL(url).pathname;
    if (p === "/boot-status") return res(200, boot);
    if (p === "/cli/auth/login") return login();
    if (p === "/cli/auth/whoami") return res(200, { username: "ada", role: "member" });
    return res(404, { error: "not_found" });
  });
}

beforeEach(() => {
  localStorage.clear();
  fetchMock.mockReset();
  useServersStore.setState({ hydrated: true, servers: [], activeServerId: null, tokens: {}, recovery: {} });
});

describe("this test build's partner list", () => {
  it("is the example zone", () => {
    expect(PARTNER_ZONES).toEqual(["partner.example"]);
  });
});

describe("a partner server", () => {
  it("signs in through the advertised edge of the server reached, carrying only the typed login", async () => {
    // Other servers' tokens are on the phone; none of them may travel.
    useServersStore.setState({
      servers: [
        { id: "own", nickname: "", url: "https://acme.k5.dev", username: "ada", rememberPassword: false },
        { id: "lan", nickname: "", url: "http://192.168.1.5:60710", username: "owner", rememberPassword: false },
      ],
      tokens: { own: "hosted-token-acme", lan: "owner-token-lan" },
    });
    partnerBox({ phase: "ready", signIn: ADVERT, signInFeatures: ["session-end-reason-v1"] });
    const r = await loginToServer({ url: "https://acme.partner.example", username: "ada" }, "typed-for-acme");
    expect(r).toEqual({ ok: true, token: "partner-session", mustChangePassword: false });
    expect(urls()).toEqual(["https://acme.partner.example/boot-status", "https://acme.app.partner.example/cli/auth/login"]);
    // The read carries nothing of ours.
    const [, readInit] = calls()[0];
    expect(readInit?.credentials).toBe("omit");
    expect(readInit?.headers).toBeUndefined();
    expect(readInit?.maxRedirections).toBe(0);
    // The login carries the typed login and this app's brand: nothing else.
    const login = calls()[1];
    expect(Object.keys(bodyOf(login)).sort()).toEqual(["app", "password", "username"]);
    expect(bodyOf(login)).toEqual({ username: "ada", password: "typed-for-acme", app: "k5" });
    expect(login[1]?.maxRedirections).toBe(0);
    expect(login[1]?.headers).toEqual({ "Content-Type": "application/json" });
    for (const c of calls()) {
      const all = JSON.stringify(c);
      expect(all).not.toContain("hosted-token-acme");
      expect(all).not.toContain("owner-token-lan");
      expect(all).not.toMatch(/authorization|token=/i);
    }
  });

  it("names this phone only when the server lists login-as-device-v1", async () => {
    partnerBox({ signIn: ADVERT, signInFeatures: ["session-end-reason-v1", "login-as-device-v1"] });
    await loginToServer({ url: "https://acme.partner.example", username: "ada" }, "pw");
    expect(bodyOf(calls()[1])).toEqual({ username: "ada", password: "pw", app: "k5", device: { id: "install-1", name: "iPhone" } });
    fetchMock.mockClear();
    // `features` is not `signInFeatures`.
    partnerBox({ signIn: ADVERT, features: ["login-as-device-v1"] });
    await loginToServer({ url: "https://acme.partner.example", username: "ada" }, "pw");
    expect(bodyOf(calls()[1]).device).toBeUndefined();
  });

  it("sends nothing when the server hasn't turned it on, and says its owner can", async () => {
    partnerBox({ phase: "ready" });
    const r = await loginToServer({ url: "https://acme.partner.example", username: "ada" }, "pw");
    expect(r).toMatchObject({ ok: false, error: PARTNER_NOT_ENABLED_MESSAGE });
    expect(urls()).toEqual(["https://acme.partner.example/boot-status"]);
  });

  it("sends nothing when the server names another server's sign-in or a host off its zone", async () => {
    for (const edge of ["other.app.partner.example", "acme.app.evil.example", "acme.app.partner.example.evil.example", "acme.partner.example"]) {
      fetchMock.mockReset();
      partnerBox({ signIn: { ...ADVERT, edge } });
      const r = await loginToServer({ url: "https://acme.partner.example", username: "ada" }, "pw");
      expect(r, edge).toMatchObject({ ok: false, error: PARTNER_BAD_EDGE_MESSAGE });
      expect(fetchMock, edge).toHaveBeenCalledTimes(1);
    }
  });

  it("sends nothing when /boot-status can't be read or redirects", async () => {
    for (const answer of [() => Promise.reject(new Error("Load failed")), () => Promise.resolve(res(307, {}, { location: "https://evil.example/" }))]) {
      fetchMock.mockReset();
      fetchMock.mockImplementation(answer);
      const r = await loginToServer({ url: "https://acme.partner.example", username: "ada" }, "pw");
      expect(r).toMatchObject({ ok: false, kind: "network", error: SIGN_IN_CHECK_UNREACHABLE });
      expect(urls()).toEqual(["https://acme.partner.example/boot-status"]);
    }
  });

  it("a 403 other_apps_off (turned off meanwhile) reads as not turned on", async () => {
    partnerBox({ signIn: ADVERT }, () => res(403, { error: { code: "other_apps_off", hint: "x" } }));
    const r = await loginToServer({ url: "https://acme.partner.example", username: "ada" }, "pw");
    expect(r).toMatchObject({ ok: false, kind: "forbidden", error: PARTNER_NOT_ENABLED_MESSAGE });
  });

  it("one POST per tap: a lost answer is never sent again", async () => {
    partnerBox({ signIn: ADVERT }, () => {
      throw new Error("Load failed");
    });
    const r = await loginToServer({ url: "https://acme.partner.example", username: "ada" }, "pw");
    expect(r.ok).toBe(false);
    expect(urls().filter((u) => u.endsWith("/cli/auth/login"))).toHaveLength(1);
  });

  it("a name under the partner zone that isn't exact is never sent anything", async () => {
    for (const url of ["https://acme.app.partner.example", "http://acme.partner.example", "https://acme.partner.example:8443", "https://a.b.partner.example"]) {
      const r = await loginToServer({ url, username: "ada" }, "pw");
      expect(r, url).toMatchObject({ ok: false, error: PARTNER_ADDRESS_ERROR });
    }
    expect(fetchMock).not.toHaveBeenCalled();
    const saved = await loginAndSaveServer({ nickname: "", url: "partner.example", username: "ada", password: "pw", rememberPassword: false });
    expect(saved).toEqual({ ok: false, error: PARTNER_ADDRESS_ERROR });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("the session is saved for that server alone, and everything after goes to its own host, never the edge", async () => {
    useServersStore.setState({
      servers: [{ id: "own", nickname: "", url: "https://acme.k5.dev", username: "ada", rememberPassword: false }],
      tokens: { own: "hosted-token-acme" },
    });
    partnerBox({ signIn: ADVERT });
    const r = await loginAndSaveServer({ nickname: "", url: "acme.partner.example", username: "ada", password: "pw", rememberPassword: false });
    expect(r.ok).toBe(true);
    const id = r.ok ? r.id : "";
    expect(id).not.toBe("own");
    const st = useServersStore.getState();
    expect(st.servers.find((s) => s.id === id)?.url).toBe("https://acme.partner.example");
    expect(st.tokens[id]).toBe("partner-session");
    expect(st.tokens.own).toBe("hosted-token-acme");
    // whoami (the first token-bearing request) went to the server's own host.
    const whoami = calls().find((c) => String(c[0]).endsWith("/cli/auth/whoami"));
    expect(String(whoami?.[0])).toBe("https://acme.partner.example/cli/auth/whoami");
    for (const c of calls()) {
      if (String(c[0]).includes("acme.app.partner.example")) expect(JSON.stringify(c)).not.toContain("partner-session");
    }
  });

  it("two-step sign-in: the code goes to the same edge, then the session is saved", async () => {
    partnerBox({ signIn: ADVERT }, () => res(200, { mfaRequired: true, mfaToken: "k2mfa_abc", methods: ["totp", "recovery"] }));
    const first = await loginAndSaveServer({ nickname: "", url: "acme.partner.example", username: "ada", password: "pw", rememberPassword: false });
    expect(first.ok).toBe(false);
    const mfa = !first.ok ? first.mfa : undefined;
    expect(mfa?.challenge.verifyUrl).toBe("https://acme.app.partner.example/cli/auth/mfa/verify");
    expect(useServersStore.getState().servers).toHaveLength(0);

    fetchMock.mockImplementation(async (url: string) => {
      const p = new URL(url).pathname;
      if (p === "/cli/auth/mfa/verify") return res(401, { error: { code: "mfa_wrong_code" } });
      return res(200, { username: "ada", role: "member" });
    });
    const wrong = await verifyMfaAndSave(mfa!, "000000");
    expect(wrong).toMatchObject({ ok: false });
    expect(wrong.ok === false && wrong.restart).toBeFalsy();

    fetchMock.mockImplementation(async (url: string) => {
      const p = new URL(url).pathname;
      if (p === "/cli/auth/mfa/verify") return res(200, { token: "seven-day", username: "ada", mustChangePassword: false });
      return res(200, { username: "ada", role: "member" });
    });
    fetchMock.mockClear();
    const done = await verifyMfaAndSave(mfa!, "123456");
    expect(done.ok).toBe(true);
    expect(String(calls()[0][0])).toBe("https://acme.app.partner.example/cli/auth/mfa/verify");
    expect(bodyOf(calls()[0])).toEqual({ mfaToken: "k2mfa_abc", code: "123456" });
    const id = done.ok ? done.id : "";
    expect(useServersStore.getState().tokens[id]).toBe("seven-day");
  });

  it("a timed-out second step starts again", async () => {
    fetchMock.mockResolvedValue(res(401, { error: { code: "mfa_token_invalid" } }));
    const r = await verifyMfaAndSave(
      { id: null, url: "https://acme.partner.example", username: "ada", nickname: "", challenge: { verifyUrl: "https://acme.app.partner.example/cli/auth/mfa/verify", mfaToken: "k2mfa_x", methods: [] } },
      "1"
    );
    expect(r).toMatchObject({ ok: false, restart: true });
  });

  it("must change password: nothing is saved; the restricted session is held for the server's own host", async () => {
    partnerBox({ signIn: ADVERT }, () => res(200, { token: "restricted", mustChangePassword: true }));
    const r = await loginAndSaveServer({ nickname: "", url: "acme.partner.example", username: "ada", password: "temp", rememberPassword: false });
    expect(r).toMatchObject({ ok: false, mustChange: { url: "https://acme.partner.example", token: "restricted" } });
    expect(useServersStore.getState().servers).toHaveLength(0);
  });
});

describe("a host on no list", () => {
  it("reads /boot-status, then the direct sign-in at the host itself (today's path)", async () => {
    fetchMock.mockImplementation(async (url: string) =>
      new URL(url).pathname === "/boot-status" ? res(200, { phase: "ready" }) : res(200, OK_LOGIN)
    );
    for (const [url, want] of [
      ["https://acme.xpartner.example", "https://acme.xpartner.example/cli/auth/login"],
      ["http://192.168.1.50:60710", "http://192.168.1.50:60710/cli/auth/login"],
    ]) {
      fetchMock.mockClear();
      const r = await loginToServer({ url, username: "ada" }, "pw");
      expect(r.ok, url).toBe(true);
      expect(urls()).toEqual([url + "/boot-status", want]);
      // Today's body: no app, no device.
      expect(Object.keys(bodyOf(calls()[1])).sort()).toEqual(["password", "username"]);
    }
  });

  it("another brand's server we can't check: refused, nothing sent", async () => {
    fetchMock.mockResolvedValue(res(200, { signIn: { edge: "box.app.elsewhere.example", brand: "xy", productName: "Globex" } }));
    const r = await loginToServer({ url: "https://box.elsewhere.example", username: "ada" }, "pw");
    expect(r).toMatchObject({ ok: false, kind: "forbidden", error: OTHER_BRAND_MESSAGE });
    expect(urls()).toEqual(["https://box.elsewhere.example/boot-status"]);
    expect(OTHER_BRAND_MESSAGE).toBe("This app can't sign in to this server's brand.");
  });

  it("unreadable or redirected: fail closed, nothing sent", async () => {
    for (const answer of [() => Promise.reject(new Error("Load failed")), () => Promise.resolve(res(302, {})), () => Promise.resolve(res(503, {}))]) {
      fetchMock.mockReset();
      fetchMock.mockImplementation(answer);
      const r = await loginToServer({ url: "http://192.168.1.50:60710", username: "ada" }, "pw");
      expect(r).toMatchObject({ ok: false, error: SIGN_IN_CHECK_UNREACHABLE });
      expect(urls()).toEqual(["http://192.168.1.50:60710/boot-status"]);
    }
  });
});

describe("hosted zones keep their own rule", () => {
  const HOSTED_BOOT = { phase: "ready", features: ["companion-pairing-v1"] };
  const hostedBox = () =>
    fetchMock.mockImplementation(async (url: string) => res(200, new URL(url).pathname === "/boot-status" ? HOSTED_BOOT : OK_LOGIN));

  it("<label>.k2.dev and <label>.k5.dev each POST once to their own zone's edge, after a bare read", async () => {
    hostedBox();
    expect((await loginToServer({ url: "https://rosa.k2.dev", username: "u" }, "pw-k2")).ok).toBe(true);
    expect((await loginToServer({ url: "https://rosa.k5.dev", username: "u" }, "pw-k5")).ok).toBe(true);
    expect(urls()).toEqual([
      "https://rosa.k2.dev/boot-status",
      "https://rosa.app.k2.dev/cli/auth/login",
      "https://rosa.k5.dev/boot-status",
      "https://rosa.app.k5.dev/cli/auth/login",
    ]);
    // The read carries nothing of ours.
    expect(calls()[0][1]).toEqual({ method: "GET", credentials: "omit", cache: "no-store", maxRedirections: 0 });
    // Today's body for our own servers: no app field.
    expect(Object.keys(bodyOf(calls()[1])).sort()).toEqual(["password", "username"]);
  });

  it("nested hosted names and ports still sign in where they are", async () => {
    hostedBox();
    for (const [url, want] of [
      ["https://a.b.k2.dev", "https://a.b.k2.dev/cli/auth/login"],
      ["https://rosa.k2.dev:8443", "https://rosa.k2.dev:8443/cli/auth/login"],
    ]) {
      fetchMock.mockClear();
      await loginToServer({ url, username: "u" }, "pw");
      expect(urls()).toEqual([`${url}/boot-status`, want]);
    }
  });
});

describe("without the partner list", () => {
  it("a partner host is a host on no list: read first, and its brand's sign-in is refused", async () => {
    vi.resetModules();
    vi.stubEnv("VITE_K2_SERVED_ZONES", "");
    const m = await import("./servers");
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(res(200, { signIn: ADVERT }));
    const r = await m.loginToServer({ url: "https://acme.partner.example", username: "ada" }, "pw");
    expect(r).toMatchObject({ ok: false, error: OTHER_BRAND_MESSAGE });
    expect(urls()).toEqual(["https://acme.partner.example/boot-status"]);
    vi.stubEnv("VITE_K2_SERVED_ZONES", "partner.example");
  });
});
