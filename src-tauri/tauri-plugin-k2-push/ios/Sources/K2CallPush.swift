// DM calls' push in the app (K2 0.46.13 push kind `call`; brief
// companion-home-people-groups-brief-v1 §3). The Notification Service
// Extension shapes the push (NotificationService.swift `callContent`); this
// file is the app's side:
//
//   - The two categories. `K2_CALL` (the ring) carries Accept and Decline;
//     `K2_CALL_DONE` (the one push that replaces it: Answered on another
//     device / Missed call / Call ended) carries none. The NSE sets them on
//     every call push, so they work on a relay that doesn't send
//     `aps.category` (`call-aps`). KEEP THE IDS IN SYNC with the NSE.
//   - Accept (`.foreground`): opens the app; the tap goes to the webview
//     with `action: "accept"`, which joins `{dm}` (that join answers the
//     ring).
//   - Decline (background, no app on screen): `POST /cli/voice/call/decline
//     {dm, callId}` from here, on the server the sealed push came from, with
//     this phone's login there (the Keychain copy, K2SecureTokens) and the
//     server's address (`hosts`, written by Rust whenever the webview's
//     servers change). Without either (a push from before the first launch
//     that wrote them), the decline goes to the webview as a tap with
//     `action: "decline"`, which sends it when it runs.
//   - A tap (the notification itself): opens the app; the webview opens the
//     DM by `conversationId`.
//
// Not VoIP or CallKit in v1: the ring is a time-sensitive notification.

import Foundation
import UIKit
import UserNotifications

enum K2CallPush {
  static let ringCategory = "K2_CALL"
  static let doneCategory = "K2_CALL_DONE"
  static let acceptAction = "K2_CALL_ACCEPT"
  static let declineAction = "K2_CALL_DECLINE"
  /// Server id → base URL (`https://host`). Addresses only, no secret.
  static let hostsKey = "k2.call.hosts.v1"

  static func isCall(_ info: [AnyHashable: Any]) -> Bool {
    (info["kind"] as? String) == "call"
  }

  /// Once per launch, before any call push can be shown with its buttons.
  /// Keeps any other category the app may register.
  static func registerCategories() {
    let accept = UNNotificationAction(identifier: acceptAction, title: "Accept", options: [.foreground])
    let decline = UNNotificationAction(identifier: declineAction, title: "Decline", options: [.destructive])
    let ring = UNNotificationCategory(
      identifier: ringCategory, actions: [accept, decline], intentIdentifiers: [], options: [])
    let done = UNNotificationCategory(identifier: doneCategory, actions: [], intentIdentifiers: [], options: [])
    let center = UNUserNotificationCenter.current()
    center.getNotificationCategories { existing in
      var all = existing.filter { $0.identifier != ringCategory && $0.identifier != doneCategory }
      all.insert(ring)
      all.insert(done)
      center.setNotificationCategories(all)
    }
  }

  // ── The servers' addresses ───────────────────────────────────────────

  static func setHosts(_ hosts: [String: String]) {
    guard !hosts.isEmpty else { return }
    UserDefaults.standard.set(hosts, forKey: hostsKey)
  }

  static func hosts() -> [String: String] {
    UserDefaults.standard.dictionary(forKey: hostsKey) as? [String: String] ?? [:]
  }

  // ── Ring for incoming calls (Settings → Calls; src/zen/calls/callRing.ts) ──

  /// In the App Group's UserDefaults, for the Notification Service
  /// Extension: false = a ring push gets no sound and the normal level.
  /// Never written = ring. KEEP THE KEY IN SYNC with NotificationService.swift.
  static let ringKey = "k2.call.ring.v1"
  static let appGroupId = "group.com.alakazamlabs.k2so.companion"

  /// false: no App Group here (the extension then keeps ringing).
  static func setRing(_ on: Bool) -> Bool {
    guard let d = UserDefaults(suiteName: appGroupId) else { return false }
    d.set(on, forKey: ringKey)
    return true
  }

  static func ringOn() -> Bool {
    UserDefaults(suiteName: appGroupId)?.object(forKey: ringKey) as? Bool ?? true
  }

