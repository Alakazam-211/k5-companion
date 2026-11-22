// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Alakazam Labs

// The system side of a voice-room call (gap list §6, the owner 2026-11-03):
// CallKit shows the call (status-bar pill, Dynamic Island, Lock Screen) and
// owns the audio session; its buttons come back here as actions.
//
// Joining from the app is an OUTGOING CallKit call. A DM call's ring that
// came as a VoIP push (K2VoipPush.swift) is an INCOMING one, on this same
// provider: there is exactly ONE CXProvider in the app, this one.
//
// Incoming (`reportVoip`): the ring is reported under the UUID made from
// Sew's call id (K2VoipRing), so a second push for it collapses. Answer
// (`CXAnswerCallAction`): the audio session is configured, the action
// fulfilled (CallKit then activates the session: `didActivate`), and
// `answer_requested {server, conv, callId, title, base}` goes out:
// Rust joins `{dm}` natively (voice.rs, works with the webview asleep) and
// the webview adopts the call. The engine's first `connecting` then calls
// `start`, which ADOPTS the answered call instead of starting an outgoing
// one, and says `session_activated` again if CallKit activated the session
// before the engine was there to hear it. Decline (`CXEndCallAction` before
// an answer): `POST /cli/voice/call/decline` from here (K2CallPush.decline),
// as the notification's Decline does. A ring nobody answered ends itself
// after K2VoipRing.ringTimeoutSecs; a done push (missed / ended / answered
// elsewhere) ends it sooner (`endRing`).
//
// The engine's state is the truth. This file never decides a call's state on
// its own: it reports what it's told (`connecting`, `connected`,
// `reconnecting`, `ended`) and passes the system's requests (end, mute, hold)
// and the audio session's changes (activated, interruption, route) to
// `onEvent`, which reaches Rust (and the app's UI). An action is fulfilled at
// once: the engine answers with a state change, and a mute the engine
// refuses is put back with `setMuted`.
//
// Audio session: configured before the call starts and NEVER activated here.
// CallKit activates it and says so in `didActivate`; kessel-audio starts its
// VoiceProcessingIO unit only then (`start_when_session_active`).

import AVFoundation
import CallKit
import Foundation
import Network
import UIKit
import UserNotifications

// The app's minimum is iOS 15; the plugin package builds for 13.
@available(iOS 14.0, *)
public final class K2CallShim: NSObject {
  public static let shared = K2CallShim()

  /// `{"event": …}` for Rust and the UI. Set once by the plugin.
  public var onEvent: (([String: Any]) -> Void)?

  /// Video calls (Sew's native video: the call's video and your camera).
  /// The system shows a call as video while either side sends video
  /// (`report video`), and a join with the camera starts as one (`isVideo`).
  static let videoCalls = true

  private var provider: CXProvider
  private var controller = CXCallController()
  private let queue = DispatchQueue(label: "k2.call-shim")
  /// The one call (rooms: never two at once).
  private var call: UUID?
  private var room = ""
  private var muted = false
  /// The call has video (the engine's `video_changed`), and its name as shown.
  private var video = false
  private var shown = ""
  /// The speaker is on because video turned it on (`autoSpeaker`), not by
  /// the person's choice. A route change ends it.
  private var autoSpeakerOn = false
  private var observers: [NSObjectProtocol] = []
  private var path: NWPathMonitor?
  /// The names the app gave the next call (`label`): the engine knows only ids.
  private var labels: (room: String, server: String)?

  /// A DM call's ring from a VoIP push, as CallKit shows it.
  struct Ring {
    let uuid: UUID
    var ring: K2VoipRing.Ring
    /// A generic ring's clues for its lookup: `subdomain`, `badgeKey`,
    /// `instanceId` (the push's own keys), `server` when one matched.
    let hints: [String: String]
    /// The webview looks this generic ring up (the native lookup can't).
    var webLookup = false
    /// What K2CallPush.decline reads (the push's keys).
    var info: [String: Any] {
      var i: [String: Any] = ["kind": "call"]
      if let v = ring.callId { i["callId"] = v }
      if let v = ring.conv { i["conversationId"] = v }
      if let v = ring.server { i["k2ServerId"] = v }
      return i
    }
  }
  /// Reported rings nobody answered or ended yet.
  private var rings: [UUID: Ring] = [:]
  /// Call ids being reported (CallKit hasn't answered yet).
  private var reporting: Set<String> = []
  /// Answered, waiting for the engine's `start` to take it up.
  private var answered: Ring?
  /// The engine's call's Sew call id, when it is an answered VoIP ring.
  private var callCallId: String?
  /// `call` is an answered incoming call (no outgoing reports for it).
  private var incoming = false
  /// CallKit activated the audio session and hasn't taken it back.
  private var sessionActive = false

  override init() {
    provider = Self.makeProvider()
    super.init()
    provider.setDelegate(self, queue: queue)
  }

