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
//   - A push: `{kind: "e2e", v, e2e}` like a sealed alert (HPKE PSK,
//     K2PushSealed: the same code as the NSE, and the same replay check),
//     opened here in the app. Inside, `data` is the call push's:
//     `{kind: "call", callId, conversationId, callState, video?}`, the title
//     the caller. A ring → `reportNewIncomingCall`; anything else (a done
//     state, or a push that can't be opened) is reported AND ended at once,
//     because iOS terminates an app that doesn't report a call for every
//     VoIP push before the completion handler, and stops delivering them.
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
    let action: K2VoipRing.Action
    switch K2PushSealed.unseal(payload.dictionaryPayload) {
    case .success(let u):
      action = K2VoipRing.action(info: u.userInfo, title: u.title)
    case .failure(let f):
      // Before the first unlock (`locked`), no key, a replay of a blob the
      // NSE opened first: reported and ended (K2CallShim.reportFailed).
      action = K2VoipRing.action(info: nil, title: nil, failure: f.rawValue)
    }
    switch action {
    case .ring: voipLog("push: ring")
    case .end(_, let reason): voipLog("push: end \(reason.rawValue)")
    case .fail(let why): voipLog("push: failed (\(why))")
    }
    // `completion` runs once CallKit has the call (K2CallShim.reportVoip).
    K2CallShim.shared.reportVoip(action, completion: completion)
  }
}
