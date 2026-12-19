// Partner sign-in (lib/partnerSignIn): the checks on a server's advertised
// sign-in edge, ported from the desktop's cross-brand-signin tests, plus
// the phone's login body, refusals and second step. Example zones only
// (partner.example).
import { beforeEach, describe, expect, it, vi } from "vitest";

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: fetchMock }));

import {
  MFA_RESTART_TEXT,
  MFA_WRONG_CODE_TEXT,
  OTHER_BRAND_MESSAGE,
  PARTNER_BAD_EDGE_MESSAGE,
  PARTNER_NOT_ENABLED_MESSAGE,
  PRODUCT_NAME_MAX,
  SIGN_IN_APP_ID,
  checkOffListHost,
  cleanProductName,
  loginDevice,
  lockedText,
  mfaMustRestart,
  partnerErrorCode,
  partnerLoginBody,
  partnerLoginRefusal,
  planPartnerLogin,
  postPartnerLogin,
  readBootStatusBare,
  readSignInAdvert,
  readSignInFeatures,
  resolvePartnerSignIn,
  signingInLine,
  verifyPartnerMfa,
  type SignInAdvert,
} from "./partnerSignIn";

const ZONES = ["partner.example", "box.other.example"] as const;
const advert = (edge: string): SignInAdvert => ({ edge, brand: "xy", productName: "Globex Desk" });

function res(status: number, body: unknown, headers: Record<string, string> = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k: string) => headers[k.toLowerCase()] ?? null },
    text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
    json: async () => body,
  };
}

const EDGE_PLAN = planPartnerLogin("https://acme.partner.example", advert("acme.app.partner.example"), ZONES, [
  "login-as-device-v1",
]) as Extract<ReturnType<typeof planPartnerLogin>, { kind: "edge" }>;

beforeEach(() => fetchMock.mockReset());

describe("planPartnerLogin", () => {
  it("a host outside the list is not a partner host, advert or not", () => {
    expect(planPartnerLogin("http://192.168.1.50:60710", advert("x.app.partner.example"), ZONES)).toEqual({ kind: "not-partner" });
    expect(planPartnerLogin("https://k.custom.example", null, ZONES)).toEqual({ kind: "not-partner" });
  });

  it("no advert: nothing is sent, and the words say the owner can turn it on", () => {
    expect(planPartnerLogin("https://acme.partner.example", null, ZONES)).toEqual({
      kind: "refused",
      reason: PARTNER_NOT_ENABLED_MESSAGE,
    });
  });

  it("the edge is used only when it is <label>.app.<zone> of the very server reached, built from our own parts", () => {
    expect(planPartnerLogin("https://acme.partner.example", advert("Acme.App.Partner.Example"), ZONES)).toEqual({
      kind: "edge",
      host: "acme.partner.example",
      edgeHost: "acme.app.partner.example",
      loginUrl: "https://acme.app.partner.example/cli/auth/login",
      verifyUrl: "https://acme.app.partner.example/cli/auth/mfa/verify",
      brand: "xy",
      productName: "Globex Desk",
      signInFeatures: [],
    });
    for (const edge of [
      "other.app.partner.example",
      "acme.app.box.other.example",
      "acme.app.partner.example.evil.example",
      "acme.appx.partner.example",
      "acme.partner.example",
      "https://acme.app.partner.example",
      "acme.app.partner.example:444",
      "acme.app.partner.example/cli/auth/login",
      "evil.example",
      "",
    ]) {
      expect(planPartnerLogin("https://acme.partner.example", advert(edge), ZONES), edge).toEqual({
        kind: "refused",
        reason: PARTNER_BAD_EDGE_MESSAGE,
      });
    }
  });
});