  private static func makeProvider() -> CXProvider {
    let config = CXProviderConfiguration()
    config.supportsVideo = Self.videoCalls
    config.maximumCallGroups = 1
    config.maximumCallsPerCallGroup = 1
    config.supportedHandleTypes = [.generic]
    // A room call isn't a phone call: keep it out of the Phone app's Recents.
    config.includesCallsInRecents = false
    // A DM call's VoIP ring plays K2's ringtone (bundled in the app, as the
    // notification ring's is); without it, the system's.
    if Bundle.main.url(forResource: "k2-ring", withExtension: "caf") != nil { config.ringtoneSound = "k2-ring.caf" }
    return CXProvider(configuration: config)
  }

  /// The system lost track of our provider (`unknownCallProvider`, seen after
  /// the app sat suspended for an hour): a fresh provider and controller.
  /// On `queue`, with no call up.
  private func renewProvider() {
    provider.invalidate()
    provider = Self.makeProvider()
    provider.setDelegate(self, queue: queue)
    controller = CXCallController()
  }

  // ── Engine → system ────────────────────────────────────────────────

  /// The room's and server's names for the next `start` (the app sets them
  /// just before it joins; the engine, which starts the call, has only ids).
  public func label(room: String, server: String) {
    queue.async { self.labels = (room, server) }
  }

  /// Joining a room: an outgoing call named for the room (the `label`, else
  /// `room` as given), a video call when it joins with the camera. Fails
  /// when a call is already up.
  public func start(room: String, server: String, video: Bool = false, completion: @escaping (String?) -> Void) {
    queue.async { self.start(room: room, server: server, video: video, retried: false, completion: completion) }
  }

  /// On `queue`. A start the system refuses with `unknownCallProvider` is
  /// tried once more on a fresh provider.
  private func start(room: String, server: String, video: Bool, retried: Bool, completion: @escaping (String?) -> Void) {
    do {
      if !retried, adoptAnswered(room: room, completion: completion) { return }
      guard self.call == nil else { return completion("call_in_progress") }
      let room = self.labels?.room ?? room
      let server = self.labels?.server ?? server
      do {
        try Self.configureSession()
      } catch {
        return completion("audio_session")
      }
      let id = UUID()
      self.call = id
      self.room = room
      self.shown = room
      self.muted = false
      self.video = Self.videoCalls && video
      self.autoSpeakerOn = false
      let handle = CXHandle(type: .generic, value: server.isEmpty ? room : "\(room) · \(server)")
      let action = CXStartCallAction(call: id, handle: handle)
      action.contactIdentifier = room
      action.isVideo = Self.videoCalls && video
      self.controller.request(CXTransaction(action: action)) { error in
        self.queue.async {
          if let error = error {
            if self.call == id { self.call = nil }
            let ns = error as NSError
            if !retried, ns.domain == CXErrorDomainRequestTransaction,
              ns.code == CXErrorCodeRequestTransactionError.Code.unknownCallProvider.rawValue
            {
              self.emit(["event": "provider_renewed"])
              self.renewProvider()
              return self.start(room: room, server: server, video: video, retried: true, completion: completion)
            }
            let code = "callkit: \(ns.code)"
            self.emit(["event": "start_failed", "error": code])
            completion(code)
          } else {
            completion(nil)
          }
        }
      }
    }
  }

  /// The engine's state. `reconnecting` keeps the call and says so in its
  /// name; `ended` takes it off the system UI. `video` with no state updates
  /// the call in place.
  public func report(state: String, reason: String? = nil, video: Bool? = nil) {
    queue.async {
      guard let id = self.call else { return }
      if let video = video, video != self.video {
        self.video = video
        if state.isEmpty { self.rename(self.shown) }
      }
      switch state {
      case "connecting":
        // An answered incoming call has no outgoing steps to report.
        if !self.incoming { self.provider.reportOutgoingCall(with: id, startedConnectingAt: nil) }
        self.rename(self.room)
      case "connected":
        if !self.incoming { self.provider.reportOutgoingCall(with: id, connectedAt: nil) }
        self.rename(self.room)
      case "reconnecting":
        self.rename("\(self.room) · Reconnecting…")
      case "ended":
        self.call = nil
        self.callCallId = nil
        self.incoming = false
        self.labels = nil
        self.video = false
        self.autoSpeakerOn = false
        self.provider.reportCall(with: id, endedAt: nil, reason: Self.endReason(reason))
        self.stopObserving()
      default:
        break
      }
    }
  }

  /// A recording, or anything else worth showing in the call's name.
  public func setTitle(_ title: String) {
    queue.async { self.rename(title) }
  }

  /// Mute changed in the app or by the engine: the system's button follows.
  public func setMuted(_ on: Bool) {
    queue.async {
      guard let id = self.call, self.muted != on else { return }
      self.muted = on
      self.controller.request(CXTransaction(action: CXSetMutedCallAction(call: id, muted: on))) { _ in }
    }
  }

