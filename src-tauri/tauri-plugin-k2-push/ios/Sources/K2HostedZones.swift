import Foundation

// The hosted zones: a hosted box answers at `<label>.<zone>`. The app's own
// list, the same as the webview's src/lib/hostedZones.ts (KEEP IN SYNC);
// never taken from a server.
//
// SHARED LABEL NAMESPACE: every zone here shares ONE label space, so
// `bob.<zone A>` and `bob.<zone B>` are always the same box (k2.dev and
// k5.dev: one tunnel service hands out both names). Push matching relies
// on it. A zone with labels of its own (a partner's) must not be added as
// one more line: it needs its own list and matching keyed by zone too.
//
// Partner zones (other brands' servers) are never in this file and never in
// Swift source: any host that isn't a hosted apex is label-unmatchable
// here, so a push never picks a partner server by its label, and a push
// whose `fqdn` names its own label under a zone that isn't hosted names no
// server at all (`fqdnOffHosted`). Same rule as the webview's
// `pushFqdnOffHosted`.
//
// One box can answer under the same label in two zones. Those names are
// separate saved servers with separate tokens: the label is used here only
// to pick which saved server a push is about. Foundation only, so the macOS
// check (`HostsCheck`) compiles it alone.

enum K2HostedZones {
  static let zones: [String] = [
    "k2.dev",
    "k5.dev",
  ]

  private static let reservedLabels: Set<String> = ["app", "www"]

  /// One DNS label: 1 to 63 of `[a-z0-9-]`, a letter or digit at both ends.
  static func isDNSLabel(_ s: String) -> Bool {
    guard (1...63).contains(s.count), s.allSatisfy({ $0.isASCII && ($0.isLowercase || $0.isNumber || $0 == "-") }),
      let first = s.first, let last = s.last, first != "-", last != "-"
    else { return false }
    return true
  }

  /// The tunnel label of an apex hosted host `<label>.<zone>`: one DNS
  /// label, a zone in the list (whole labels), not the edge's own `app` /
  /// `www`. Case-insensitive; nil otherwise (nested names, a port, a
  /// trailing dot, other domains).
  static func label(ofHost host: String, zones: [String] = K2HostedZones.zones) -> String? {
    let h = host.lowercased()
    guard let dot = h.firstIndex(of: ".") else { return nil }
    let label = String(h[..<dot])
    let zone = String(h[h.index(after: dot)...])
    guard isDNSLabel(label), !reservedLabels.contains(label), zones.contains(zone) else { return nil }
    return label
  }

  /// A push's `fqdn`, lowercased with one trailing dot dropped, ONLY when it
  /// is a hosted apex whose label is the push's own non-empty `subdomain`:
  /// it can then only choose between the zones of the box the relay
  /// authenticated. Anything else (a custom domain, an IP, a web-edge or
  /// nested name, another label, no subdomain) → nil.
  static func fqdn(_ v: Any?, subdomain: String, zones: [String] = K2HostedZones.zones) -> String? {
    guard !subdomain.isEmpty, var h = (v as? String)?.trimmingCharacters(in: .whitespaces).lowercased() else {
      return nil
    }
    if h.hasSuffix(".") { h.removeLast() }
    guard let label = label(ofHost: h, zones: zones), label == subdomain else { return nil }
    return h
  }

  /// A push's `fqdn` that is its own `subdomain` label under a zone that is
  /// NOT hosted (another brand's, with labels of its own): that label is no
  /// hosted box's, so the push names no saved server by host.
  static func fqdnOffHosted(_ v: Any?, subdomain: String, zones: [String] = K2HostedZones.zones) -> Bool {
    guard !subdomain.isEmpty, var h = (v as? String)?.trimmingCharacters(in: .whitespaces).lowercased() else {
      return false
    }
    if h.hasSuffix(".") { h.removeLast() }
    guard !h.isEmpty, h.allSatisfy({ $0.isASCII && ($0.isLowercase || $0.isNumber || $0 == "-" || $0 == ".") }),
      let dot = h.firstIndex(of: "."), String(h[..<dot]) == subdomain
    else { return false }
    let zone = String(h[h.index(after: dot)...])
    let parts = zone.split(separator: ".", omittingEmptySubsequences: false)
    guard parts.count >= 2, !parts.contains(where: { $0.isEmpty }) else { return false }
    return !zones.contains { h == $0 || h.hasSuffix(".\($0)") }
  }

