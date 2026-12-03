import { describe, expect, it } from "vitest";
import {
  HOSTED_ZONES,
  appEdgeLabelOf,
  hostedLabelOf,
  hostedZones,
  isHostedHost,
  isHostedZone,
  pickAliasedServer,
  pushFqdn,
  sameHostedBox,
  serversForPush,
  webEdgeHost,
} from "./hostedZones";

describe("the zone list", () => {
  it("is the app's own constant: k2.dev first, then k5.dev", () => {
    expect(HOSTED_ZONES).toEqual(["k2.dev", "k5.dev"]);
    expect(hostedZones()).toBe(HOSTED_ZONES);
    expect(Object.isFrozen(HOSTED_ZONES)).toBe(true);
  });

  it("knows its zones exactly", () => {
    expect(isHostedZone("k2.dev")).toBe(true);
    expect(isHostedZone("k5.dev")).toBe(true);
    for (const z of ["K5.dev", "k5.dev.", "dev", "app.k5.dev", "evil.com", "", null, undefined]) {
      expect(isHostedZone(z), String(z)).toBe(false);
    }
  });
});

describe("label and zone from a host", () => {
  it("reads an apex hosted host in either zone", () => {
    expect(hostedLabelOf("https://alice.k2.dev")).toEqual({ label: "alice", zone: "k2.dev" });
    expect(hostedLabelOf("https://alice.k5.dev")).toEqual({ label: "alice", zone: "k5.dev" });
    expect(hostedLabelOf("alice.k5.dev")).toEqual({ label: "alice", zone: "k5.dev" });
    expect(hostedLabelOf("my-box-2.k5.dev")).toEqual({ label: "my-box-2", zone: "k5.dev" });
  });

  it("lowercases: uppercase hosts and schemes read the same", () => {
    expect(hostedLabelOf("https://Alice.K5.Dev/")).toEqual({ label: "alice", zone: "k5.dev" });
    expect(hostedLabelOf("HTTPS://ALICE.K2.DEV")).toEqual({ label: "alice", zone: "k2.dev" });
  });

  it("matches whole labels only: look-alikes, nested names and trailing dots are not hosted", () => {
    for (const h of [
      "evil.k5.dev.attacker.com",
      "https://evil.k5.dev.attacker.com",
      "k5.dev.evil.com",
      "https://k5.dev.evil.com",
      "alice.evilk5.dev",
      "alicek5.dev",
      "a.b.k5.dev",
      "https://alice.app.k5.dev",
      "https://app.k5.dev",
      "https://www.k5.dev",
      "https://k5.dev",
      "alice.k5.dev.",
      "https://alice.k5.dev./",
      "https://alice.k5.dev:8443",
      "alice.k5.dev:8443",
      "http://alice.k5.dev",
      "wss://alice.k5.dev",
      "https://alice.k5.dev/pair",
      "https://alice.k5.dev?x=1",
      "https://user@alice.k5.dev",
      "https://alice.zone3.test",
      "https://al_ice.k5.dev",
      "",
      null,
    ]) {
      expect(hostedLabelOf(h), String(h)).toBeNull();
    }
  });
});

describe("the web edge", () => {
  it("is <label>.app.<zone> in both zones", () => {
    expect(webEdgeHost("alice", "k2.dev")).toBe("alice.app.k2.dev");
    expect(webEdgeHost("alice", "k5.dev")).toBe("alice.app.k5.dev");
  });

  it("maps an edge host back to its label and zone", () => {
    expect(appEdgeLabelOf("alice.app.k5.dev")).toEqual({ label: "alice", zone: "k5.dev" });
    expect(appEdgeLabelOf("https://Alice.App.K2.dev")).toEqual({ label: "alice", zone: "k2.dev" });
    for (const h of ["alice.app.zone3.test", "app.app.k5.dev", "alice.k5.dev", "a.b.app.k5.dev", "alice.app.k5.dev.evil.com"]) {
      expect(appEdgeLabelOf(h), h).toBeNull();
    }
  });
});

describe("isHostedHost (the pairing warning)", () => {
  it("is any name under (or equal to) a hosted zone", () => {
    expect(isHostedHost("alice.k5.dev")).toBe(true);
    expect(isHostedHost("https://alice.app.k5.dev:8443/x")).toBe(true);
    expect(isHostedHost("k5.dev")).toBe(true);
    expect(isHostedHost("https://alice.k2.dev")).toBe(true);
  });

  it("is not a look-alike", () => {
    for (const h of ["alice.zone3.test", "evilk5.dev", "k5.dev.evil.com", "https://evil.k5.dev.attacker.com", "http://192.168.1.5:47800", ""]) {
      expect(isHostedHost(h), h).toBe(false);
    }
  });
});