  /// The app left or the call failed before the engine said anything.
  public func end() {
    queue.async {
      guard let id = self.call else { return }
      self.controller.request(CXTransaction(action: CXEndCallAction(call: id))) { error in
        if error != nil { self.report(state: "ended", reason: "failed") }
      }
    }
  }

  public var active: Bool { queue.sync { call != nil } }

  private func rename(_ name: String) {
    guard let id = call else { return }
    let update = CXCallUpdate()
    update.localizedCallerName = name
    // A DM call that rang here: no hold (a cellular call ends it instead).
    update.supportsHolding = !incoming
    update.supportsGrouping = false
    update.supportsUngrouping = false
    update.supportsDTMF = false
    update.hasVideo = Self.videoCalls && video
    shown = name
    provider.reportCall(with: id, updated: update)
  }

  // ── Incoming DM calls (VoIP push) ──────────────────────────────────

  /// A VoIP push's CallKit step (K2VoipPush). `completion` runs once
  /// CallKit has the call (or refused it): PushKit's completion handler
  /// goes there, so iOS sees a call reported for EVERY VoIP push. `hints`:
  /// the push's `subdomain`, `badgeKey`, `instanceId`, for a generic ring.
  public func reportVoip(_ action: K2VoipRing.Action, hints: [String: String] = [:], completion: @escaping () -> Void) {
    queue.async {
      switch action {
      case .ring(let r):
        self.reportRing(r, hints: hints, completion: completion)
      case .end(let callId, let reason):
        self.reportEnded(callId: callId, reason: reason, completion: completion)
      case .fail(let why):
        self.reportFailed(why: why, completion: completion)
      }
    }
  }

  private func incomingUpdate(name: String, handle: String, video: Bool) -> CXCallUpdate {
    let update = CXCallUpdate()
    update.remoteHandle = CXHandle(type: .generic, value: handle)
    update.localizedCallerName = name
    update.hasVideo = Self.videoCalls && video
    update.supportsHolding = false
    update.supportsGrouping = false
    update.supportsUngrouping = false
    update.supportsDTMF = false
    return update
  }

  /// On `queue`: the UUID CallKit knows this call by (a generic ring got a
  /// random one before its ids were found), nil when it isn't up here.
  private func findUUID(callId: String) -> UUID? {
    if let r = rings.values.first(where: { $0.ring.callId == callId }) { return r.uuid }
    if let a = answered, a.ring.callId == callId { return a.uuid }
    if let c = call, callCallId == callId { return c }
    return nil
  }

  private static func handle(_ r: K2VoipRing.Ring) -> String {
    guard let server = r.server, let conv = r.conv else { return "k2-call" }
    return "k2-dm:\(server):\(conv)"
  }

  /// On `queue`.
  private func reportRing(_ r: K2VoipRing.Ring, hints: [String: String], completion: @escaping () -> Void) {
    let id: UUID
    if let callId = r.callId, let made = K2VoipRing.uuid(callId: callId) {
      let up = findUUID(callId: callId)
      let step = K2VoipRing.ringStep(
        callId: callId, live: up != nil || reporting.contains(callId), reported: K2VoipRing.reported(),
        now: Date().timeIntervalSince1970)
      switch step {
      case .collapse:
        // Ringing or answered here already: the same UUID, which CallKit
        // answers with `callUUIDAlreadyExists`; the call up stays.
        emit(["event": "voip_duplicate", "why": "live"])
        provider.reportNewIncomingCall(with: up ?? made, update: incomingUpdate(name: r.caller, handle: Self.handle(r), video: false)) { _ in
          completion()
        }
        return
      case .reportAndEnd:
        emit(["event": "voip_duplicate", "why": "over"])
        return reportEnded(callId: callId, reason: .remoteEnded, completion: completion)
      case .report:
        id = made
      }
    } else {
      id = UUID()
    }
    // Before CallKit shows it, so an alert push for the same call that the
    // NSE opens from now on rings quietly (K2VoipRing.nseRing; a generic
    // ring counts for the NSE's unopened rule).
    let mark = r.callId ?? "generic-\(id.uuidString)"
    K2VoipRing.markReported(mark)
    if let callId = r.callId { reporting.insert(callId) }
    // Apple's order: the session's category before the call can start.
    try? Self.configureSession()
    let update = incomingUpdate(name: r.caller, handle: Self.handle(r), video: false)
    provider.reportNewIncomingCall(with: id, update: update) { error in
      self.queue.async {
        defer { completion() }
        if let callId = r.callId { self.reporting.remove(callId) }
        if let error = error {
          let ns = error as NSError
          self.emit(["event": "voip_ring_refused", "error": "callkit: \(ns.code)"])
          // Do Not Disturb, blocked, or another call up: the alert ring may show.
          K2VoipRing.unmarkReported(mark)
          return
        }
        let ring = Ring(uuid: id, ring: r, hints: hints)
        self.rings[id] = ring
        if let callId = r.callId { Self.clearRingNotifications(callId: callId) }
        if r.generic {
          // Rings at once; its call is looked up (natively, else by the
          // webview), and Answer waits for it. Not found in time: the call
          // ends as failed.
          self.startLookup(ring)
          self.queue.asyncAfter(deadline: .now() + K2VoipRing.genericResolveSecs) {
            self.giveUpGeneric(id)
          }
        } else {
          self.emit(["event": "voip_ring"])
        }
        self.queue.asyncAfter(deadline: .now() + K2VoipRing.ringTimeoutSecs) {
          // Nobody answered and no done push came: missed.
          guard self.rings[id] != nil else { return }
          self.endRingNow(id, reason: .unanswered)
        }
      }
    }
  }

