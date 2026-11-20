// A DM call's native ring (PushKit VoIP push + CallKit): the rules, with no
// UIKit, CallKit or PushKit. ONE source shared by the k2-push plugin and the
// Notification Service Extension (project.yml), and checked on a Mac with
// plain swiftc (VoipCheck/main.swift):
//
//   swiftc Sources/K2VoipRing.swift VoipCheck/main.swift -o /tmp/k2voip && /tmp/k2voip
//
// What lives here:
//   - The CallKit UUID of a call: made from Sew's call id (digits), so the
//     same call always gets the same UUID. A second VoIP push for a call
//     already ringing collapses into it (CallKit answers
//     `callUUIDAlreadyExists`), and the app can tell the call id back from a
//     UUID with no table.
//   - Which CallKit step a VoIP push becomes (`action`): a ring, the end of
//     a ring, or a failed push (reported and ended at once: iOS requires a
//     reported call for EVERY VoIP push, see K2VoipPush.swift).
//   - The double ring: the app records each call id it reported to CallKit
//     in the App Group (`markReported`). The NSE shows a `ringing` alert push
//     for a recorded call quietly (no sound, no Accept / Decline), else as
//     before. See `nseRing` for the race.
//   - A done push (missed / ended / answered elsewhere) seen by the NSE:
//     recorded in the App Group with a Darwin notification, so the app (it
//     runs while CallKit rings) ends the ring with the right reason.

import Foundation

public enum K2VoipRing {
  /// The App Group both processes share (K2PushKeys.appGroup, K2CallPush).
  public static let appGroupId = "group.com.alakazamlabs.k2so.companion"
  /// Call id → when the app reported it to CallKit (seconds since 1970).
  public static let reportedKey = "k2.voip.reported.v1"
  /// Call id → the done push's `callState`, for the app to end the ring.
  public static let doneKey = "k2.voip.done.v1"
  /// Posted by the NSE after it wrote `doneKey`.
  public static let doneDarwinName = "com.alakazamlabs.k2so.companion.voip.done"

  /// A reported call counts for the NSE this long (a ring lasts 45 s on Sew).
  public static let reportedTTL: Double = 120
  /// An unopened ring push (a replay of the VoIP push's own blob) is taken
  /// for the VoIP ring when any call was reported this recently.
  public static let unopenedWindow: Double = 60
  /// The app ends a ring nobody answered or ended after this (Sew's ring is
  /// 45 s; the webview's own fallback is 60 s, dmCall.ts RING_FALLBACK_MS).
  public static let ringTimeoutSecs: Double = 60
  /// An answered call the engine never took up (its join failed, or never
  /// ran) is ended after this.
  public static let answerTimeoutSecs: Double = 60

  // ── The CallKit UUID ─────────────────────────────────────────────────

  /// 8-4 hex, then the call id's digits, zero-padded to 20 (they are hex
  /// digits too). Not a random or name-based UUID; CallKit only needs it
  /// unique per call.
  static let uuidPrefix = "6B320CA1-1000-"

  /// Sew's call ids are decimal, at most 20 digits. Anything else: nil.
  public static func callIdDigits(_ v: Any?) -> String? {
    let raw: String?
    if let s = v as? String { raw = s } else if let n = v as? NSNumber { raw = n.stringValue } else { raw = nil }
    guard let s = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty, s.count <= 20,
      s.allSatisfy({ $0.isASCII && $0.isNumber })
    else { return nil }
    return s
  }

  public static func uuid(callId: String) -> UUID? {
    guard let digits = callIdDigits(callId) else { return nil }
    let padded = String(repeating: "0", count: 20 - digits.count) + digits
    let a = padded.prefix(4)
    let b = padded.dropFirst(4).prefix(4)
    let c = padded.dropFirst(8)
    return UUID(uuidString: "\(uuidPrefix)\(a)-\(b)-\(c)")
  }

  /// The call id a `uuid(callId:)` UUID was made from (nil: not one of ours).
  public static func callId(of uuid: UUID) -> String? {
    let s = uuid.uuidString
    guard s.hasPrefix(uuidPrefix) else { return nil }
    let digits = s.dropFirst(uuidPrefix.count).filter { $0 != "-" }
    guard digits.count == 20, digits.allSatisfy({ $0.isASCII && $0.isNumber }) else { return nil }
    let trimmed = digits.drop { $0 == "0" }
    return trimmed.isEmpty ? "0" : String(trimmed)
  }

  // ── Which CallKit step a VoIP push is ────────────────────────────────

  /// How CallKit says a call ended (CXCallEndedReason, mapped in the shim).
  public enum EndReason: String, Equatable {
    case remoteEnded
    case answeredElsewhere
    case declinedElsewhere
    case unanswered
    case failed
  }

  public struct Ring: Equatable {
    /// Sew's call id (digits).
    public let callId: String
    /// The DM's conversation id (digits): the join is `{dm: conv}`.
    public let conv: String
    /// The saved server whose key opened the push (`k2ServerId`).
    public let server: String
    /// The caller's name as the push titled it.
    public let caller: String
    public let video: Bool
  }

  public enum Action: Equatable {
    /// `reportNewIncomingCall`.
    case ring(Ring)
    /// Report it (it may be ringing already), then end it with `reason`.
    case end(callId: String, reason: EndReason)
    /// Report a call and end it at once (`.failed`): why, for the log.
    case fail(String)
  }

