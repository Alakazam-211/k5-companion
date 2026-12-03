// A DM call's native ring: PushKit's VoIP push (the server side is K2's;
// the payload is the sealed call push, see below). The rules are in
// K2VoipRing.swift; CallKit is K2CallShim's one provider.
//
//   - The registry is made once, on the main queue as the app launches
//     (K2PushPlugin.init), so a VoIP push that launched the app is handed
//     over. PushKit's token is kept here (UserDefaults, no secret: it only
//     addresses this install) and goes to JS (`callOp voipToken`, event
//     `voipToken`), which sends it with each server's device registration
//     (src/lib/voipPush.ts, field `voipToken`).
//   - A push (K2 0.46.17): byte for byte today's call alert, sent by VoIP
//     only for a real ring (category K2_CALL, kind call, ringing). Three
//     forms, all handled:
//       (a) sealed `{aps, kind: "e2e", v, e2e}` (HPKE PSK), opened here in
//           the app with the NSE's own code (K2PushSealed, the same replay
//           check) to `{kind: "call", callId, conversationId, callState}`,
//           the title the caller (no video key in any call push: a ring
//           is reported as audio);
//       (b) clear: `{aps: {alert: {title: caller}}, kind: "call", callId,
//           conversationId, callState, badgeKey, subdomain, instanceId}`,
//           its server the saved one at `<subdomain>.<zone>` (K2HostedZones)
//           (K2CallPush.server);
//       (c) no content: "K2" / "Incoming call", kind, badgeKey, subdomain,
//           instanceId and no ids (sealed-only owners, a key table that
//           couldn't be read, a sealed send the relay refused). It rings at
//           once as "Incoming call"; its call is looked up natively, in this
//           process, on K2's `GET /cli/home-chat/calls` with the server's
//           login from the Keychain (K2CallLookup; works with the webview
//           asleep; taken only when exactly one call rings). A server
//           without the route, or no login or server here: the webview
//           finds it among its Home chat sockets' rings (dmCall.ts
//           `resolveGenericRing`) and hands the ids back (`callOp
//           voipResolve`). Answer waits on the lookup; not found within
//           K2VoipRing.genericResolveSecs, the call ends as failed. A sealed
//           ring that can't be opened (before the first unlock, no key)
//           rings the same way; a replay (the NSE opened that very blob
//           first, the relay's alert fallback) is reported and ended: it
//           rings as the notification.
//     A ring is `reportNewIncomingCall`; anything else is reported AND
//     ended at once, because iOS terminates an app that doesn't report a
//     call for every VoIP push before the completion handler, and stops
//     delivering them. A second push for a call already reported collapses
//     into it (the same UUID; K2VoipRing.ringStep).
//   - The NSE's done pushes (missed / ended / answered elsewhere) reach the
//     app through the App Group and a Darwin notification
//     (K2VoipRing.noteDone): the ring ends with the matching reason.
//
// No Apple portal change: PushKit VoIP pushes need only the aps-environment
// entitlement the app has, `voip` in UIBackgroundModes (Info.ios.plist,
// the generated Info.plist, project.yml), and CallKit. The relay sends them
// with apns-push-type `voip` to the topic `<bundle id>.voip`.

import Foundation
import PushKit
import UIKit
import os.log

private func voipLog(_ message: String) {
  os_log("[K2Voip] %{public}@", log: OSLog(subsystem: "com.alakazamlabs.k2so.companion", category: "k2voip"), type: .default, message)
}

@available(iOS 14.0, *)
final class K2VoipPush: NSObject, PKPushRegistryDelegate {
  static let shared = K2VoipPush()
  static let tokenKey = "k2.voip.token.v1"

  private var registry: PKPushRegistry?
  private var observing = false
  /// The token changed: hex, or "" when PushKit took it back. Main queue.
  var onToken: ((String) -> Void)?

  /// PushKit's token for this install (nil: none yet).
  var token: String? {
    guard let t = UserDefaults.standard.string(forKey: Self.tokenKey), !t.isEmpty else { return nil }
    return t
  }

