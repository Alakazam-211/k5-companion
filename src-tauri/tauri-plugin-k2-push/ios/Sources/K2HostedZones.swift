import Foundation

// The hosted zones: a hosted box answers at `<label>.<zone>`. The app's own
// list, the same as the webview's src/lib/hostedZones.ts (KEEP IN SYNC);
// never taken from a server. To add a partner zone, add one line.
//
// One box can answer under the same label in two zones. Those names are
// separate saved servers with separate tokens: the label is used here only
// to pick which saved server a push is about.

enum K2HostedZones {
  static let zones: [String] = [
    "k2.dev",
    "k5.dev",
  ]

  private static let labelChars = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyz0123456789-")
  private static let hostChars = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyz0123456789.-")

  /// The tunnel label of an apex hosted host `<label>.<zone>`: one label of
  /// `[a-z0-9-]`, a zone in the list (whole labels), not the edge's own
  /// `app` / `www`. Case-insensitive; nil otherwise (nested names, a port,
  /// a trailing dot, other domains).
  static func label(ofHost host: String, zones: [String] = K2HostedZones.zones) -> String? {
    let h = host.lowercased()
    guard let dot = h.firstIndex(of: ".") else { return nil }
    let label = String(h[..<dot])
    let zone = String(h[h.index(after: dot)...])
    guard !label.isEmpty, label != "app", label != "www",
      label.unicodeScalars.allSatisfy({ labelChars.contains($0) }),
      zones.contains(zone)
    else { return nil }
    return label
  }

  /// A push's `fqdn` as a bare lowercase host (one trailing dot dropped),
  /// or nil for junk (a port, a scheme, a path, no dot).
  static func fqdn(_ v: Any?) -> String? {
    guard var h = (v as? String)?.trimmingCharacters(in: .whitespaces).lowercased() else { return nil }
    if h.hasSuffix(".") { h.removeLast() }
    guard h.contains("."), !h.hasPrefix("."), !h.contains(".."),
      h.unicodeScalars.allSatisfy({ hostChars.contains($0) })
    else { return nil }
    return h
  }
}