  static func genericEvent(_ r: Ring) -> [String: Any] {
    var e: [String: Any] = ["event": "voip_generic", "uuid": r.uuid.uuidString, "title": r.ring.caller]
    for (k, v) in r.hints { e[k] = v }
    if let v = r.ring.callId { e["callId"] = v }
    if let v = r.ring.conv { e["conv"] = v }
    if let v = r.ring.server { e["server"] = v }
    return e
  }

  /// The generic rings waiting for the webview's lookup (it asks at start:
  /// `callOp voipTake`).
  public func genericRings() -> [[String: Any]] {
    queue.sync {
      (Array(rings.values) + (answered.map { [$0] } ?? [])).filter { $0.ring.generic && $0.webLookup }
        .map(Self.genericEvent)
    }
  }

  /// On `queue`: still a generic ring here (ringing or answered).
  private func waitingGeneric(_ id: UUID) -> Ring? {
    if let r = rings[id], r.ring.generic { return r }
    if let a = answered, a.uuid == id, a.ring.generic { return a }
    return nil
  }

  /// On `queue`. A generic ring's call: its ids are all there but the
  /// server (a clear ring), K2's calls route on the server, else the
  /// webview (a server without the route, no login here, no server named).
  private func startLookup(_ r: Ring) {
    guard let server = r.ring.server ?? r.hints["server"] else { return lookOnWeb(r.uuid) }
    if let callId = r.ring.callId, let conv = r.ring.conv {
      return resolveGenericNow(r.uuid, callId: callId, conv: conv, server: server, caller: nil)
    }
    lookUp(r.uuid, server: server, attempt: 0, nones: 0)
  }

  /// On `queue`: one ask of K2's calls route, at K2VoipRing.lookupDelays.
  private func lookUp(_ id: UUID, server: String, attempt: Int, nones: Int) {
    let delays = K2VoipRing.lookupDelays
    guard attempt < delays.count else { return giveUpGeneric(id) }
    let wait = attempt == 0 ? 0 : delays[attempt] - delays[attempt - 1]
    queue.asyncAfter(deadline: .now() + wait) {
      guard self.waitingGeneric(id) != nil else { return }
      K2CallLookup.fetch(server: server) { result in
        self.queue.async {
          guard self.waitingGeneric(id) != nil else { return }
          switch result {
          case .found(let callId, let conv):
            self.emit(["event": "voip_lookup", "why": "found"])
            self.resolveGenericNow(id, callId: callId, conv: conv, server: server, caller: nil)
          case .none:
            if nones + 1 >= K2VoipRing.lookupNoneTries {
              self.emit(["event": "voip_lookup", "why": "none"])
              self.giveUpGeneric(id)
            } else {
              self.lookUp(id, server: server, attempt: attempt + 1, nones: nones + 1)
            }
          case .retry:
            self.lookUp(id, server: server, attempt: attempt + 1, nones: nones)
          case .unsupported:
            self.emit(["event": "voip_lookup", "why": "unsupported"])
            self.lookOnWeb(id)
          case .failed:
            self.emit(["event": "voip_lookup", "why": "failed"])
            self.giveUpGeneric(id)
          }
        }
      }
    }
  }

  /// On `queue`: the webview looks the call up (dmCall.ts `resolveGenericRing`).
  private func lookOnWeb(_ id: UUID) {
    if rings[id] != nil {
      rings[id]?.webLookup = true
    } else if answered?.uuid == id {
      answered?.webLookup = true
    }
    guard let r = waitingGeneric(id) else { return }
    emit(Self.genericEvent(r))
  }

  /// On `queue`: a generic ring whose ids never came ends as failed.
  private func giveUpGeneric(_ id: UUID) {
    if let r = rings[id], r.ring.generic {
      endRingNow(id, reason: .failed)
      emit(["event": "voip_generic_failed", "why": "timeout"])
    } else if let a = answered, a.uuid == id, a.ring.generic {
      answered = nil
      provider.reportCall(with: id, endedAt: nil, reason: .failed)
      emit(["event": "answer_failed", "why": "generic_timeout"])
    }
  }

