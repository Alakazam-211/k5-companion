// Pairing with a partner server (rule 10: the host in a QR code, a
// k2companion:// link, an https pair link or the typed form is checked
// before a code is sent). Example zones only (partner.example).
import { beforeEach, describe, expect, it, vi } from "vitest";

const { fetchMock } = vi.hoisted(() => {
  vi.stubEnv("VITE_K2_SERVED_ZONES", "partner.example");
  return { fetchMock: vi.fn() };
});
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: fetchMock }));
vi.mock("./scopedFetch", () => ({ scopedFetch: vi.fn() }));

import { checkPairCode, pairDevice, pairHostKind, pairUrlFor, pairsWithoutWarning, parsePairText } from "./pairing";
import { PARTNER_ADDRESS_ERROR } from "../lib/partnerSignIn";

const CODE = "K2P-ABCDE-FGH12-34567-89XYZ";
const ok = (body: unknown) => ({ ok: true, status: 200, text: async () => JSON.stringify(body) });

beforeEach(() => fetchMock.mockReset());

describe("which hosts pair, and with what warning", () => {
  it("hosted: as always; an exact partner host: no warning; anything else: the warning", () => {
    expect(pairHostKind("https://riley.k5.dev")).toBe("hosted");
    expect(pairHostKind("https://acme.partner.example")).toBe("partner");
    expect(pairHostKind("http://192.168.1.50:60710")).toBe("other");
    expect(pairHostKind("https://box.self-hosted.example")).toBe("other");
    expect(pairHostKind("https://acme.xpartner.example")).toBe("other");
    expect(pairHostKind("https://acme.partner.example.evil.example")).toBe("other");
    expect(pairsWithoutWarning("https://riley.k5.dev")).toBe(true);
    expect(pairsWithoutWarning("https://acme.partner.example")).toBe(true);
    expect(pairsWithoutWarning("http://192.168.1.50:60710")).toBe(false);
    expect(pairsWithoutWarning("https://acme.xpartner.example")).toBe(false);
  });

  it("refuses a zone's own site and any inexact name under a partner zone", () => {
    for (const url of [
      "https://partner.example",
      "https://app.partner.example",
      "https://acme.app.partner.example",
      "https://a.b.partner.example",
      "http://acme.partner.example",
      "https://acme.partner.example:8443",
      "https://k5.dev",
    ]) {
      expect(pairHostKind(url), url).toBe("refused");
    }
  });
});

describe("a code goes only to a checked host", () => {
  it("an exact partner host pairs at the host itself (no edge)", async () => {
    expect(pairUrlFor("https://acme.partner.example")).toBe("https://acme.partner.example/cli/auth/device/pair");
    fetchMock.mockResolvedValueOnce(ok({ user: "ada", host: "acme.partner.example", expiresInSecs: 500 }));
    await expect(checkPairCode("https://acme.partner.example", CODE)).resolves.toMatchObject({ ok: true, user: "ada" });
    expect(String(fetchMock.mock.calls[0][0])).toBe("https://acme.partner.example/cli/auth/device/pair/check");
    expect(fetchMock.mock.calls[0][1].maxRedirections).toBe(0);
  });

  it("a refused host is sent nothing, from a check or a pairing", async () => {
    for (const url of ["https://acme.app.partner.example", "http://acme.partner.example", "https://partner.example"]) {
      await expect(checkPairCode(url, CODE), url).resolves.toEqual({ ok: false, kind: "refused", error: PARTNER_ADDRESS_ERROR });
      await expect(pairDevice(url, CODE, { id: "d", name: "iPhone" }), url).resolves.toEqual({
        ok: false,
        kind: "refused",
        error: PARTNER_ADDRESS_ERROR,
      });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("links: a partner host's QR and app link name it; an edge name in a link is refused at send", async () => {
    expect(parsePairText(`https://acme.partner.example/pair#${CODE}`)).toEqual({ serverUrl: "https://acme.partner.example", code: CODE });
    expect(parsePairText(`k2companion://pair?server=acme.partner.example#${CODE}`)).toEqual({
      serverUrl: "https://acme.partner.example",
      code: CODE,
    });
    const viaEdge = parsePairText(`k2companion://pair?server=acme.app.partner.example#${CODE}`);
    expect(viaEdge?.serverUrl).toBe("https://acme.app.partner.example");
    await expect(checkPairCode(viaEdge!.serverUrl!, CODE)).resolves.toMatchObject({ ok: false, kind: "refused" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