  private static func hostOf(_ url: String) -> String {
    URL(string: url)?.host?.lowercased() ?? ""
  }

  /// The saved server a call push came from: the sealed push's own key
  /// names it (`k2ServerId`, K2PushSealed). Else by host: the push's `fqdn`
  /// (if a relay adds it) when a saved server is at exactly that host, else
  /// under the same label in another hosted zone; else `<subdomain>.<zone>`
  /// in any hosted zone (K2HostedZones; the relay stamps `subdomain`). One
  /// hit wins. Several that are one box saved under different zones (no
  /// two on one host) give the lowest id, for a stable pick: each keeps
  /// its own token, so a Decline goes to that entry's own address. Anything
  /// else is ambiguous.
  static func server(for info: [AnyHashable: Any], hosts: [String: String], zones: [String] = K2HostedZones.zones) -> String? {
    if let id = info["k2ServerId"] as? String, hosts[id] != nil { return id }
    let sub = ((info["subdomain"] as? String) ?? "").trimmingCharacters(in: .whitespaces).lowercased()
    var hits: [String: String] = [:]
    if let fqdn = K2HostedZones.fqdn(info["fqdn"]) {
      let label = K2HostedZones.label(ofHost: fqdn, zones: zones)
      if sub.isEmpty || label == nil || label == sub {
        hits = hosts.filter { hostOf($0.value) == fqdn }
        if hits.isEmpty, let label = label {
          hits = hosts.filter { K2HostedZones.label(ofHost: hostOf($0.value), zones: zones) == label }
        }
      }
    }
    if hits.isEmpty {
      guard !sub.isEmpty else { return nil }
      let names = Set(zones.map { "\(sub).\($0)" })
      hits = hosts.filter { entry in names.contains(hostOf(entry.value)) }
    }
    if hits.count == 1 { return hits.first?.key }
    guard hits.count > 1 else { return nil }
    let hitHosts = hits.values.map { hostOf($0) }
    let labels = Set(hitHosts.compactMap { K2HostedZones.label(ofHost: $0, zones: zones) })
    guard Set(hitHosts).count == hits.count, labels.count == 1,
      hitHosts.allSatisfy({ K2HostedZones.label(ofHost: $0, zones: zones) != nil })
    else { return nil }
    return hits.keys.sorted().first
  }

  private static func digits(_ v: Any?) -> String? {
    guard let s = (v as? String)?.trimmingCharacters(in: .whitespaces), !s.isEmpty,
      s.count <= 20, s.allSatisfy({ $0.isASCII && $0.isNumber })
    else { return nil }
    return s
  }

  // ── Decline in the background ───────────────────────────────────────

  enum DeclineOutcome: String {
    case declined
    case refused
    case failed
    /// No ids, server, address or login here: the webview has to send it.
    case unsendable
  }

  /// `POST /cli/voice/call/decline {dm, callId}` (Sew's call id) on the
  /// push's server. Calls `done` once, on any queue.
  static func decline(_ info: [AnyHashable: Any], done: @escaping (DeclineOutcome) -> Void) {
    guard let conv = digits(info["conversationId"]), let callId = digits(info["callId"]) else {
      done(.unsendable)
      return
    }
    let hosts = hosts()
    guard let server = server(for: info, hosts: hosts), let base = hosts[server],
      let url = URL(string: base.trimmingCharacters(in: CharacterSet(charactersIn: "/")) + "/cli/voice/call/decline"),
      let token = K2SecureTokens.get(server: server),
      let body = try? JSONSerialization.data(withJSONObject: ["dm": conv, "callId": callId])
    else {
      done(.unsendable)
      return
    }
    var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 15)
    req.httpMethod = "POST"
    req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    req.setValue("application/json", forHTTPHeaderField: "Content-Type")
    req.httpBody = body
    URLSession.shared.dataTask(with: req) { _, response, error in
      if error != nil {
        done(.failed)
        return
      }
      let status = (response as? HTTPURLResponse)?.statusCode ?? 0
      done((200..<300).contains(status) ? .declined : .refused)
    }.resume()
  }
}