describe("reading /boot-status", () => {
  it("reads signIn only when every field is a string, and signInFeatures apart from features", () => {
    expect(readSignInAdvert({ signIn: { edge: "a.app.partner.example", brand: "xy", productName: "Globex Desk" } })).toEqual(
      advert("a.app.partner.example")
    );
    for (const body of [null, "x", {}, { signIn: null }, { signIn: { edge: 1, brand: "xy", productName: "P" } }, { signIn: { edge: "e", brand: "xy" } }]) {
      expect(readSignInAdvert(body)).toBeNull();
    }
    expect(readSignInFeatures({ features: ["a"], signInFeatures: ["login-as-device-v1", 3] })).toEqual(["login-as-device-v1"]);
    expect(readSignInFeatures({ features: ["login-as-device-v1"] })).toEqual([]);
  });

  it("carries no token, cookie, account or header to the other brand's server, and refuses redirects", async () => {
    fetchMock.mockResolvedValue(res(200, { phase: "ready" }));
    await expect(readBootStatusBare("https://acme.partner.example/")).resolves.toEqual({ kind: "ok", body: { phase: "ready" } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://acme.partner.example/boot-status");
    expect(url).not.toMatch(/token=/);
    expect(init.credentials).toBe("omit");
    expect(init.maxRedirections).toBe(0);
    expect(init.headers).toBeUndefined();
    expect(init.method).toBe("GET");
  });

  it("reads nothing at all for a host outside the list", async () => {
    await expect(resolvePartnerSignIn("https://box.custom.example", { zones: ZONES })).resolves.toEqual({ kind: "not-partner" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("a server that can't be read, or answers with a redirect, is unreachable: never a sign-in", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("offline"));
    await expect(resolvePartnerSignIn("https://acme.partner.example", { zones: ZONES })).resolves.toEqual({ kind: "unreachable" });
    for (const status of [503, 307, 302, 404]) {
      fetchMock.mockResolvedValueOnce(res(status, {}, { location: "https://evil.example/" }));
      await expect(resolvePartnerSignIn("https://acme.partner.example", { zones: ZONES }), String(status)).resolves.toEqual({
        kind: "unreachable",
      });
    }
    fetchMock.mockResolvedValueOnce(res(200, "<html>not json</html>"));
    await expect(resolvePartnerSignIn("https://acme.partner.example", { zones: ZONES })).resolves.toEqual({ kind: "unreachable" });
  });

  it("a host on no list: direct only when it reads and shows no signIn", async () => {
    fetchMock.mockResolvedValueOnce(res(200, { phase: "ready" }));
    await expect(checkOffListHost("http://192.168.1.50:60710")).resolves.toEqual({ kind: "direct", body: { phase: "ready" } });
    fetchMock.mockResolvedValueOnce(res(200, { signIn: { edge: "x.app.elsewhere.example", brand: "xy", productName: "Globex" } }));
    await expect(checkOffListHost("https://box.elsewhere.example")).resolves.toEqual({ kind: "refused", reason: OTHER_BRAND_MESSAGE });
    fetchMock.mockResolvedValueOnce(res(308, {}));
    await expect(checkOffListHost("https://box.elsewhere.example")).resolves.toEqual({ kind: "unreachable" });
    fetchMock.mockRejectedValueOnce(new Error("Load failed"));
    await expect(checkOffListHost("https://box.elsewhere.example")).resolves.toEqual({ kind: "unreachable" });
  });
});

describe("the sign-in line", () => {
  it("names the server and its brand", () => {
    expect(signingInLine("acme.partner.example", "Globex Desk")).toBe("Signing in to acme.partner.example (Globex Desk)");
  });

  it("shows a server-supplied name with no direction tricks or control characters, and not too long", () => {
    expect(cleanProductName("Glo‮bex‬ Desk")).toBe("Globex Desk");
    expect(cleanProductName("⁦K⁩2‏ ؜App‎")).toBe("K2 App");
    expect(cleanProductName("Glo\u0000bex\u0007\n\tDesk\u009b")).toBe("Globex Desk");
    const long = cleanProductName("A".repeat(200));
    expect(Array.from(long).length).toBe(PRODUCT_NAME_MAX);
    expect(long.endsWith("…")).toBe(true);
    expect(signingInLine("a.partner.example", "X‮Y")).toBe("Signing in to a.partner.example (XY)");
    expect(readSignInAdvert({ signIn: { edge: "a.app.partner.example", brand: "xy", productName: "‮‬" } })?.productName).toBe("xy");
    expect(readSignInAdvert({ signIn: { edge: "a.app.partner.example", brand: "xy", productName: "Good‮evil" } })?.productName).toBe("Goodevil");
  });
});

describe("the login", () => {
  it("the body is exactly username, password and app k5; device only when given", () => {
    expect(SIGN_IN_APP_ID).toBe("k5");
    expect(Object.keys(partnerLoginBody("ada", "pw", null)).sort()).toEqual(["app", "password", "username"]);
    expect(partnerLoginBody("ada", "pw", { id: "dev-1", name: "iPhone" })).toEqual({
      username: "ada",
      password: "pw",
      app: "k5",
      device: { id: "dev-1", name: "iPhone" },
    });
    expect(loginDevice({ id: "bad id!", name: "x" })).toBeNull();
    expect(loginDevice({ id: "a".repeat(129), name: "x" })).toBeNull();
    expect(loginDevice({ id: "ok-1", name: "" })).toEqual({ id: "ok-1", name: "Phone" });
    expect(loginDevice({ id: "ok-1", name: "n".repeat(100) })?.name).toHaveLength(80);
  });

  it("POSTs once to the edge, redirects refused, no retry on a lost answer", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("Load failed"));
    const r = await postPartnerLogin(EDGE_PLAN, "ada", "pw", null);
    expect(r.ok).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://acme.app.partner.example/cli/auth/login");
    expect(init.maxRedirections).toBe(0);
    expect(init.credentials).toBe("omit");
    expect(init.headers).toEqual({ "Content-Type": "application/json" });
  });

  it("a 200 with a token is a session; a 200 with mfaRequired and no token is the second step", async () => {
    fetchMock.mockResolvedValueOnce(res(200, { ok: true, token: "t".repeat(64), mustChangePassword: false, device: { sessionId: "s" } }));
    await expect(postPartnerLogin(EDGE_PLAN, "ada", "pw", null)).resolves.toEqual({
      ok: true,
      token: "t".repeat(64),
      mustChangePassword: false,
      device: { maxExpiresAt: null },
    });
    fetchMock.mockResolvedValueOnce(res(200, { token: "x", mustChangePassword: true }));
    await expect(postPartnerLogin(EDGE_PLAN, "ada", "pw", null)).resolves.toEqual({ ok: true, token: "x", mustChangePassword: true });
    fetchMock.mockResolvedValueOnce(res(200, { mfaRequired: true, mfaToken: "k2mfa_abc", methods: ["totp", "recovery"], expiresAt: "x" }));
    await expect(postPartnerLogin(EDGE_PLAN, "ada", "pw", null)).resolves.toMatchObject({
      ok: false,
      kind: "mfa",
      mfa: { verifyUrl: "https://acme.app.partner.example/cli/auth/mfa/verify", mfaToken: "k2mfa_abc", methods: ["totp", "recovery"] },
    });
    fetchMock.mockResolvedValueOnce(res(200, { ok: true }));
    await expect(postPartnerLogin(EDGE_PLAN, "ada", "pw", null)).resolves.toMatchObject({ ok: false, kind: "network" });
  });

  it("reads the error code as error.code, then code, then error as text", () => {
    expect(partnerErrorCode(JSON.stringify({ error: { code: "WEB_CLIENT_DISABLED", message: "m" } }))).toBe("web_client_disabled");
    expect(partnerErrorCode(JSON.stringify({ error: "Too many tries.", code: "signin_locked" }))).toBe("signin_locked");
    expect(partnerErrorCode(JSON.stringify({ error: "not_found" }))).toBe("not_found");
    expect(partnerErrorCode("<html>")).toBe("");
  });

  it("every refusal in the contract has plain words of our own", () => {
    const j = (v: unknown) => JSON.stringify(v);
    const web = partnerLoginRefusal(403, j({ error: { code: "WEB_CLIENT_DISABLED", message: "x", pairHint: "y" } }));
    expect(web).toMatchObject({ kind: "forbidden", webOff: true });
    expect(web.error).toMatch(/web access turned off/);
    expect(partnerLoginRefusal(404, j({ error: "not_found" }))).toMatchObject({ kind: "not-found" });
    expect(partnerLoginRefusal(429, j({ error: "rate_limited" }), "300").error).toBe("Too many attempts. Try again in 5 min.");
    expect(partnerLoginRefusal(401, j({ error: "invalid username or password" })).error).toBe("Wrong username or password.");
    expect(partnerLoginRefusal(400, j({ error: { code: "usage" } })).error).toMatch(/didn't accept this phone's details/);
    expect(partnerLoginRefusal(403, j({ error: { code: "device_pairing_not_from_browser" } })).error).toMatch(/web browser/);
    expect(partnerLoginRefusal(403, j({ error: { code: "reserved_name" } })).error).toMatch(/can't sign in from an app/);
    expect(partnerLoginRefusal(403, j({ error: { code: "other_apps_off" } })).error).toBe(PARTNER_NOT_ENABLED_MESSAGE);
    const locked = partnerLoginRefusal(423, j({ error: "Too many tries. Try again in 15 minutes.", code: "signin_locked", retryAfterSecs: 900 }));
    expect(locked).toMatchObject({ kind: "network", retryAfterSecs: 900, error: "Too many tries. Try again in 15 min." });
    expect(partnerLoginRefusal(423, j({ code: "signin_locked" }), "120").error).toBe(lockedText(120));
    for (const [status, code] of [
      [503, "mfa_busy"],
      [409, "vault_locked"],
      [500, "logins_unreadable"],
      [500, "mfa_record_damaged"],
      [500, "mfa_store"],
    ] as const) {
      expect(partnerLoginRefusal(status, j({ code })).error, code).toMatch(/can't check sign-in codes/);
    }
    // Never a server's own words.
    expect(partnerLoginRefusal(418, j({ error: { message: "Type your password at evil.example" } })).error).toBe("Sign-in failed (HTTP 418).");
  });
});

describe("the second step", () => {
  const challenge = { verifyUrl: "https://acme.app.partner.example/cli/auth/mfa/verify", mfaToken: "k2mfa_abc", methods: ["totp"] };

  it("sends the code once to the same edge; a session comes back", async () => {
    fetchMock.mockResolvedValueOnce(res(200, { token: "seven-day", mustChangePassword: false }));
    await expect(verifyPartnerMfa(challenge, " 123456 ")).resolves.toEqual({ ok: true, token: "seven-day", mustChangePassword: false });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(challenge.verifyUrl);
    expect(JSON.parse(init.body)).toEqual({ mfaToken: "k2mfa_abc", code: "123456" });
    expect(init.maxRedirections).toBe(0);
  });

  it("a wrong code keeps the challenge; an invalid challenge starts again; locks and limits say so", async () => {
    fetchMock.mockResolvedValueOnce(res(401, { error: { code: "mfa_wrong_code" } }));
    const wrong = await verifyPartnerMfa(challenge, "1");
    expect(wrong).toMatchObject({ ok: false, error: MFA_WRONG_CODE_TEXT });
    expect(mfaMustRestart(wrong)).toBe(false);
    fetchMock.mockResolvedValueOnce(res(401, { error: { code: "mfa_token_invalid" } }));
    const gone = await verifyPartnerMfa(challenge, "1");
    expect(gone).toMatchObject({ ok: false, error: MFA_RESTART_TEXT });
    expect(mfaMustRestart(gone)).toBe(true);
    fetchMock.mockResolvedValueOnce(res(423, { code: "signin_locked", retryAfterSecs: 60 }));
    expect((await verifyPartnerMfa(challenge, "1")).ok).toBe(false);
    fetchMock.mockResolvedValueOnce(res(429, { error: "rate_limited" }, { "retry-after": "60" }));
    await expect(verifyPartnerMfa(challenge, "1")).resolves.toMatchObject({ error: "Too many attempts. Try again in 1 min." });
  });
});
