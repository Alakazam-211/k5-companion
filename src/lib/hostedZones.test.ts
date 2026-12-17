import { describe, expect, it } from "vitest";
import {
  sealedPushServer,
  HOSTED_ZONES,
  appEdgeLabelOf,
  hostedLabelOf,
  hostedZones,
  isHostedHost,
  isHostedZone,
  isHostedZoneSite,
  pickAliasedServer,
  pushFqdn,
  pushFqdnOffHosted,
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
      "https://-alice.k5.dev",
      "https://alice-.k5.dev",
      "https://-.k5.dev",
      `https://${"a".repeat(64)}.k5.dev`,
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
    for (const h of [
      "alice.zone3.test",
      "evilk5.dev",
      "k5.dev.evil.com",
      "https://evil.k5.dev.attacker.com",
      "http://192.168.1.5:47800",
      "evil.com/x.k2.dev",
      "evil.com?x.k2.dev",
      "user@alice.k2.dev",
      "https://evil.com/x.k2.dev",
      "",
    ]) {
      expect(isHostedHost(h), h).toBe(false);
    }
  });
});

describe("isHostedZoneSite: a zone's own site is never a server", () => {
  it("is the zone apex and its reserved names", () => {
    for (const h of ["k5.dev", "https://k5.dev", "https://K5.dev/", "k2.dev", "https://app.k5.dev", "www.k2.dev", "k5.dev:443"]) {
      expect(isHostedZoneSite(h), h).toBe(true);
    }
  });

  it("is not a box or another host", () => {
    for (const h of ["alice.k5.dev", "https://alice.app.k5.dev", "evil.com/k5.dev", "k5.dev.evil.com", "example.com", ""]) {
      expect(isHostedZoneSite(h), h).toBe(false);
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

  it("reads a push's fqdn: only the subdomain's own label in a hosted zone", () => {
    expect(pushFqdn("Alice.K5.Dev", "alice")).toBe("alice.k5.dev");
    expect(pushFqdn("alice.k5.dev.", "alice")).toBe("alice.k5.dev");
    expect(pushFqdn("alice.k2.dev", "Alice")).toBe("alice.k2.dev");
    for (const bad of [
      "other.k5.dev",
      "corp.example.com",
      "10.0.0.5",
      "x.app.k2.dev",
      "alice.app.k5.dev",
      "alice.k5.dev:443",
      "https://alice.k5.dev",
      "alice",
    ]) {
      expect(pushFqdn(bad, "alice"), bad).toBeNull();
    }
    // No subdomain: an fqdn alone names nothing.
    expect(pushFqdn("alice.k5.dev")).toBeNull();
    expect(pushFqdn("alice.k5.dev", "")).toBeNull();
    expect(pushFqdn(7, "alice")).toBeNull();
  });

  it("by fqdn: exactly that host when saved, else the subdomain in any zone", () => {
    expect(serversForPush([K2, K5, OTHER], { subdomain: "alice", fqdn: "alice.k5.dev" })).toEqual([K5]);
    expect(serversForPush([K2, K5, OTHER], { subdomain: "alice", fqdn: "alice.k2.dev" })).toEqual([K2]);
    expect(serversForPush([K2, OTHER], { subdomain: "alice", fqdn: "alice.k5.dev" })).toEqual([K2]);
    expect(serversForPush([K5, OTHER], { subdomain: "alice", fqdn: "alice.k2.dev" })).toEqual([K5]);
    // An fqdn without a subdomain names nothing.
    expect(serversForPush([K2, K5, OTHER], { fqdn: "alice.k2.dev" })).toEqual([]);
    expect(serversForPush([K2, OTHER], { fqdn: "other.k5.dev" })).toEqual([]);
  });

  it("a foreign fqdn lands on the push's own box or nowhere", () => {
    const CORP = { id: "c", url: "https://corp.example.com", username: "u" };
    const IP = { id: "i", url: "https://10.0.0.5", username: "u" };
    const EDGE = { id: "e", url: "https://x.app.k2.dev", username: "u" };
    const BOB = { id: "b", url: "https://bob.k5.dev", username: "u" };
    const saved = [K2, CORP, IP, EDGE, BOB];
    for (const fqdn of ["corp.example.com", "10.0.0.5", "x.app.k2.dev", "bob.k5.dev"]) {
      expect(serversForPush(saved, { subdomain: "alice", fqdn }), fqdn).toEqual([K2]);
      expect(serversForPush([CORP, IP, EDGE, BOB], { subdomain: "alice", fqdn }), fqdn).toEqual([]);
      expect(serversForPush(saved, { fqdn }), fqdn).toEqual([]);
    }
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


describe("sealedPushServer: a sealed push names its saved server, or none", () => {
  const known = (id: string) => id === "s1";
  it("no k2KeyId: not sealed, a payload's k2ServerId is ignored", () => {
    expect(sealedPushServer({ k2ServerId: "s1" }, known)).toBeUndefined();
    expect(sealedPushServer({}, known)).toBeUndefined();
  });
  it("sealed: that saved server, else null (fail closed)", () => {
    expect(sealedPushServer({ k2ServerId: "s1", k2KeyId: "k1" }, known)).toBe("s1");
    expect(sealedPushServer({ k2ServerId: "gone", k2KeyId: "k1" }, known)).toBeNull();
    expect(sealedPushServer({ k2KeyId: "k1" }, known)).toBeNull();
  });
});

// Partner zones (lib/partnerZones) have labels of their own: no rule here
// ever matches a partner host by its label. Example zone only.
describe("partner hosts are never label-matched", () => {
  const HOSTED = { id: "h", url: "https://acme.k5.dev", username: "u" };
  const PARTNER = { id: "p", url: "https://acme.partner.example", username: "u" };
  const PARTNER2 = { id: "q", url: "https://acme.box.other.example", username: "u" };

  it("a push's subdomain picks hosted servers only", () => {
    expect(serversForPush([HOSTED, PARTNER, PARTNER2], { subdomain: "acme" })).toEqual([HOSTED]);
    expect(serversForPush([PARTNER, PARTNER2], { subdomain: "acme" })).toEqual([]);
  });

  it("a push whose fqdn is its label under a zone that isn't hosted names nothing", () => {
    expect(pushFqdnOffHosted("acme.partner.example", "acme")).toBe(true);
    expect(pushFqdnOffHosted("ACME.partner.example.", "acme")).toBe(true);
    for (const no of ["acme.k5.dev", "acme.app.k2.dev", "bob.partner.example", "acme.example", "acme..example", "corp.example.com", "acme.partner.example:443"]) {
      expect(pushFqdnOffHosted(no, "acme"), no).toBe(false);
    }
    expect(pushFqdnOffHosted("acme.partner.example", "")).toBe(false);
    expect(pushFqdnOffHosted(7, "acme")).toBe(false);
    expect(serversForPush([HOSTED, PARTNER], { subdomain: "acme", fqdn: "acme.partner.example" })).toEqual([]);
  });

  it("never one box with a partner host, never an alias pick", () => {
    expect(sameHostedBox("acme.k5.dev", "acme.partner.example")).toBe(false);
    expect(sameHostedBox("acme.partner.example", "acme.box.other.example")).toBe(false);
    expect(pickAliasedServer([HOSTED, PARTNER])).toBeNull();
    expect(pickAliasedServer([PARTNER, PARTNER2])).toBeNull();
    expect(hostedLabelOf("https://acme.partner.example")).toBeNull();
    expect(appEdgeLabelOf("https://acme.app.partner.example")).toBeNull();
  });
});
