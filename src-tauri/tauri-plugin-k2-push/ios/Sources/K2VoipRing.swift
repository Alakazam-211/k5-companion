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
  /// A generic ring (no ids) whose call the webview didn't find in this
  /// long ends as failed (Answer waits on that lookup; ringing doesn't).
  public static let genericResolveSecs: Double = 15
  /// How many `none` answers in a row end the lookup (see `lookupDelays`).
  public static let lookupNoneTries = 2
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

  /// A ring. K2 sends VoIP pushes for real rings only (0.46.17): sealed,
  /// clear, or the generic "K2 / Incoming call" with no content. A ring
  /// missing any of the ids is `generic`: CallKit still rings it, and the
  /// answer is the webview's to find (dmCall.ts `adoptAnsweredDmCall`).
  public struct Ring: Equatable {
    /// Sew's call id (digits); nil on the generic push.
    public let callId: String?
    /// The DM's conversation id (digits): the join is `{dm: conv}`.
    public let conv: String?
    /// The saved server the push came from (`k2ServerId`, or the clear
    /// push's `subdomain` matched to a saved server).
    public let server: String?
    /// The caller's name as the push titled it, else `genericCaller`.
    /// No video flag: K2's call pushes carry none, so a ring is reported as
    /// audio (video starts in the call, as the engine says).
    public let caller: String

    public init(callId: String?, conv: String?, server: String?, caller: String) {
      self.callId = callId
      self.conv = conv
      self.server = server
      self.caller = caller
    }

    /// Not enough to join from native: the webview looks the call up.
    public var generic: Bool { callId == nil || conv == nil || server == nil }
  }

  /// What CallKit shows for a ring that doesn't name its caller.
  public static let genericCaller = "Incoming call"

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

  /// A VoIP push after the app tried to read it: `info` holds the push's
  /// keys as strings (the unsealed userInfo, or the clear push's own, with
  /// `k2ServerId` when a saved server was found), nil when a sealed push
  /// couldn't be opened (`failure` says why). `title` is the push's title.
  ///
  /// Every VoIP push from K2 is a ring, so a push we can't read rings as
  /// the generic caller, except a `replay`: the NSE already opened this very
  /// blob (the relay's alert fallback, byte for byte) and rings it there.
  public static func action(info: [String: Any]?, title: String?, failure: String? = nil) -> Action {
    guard let info = info else {
      if failure == "replay" { return .fail("replay") }
      return .ring(Ring(callId: nil, conv: nil, server: nil, caller: genericCaller))
    }
    let kind = string(info, "kind")
    guard kind.isEmpty || kind == "call" else { return .fail("not a call: \(kind)") }
    let callId = callIdDigits(info["callId"])
    if let id = callId, let reason = endReason(callState: string(info, "callState")) {
      return .end(callId: id, reason: reason)
    }
    let conv = callIdDigits(info["conversationId"])
    let server = string(info, "k2ServerId")
    var caller = (title ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    if caller.isEmpty || caller == "K2" || caller == "K5" {
      let named = string(info, "callerName")
      caller = named.isEmpty ? genericCaller : named
    }
    return .ring(Ring(callId: callId, conv: conv, server: server.isEmpty ? nil : server, caller: caller))
  }

  /// What the app does with a ring for `callId`.
  public enum RingStep: Equatable {
    /// A new ring: report it.
    case report
    /// Ringing or answered here already (a second VoIP push, or the relay's
    /// retry): report it under the same UUID. CallKit answers
    /// `callUUIDAlreadyExists` and the call that is up stays as it is; iOS's
    /// rule (a call reported for every VoIP push) holds, as a CallKit call
    /// for this push is in progress.
    case collapse
    /// Reported here a moment ago and already over (declined, missed): a
    /// late duplicate. Reported and ended at once, so it never rings again.
    case reportAndEnd
  }

  public static func ringStep(callId: String?, live: Bool, reported: [String: Double], now: Double) -> RingStep {
    guard let id = callId else { return .report }
    if live { return .collapse }
    if let at = reported[id], now - at <= reportedTTL, at - now <= 5 { return .reportAndEnd }
    return .report
  }

  // ── The generic ring's lookup (K2 `GET /cli/home-chat/calls`) ───────

  /// K2's route for the rings for this login, and its fields: in ONE place
  /// (K2 confirms the final shape once its head is green).
  public enum CallsRoute {
    public static let path = "/cli/home-chat/calls"
    static let chat = "chat"
    static let live = "live"
    static let connecting = "connecting"
    static let calls = "calls"
    static let callId = "callId"
    static let conv = "conv"
    /// false for an entry that is no longer ringing (K2 0.46.17 lists each
    /// call as `hello` shows it); absent counts as ringing.
    static let ringing = "ringing"
    /// The 404 that means Home chat is off on that server (no call can ring).
    static let homeChatOff = "home_chat_off"
  }

  public enum Lookup: Equatable {
    /// Exactly one ringing call.
    case found(callId: String, conv: String)
    /// Nothing ringing, or more than one (they can't be told apart).
    case none
    /// Not yet (`chat: connecting` right after a daemon restart, a 503, a
    /// network error): ask again in a moment.
    case retry
    /// A server without the route (a plain 404, 405): the webview looks.
    case unsupported
    /// It can't ring (Home chat off, `chat: unavailable`, refused).
    case failed
  }

  /// The error code of a K2 refusal: `{error: "x"}`, `{code: "x"}` or
  /// `{error: {code: "x"}}`.
  static func errorCode(_ json: [String: Any]?) -> String {
    guard let j = json else { return "" }
    if let e = j["error"] as? String { return e }
    if let e = j["error"] as? [String: Any], let c = e["code"] as? String { return c }
    return (j["code"] as? String) ?? ""
  }

  /// One answer of the calls route (`status` 0: no answer at all).
  public static func lookup(status: Int, body: Data?) -> Lookup {
    let json = body.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]
    switch status {
    case 200:
      guard let j = json else { return .retry }
      let chat = string(j, CallsRoute.chat)
      if chat == CallsRoute.connecting { return .retry }
      // Trusted only when the chat is live.
      guard chat == CallsRoute.live else { return .failed }
      let calls = (j[CallsRoute.calls] as? [[String: Any]]) ?? []
      let ringing = calls.compactMap { c -> (String, String)? in
        if let r = c[CallsRoute.ringing] as? Bool, !r { return nil }
        guard let id = callIdDigits(c[CallsRoute.callId]), let conv = callIdDigits(c[CallsRoute.conv]) else { return nil }
        return (id, conv)
      }
      guard ringing.count == 1, let one = ringing.first else { return .none }
      return .found(callId: one.0, conv: one.1)
    case 404:
      return errorCode(json) == CallsRoute.homeChatOff ? .failed : .unsupported
    case 405, 501:
      return .unsupported
    case 0, 408, 429, 500, 502, 503, 504:
      return .retry
    default:
      return .failed
    }
  }

  /// When the app asks again, in seconds from the ring (inside
  /// `genericResolveSecs`). A `none` is asked once more too: the ring may be
  /// a moment behind its push.
  public static let lookupDelays: [Double] = [0, 1, 2.5, 5, 9]

  // ── The double ring (NSE) ────────────────────────────────────────────

  public enum NseRing: Equatable {
    /// As before: K2's ringtone, Accept / Decline.
    case show
    /// CallKit rings it already: no sound, no buttons, the passive level.
    case quiet
  }

  /// A `ringing` call push in the NSE. Quiet only when the app already
  /// reported this call to CallKit; otherwise shown. The relay sends the
  /// alert only when the VoIP push was refused or timed out, so this is the
  /// rare case of a VoIP push that was delivered late.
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

  /// A ring push with no call id here: one the NSE couldn't open (a
  /// `replay`: the VoIP push carried the same sealed blob and the app opened
  /// it first; or no key), or the generic "K2 / Incoming call". With a call
  /// reported in the last `unopenedWindow` it is that call: quiet. Else
  /// shown, as before.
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
