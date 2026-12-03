// Checks K2HostedZones (macOS, Foundation only):
//   swiftc Sources/K2HostedZones.swift HostsCheck/main.swift -o /tmp/k2hosts && /tmp/k2hosts
import Foundation

var failures = 0
func check(_ ok: Bool, _ what: String) {
  if !ok {
    failures += 1
    print("FAIL", what)
  }
}

// Labels and zones.
check(K2HostedZones.label(ofHost: "alice.k2.dev") == "alice", "k2 apex")
check(K2HostedZones.label(ofHost: "Alice.K5.Dev") == "alice", "k5 apex, any case")
for bad in ["evil.k5.dev.attacker.com", "k5.dev.evil.com", "a.b.k5.dev", "alice.app.k5.dev", "app.k5.dev",
  "www.k2.dev", "k5.dev", "alice.k5.dev.", "-a.k5.dev", "a-.k5.dev", String(repeating: "a", count: 64) + ".k5.dev",
  "al_ice.k5.dev", "alice.zone3.test"]
{
  check(K2HostedZones.label(ofHost: bad) == nil, "not hosted: \(bad)")
}
check(K2HostedZones.label(ofHost: String(repeating: "a", count: 63) + ".k5.dev") != nil, "63-char label")

// fqdn: only the subdomain's own label in a hosted zone.
check(K2HostedZones.fqdn("alice.k5.dev.", subdomain: "alice") == "alice.k5.dev", "fqdn own label")
for bad in ["corp.example.com", "10.0.0.5", "x.app.k2.dev", "bob.k5.dev", "alice.k5.dev:443", "https://alice.k5.dev"] {
  check(K2HostedZones.fqdn(bad, subdomain: "alice") == nil, "fqdn refused: \(bad)")
}
check(K2HostedZones.fqdn("alice.k5.dev", subdomain: "") == nil, "fqdn without subdomain")

// Call pushes.
let hosts = ["a": "https://alice.k2.dev", "c": "https://corp.example.com", "o": "https://other.k5.dev",
  "i": "https://10.0.0.5", "e": "https://x.app.k2.dev", "b": "https://bob.k5.dev"]
check(K2HostedZones.callServer(for: ["subdomain": "alice"], hosts: hosts) == "a", "subdomain k2")
check(K2HostedZones.callServer(for: ["subdomain": "other"], hosts: hosts) == "o", "subdomain k5")
for foreign in ["corp.example.com", "10.0.0.5", "x.app.k2.dev", "bob.k5.dev"] {
  let got = K2HostedZones.callServer(for: ["subdomain": "alice", "fqdn": foreign], hosts: hosts)
  check(got == "a", "foreign fqdn \(foreign) stays on its own box (got \(got ?? "nil"))")
  check(K2HostedZones.callServer(for: ["fqdn": foreign], hosts: hosts) == nil, "fqdn alone \(foreign) names nothing")
}
let both = ["a": "https://alice.k2.dev", "b": "https://alice.k5.dev"]
check(K2HostedZones.callServer(for: ["subdomain": "alice"], hosts: both) == nil, "one label in both zones, no fqdn: nil")
check(K2HostedZones.callServer(for: ["subdomain": "alice", "badgeKey": "x"], hosts: both) == nil, "both zones, badgeKey: still nil here")
check(K2HostedZones.callServer(for: ["subdomain": "alice", "fqdn": "alice.k5.dev"], hosts: both) == "b", "exact fqdn picks the zone")
check(K2HostedZones.callServer(for: ["subdomain": "alice", "k2ServerId": "b"], hosts: both) == "b", "k2ServerId wins")

// Sealed data never sets the relay's or the phone's keys.
let shaped = K2HostedZones.sealedData([
  "fqdn": "corp.example.com", "subdomain": "corp", "k2ServerId": "c", "addr": "k2/agent", "seq": NSNumber(value: 4),
])
check(shaped["fqdn"] == nil && shaped["subdomain"] == nil && shaped["k2ServerId"] == nil, "sealed relay keys dropped")
check(shaped["addr"] as? String == "k2/agent" && shaped["seq"] as? String == "4", "sealed other keys kept")

if failures > 0 {
  print("\(failures) failed")
  exit(1)
}
print("HostsCheck OK")