  /// Once, on the main queue, as early in the launch as the plugin runs.
  func start() {
    guard registry == nil else { return }
    let r = PKPushRegistry(queue: .main)
    r.delegate = self
    r.desiredPushTypes = [.voIP]
    registry = r
    observeNseDone()
    // Done pushes the NSE saw while nobody listened.
    K2CallShim.shared.endRingsFromNse()
  }

  private func observeNseDone() {
    guard !observing else { return }
    observing = true
    CFNotificationCenterAddObserver(
      CFNotificationCenterGetDarwinNotifyCenter(),
      Unmanaged.passUnretained(self).toOpaque(),
      { _, _, _, _, _ in
        K2CallShim.shared.endRingsFromNse()
      },
      K2VoipRing.doneDarwinName as CFString,
      nil,
      .deliverImmediately)
  }

  // ── PKPushRegistryDelegate ────────────────────────────────────────────

  func pushRegistry(_ registry: PKPushRegistry, didUpdate pushCredentials: PKPushCredentials, for type: PKPushType) {
    guard type == .voIP else { return }
    let hex = pushCredentials.token.map { String(format: "%02x", $0) }.joined()
    let before = token
    UserDefaults.standard.set(hex, forKey: Self.tokenKey)
    voipLog("token, length \(pushCredentials.token.count)")
    if before != hex { onToken?(hex) }
  }

  func pushRegistry(_ registry: PKPushRegistry, didInvalidatePushTokenFor type: PKPushType) {
    guard type == .voIP else { return }
    UserDefaults.standard.removeObject(forKey: Self.tokenKey)
    onToken?("")
  }

  func pushRegistry(
    _ registry: PKPushRegistry, didReceiveIncomingPushWith payload: PKPushPayload, for type: PKPushType,
    completion: @escaping () -> Void
  ) {
    guard type == .voIP else {
      completion()
      return
    }
    let info = payload.dictionaryPayload
    let action: K2VoipRing.Action
    if K2PushSealed.kind(of: info) != nil {
      switch K2PushSealed.unseal(info) {
      case .success(let u):
        action = K2VoipRing.action(info: u.userInfo, title: u.title)
      case .failure(let f):
        action = K2VoipRing.action(info: nil, title: nil, failure: f.rawValue)
      }
    } else {
      // The clear ring, or the no-content one.
      action = K2VoipRing.action(info: Self.clearInfo(info), title: Self.alertTitle(info))
    }
    let hints = Self.hints(info)
    switch action {
    case .ring: voipLog("push: ring")
    case .end(_, let reason): voipLog("push: end \(reason.rawValue)")
    case .fail(let why): voipLog("push: failed (\(why))")
    }
    // `completion` runs once CallKit has the call (K2CallShim.reportVoip).
    K2CallShim.shared.reportVoip(action, hints: hints, completion: completion)
  }

  /// A clear push's keys as strings (no `aps`), with `k2ServerId` when one
  /// saved server is its sender. The payload's own `k2ServerId` is never
  /// kept: only K2PushSealed or this lookup sets it.
  static func clearInfo(_ payload: [AnyHashable: Any]) -> [String: Any] {
    let info = K2HostedZones.clearPayload(payload)
    var out: [String: Any] = [:]
    for (k, v) in info {
      guard let k = k as? String, k != "aps" else { continue }
      if let s = v as? String { out[k] = s } else if let n = v as? NSNumber { out[k] = n.stringValue }
    }
    if let server = K2CallPush.server(for: info, hosts: K2CallPush.hosts()) {
      out["k2ServerId"] = server
    }
    return out
  }

  static func alertTitle(_ info: [AnyHashable: Any]) -> String? {
    let alert = (info["aps"] as? [String: Any])?["alert"]
    if let a = alert as? [String: Any] { return a["title"] as? String }
    return nil
  }

  /// The clear keys that point at the server, for a generic ring's lookup.
  static func hints(_ info: [AnyHashable: Any]) -> [String: String] {
    var h: [String: String] = [:]
    for key in ["subdomain", "badgeKey", "instanceId"] {
      if let v = (info[key] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !v.isEmpty { h[key] = v }
    }
    if let server = K2CallPush.server(for: info, hosts: K2CallPush.hosts()) { h["server"] = server }
    return h
  }
}
