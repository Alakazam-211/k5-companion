import { describe, expect, it, vi } from "vitest";

const { fetchMock, scoped } = vi.hoisted(() => ({ fetchMock: vi.fn(), scoped: vi.fn() }));
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: fetchMock }));
vi.mock("./scopedFetch", () => ({ scopedFetch: (...a: unknown[]) => scoped(...a) }));


import {
  checkPairCode,
  isDeviceSessionEnded,
  isHostedServer,
  normalizePairCode,
  pairDevice,
  pairErrorCode,
  pairUrlFor,
  parsePairText,
  phoneName,
  requestPairCode,
} from "./pairing";
import { TEMP_PASSWORD_HELP } from "../lib/tempPassword";

const CODE = "K2P-ABCDE-FGH12-34567-89XYZ";

describe("pairing codes and links", () => {
  it("normalizes a code: any case, dashes and spaces optional, prefix optional", () => {
    expect(normalizePairCode(CODE)).toBe(CODE);
    expect(normalizePairCode("k2pabcdefgh1234567 89xyz")).toBe(CODE);
    expect(normalizePairCode("abcde-fgh12-34567-89xyz")).toBe(CODE);
    expect(normalizePairCode("K2P-ABCDE")).toBeNull();
    expect(normalizePairCode("K2P-ABCDE-FGH12-34567-89XY!")).toBeNull();
  });

  it("reads the QR link, the /pair page's app link, and a bare code", () => {
    expect(parsePairText(`https://riley.k2.dev/pair#${CODE}`)).toEqual({ serverUrl: "https://riley.k2.dev", code: CODE });
    expect(parsePairText(`https://riley.app.k2.dev/pair/#${CODE.toLowerCase()}`)).toEqual({ serverUrl: "https://riley.k2.dev", code: CODE });
    expect(parsePairText(`k2companion://pair?server=riley.k2.dev#${CODE}`)).toEqual({ serverUrl: "https://riley.k2.dev", code: CODE });
    expect(parsePairText(`  ${CODE}  `)).toEqual({ serverUrl: null, code: CODE });
  });

  it("refuses links without a code, other paths, and odd hosts", () => {
    expect(parsePairText("https://riley.k2.dev/pair")).toBeNull();
    expect(parsePairText(`https://riley.k2.dev/login#${CODE}`)).toBeNull();
    expect(parsePairText(`k2companion://pair?server=evil host#${CODE}`)).toEqual({ serverUrl: null, code: CODE });
    expect(parsePairText("hello")).toBeNull();
  });

  it("pairs through the edge for a hosted apex, else the server itself", () => {
    expect(pairUrlFor("https://riley.k2.dev/")).toBe("https://riley.app.k2.dev/cli/auth/device/pair");
    expect(pairUrlFor("http://192.168.1.50:60710")).toBe("http://192.168.1.50:60710/cli/auth/device/pair");
    expect(pairUrlFor("https://riley.k2.dev", "/cli/auth/device/pair/check")).toBe(
      "https://riley.app.k2.dev/cli/auth/device/pair/check"
    );
  });

  it("warns on hosts outside k2.dev", () => {
    expect(isHostedServer("https://riley.k2.dev")).toBe(true);
    expect(isHostedServer("https://k2.dev.evil.com")).toBe(false);
    expect(isHostedServer("http://192.168.1.50:60710")).toBe(false);
    expect(isHostedServer("not a url")).toBe(false);
  });

  it("names the phone for the device list", () => {
    expect(phoneName("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)")).toBe("iPhone");
    expect(phoneName("Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)")).toBe("iPad");
    expect(phoneName("Mozilla/5.0 (Linux; Android 15)")).toBe("Android phone");
  });

  it("reads error codes in both shapes", () => {
    expect(pairErrorCode('{"ok":false,"error":{"code":"pair_code_invalid","hint":"…"}}')).toBe("pair_code_invalid");
    expect(pairErrorCode('{"error":"device_session_ended"}')).toBe("device_session_ended");
    expect(pairErrorCode("<html>")).toBe("");
  });

  it("an ended device session is a 403 device_session_ended, nothing else", () => {
    expect(isDeviceSessionEnded(403, JSON.stringify({ error: "device_session_ended" }))).toBe(true);
    expect(isDeviceSessionEnded(403, JSON.stringify({ ok: false, error: { code: "device_session_ended" } }))).toBe(true);
    expect(isDeviceSessionEnded(401, "device_session_ended")).toBe(false);
    expect(isDeviceSessionEnded(403, JSON.stringify({ error: "password_change_required" }))).toBe(false);
  });

  it("a phone the owner must keep (K2 0.46.19) has not ended", () => {
    const keep = { ok: false, error: { code: "device_session_ended", hint: "h", details: { reason: "owner_keep_required" } } };
    expect(isDeviceSessionEnded(403, JSON.stringify(keep))).toBe(false);
  });
});