describe("the same label in two zones (push matching only)", () => {
  it("sameHostedBox", () => {
    expect(sameHostedBox("alice.k2.dev", "alice.k5.dev")).toBe(true);
    expect(sameHostedBox("Alice.K5.dev", "alice.k2.dev")).toBe(true);
    expect(sameHostedBox("alice.k5.dev", "alice.k5.dev")).toBe(true);
    expect(sameHostedBox("box.lan:47800", "box.lan:47800")).toBe(true);
    expect(sameHostedBox("alice.k2.dev", "bob.k5.dev")).toBe(false);
    expect(sameHostedBox("alice.k2.dev", "alice.zone3.test")).toBe(false);
    expect(sameHostedBox("alice.k2.dev", "alice.app.k5.dev")).toBe(false);
    expect(sameHostedBox("alice.k2.dev:8443", "alice.k5.dev")).toBe(false);
    expect(sameHostedBox("", "")).toBe(false);
  });
});

describe("push matching", () => {
  const K2 = { id: "k", url: "https://alice.k2.dev", username: "u" };
  const K5 = { id: "z", url: "https://alice.k5.dev", username: "u" };
  const OTHER = { id: "o", url: "https://other.k5.dev", username: "u" };
  const LAN = { id: "l", url: "http://192.168.1.5:47800", username: "u" };

  it("reads a push's fqdn", () => {
    expect(pushFqdn("Alice.K5.Dev", "alice")).toBe("alice.k5.dev");
    expect(pushFqdn("alice.k5.dev.")).toBe("alice.k5.dev");
    expect(pushFqdn("alice.k5.dev")).toBe("alice.k5.dev");
    expect(pushFqdn("other.k5.dev", "alice")).toBeNull();
    expect(pushFqdn("alice.k5.dev:443")).toBeNull();
    expect(pushFqdn("https://alice.k5.dev")).toBeNull();
    expect(pushFqdn("alice")).toBeNull();
    expect(pushFqdn(7)).toBeNull();
  });

  it("by fqdn: exactly that host first, else the same label in the other zone", () => {
    expect(serversForPush([K2, K5, OTHER], { subdomain: "alice", fqdn: "alice.k5.dev" })).toEqual([K5]);
    expect(serversForPush([K2, K5, OTHER], { fqdn: "alice.k2.dev" })).toEqual([K2]);
    expect(serversForPush([K2, OTHER], { subdomain: "alice", fqdn: "alice.k5.dev" })).toEqual([K2]);
    expect(serversForPush([K5, OTHER], { subdomain: "alice", fqdn: "alice.k2.dev" })).toEqual([K5]);
    expect(serversForPush([K2, OTHER], { fqdn: "other.k5.dev" })).toEqual([OTHER]);
  });

  it("by subdomain in any hosted zone when there is no usable fqdn", () => {
    expect(serversForPush([K2, OTHER, LAN], { subdomain: "alice" })).toEqual([K2]);
    expect(serversForPush([K5, OTHER, LAN], { subdomain: "Alice" })).toEqual([K5]);
    expect(serversForPush([K2, K5], { subdomain: "alice", fqdn: "junk host" })).toEqual([K2, K5]);
    // An fqdn naming a different label than the subdomain is ignored.
    expect(serversForPush([K5, OTHER], { subdomain: "alice", fqdn: "other.k5.dev" })).toEqual([K5]);
    // A look-alike saved host never matches a subdomain.
    expect(serversForPush([{ id: "e", url: "https://alice.k5.dev.attacker.com" }], { subdomain: "alice" })).toEqual([]);
    expect(serversForPush([K2], { subdomain: "" })).toEqual([]);
    expect(serversForPush([K2], {})).toEqual([]);
  });

  it("k2.dev pushes behave as before: exact <subdomain>.k2.dev", () => {
    expect(serversForPush([K2, OTHER], { subdomain: "alice" })).toEqual([K2]);
    expect(serversForPush([{ id: "x", url: "https://alice.app.k2.dev" }], { subdomain: "alice" })).toEqual([]);
  });

  it("pickAliasedServer: one login saved under both zones: the active one, else the first", () => {
    expect(pickAliasedServer([K2, K5])).toBe(K2);
    expect(pickAliasedServer([K2, K5], "z")).toBe(K5);
    expect(pickAliasedServer([K2, { ...K5, username: "other" }])).toBeNull();
    expect(pickAliasedServer([K2, { ...K2, id: "k-2" }])).toBeNull();
    expect(pickAliasedServer([K2, OTHER])).toBeNull();
    expect(pickAliasedServer([])).toBeNull();
  });
});