  /// The end reason of a done push's `callState` (nil: a ring).
  public static func endReason(callState: String) -> EndReason? {
    switch callState.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
    case "", "ringing": return nil
    case "missed": return .unanswered
    case "answered": return .answeredElsewhere
    case "declined": return .declinedElsewhere
    default: return .remoteEnded
    }
  }

  static func string(_ info: [String: Any], _ key: String) -> String {
    if let s = info[key] as? String { return s.trimmingCharacters(in: .whitespacesAndNewlines) }
    if let n = info[key] as? NSNumber { return n.stringValue }
    return ""
  }

  static func truthy(_ v: String) -> Bool {
    ["1", "true", "yes", "video"].contains(v.lowercased())
  }

  /// A VoIP push after the app tried to open it: `info` is the unsealed
  /// push's userInfo (K2PushSealed: the sealed `data` as strings, plus
  /// `k2ServerId`), nil when it couldn't be opened (`failure` says why).
  /// `title` is the sealed title: the caller.
  public static func action(info: [String: Any]?, title: String?, failure: String? = nil) -> Action {
    guard let info = info else { return .fail(failure ?? "unopened") }
    guard string(info, "kind") == "call" else { return .fail("not a call") }
    guard let callId = callIdDigits(info["callId"]) else { return .fail("no call id") }
    if let reason = endReason(callState: string(info, "callState")) {
      return .end(callId: callId, reason: reason)
    }
    guard let conv = callIdDigits(info["conversationId"]) else { return .fail("no conversation") }
    let server = string(info, "k2ServerId")
    guard !server.isEmpty else { return .fail("no server") }
    var caller = (title ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    if caller.isEmpty || caller == "K2" {
      let named = string(info, "callerName")
      caller = named.isEmpty ? "K2 call" : named
    }
    let video = truthy(string(info, "video")) || string(info, "media").lowercased() == "video"
    return .ring(Ring(callId: callId, conv: conv, server: server, caller: caller, video: video))
  }

  // ── The double ring (NSE) ────────────────────────────────────────────

  public enum NseRing: Equatable {
    /// As before: K2's ringtone, Accept / Decline.
    case show
    /// CallKit rings it already: no sound, no buttons, the passive level.
    case quiet
  }

  /// A `ringing` call push in the NSE. Quiet only when the app already
  /// reported this call to CallKit; otherwise shown.
  ///
  /// The race: the VoIP push and the alert push travel separately. When the
  /// alert push is opened first the call isn't recorded yet, so it rings as
  /// a notification too; the app then removes that notification as soon as
  /// it reports the call (K2CallShim `clearRingNotifications`, again a few
  /// seconds later for an NSE still at work). A double ring for a moment is
  /// the price; a ring suppressed for a call CallKit never showed would be
  /// a missed call, so nothing here guesses.
  public static func nseRing(callId: String, reported: [String: Double], now: Double) -> NseRing {
    guard let at = reported[callId], now - at <= reportedTTL, at - now <= 5 else { return .show }
    return .quiet
  }

  /// A ring push the NSE couldn't open (a `replay`: the VoIP push carried
  /// the same sealed blob and the app opened it first; or no key). With a
  /// call reported in the last `unopenedWindow` it is that call: quiet.
  /// Else shown, as before.
  public static func nseUnopenedRing(reported: [String: Double], now: Double) -> NseRing {
    reported.values.contains { now - $0 <= unopenedWindow && $0 - now <= 5 } ? .quiet : .show
  }

  /// Entries younger than `reportedTTL` (the rest are of no use to anyone).
  public static func pruned(_ reported: [String: Double], now: Double) -> [String: Double] {
    reported.filter { now - $0.value <= reportedTTL && $0.value - now <= 5 }
  }

  // ── The App Group store ──────────────────────────────────────────────

  static var defaults: UserDefaults? { UserDefaults(suiteName: appGroupId) }

  /// The app, just before `reportNewIncomingCall`.
  public static func markReported(_ callId: String, now: Double = Date().timeIntervalSince1970) {
    guard let d = defaults else { return }
    var m = pruned(d.dictionary(forKey: reportedKey) as? [String: Double] ?? [:], now: now)
    m[callId] = now
    d.set(m, forKey: reportedKey)
  }

  /// CallKit refused the call (Do Not Disturb, blocked): the alert ring may show.
  public static func unmarkReported(_ callId: String) {
    guard let d = defaults, var m = d.dictionary(forKey: reportedKey) as? [String: Double] else { return }
    m[callId] = nil
    d.set(m, forKey: reportedKey)
  }

  public static func reported() -> [String: Double] {
    defaults?.dictionary(forKey: reportedKey) as? [String: Double] ?? [:]
  }

  /// The NSE: a done push for `callId`. The app ends the ring when it hears
  /// the Darwin notification (or on its next look).
  public static func noteDone(callId: String, callState: String) {
    guard let d = defaults else { return }
    var m = d.dictionary(forKey: doneKey) as? [String: String] ?? [:]
    m[callId] = callState
    // A handful at most: a ring lasts under a minute.
    if m.count > 20 { m = [callId: callState] }
    d.set(m, forKey: doneKey)
    CFNotificationCenterPostNotification(
      CFNotificationCenterGetDarwinNotifyCenter(), CFNotificationName(doneDarwinName as CFString), nil, nil, true)
  }

  /// The app: the done pushes the NSE recorded, emptied as they are read.
  public static func takeDone() -> [String: String] {
    guard let d = defaults, let m = d.dictionary(forKey: doneKey) as? [String: String], !m.isEmpty else { return [:] }
    d.removeObject(forKey: doneKey)
    return m
  }
}