  /// The webview found a generic ring's call: its ids and caller. An
  /// answered one joins now. Nil ids: not found, the call ends as failed.
  public func resolveGeneric(uuid: String, callId: String?, conv: String?, server: String?, caller: String?) {
    guard let id = UUID(uuidString: uuid) else { return }
    queue.async {
      guard self.waitingGeneric(id) != nil else { return }
      guard let callId = callId.flatMap(K2VoipRing.callIdDigits), let conv = conv.flatMap(K2VoipRing.callIdDigits),
        let server = server, !server.isEmpty
      else { return self.giveUpGeneric(id) }
      self.resolveGenericNow(id, callId: callId, conv: conv, server: server, caller: caller)
    }
  }

  /// On `queue`: a generic ring's ids are known.
  private func resolveGenericNow(_ id: UUID, callId: String, conv: String, server: String, caller: String?) {
    guard var r = waitingGeneric(id) else { return }
    if let other = findUUID(callId: callId), other != id {
      // The same call rang under its own UUID too (a VoIP push with the
      // ids): that one stays, this one goes.
      return giveUpGeneric(id)
    }
    let name = caller.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.flatMap { $0.isEmpty ? nil : $0 }
    r.ring = K2VoipRing.Ring(callId: callId, conv: conv, server: server, caller: name ?? r.ring.caller)
    K2VoipRing.markReported(callId)
    Self.clearRingNotifications(callId: callId)
    provider.reportCall(with: id, updated: incomingUpdate(name: r.ring.caller, handle: Self.handle(r.ring), video: false))
    emit(["event": "voip_resolved"])
    if rings[id] != nil {
      rings[id] = r
    } else {
      answered = r
      shown = r.ring.caller
      requestJoin(r)
    }
  }

  /// A VoIP push for a call that ended: report it (a ring already up
  /// collapses into it), then end it. On `queue`.
  private func reportEnded(callId: String, reason: K2VoipRing.EndReason, completion: @escaping () -> Void) {
    guard let made = K2VoipRing.uuid(callId: callId) else {
      return reportFailed(why: "bad call id", completion: completion)
    }
    let id = findUUID(callId: callId) ?? made
    if answered?.uuid == id || call == id {
      // Answered here: the engine says when it ends. Reported (it exists).
      provider.reportNewIncomingCall(with: id, update: incomingUpdate(name: shown, handle: "k2-call", video: false)) { _ in
        completion()
      }
      return
    }
    let update = incomingUpdate(name: "K2", handle: "k2-call", video: false)
    provider.reportNewIncomingCall(with: id, update: update) { _ in
      self.queue.async {
        self.endRingNow(id, reason: reason)
        completion()
      }
    }
  }

  /// A VoIP push that isn't a ring (another kind, or a replay of a blob the
  /// NSE opened first: it rings there). iOS ends VoIP delivery for an app
  /// that doesn't report a call for every VoIP push, and kills it, so one
  /// is reported and ended at once (a moment of incoming-call screen at
  /// worst). On `queue`.
  private func reportFailed(why: String, completion: @escaping () -> Void) {
    let id = UUID()
    emit(["event": "voip_push_failed", "why": why])
    provider.reportNewIncomingCall(with: id, update: incomingUpdate(name: "K2", handle: "k2-call", video: false)) { error in
      if error == nil {
        self.provider.reportCall(with: id, endedAt: nil, reason: .failed)
      }
      completion()
    }
  }

  /// On `queue`: a ring off CallKit, with how it ended.
  private func endRingNow(_ id: UUID, reason: K2VoipRing.EndReason) {
    rings[id] = nil
    provider.reportCall(with: id, endedAt: nil, reason: Self.cxReason(reason))
  }

  /// A ring ended elsewhere (a done push, the webview's ring card gone): off
  /// CallKit. Answered or up calls are the engine's to end.
  public func endRing(callId: String, reason: K2VoipRing.EndReason) {
    queue.async {
      guard let r = self.rings.values.first(where: { $0.ring.callId == callId }) else { return }
      self.endRingNow(r.uuid, reason: reason)
    }
  }

  /// The done pushes the NSE recorded (K2VoipRing.noteDone): their rings end.
  public func endRingsFromNse() {
    for (callId, state) in K2VoipRing.takeDone() {
      endRing(callId: callId, reason: K2VoipRing.endReason(callState: state) ?? .remoteEnded)
    }
  }

  /// Rust's join of an answered call failed: the call ends.
  public func answerFailed() {
    queue.async {
      guard let a = self.answered else { return }
      self.answered = nil
      self.provider.reportCall(with: a.uuid, endedAt: nil, reason: .failed)
      self.emit(["event": "answer_failed"])
    }
  }

  /// On `queue`: Rust joins `{dm}` (voice.rs `answer_dm_call`); the
  /// webview adopts the call (`voipAnswer`).
  private func requestJoin(_ r: Ring) {
    guard let server = r.ring.server, let conv = r.ring.conv, let callId = r.ring.callId else { return }
    var e: [String: Any] = [
      "event": "answer_requested", "server": server, "conv": conv, "callId": callId,
      "title": r.ring.caller,
    ]
    // The server's address, for a Rust that hasn't heard the webview's yet
    // (a cold launch by the push).
    if let base = K2CallPush.hosts()[server] { e["base"] = base }
    emit(e)
  }