function res(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, text: async () => (typeof body === "string" ? body : JSON.stringify(body)) };
}

// What the k2.dev edge sends for an address with no live tunnel.
const EDGE_404 = "<!DOCTYPE html>\n<html>\n<head>\n<title>Not Found</title>";

describe("pairing requests (final contract, K2 m_5ClOC889BH)", () => {
  it("check: who the code pairs as, without using it", async () => {
    fetchMock.mockReset();
    fetchMock.mockResolvedValueOnce(res(200, { ok: true, user: "riley", host: "riley.k2.dev", expiresInSecs: 540 }));
    expect(await checkPairCode("https://riley.k2.dev", CODE)).toEqual({
      ok: true,
      user: "riley",
      host: "riley.k2.dev",
      expiresInSecs: 540,
    });
    expect(fetchMock.mock.calls[0][0]).toBe("https://riley.app.k2.dev/cli/auth/device/pair/check");
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ code: CODE });
    // Never follows a redirect (a 307/308 would resend the code).
    expect(fetchMock.mock.calls[0][1].maxRedirections).toBe(0);

    fetchMock.mockResolvedValueOnce(res(401, { ok: false, error: { code: "pair_code_invalid" } }));
    expect(await checkPairCode("https://riley.k2.dev", CODE)).toMatchObject({ ok: false, kind: "code" });
    fetchMock.mockResolvedValueOnce(res(404, {}));
    expect(await checkPairCode("https://riley.k2.dev", CODE)).toMatchObject({ ok: false, kind: "unchecked" });
  });

  it("a k5.dev address with no answer or a 503: the k5.dev words and the k2.dev address", async () => {
    const words = "Can't reach this server at its k5.dev address. It may be offline or not on K5 yet. Try alice.k2.dev.";
    fetchMock.mockReset();
    fetchMock.mockRejectedValueOnce(new Error("TLS handshake failed"));
    expect(await checkPairCode("https://alice.k5.dev", CODE)).toEqual({
      ok: false,
      kind: "network",
      error: words,
      k2Host: "alice.k2.dev",
    });
    fetchMock.mockResolvedValueOnce(res(503, "Service Unavailable"));
    expect(await pairDevice("https://alice.k5.dev", CODE, { id: "d", name: "iPhone" })).toEqual({
      ok: false,
      kind: "network",
      error: words,
      k2Host: "alice.k2.dev",
    });
    // Only the k5.dev name: a k2.dev 503 or failure keeps today's words.
    fetchMock.mockResolvedValueOnce(res(503, "Service Unavailable"));
    expect(await checkPairCode("https://alice.k2.dev", CODE)).toEqual({
      ok: false,
      kind: "network",
      error: "Could not check the code (HTTP 503)",
    });
    fetchMock.mockRejectedValueOnce(new Error("TLS handshake failed"));
    expect(await pairDevice("https://alice.k2.dev", CODE, { id: "d", name: "iPhone" })).toEqual({
      ok: false,
      kind: "network",
      error: "Could not connect: TLS handshake failed",
    });
    // A wrong code on the k5.dev name is still a wrong code.
    fetchMock.mockResolvedValueOnce(res(401, { ok: false, error: { code: "pair_code_invalid" } }));
    expect(await checkPairCode("https://alice.k5.dev", CODE)).toMatchObject({ ok: false, kind: "code" });
  });

  it("an address the edge doesn't know is unreachable, not an old server", async () => {
    fetchMock.mockReset();
    fetchMock.mockResolvedValueOnce(res(404, EDGE_404));
    expect(await checkPairCode("https://zulu-1.k2.dev", CODE)).toEqual({
      ok: false,
      kind: "network",
      error: "Couldn't reach zulu-1.k2.dev. Make sure K5 is open on that computer and online, then try again.",
    });
    fetchMock.mockResolvedValueOnce(res(404, EDGE_404));
    expect(await pairDevice("https://zulu-1.k2.dev", CODE, { id: "d", name: "iPhone" })).toMatchObject({
      ok: false,
      kind: "network",
      error: expect.stringContaining("Couldn't reach zulu-1.k2.dev"),
    });
  });

  it("pair: a daemon without the route is an old server", async () => {
    fetchMock.mockReset();
    fetchMock.mockResolvedValueOnce(res(404, { error: "not found" }));
    expect(await pairDevice("https://riley.k2.dev", CODE, { id: "d", name: "iPhone" })).toMatchObject({
      ok: false,
      kind: "refused",
      error: "This server can't pair phones yet. It needs K2 0.46.4 or newer.",
    });
    fetchMock.mockResolvedValueOnce(res(403, { error: "Invalid or missing auth token" }));
    expect(await pairDevice("https://riley.k2.dev", CODE, { id: "d", name: "iPhone" })).toMatchObject({
      ok: false,
      kind: "refused",
      error: expect.stringContaining("0.46.4 or newer"),
    });
  });

  it("check and pair: a login with a temporary password is must-change (409)", async () => {
    fetchMock.mockReset();
    const refusal = {
      ok: false,
      error: { code: "password_change_required", hint: "that login must change its password before a phone can be paired to it" },
    };
    fetchMock.mockResolvedValueOnce(res(409, refusal));
    expect(await checkPairCode("https://riley.k2.dev", CODE)).toMatchObject({ ok: false, kind: "must-change" });
    fetchMock.mockResolvedValueOnce(res(409, refusal));
    expect(await pairDevice("https://riley.k2.dev", CODE, { id: "d", name: "iPhone" })).toMatchObject({
      ok: false,
      kind: "must-change",
    });
    // Another 409 is not must-change.
    fetchMock.mockResolvedValueOnce(res(409, { ok: false, error: { code: "owner_login_not_linked", hint: "x" } }));
    expect(await pairDevice("https://riley.k2.dev", CODE, { id: "d", name: "iPhone" })).toMatchObject({ kind: "network" });
  });

  it("an older 409 names no login or ticket route", async () => {
    fetchMock.mockReset();
    fetchMock.mockResolvedValueOnce(res(409, { ok: false, error: { code: "password_change_required", hint: "x" } }));
    const r = await checkPairCode("https://riley.k2.dev", CODE);
    expect(r).toMatchObject({ kind: "must-change" });
    expect(r).not.toHaveProperty("user");
    expect(r).not.toHaveProperty("ticketPath");
  });

  it("K2 0.46.16's 409 names the login and the ticket route (check and pair)", async () => {
    fetchMock.mockReset();
    const refusal = {
      ok: false,
      error: { code: "password_change_required", user: "ada", ticketPath: "/cli/auth/device/password-ticket" },
    };
    fetchMock.mockResolvedValueOnce(res(409, refusal));
    expect(await checkPairCode("https://riley.k2.dev", CODE)).toMatchObject({
      ok: false,
      kind: "must-change",
      user: "ada",
      ticketPath: "/cli/auth/device/password-ticket",
    });
    fetchMock.mockResolvedValueOnce(res(409, refusal));
    expect(await pairDevice("https://riley.k2.dev", CODE, { id: "d", name: "iPhone" })).toMatchObject({
      kind: "must-change",
      user: "ada",
      ticketPath: "/cli/auth/device/password-ticket",
    });
    // A ticketPath that isn't a plain /cli/ path on the same server is dropped.
    fetchMock.mockResolvedValueOnce(
      res(409, { ok: false, error: { code: "password_change_required", user: "ada", ticketPath: "https://evil.example/x" } })
    );
    const r = await checkPairCode("https://riley.k2.dev", CODE);
    expect(r).toMatchObject({ user: "ada" });
    expect(r).not.toHaveProperty("ticketPath");
  });

  it("pair: 0.46.6's serverName names the computer", async () => {
    fetchMock.mockReset();
    fetchMock.mockResolvedValueOnce(
      res(200, { ok: true, token: "f".repeat(64), username: "riley", serverName: " Riley's MacBook Pro ", device: { sessionId: "s-1" } })
    );
    const r = await pairDevice("https://riley.k2.dev", CODE, { id: "dev-1", name: "iPhone" });
    expect(r).toMatchObject({ ok: true, serverName: "Riley's MacBook Pro" });
  });

  it("pair: the device body, the session back", async () => {
    fetchMock.mockReset();
    fetchMock.mockResolvedValueOnce(
      res(200, {
        ok: true,
        token: "f".repeat(64),
        username: "riley",
        role: "admin",
        expiresAt: "2026-11-23T00:00:00Z",
        maxExpiresAt: "2027-04-22T00:00:00Z",
        slidingDays: 30,
        maxDays: 180,
        mustChangePassword: false,
        device: { sessionId: "s-1", id: "dev-1", name: "iPhone" },
      })
    );
    const r = await pairDevice("https://riley.k2.dev", CODE, { id: "dev-1", name: "iPhone" });
    expect(r).toMatchObject({ ok: true, username: "riley", role: "admin", sessionId: "s-1", maxExpiresAt: "2027-04-22T00:00:00Z" });
    // Before 0.46.6 there is no serverName.
    expect(r).toMatchObject({ serverName: null });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ code: CODE, device: { id: "dev-1", name: "iPhone" } });
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBeUndefined();
    expect(fetchMock.mock.calls[0][1].maxRedirections).toBe(0);

    fetchMock.mockResolvedValueOnce(res(401, { ok: false, error: { code: "pair_code_invalid" } }));
    expect(await pairDevice("https://riley.k2.dev", CODE, { id: "d", name: "iPhone" })).toMatchObject({ ok: false, kind: "code" });
    fetchMock.mockResolvedValueOnce(res(429, { ok: false, error: { code: "rate_limited" } }));
    expect(await pairDevice("https://riley.k2.dev", CODE, { id: "d", name: "iPhone" })).toMatchObject({ ok: false, kind: "refused" });
  });

  it("pair-code: the password once, on the server's own host", async () => {
    scoped.mockReset();
    scoped.mockResolvedValueOnce({ ok: true, status: 200, text: JSON.stringify({ ok: true, code: CODE.toLowerCase(), user: "riley" }) });
    expect(await requestPairCode({ id: "s1" } as never, "hunter2")).toEqual({ ok: true, code: CODE });
    expect(scoped.mock.calls[0][1]).toBe("/cli/auth/device/pair-code");
    expect(JSON.parse(scoped.mock.calls[0][2].body)).toEqual({ password: "hunter2" });
    expect(scoped.mock.calls[0][2].revive).toBe(false);
    expect(scoped.mock.calls[0][2].noRedirects).toBe(true);

    scoped.mockResolvedValueOnce({ ok: false, status: 401, text: JSON.stringify({ ok: false, error: { code: "password_invalid" } }) });
    expect(await requestPairCode({ id: "s1" } as never, "nope")).toMatchObject({ ok: false, kind: "password" });
  });

  it("pair-code refused 409 password_change_required: TEMP_PASSWORD_HELP, not a generic refusal", async () => {
    scoped.mockReset();
    scoped.mockResolvedValueOnce({
      ok: false,
      status: 409,
      text: JSON.stringify({ ok: false, error: { code: "password_change_required", hint: "set a new password first" } }),
    });
    expect(await requestPairCode({ id: "s1" } as never, "temp")).toEqual({ ok: false, kind: "other", error: TEMP_PASSWORD_HELP });
    scoped.mockResolvedValueOnce({ ok: false, status: 403, text: JSON.stringify({ error: "password_change_required" }) });
    expect(await requestPairCode({ id: "s1" } as never, "temp")).toMatchObject({ error: TEMP_PASSWORD_HELP });
  });

  it("a 403 password_change_required on pair is must-change too, never a raw code", async () => {
    fetchMock.mockResolvedValueOnce(res(403, { ok: false, error: { code: "password_change_required" } }));
    expect(await pairDevice("https://riley.k2.dev", CODE, { id: "d", name: "iPhone" })).toMatchObject({
      ok: false,
      kind: "must-change",
    });
  });
});