  /// The label of a saved server's URL when it is a hosted apex; nil for
  /// any other host (a partner's, a custom domain, an IP): never matched
  /// by a push's label.
  static func hostedLabel(ofURL url: String, zones: [String] = K2HostedZones.zones) -> String? {
    guard let host = URL(string: url)?.host else { return nil }
    return label(ofHost: host, zones: zones)
  }

  private static func hostOf(_ url: String) -> String {
    URL(string: url)?.host?.lowercased() ?? ""
  }

  /// The saved server a call push came from (K2CallPush): the sealed push's
  /// own key names it (`k2ServerId`, K2PushSealed). Else by host: exactly
  /// the push's `fqdn` when valid (`fqdn(_:subdomain:)`) and saved, else
  /// `<subdomain>.<zone>` in any hosted zone. One hit wins; several (one
  /// box saved under two zones, two logins) → nil: this side knows no
  /// badgeKeys, so the webview resolves it (it has them).
  static func callServer(for info: [AnyHashable: Any], hosts: [String: String], zones: [String] = K2HostedZones.zones) -> String? {
    if let id = info["k2ServerId"] as? String, hosts[id] != nil { return id }
    let sub = ((info["subdomain"] as? String) ?? "").trimmingCharacters(in: .whitespaces).lowercased()
    guard !sub.isEmpty, !fqdnOffHosted(info["fqdn"], subdomain: sub, zones: zones) else { return nil }
    var hits: [String: String] = [:]
    if let fqdn = fqdn(info["fqdn"], subdomain: sub, zones: zones) {
      hits = hosts.filter { hostOf($0.value) == fqdn }
    }
    if hits.isEmpty {
      let names = Set(zones.map { "\(sub).\($0)" })
      hits = hosts.filter { names.contains(hostOf($0.value)) }
    }
    return hits.count == 1 ? hits.first?.key : nil
  }

  /// Keys a sealed body's `data` may not set: the relay's own (`subdomain`,
  /// `fqdn`: the box that sealed it would choose them) and this phone's
  /// (`k2ServerId`, `k2KeyId`). K2PushSealed sets `subdomain` from
  /// `srv.sub` or the key, `k2ServerId` / `k2KeyId` from the key that opened
  /// it; `fqdn` is dropped.
  static let relayOwnedKeys: Set<String> = ["subdomain", "fqdn", "k2ServerId", "k2KeyId"]

  /// The phone's own keys: only K2PushSealed sets them (the saved server
  /// whose key opened a sealed push, and that key's id).
  static let phoneOwnedKeys: [String] = ["k2ServerId", "k2KeyId"]

  /// A clear (not sealed) payload without the phone's own keys: a server
  /// can't name a saved server by its phone-local id.
  static func clearPayload(_ info: [AnyHashable: Any]) -> [AnyHashable: Any] {
    var out = info
    for k in phoneOwnedKeys { out.removeValue(forKey: k) }
    return out
  }

  /// A delivered notification's userInfo, which may be a sealed push the
  /// NSE opened or a clear one that never passed the NSE: `k2ServerId`
  /// stays only when `k2KeyId` names a key this phone holds for that very
  /// server (`keyIdsFor`, K2PushKeys). Otherwise `k2ServerId` goes and a
  /// non-empty `k2KeyId` stays as the sealed mark: the app then opens no
  /// server for it (a sealed push whose server or key is gone fails closed;
  /// a clear payload that sets it only blanks its own tap).
  static func verifiedUserInfo(
    _ info: [AnyHashable: Any], keyIdsFor: (String) -> [String]
  ) -> [AnyHashable: Any] {
    let server = ((info["k2ServerId"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    let keyId = ((info["k2KeyId"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    if !server.isEmpty, !keyId.isEmpty, keyIdsFor(server).contains(keyId) { return info }
    var out = info
    out.removeValue(forKey: "k2ServerId")
    if keyId.isEmpty { out.removeValue(forKey: "k2KeyId") }
    return out
  }

  /// A sealed body's `data` as userInfo strings, without relayOwnedKeys.
  static func sealedData(_ data: [String: Any]?) -> [String: Any] {
    var info: [String: Any] = [:]
    for (k, v) in data ?? [:] where !relayOwnedKeys.contains(k) {
      if let s = v as? String { info[k] = s } else if let n = v as? NSNumber { info[k] = n.stringValue }
    }
    return info
  }
}