  /// On `queue`. The engine's first `connecting` after an answer: the
  /// answered call becomes the engine's call (true: `completion` ran). A
  /// ring still up for the same DM (Accept from the notification while
  /// CallKit rings too) goes: this join answers it.
  private func adoptAnswered(room: String, completion: @escaping (String?) -> Void) -> Bool {
    for (id, r) in rings where r.ring.conv.map(Self.dmRoom) == room {
      endRingNow(id, reason: .answeredElsewhere)
    }
    guard let a = answered, let conv = a.ring.conv else { return false }
    answered = nil
    guard Self.dmRoom(conv) == room else {
      // Another call started meanwhile: the answered one can't be joined.
      provider.reportCall(with: a.uuid, endedAt: nil, reason: .failed)
      return false
    }
    if let old = call, old != a.uuid {
      // A call the engine never said `ended` for (it left it to answer).
      provider.reportCall(with: old, endedAt: nil, reason: .remoteEnded)
      stopObserving()
    }
    call = a.uuid
    callCallId = a.ring.callId
    incoming = true
    labels = nil
    self.room = a.ring.caller
    shown = a.ring.caller
    muted = false
    // Audio first: video starts in the call, as the engine says.
    video = false
    autoSpeakerOn = false
    observe()
    emit(["event": "started", "incoming": true])
    completion(nil)
    if sessionActive {
      // CallKit activated the session at the answer, before the engine was
      // in a call to hear it: say it again now that it is.
      queue.async { self.emit(["event": "session_activated", "route": Self.currentRoute()]) }
    }
    return true
  }

  static func dmRoom(_ conv: String) -> String { "dm:" + conv }

  /// The decline of a ring nobody answered (CallKit's Decline). `info` is
  /// the ring's keys; what can't be sent here goes to the webview.
  private func decline(_ r: Ring) {
    if let callId = r.ring.callId { Self.clearRingNotifications(callId: callId) }
    var task: UIBackgroundTaskIdentifier = .invalid
    DispatchQueue.main.async {
      task = UIApplication.shared.beginBackgroundTask(withName: "k2.call.decline") {
        if task != .invalid { UIApplication.shared.endBackgroundTask(task) }
        task = .invalid
      }
      K2CallPush.decline(r.info) { outcome in
        var e: [String: Any] = ["event": "voip_declined", "outcome": outcome.rawValue]
        e["data"] = r.info.merging(["title": r.ring.caller]) { $1 }
        self.emit(e)
        DispatchQueue.main.async {
          if task != .invalid { UIApplication.shared.endBackgroundTask(task) }
          task = .invalid
        }
      }
    }
  }

  /// The alert-push ring of a call CallKit rings: removed now, and again in
  /// a moment for an NSE still at work on it (K2VoipRing.nseRing's race).
  static func clearRingNotifications(callId: String) {
    for delay in [0.0, 2.0, 6.0] {
      DispatchQueue.main.asyncAfter(deadline: .now() + delay) {
        let center = UNUserNotificationCenter.current()
        center.getDeliveredNotifications { delivered in
          let ids = delivered
            .filter {
              let info = $0.request.content.userInfo
              return (info["kind"] as? String) == "call" && K2VoipRing.callIdDigits(info["callId"]) == callId
                && $0.request.content.categoryIdentifier != K2CallPush.doneCategory
            }
            .map { $0.request.identifier }
          if !ids.isEmpty { center.removeDeliveredNotifications(withIdentifiers: ids) }
        }
      }
    }
  }

  static func cxReason(_ r: K2VoipRing.EndReason) -> CXCallEndedReason {
    switch r {
    case .remoteEnded: return .remoteEnded
    case .answeredElsewhere: return .answeredElsewhere
    case .declinedElsewhere: return .declinedElsewhere
    case .unanswered: return .unanswered
    case .failed: return .failed
    }
  }

  // ── Audio session ──────────────────────────────────────────────────

  static func configureSession() throws {
    let s = AVAudioSession.sharedInstance()
    // Rooms are group calls: speaker by default, the person picks the route.
    // `.allowBluetoothHFP`: a headset's mic. A2DP has no mic, so it stays off.
    try s.setCategory(.playAndRecord, mode: .voiceChat, options: [.allowBluetoothHFP, .defaultToSpeaker])
  }