describe("the k5.dev zone", () => {
  it("maps the k5.dev web edge back to its apex, in the same zone", () => {
    expect(parsePairText(`https://dana.k5.dev/pair#${CODE}`)).toEqual({ serverUrl: "https://dana.k5.dev", code: CODE });
    expect(parsePairText(`https://dana.app.k5.dev/pair#${CODE}`)).toEqual({ serverUrl: "https://dana.k5.dev", code: CODE });
    expect(parsePairText(`k2companion://pair?server=dana.app.k5.dev#${CODE}`)).toEqual({
      serverUrl: "https://dana.k5.dev",
      code: CODE,
    });
    // An unknown zone's edge-looking host stays as given.
    expect(parsePairText(`https://dana.app.zone3.test/pair#${CODE}`)).toEqual({ serverUrl: "https://dana.app.zone3.test", code: CODE });
  });

  it("pairs through the k5.dev edge", () => {
    expect(pairUrlFor("https://dana.k5.dev")).toBe("https://dana.app.k5.dev/cli/auth/device/pair");
    expect(pairUrlFor("https://dana.zone3.test")).toBe("https://dana.zone3.test/cli/auth/device/pair");
  });

  it("no warning for a k5.dev host; still one for others", () => {
    expect(isHostedServer("https://dana.k5.dev")).toBe(true);
    expect(isHostedServer("https://dana.zone3.test")).toBe(false);
    expect(isHostedServer("https://k5.dev.evil.test")).toBe(false);
  });
});

describe("a hosted zone's own site is never a server", () => {
  it("a pair link to the zone apex (or app./www.) is not a pair link", () => {
    for (const host of ["k5.dev", "k2.dev", "app.k5.dev", "www.k2.dev", "K5.dev"]) {
      expect(parsePairText(`https://${host}/pair#${CODE}`), host).toBeNull();
      expect(parsePairText(`k2companion://pair?server=${host}#${CODE}`), host).toBeNull();
    }
    // A box under the zone still is.
    expect(parsePairText(`https://alice.k5.dev/pair#${CODE}`)).toEqual({ serverUrl: "https://alice.k5.dev", code: CODE });
  });
});
