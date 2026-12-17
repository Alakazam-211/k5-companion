// The built-in partner zone list (lib/partnerZones). Example zones only
// (partner.example): no real partner zone is ever written in this repo.
import { describe, expect, it, vi } from "vitest";
import {
  PARTNER_ZONES,
  isInexactPartnerName,
  isPartnerHost,
  parsePartnerZones,
  partnerHostOf,
  partnerHostParts,
  partnerZonesFrom,
} from "./partnerZones";
import { hostedLabelOf, isHostedHost, sameHostedBox } from "./hostedZones";

const ZONES = ["partner.example", "box.other.example"] as const;

describe("the list", () => {
  it("reads zones joined by commas or spaces, lowercased, once each", () => {
    expect(parsePartnerZones(" Partner.Example, box.other.example  partner.example.\n")).toEqual([
      "partner.example",
      "box.other.example",
    ]);
    expect(parsePartnerZones(undefined)).toEqual([]);
    expect(parsePartnerZones("")).toEqual([]);
    expect(parsePartnerZones(" , ")).toEqual([]);
  });

  it("refuses anything that is not a plain zone, naming only its position", () => {
    for (const bad of ["example", "*.partner.example", "https://partner.example", "a..example", "part_ner.example", "-a.example"]) {
      expect(() => parsePartnerZones(`ok.example ${bad}`), bad).toThrow(/entry 2 is not a zone/);
      // The value itself is never put in the message.
      expect(() => parsePartnerZones(bad), bad).toThrow(
        new Error("VITE_K2_SERVED_ZONES: entry 1 is not a zone (like example.com)")
      );
    }
  });

  it("never holds a hosted zone or a name under one (they keep their own rules)", () => {
    expect(parsePartnerZones("partner.example k5.dev k2.dev app.k5.dev x.k2.dev")).toEqual(["partner.example"]);
  });

  it("a malformed build value gives an empty list (fail closed), frozen", () => {
    expect(partnerZonesFrom("partner.example *.bad")).toEqual([]);
    expect(Object.isFrozen(partnerZonesFrom("partner.example"))).toBe(true);
  });

  it("a build without the value has no partner zones", async () => {
    vi.resetModules();
    vi.stubEnv("VITE_K2_SERVED_ZONES", "");
    const m = await import("./partnerZones");
    expect(m.PARTNER_ZONES).toEqual([]);
    expect(m.isPartnerHost("https://acme.partner.example")).toBe(false);
    vi.unstubAllEnvs();
  });

  it("the list comes from the build value, read once and frozen", async () => {
    vi.resetModules();
    vi.stubEnv("VITE_K2_SERVED_ZONES", "partner.example");
    const m = await import("./partnerZones");
    expect(m.PARTNER_ZONES).toEqual(["partner.example"]);
    expect(Object.isFrozen(m.PARTNER_ZONES)).toBe(true);
    vi.unstubAllEnvs();
  });

  it("this run's own list is frozen", () => {
    expect(Object.isFrozen(PARTNER_ZONES)).toBe(true);
  });
});

describe("partnerHostParts: whole labels and whole zones only", () => {
  it("takes exactly one label under a listed zone", () => {
    expect(partnerHostParts("https://acme.partner.example", ZONES)).toEqual({ label: "acme", zone: "partner.example" });
    expect(partnerHostParts("https://ACME.Partner.Example/", ZONES)).toEqual({ label: "acme", zone: "partner.example" });
    expect(partnerHostParts("https://acme.box.other.example", ZONES)).toEqual({ label: "acme", zone: "box.other.example" });
    expect(partnerHostOf("acme.partner.example", ZONES)).toEqual({ label: "acme", zone: "partner.example" });
    expect(isPartnerHost("https://acme.partner.example", ZONES)).toBe(true);
  });

  it("never matches a look-alike, a nested name, another scheme, a port or a path", () => {
    for (const bad of [
      "https://acme.xpartner.example",
      "https://acme.partner.example.evil.example",
      "https://a.b.partner.example",
      "https://acme.app.partner.example",
      "https://partner.example",
      "https://app.partner.example",
      "https://www.partner.example",
      "http://acme.partner.example",
      "https://acme.partner.example:8443",
      "https://acme.partner.example/x",
      "https://user@acme.partner.example",
      "https://acme.other.example",
      "https://ac_me.partner.example",
      "acme.partner.example",
    ]) {
      expect(partnerHostParts(bad, ZONES), bad).toBeNull();
    }
    expect(partnerHostOf("https://acme.partner.example", ZONES)).toBeNull();
    expect(partnerHostParts("https://acme.partner.example", [])).toBeNull();
  });

  it("names under a partner zone that aren't exact are refused, others are not", () => {
    for (const inexact of [
      "partner.example",
      "app.partner.example",
      "www.partner.example",
      "a.b.partner.example",
      "acme.app.partner.example",
      "http://acme.partner.example",
      "https://acme.partner.example:8443",
      "https://acme.partner.example/x",
    ]) {
      expect(isInexactPartnerName(inexact, ZONES), inexact).toBe(true);
    }
    for (const fine of ["acme.partner.example", "https://acme.partner.example", "acme.xpartner.example", "acme.k5.dev", "192.168.1.5:60710", ""]) {
      expect(isInexactPartnerName(fine, ZONES), fine).toBe(false);
    }
  });
});

describe("a separate namespace from the hosted zones", () => {
  it("a partner host is never a hosted host, so no label rule ever matches it", () => {
    expect(hostedLabelOf("https://acme.partner.example")).toBeNull();
    expect(isHostedHost("https://acme.partner.example")).toBe(false);
    expect(sameHostedBox("acme.partner.example", "acme.k5.dev")).toBe(false);
    expect(sameHostedBox("acme.k5.dev", "acme.partner.example")).toBe(false);
  });
});