  /// The microphone permission, asking the first time: `granted` or
  /// `denied`. Asked before the call starts, so the prompt never lands in
  /// the middle of CallKit's (kessel-audio only reads it; a refusal still
  /// plays, and the person can listen).
  public static func microphone(_ completion: @escaping (String) -> Void) {
    if #available(iOS 17.0, *) {
      switch AVAudioApplication.shared.recordPermission {
      case .granted: return completion("granted")
      case .denied: return completion("denied")
      default:
        AVAudioApplication.requestRecordPermission { completion($0 ? "granted" : "denied") }
      }
    } else {
      let s = AVAudioSession.sharedInstance()
      switch s.recordPermission {
      case .granted: return completion("granted")
      case .denied: return completion("denied")
      default: s.requestRecordPermission { completion($0 ? "granted" : "denied") }
      }
    }
  }

  /// Speaker on, or back to the default route (receiver, or a headset).
  public func setSpeaker(_ on: Bool) -> Bool {
    do {
      try AVAudioSession.sharedInstance().overrideOutputAudioPort(on ? .speaker : .none)
      // The person's choice now, not video's.
      queue.sync { autoSpeakerOn = false }
      return true
    } catch {
      return false
    }
  }

  /// Video turned the speaker on (Rust decides when: `speaker_for` in
  /// voice.rs), or off again: off undoes only an override made here.
  public func autoSpeaker(_ on: Bool) -> Bool {
    queue.sync {
      guard on || autoSpeakerOn else { return true }
      do {
        try AVAudioSession.sharedInstance().overrideOutputAudioPort(on ? .speaker : .none)
        autoSpeakerOn = on
        return true
      } catch {
        return false
      }
    }
  }

  /// The speaker is on because of video (see `autoSpeaker`).
  public var autoSpeakerActive: Bool { queue.sync { autoSpeakerOn } }

  /// Where audio goes now: `speaker`, `receiver`, `bluetooth`, `headphones`,
  /// `carplay`, `airplay`, or `other`.
  public static func currentRoute() -> String {
    guard let port = AVAudioSession.sharedInstance().currentRoute.outputs.first?.portType else { return "other" }
    switch port {
    case .builtInSpeaker: return "speaker"
    case .builtInReceiver: return "receiver"
    case .bluetoothHFP, .bluetoothA2DP, .bluetoothLE: return "bluetooth"
    case .headphones, .usbAudio: return "headphones"
    case .carAudio: return "carplay"
    case .airPlay: return "airplay"
    default: return "other"
    }
  }

  private func observe() {
    stopObserving()
    watchNetwork()
    let center = NotificationCenter.default
    let session = AVAudioSession.sharedInstance()
    observers.append(
      center.addObserver(forName: AVAudioSession.routeChangeNotification, object: session, queue: nil) { [weak self] note in
        let raw = note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt
        let reason = raw.flatMap { AVAudioSession.RouteChangeReason(rawValue: $0) }
        // A category change is our own doing; the rest can change the rate.
        guard reason != .categoryChange else { return }
        let route = Self.currentRoute()
        // A new route (headphones in, the person's pick) drops the
        // system's override: video's speaker is gone with it.
        if route != "speaker" { self?.queue.async { self?.autoSpeakerOn = false } }
        self?.emit(["event": "route_changed", "route": route])
      })
    // Siri, an alarm, another app's audio. A cellular call comes as a hold.
    observers.append(
      center.addObserver(forName: AVAudioSession.interruptionNotification, object: session, queue: nil) { [weak self] note in
        let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
        guard let kind = raw.flatMap({ AVAudioSession.InterruptionType(rawValue: $0) }) else { return }
        if kind == .began {
          self?.emit(["event": "suspend", "why": "interruption"])
        } else {
          let opts = (note.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt).map {
            AVAudioSession.InterruptionOptions(rawValue: $0)
          }
          if opts?.contains(.shouldResume) == true { self?.emit(["event": "resume", "why": "interruption"]) }
        }
      })
    observers.append(
      center.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: session, queue: nil) {
        [weak self] _ in
        // The audio server restarted: everything must be set up again.
        try? Self.configureSession()
        self?.queue.async { self?.autoSpeakerOn = false }
        self?.emit(["event": "media_reset"])
      })
    // The app left the screen or came back: the engine stops and restarts
    // video (no camera in the background). Not an audio interruption: the
    // call goes on.
    //
    // The APP's notifications, not UIScene's: Picture in Picture runs in a
    // scene of its own, so a scene notification from any scene (object nil)
    // also fires when PiP stops while the app stays on screen. That read as
    // "background" with no foreground after it, and the camera stayed
    // paused. didBecomeActive is a backstop for a missed foreground.
    observers.append(
      center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: nil) {
        [weak self] _ in
        self?.emitScene("background")
      })
    observers.append(
      center.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: nil) {
        [weak self] _ in
        self?.emitScene("foreground")
      })
    observers.append(
      center.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: nil) {
        [weak self] _ in
        self?.emitScene("foreground")
      })
  }

  /// The last `app_scene` sent (main thread only: these notifications post
  /// there). A repeat is dropped, so the backstop never doubles a foreground.
  private var lastScene: String?

  private func emitScene(_ scene: String) {
    if lastScene == scene { return }
    lastScene = scene
    emit(["event": "app_scene", "scene": scene])
  }

  private func stopObserving() {
    for o in observers { NotificationCenter.default.removeObserver(o) }
    observers.removeAll()
    lastScene = nil
    path?.cancel()
    path = nil
  }

  /// The network under the call: `network_changed` when the primary
  /// interface changes (Wi-Fi to cellular and back), so the engine moves
  /// the media at once instead of waiting out a dead path. Not the first
  /// answer, and not a change that keeps the interface (cost, constrained,
  /// DNS): each one would restart ICE for nothing.
  private func watchNetwork() {
    let monitor = NWPathMonitor()
    var last: String?
    monitor.pathUpdateHandler = { [weak self] p in
      guard p.status == .satisfied, let primary = p.availableInterfaces.first else { return }
      let now = "\(primary.type):\(primary.name)"
      defer { last = now }
      guard let before = last, before != now else { return }
      self?.emit(["event": "network_changed", "interface": "\(primary.type)"])
    }
    monitor.start(queue: queue)
    path = monitor
  }

  private func emit(_ event: [String: Any]) {
    var e = event
    if let id = call { e["call"] = id.uuidString }
    onEvent?(e)
  }

  static func endReason(_ reason: String?) -> CXCallEndedReason {
    switch reason {
    case nil, "left", "user": return .remoteEnded
    case "credential_lost", "elsewhere": return .answeredElsewhere
    default: return .failed
    }
  }
}

@available(iOS 14.0, *)
extension K2CallShim: CXProviderDelegate {
  public func providerDidReset(_ provider: CXProvider) {
    // CallKit dropped every call (rare: the call daemon restarted).
    rings.removeAll()
    reporting.removeAll()
    callCallId = nil
    sessionActive = false
    let wasAnswered = answered != nil
    answered = nil
    guard call != nil || wasAnswered else { return }
    call = nil
    incoming = false
    stopObserving()
    emit(["event": "end_requested", "why": "reset"])
  }

  public func provider(_ provider: CXProvider, perform action: CXStartCallAction) {
    observe()
    provider.reportOutgoingCall(with: action.callUUID, startedConnectingAt: nil)
    action.fulfill()
    emit(["event": "started"])
  }

  /// Answer on a VoIP ring: Rust joins `{dm}` (`answer_requested`), and the
  /// engine's `start` adopts this call (`adoptAnswered`). A generic ring
  /// waits for the webview to find its ids (`resolveGeneric`) first.
  public func provider(_ provider: CXProvider, perform action: CXAnswerCallAction) {
    guard let r = rings.removeValue(forKey: action.callUUID) else {
      action.fail()
      return
    }
    do {
      try Self.configureSession()
    } catch {
      // CallKit still activates the session; the engine may manage.
      emit(["event": "audio_session_config_failed"])
    }
    answered = r
    shown = r.ring.caller
    action.fulfill()
    if let callId = r.ring.callId { Self.clearRingNotifications(callId: callId) }
    if r.ring.generic {
      emit(["event": "answer_waiting", "uuid": r.uuid.uuidString])
    } else {
      requestJoin(r)
    }
    queue.asyncAfter(deadline: .now() + K2VoipRing.answerTimeoutSecs) {
      // The engine never took the call up (its join failed, or never ran).
      guard self.answered?.uuid == r.uuid else { return }
      self.answered = nil
      provider.reportCall(with: r.uuid, endedAt: nil, reason: .failed)
      self.emit(["event": "answer_failed", "why": "timeout"])
    }
  }

  public func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
    if let r = rings.removeValue(forKey: action.callUUID) {
      // Decline, before any answer: as the notification's Decline. A
      // generic ring whose ids weren't found has nothing to decline: the
      // caller's ring runs out on its own.
      action.fulfill()
      if !r.ring.generic { decline(r) }
      return
    }
    if answered?.uuid == action.callUUID {
      // Hung up before the engine took the call: its join (if any) leaves.
      answered = nil
      action.fulfill()
      emit(["event": "end_requested", "why": "system"])
      return
    }
    let mine = action.callUUID == call
    action.fulfill()
    guard mine else { return }
    // The engine leaves and then reports `ended`, which clears `call`.
    emit(["event": "end_requested", "why": "system"])
  }

  public func provider(_ provider: CXProvider, perform action: CXSetMutedCallAction) {
    action.fulfill()
    guard action.callUUID == call, action.isMuted != muted else { return }
    muted = action.isMuted
    emit(["event": "mute_requested", "muted": action.isMuted])
  }

  public func provider(_ provider: CXProvider, perform action: CXSetHeldCallAction) {
    action.fulfill()
    guard action.callUUID == call else { return }
    // A cellular call put the room on hold, or took it back.
    emit(["event": action.isOnHold ? "suspend" : "resume", "why": "hold"])
  }

  public func provider(_ provider: CXProvider, perform action: CXPlayDTMFCallAction) {
    action.fail()
  }

  public func provider(_ provider: CXProvider, didActivate audioSession: AVAudioSession) {
    sessionActive = true
    emit(["event": "session_activated", "route": Self.currentRoute()])
  }

  public func provider(_ provider: CXProvider, didDeactivate audioSession: AVAudioSession) {
    sessionActive = false
    emit(["event": "session_deactivated"])
  }
}
