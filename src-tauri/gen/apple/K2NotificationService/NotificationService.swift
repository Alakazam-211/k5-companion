// K2 Notification Service Extension — iOS Communication Notifications.
//
// A Thread push from the K2 relay carries `"mutable-content": 1`, so iOS
// runs this extension before showing it. We turn it into a
// communication notification: the agent's avatar is the large image and
// the K2 app icon becomes the small badge.
//
// Payload (custom keys at the top level of userInfo, all strings):
//   subdomain, projectId, addr, conversationId, avatarRev, agentColor
//   aps.alert.title = agent display name, aps.alert.body = text
//
// Avatar: read from the App Group cache the app fills
// (K2PushPlugin.swift `K2AvatarStore` — keep the layout in sync):
//   <AppGroup>/avatars/index.json
//     {"version":1,"entries":{"<subdomain>|<projectid>":{"rev","file","at"}}}
//   <AppGroup>/avatars/<file>.png
// There is one picture per key. If its `rev` differs from the push's
// `avatarRev`, we use it anyway: a stale picture beats initials. On a
// miss we draw the first letter of the title on `agentColor`.
//
// Badge (K2 0.46.1): Thread and project-chat pushes carry the
// recipient's totals on that server: `unreadTotal`, `waitingTotal`
// (strings holding integers) plus `subdomain` and, from K2 0.46.1,
// `badgeKey` (per person per server). We store them in the App Group badge
// store under `badgeKey`, else `subdomain` (K2BadgeStore.swift — the SAME
// source file as the app's k2-push plugin, added to this target by
// project.yml) and set the
// delivered content's `badge` to the sum across servers. No totals = the
// badge is left alone. Servers never send `aps.badge`.
// K5 0.47.7 (`home-badge-chats-v1`): Thread, permission card, project,
// Home chat and generic-lane alerts also carry `chats`, `homeChats` and
// `homeScope`; the same store takes them for a server the app said counts
// its chats (K2BadgeStore `pushed`), so the badge here is that server's
// count too.
//
// Home only: on a server the app gave a Home scope, a Thread message from
// an agent outside the person's Home groups adds nothing to the badge and is
// delivered quietly (`quietOutsideHome`); cards are never quieted.
//
// Rules: no network. Any error or a missing title/addr delivers the
// original content unchanged (apart from the badge). Without
// mutable-content (today's relay) this extension never runs.
//
// Sealed alerts (K2 0.46.3 `push-e2e-v1`, `{kind:"e2e", v, e2e}` shown as
// "K2 / New message"): opened first with this phone's keys
// (K2PushSealed / K2PushKeys / K2PushReplay — shared sources, added by
// project.yml). Opened and fresh: the real title, body, group and today's
// userInfo keys replace the generic ones and everything below runs as for
// a plaintext push, except the Communication intent is donated with
// `content: nil` (the text stays out of the intents store). Not opened
// (before the first unlock, no key, a replay): the generic text as sent.
// A server the app marked sealed-only (`enforce`): its plaintext Thread /
// ticket / project pushes are shown generic.
//
// DM calls (K2 0.46.13 push kind `call`, always sealed in format 1): opened,
// `data` is `{kind: "call", callId (Sew's), conversationId, callState:
// ringing|missed|ended|answered}`. The ring (title the caller, body
// "Incoming call") gets category K2_CALL (Accept / Decline: the app
// registers them, K2CallPush.swift), K2's ringtone (`k2-ring.caf`, 28 s,
// the default sound when it isn't bundled) and a time-sensitive
// interruption level; the one push that replaces it (Answered on another
// device / Missed call / Call ended) gets K2_CALL_DONE and NO sound (it
// removes the ring first, which should cut a ringtone still playing).
//
// Ring for incoming calls (Settings → Calls, default on; the app stores it
// in the App Group's UserDefaults, `k2.call.ring.v1`, K2CallPush.setRing):
// off, the ring gets NO sound and the normal (active) level instead, still
// "Incoming call" with Accept / Decline; an unopened ring the same (on, it
// gets the ringtone at the level the relay sent). iOS's silent switch and
// Focus apply either way.
//
// The clear aps of a sealed call push (K2's answers §2): with the relay's
// `call-aps` cap, `alert` "K2 / New message", `sound` default,
// `mutable-content` 1, `category` K2_CALL, `interruption-level`
// time-sensitive (the done push: K2_CALL_DONE, and the relay's default
// sound). Without `call-aps` (an older relay, or the first ring after a
// daemon restart): only the alert, the sound and mutable-content. Both
// shapes end up the same here: everything is set on a `mutableCopy()`, so
// the server's level is kept when it sent one (never fresh content, which
// would drop it), and set when it didn't. The extension has the
// time-sensitive entitlement too (K2NotificationService.entitlements).
//
// Sealed pushes carry no apns-collapse-id, so APNs never replaces the ring:
// before a done push is shown, this extension removes every other delivered
// notification of the same call (matched by `callId` in the delivered,
// unsealed userInfo). One ring, then exactly one silent replacement.
// KEEP THE CATEGORY IDS IN SYNC with K2CallPush.swift.
//
// The native ring (PushKit VoIP push + CallKit, K2VoipPush.swift in the app,
// K2 0.46.17): the relay sends a ring by VoIP to a phone that registered a
// VoIP token, and falls back to this alert when Apple refuses the VoIP push
// or it times out; after a timeout that came once Apple had delivered it,
// both arrive. The app records each call it
// reported to CallKit in the App Group (K2VoipRing, a shared source added by
// project.yml); a `ringing` push for a recorded call is shown quietly here
// (no sound, the passive level, no Accept / Decline: CallKit's screen has
// them), and the app removes it. A ring not recorded rings as before: when
// this push is opened before the VoIP push reached the app, both ring for a
// moment, then the app removes this one (better a double ring than none;
// K2VoipRing.nseRing has the race). An unopened ring (the VoIP push carried
// the same sealed blob and the app opened it first: a replay here) is quiet
// when a call was reported in the last minute. A done push is recorded for
// the app with a Darwin notification (K2VoipRing.noteDone), so a CallKit
// ring still up ends with the right reason.
//
// Home chat (K2 0.46.16 push kind `home_chat`, sealed only): the title (the
// sender for a DM, "#channel · sender" for a channel) and body come from
// the plaintext; `data` carries conversationId, convKind (dm|channel),
// messageId, senderExt, senderName, channelName, homeUnread and passive.
//   - Group: `hc:<server>:<conversationId>`, the server being the push's
//     badgeKey, else the saved server that opened it, else its label, else
//     its instanceId (src/lib/homeChatPush.ts `homeChatThreadId` keeps the
//     same rule, tested). Never the instance id first: a daemon mints a new
//     one on every start.
//   - No collapse id: before it is shown, the conversation's other
//     delivered notifications from the same server go (one banner per
//     chat, like a call's).
//   - `passive` "1" (an old message's quiet summary): no sound (the relay
//     gives every sealed push the default sound) and the passive level.
//   - The sender's picture through the same Communication intent as agents
//     (a channel as a group named "#channel"): the App Group avatar cache
//     under `<subdomain>|person:<senderExt>` (the app fills it from the
//     people list's `pictureRev` pictures, zen/homeChat/personPictures.ts
//     → lib/avatarCache.ts `queuePersonAvatars`, rev = pictureRev), else
//     their initials on their colour (the app's person palette, by name).
//     An empty `avatarRev` means no picture: initials, not the cache.
//   - The phone's own "Show message previews" off: the server already sent
//     the fixed body (New message / Mentioned you / …); the sealed `msg` is
//     never put on the lock screen here. It isn't kept in K2PushInbox
//     either: that inbox is the Thread cache's (an `addr` per entry).
//   - The generic lane (`K2` / `New message`, no conversation): as sent,
//     quiet when passive.
//
// Share sheet suggestions: every donated intent's `conversationIdentifier`
// is the shared id (K2ShareTargets.swift, a shared source):
// `<serverId>|agent|<addr>`, `<serverId>|dm|<conv>` or
// `<serverId>|channel|<conv>`, the same id the app donates when the person
// sends there, so iOS suggests one conversation, not two. The saved server
// id is the push's `k2ServerId` (sealed pushes), else the saved server
// whose address has the push's `subdomain` (the app's share snapshot).
// When neither is known, the old ids stay (`thread:…`, `hc:…`). A
// donation noted in the log (below) has its conversation id as its
// `groupIdentifier`, so the app deletes it alone once the conversation is
// gone (K2ShareDonations `prune`); any other has the saved server id, so
// removing a server deletes it.
//
// The picture: the one the app last chose for that conversation (the
// snapshot's `avatarKey`, K2ShareTargets `snapshotPicture`: the share
// sheet's own copy, on the color the app draws behind it), else this
// file's subdomain key, else initials. Each donation under a shared id is
// noted in the App Group's donation log (K2ShareTargets `noteDonated`), so
// the app can donate it again when the name or picture changes.

import Intents
import UIKit
import UserNotifications

private let appGroupId = "group.com.alakazamlabs.k2so.companion"
private let avatarSide: CGFloat = 128

final class NotificationService: UNNotificationServiceExtension {
  private let lock = NSLock()
  private var contentHandler: ((UNNotificationContent) -> Void)?
  private var original: UNNotificationContent?
  private var bestAttempt: UNNotificationContent?
  private var delivered = false

  override func didReceive(
    _ request: UNNotificationRequest,
    withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
  ) {
    var incoming: UNNotificationContent = request.content
    var sealed = false
    if K2PushSealed.kind(of: incoming.userInfo) == .alert {
      guard case .success(let u) = K2PushSealed.unseal(incoming.userInfo),
        let m = incoming.mutableCopy() as? UNMutableNotificationContent
      else {
        // The generic "K2 / New message" as sent, except a call's clear
        // aps (`call-aps`): a done push stays silent, and a ring we can't
        // read has no Accept / Decline (nothing to answer them with).
        lock.lock()
        self.contentHandler = contentHandler
        lock.unlock()
        var unopened = Self.unopenedCall(incoming) ?? incoming
        if incoming.categoryIdentifier == Self.callRingCategory,
          K2VoipRing.nseUnopenedRing(reported: K2VoipRing.reported(), now: Date().timeIntervalSince1970) == .quiet,
          let m = unopened.mutableCopy() as? UNMutableNotificationContent
        {
          Self.quietRing(m)
          unopened = m
        }
        deliver(unopened)
        return
      }
      m.title = u.title
      m.body = u.body
      if !u.group.isEmpty { m.threadIdentifier = u.group }
      m.userInfo = u.userInfo
      incoming = m
      sealed = true
      // The message itself, for the app to show on open (K2PushInbox). A
      // Thread's only: Home chat has no cache it could land in.
      if (u.userInfo["kind"] as? String) != "home_chat", let msg = u.msg,
        let e = K2PushInbox.entry(msg: msg, userInfo: u.userInfo)
      {
        K2PushInbox.append(e)
      }
    } else if K2HostedZones.phoneOwnedKeys.contains(where: { incoming.userInfo[$0] != nil }),
      let m = incoming.mutableCopy() as? UNMutableNotificationContent
    {
      // A clear push can't name a saved server by the phone's own id: only
      // K2PushSealed sets `k2ServerId` / `k2KeyId`.
      m.userInfo = K2HostedZones.clearPayload(incoming.userInfo)
      incoming = m
    }
    if !sealed, K2PushSealed.enforced(incoming.userInfo),
      let kind = incoming.userInfo["kind"] as? String, ["thread", "ticket", "project"].contains(kind),
      let m = incoming.mutableCopy() as? UNMutableNotificationContent
    {
      m.title = "K5"
      m.body = "New message"
      incoming = m
    }

    // A DM call: its own shape, no Communication intent (no `addr`).
    if let call = Self.callContent(incoming) {
      // A done push: the app ends a CallKit ring for the same call.
      let callId = Self.string(call.userInfo, "callId")
      if call.categoryIdentifier == Self.callDoneCategory, !callId.isEmpty {
        K2VoipRing.noteDone(callId: callId, callState: Self.string(call.userInfo, "callState"))
      }
      lock.lock()
      self.contentHandler = contentHandler
      self.original = call
      lock.unlock()
      Self.clearOtherCallNotifications(call, keeping: request.identifier) {
        self.deliver(call)
      }
      return
    }

    // A Home chat message: its own group, the banner it replaces, quiet
    // when passive, the sender's picture.
    if let hc = Self.homeChatContent(incoming) {
      let badge = Self.applyBadgeTotals(hc.userInfo)
      let base = Self.withBadge(hc, badge)
      lock.lock()
      self.contentHandler = contentHandler
      self.original = base
      lock.unlock()
      Self.clearReplacedHomeChat(hc, keeping: request.identifier) {
        guard let (built, note) = Self.homeChatDonation(for: hc, sealed: sealed) else {
          self.deliver(base)
          return
        }
        let updated: UNNotificationContent
        do {
          updated = Self.homeChatQuiet(Self.withBadge(try hc.updating(from: built), badge))
        } catch {
          self.deliver(base)
          return
        }
        self.lock.lock()
        self.bestAttempt = updated
        self.lock.unlock()
        let interaction = INInteraction(intent: built, response: nil)
        interaction.direction = .incoming
        if let group = note?.id ?? Self.savedServerId(hc.userInfo) { interaction.groupIdentifier = group }
        interaction.donate { [weak self] error in
          if error == nil { note?.record() }
          self?.deliver(updated)
        }
      }
      return
    }

    // Badge first, so even the fallback paths carry it.
    let badge = Self.applyBadgeTotals(incoming.userInfo)
    // Home only: an agent outside the person's Home groups arrives quietly.
    let quiet = Self.quietOutsideHome(incoming.userInfo)
    let base = Self.homeQuiet(Self.withBadge(incoming, badge), quiet)

    lock.lock()
    self.contentHandler = contentHandler
    self.original = base
    lock.unlock()

    guard let (built, note) = Self.communicationDonation(for: incoming, sealed: sealed) else {
      deliver(base)
      return
    }
    let updated: UNNotificationContent
    do {
      updated = Self.homeQuiet(Self.withBadge(try incoming.updating(from: built), badge), quiet)
    } catch {
      deliver(base)
      return
    }
    lock.lock()
    bestAttempt = updated
    lock.unlock()

    let interaction = INInteraction(intent: built, response: nil)
    interaction.direction = .incoming
    if let group = note?.id ?? Self.savedServerId(incoming.userInfo) { interaction.groupIdentifier = group }
    interaction.donate { [weak self] error in
      if error == nil { note?.record() }
      // A failed donation still leaves a valid updated content.
      self?.deliver(updated)
    }
  }

  override func serviceExtensionTimeWillExpire() {
    lock.lock()
    let content = bestAttempt ?? original
    lock.unlock()
    if let content = content { deliver(content) }
  }

  /// Calls the content handler exactly once.
  private func deliver(_ content: UNNotificationContent) {
    lock.lock()
    guard !delivered, let handler = contentHandler else {
      lock.unlock()
      return
    }
    delivered = true
    lock.unlock()
    handler(content)
  }

  // ── DM calls ────────────────────────────────────────────────────────

  static let callRingCategory = "K2_CALL"
  static let callDoneCategory = "K2_CALL_DONE"

  /// A call push's shape (nil: not a call). The server's title and body
  /// stand; the fallbacks are K2's own words.
  static func callContent(_ content: UNNotificationContent) -> UNNotificationContent? {
    let info = content.userInfo
    guard string(info, "kind") == "call",
      let m = content.mutableCopy() as? UNMutableNotificationContent
    else { return nil }
    let state = string(info, "callState")
    let callId = string(info, "callId")
    if !callId.isEmpty { m.threadIdentifier = "call:" + callId }
    if m.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { m.title = "K5" }
    if state.isEmpty || state == "ringing" {
      if m.body.isEmpty { m.body = "Incoming call" }
      let reported = K2VoipRing.reported()
      let now = Date().timeIntervalSince1970
      // The generic ring ("K2" / "Incoming call") has no call id: any call
      // CallKit rang in the last minute counts.
      let quiet =
        callId.isEmpty
        ? K2VoipRing.nseUnopenedRing(reported: reported, now: now)
        : K2VoipRing.nseRing(callId: callId, reported: reported, now: now)
      if quiet == .quiet {
        // CallKit rings this call already (the app reported its VoIP push).
        quietRing(m)
        return m
      }
      m.categoryIdentifier = callRingCategory
      applyRingSound(m)
      m.relevanceScore = 1
    } else {
      m.categoryIdentifier = callDoneCategory
      if m.body.isEmpty {
        m.body = state == "answered" ? "Answered on another device" : state == "missed" ? "Missed call" : "Call ended"
      }
      // The relay's clear aps gives every sealed push the default sound:
      // the replacement must not ring again. Passive, as K2 0.46.13 sends
      // it with call-aps (no screen wake); set here so a relay without
      // call-aps behaves the same.
      m.sound = nil
      m.interruptionLevel = .passive
    }
    return m
  }

  /// A ring CallKit shows already: no sound, no buttons, the passive level.
  /// It stays a call notification (`kind`, `callId`), so the app's sweep
  /// and the done push both remove it.
  static func quietRing(_ m: UNMutableNotificationContent) {
    m.categoryIdentifier = ""
    m.sound = nil
    m.interruptionLevel = .passive
    m.relevanceScore = 0
  }

  /// A sealed push we couldn't open, by its clear `call-aps` category (nil:
  /// not a call, or nothing to change). Its level stays as sent.
  static func unopenedCall(_ content: UNNotificationContent) -> UNNotificationContent? {
    let category = content.categoryIdentifier
    guard category == callRingCategory || category == callDoneCategory,
      let m = content.mutableCopy() as? UNMutableNotificationContent
    else { return nil }
    if category == callDoneCategory {
      m.sound = nil
      m.interruptionLevel = .passive
    } else {
      m.categoryIdentifier = ""
      if ringOn() {
        m.sound = ringSound()
      } else {
        m.sound = nil
        m.interruptionLevel = .active
      }
    }
    return m
  }

  /// Settings → Calls → Ring for incoming calls, as the app stored it in
  /// the App Group (K2CallPush.ringKey — KEEP THE KEY IN SYNC). Never
  /// written (or no App Group): ring.
  static let ringKey = "k2.call.ring.v1"

  static func ringOn() -> Bool {
    UserDefaults(suiteName: appGroupId)?.object(forKey: ringKey) as? Bool ?? true
  }

  /// K2's ringtone (scripts/gen-ringtone.mjs, 28 s: iOS plays it once, up
  /// to 30 s), bundled in the app and in this extension (project.yml). Not
  /// in this bundle (a build without it): the default sound.
  static let ringFile = "k2-ring.caf"

  static func ringSound() -> UNNotificationSound {
    guard Bundle.main.url(forResource: "k2-ring", withExtension: "caf") != nil else { return .default }
    return UNNotificationSound(named: UNNotificationSoundName(ringFile))
  }

  /// A ring: on = K2's ringtone, time-sensitive; off = no sound at the
  /// normal level, still shown with Accept / Decline.
  static func applyRingSound(_ m: UNMutableNotificationContent) {
    if ringOn() {
      m.sound = ringSound()
      m.interruptionLevel = .timeSensitive
    } else {
      m.sound = nil
      m.interruptionLevel = .active
    }
  }

  /// A done push: the call's other notifications still delivered go first
  /// (the ring, when a relay lost the collapse id). `done` runs once.
  static func clearOtherCallNotifications(
    _ content: UNNotificationContent, keeping identifier: String, done: @escaping () -> Void
  ) {
    let callId = string(content.userInfo, "callId")
    guard content.categoryIdentifier == callDoneCategory, !callId.isEmpty else {
      done()
      return
    }
    let center = UNUserNotificationCenter.current()
    center.getDeliveredNotifications { delivered in
      let ids = delivered
        .filter {
          $0.request.identifier != identifier && string($0.request.content.userInfo, "kind") == "call"
            && string($0.request.content.userInfo, "callId") == callId
        }
        .map { $0.request.identifier }
      if !ids.isEmpty { center.removeDeliveredNotifications(withIdentifiers: ids) }
      done()
    }
  }

  // ── Home chat (K2 0.46.16) ──────────────────────────────────────────

  static let homeChatKind = "home_chat"

  /// A Home chat push's shape (nil: not one): its group, and quiet when
  /// passive. The server's title and body stand.
  static func homeChatContent(_ content: UNNotificationContent) -> UNMutableNotificationContent? {
    let info = content.userInfo
    guard string(info, "kind") == homeChatKind,
      let m = content.mutableCopy() as? UNMutableNotificationContent
    else { return nil }
    if let thread = homeChatThreadId(info) { m.threadIdentifier = thread }
    if m.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { m.title = "K5" }
    if m.body.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { m.body = "New message" }
    if string(info, "passive") == "1" {
      m.sound = nil
      m.interruptionLevel = .passive
    }
    return m
  }

  /// `content` again with a passive push's quiet kept (after the intent's
  /// update, which builds new content).
  static func homeChatQuiet(_ content: UNNotificationContent) -> UNNotificationContent {
    guard string(content.userInfo, "passive") == "1",
      let m = content.mutableCopy() as? UNMutableNotificationContent
    else { return content }
    m.sound = nil
    m.interruptionLevel = .passive
    return m
  }

  /// The server part of the group: badgeKey (stable per person per
  /// server), else the saved server that opened it, else the tunnel label,
  /// else the instance id. KEEP IN SYNC with src/lib/homeChatPush.ts.
  static func homeChatServerKey(_ info: [AnyHashable: Any]) -> String? {
    let badgeKey = string(info, "badgeKey")
    if !badgeKey.isEmpty { return badgeKey }
    let saved = string(info, "k2ServerId")
    if !saved.isEmpty { return saved }
    let sub = string(info, "subdomain").lowercased()
    if !sub.isEmpty { return sub }
    let iid = string(info, "instanceId")
    return iid.isEmpty ? nil : iid
  }

  /// `hc:<server>:<conversationId>`; nil for the generic lane.
  static func homeChatThreadId(_ info: [AnyHashable: Any]) -> String? {
    let conv = string(info, "conversationId")
    guard !conv.isEmpty, let server = homeChatServerKey(info) else { return nil }
    return "hc:\(server):\(conv)"
  }

  /// Two notifications from the same server and login: the first key both
  /// carry decides (K2DeliveredClear.serverMatches, plus the saved server).
  static func sameHomeChatServer(_ a: [AnyHashable: Any], _ b: [AnyHashable: Any]) -> Bool {
    for key in ["badgeKey", "k2ServerId", "subdomain", "instanceId"] {
      let x = string(a, key).lowercased()
      let y = string(b, key).lowercased()
      if !x.isEmpty && !y.isEmpty { return x == y }
    }
    return false
  }

  /// The banner this push replaces: the same conversation's other delivered
  /// notifications from the same server go first. `done` runs once.
  static func clearReplacedHomeChat(
    _ content: UNNotificationContent, keeping identifier: String, done: @escaping () -> Void
  ) {
    let info = content.userInfo
    let conv = string(info, "conversationId")
    guard !conv.isEmpty else {
      done()
      return
    }
    let center = UNUserNotificationCenter.current()
    center.getDeliveredNotifications { delivered in
      let ids = delivered
        .filter {
          let other = $0.request.content.userInfo
          return $0.request.identifier != identifier && string(other, "kind") == homeChatKind
            && string(other, "conversationId") == conv && sameHomeChatServer(info, other)
        }
        .map { $0.request.identifier }
      if !ids.isEmpty { center.removeDeliveredNotifications(withIdentifiers: ids) }
      done()
    }
  }

  /// What a donation under a shared conversation id said: noted in the
  /// App Group's donation log once iOS took it.
  struct DonationNote {
    let id: String
    let title: String
    /// The cached picture it carried (nil: initials).
    let picture: Data?
    /// How it was drawn, for a donation again (the app's own look wins).
    var look = K2ShareTargets.DonatedLook()

    /// Its interaction's group is `id` (see `groupIdentifier` above).
    func record() {
      K2ShareTargets.noteDonated(id: id, title: title, picture: picture, incoming: true, grouped: true, look: look)
    }
  }

  /// The sender as a Communication notification (nil: leave it plain). A
  /// DM: the sender; a channel: the sender, in a group named "#channel".
  static func homeChatIntent(for content: UNNotificationContent, sealed: Bool) -> INSendMessageIntent? {
    homeChatDonation(for: content, sealed: sealed)?.intent
  }

  static func homeChatDonation(
    for content: UNNotificationContent, sealed: Bool
  ) -> (intent: INSendMessageIntent, note: DonationNote?)? {
    let info = content.userInfo
    guard let thread = homeChatThreadId(info) else { return nil }
    var name = string(info, "senderName")
    let dm = string(info, "convKind") == "dm"
    let shareId = savedServerId(info).flatMap {
      K2ShareTargets.conversationId(server: $0, kind: dm ? .dm : .channel, key: string(info, "conversationId"))
    }
    let conversation = shareId ?? thread
    if name.isEmpty && dm { name = content.title.trimmingCharacters(in: .whitespacesAndNewlines) }
    guard !name.isEmpty else { return nil }
    let ext = string(info, "senderExt")
    let member = string(info, "senderMemberId")
    let handle = !ext.isEmpty ? ext : "hc-member:" + member

    // `avatarRev` "" (sent, empty): the sender has no picture now (K2 sends
    // their picture's rev), so initials, never one they removed. A rev that
    // differs from the cached one still uses the cache (stale beats initials).
    let removed = info["avatarRev"] != nil && string(info, "avatarRev").isEmpty
    // A DM: the app's picture for the conversation first (it is the
    // sender's); a channel's conversation picture isn't the sender's.
    let picture =
      ext.isEmpty || removed
      ? nil
      : ((dm ? shareId.flatMap { K2ShareTargets.snapshotPicture($0) } : nil)
        ?? cachedAvatar(subdomain: string(info, "subdomain"), projectId: "person:" + ext))
    let imageData = picture ?? initialsAvatar(title: name, colorHex: personColorHex(name))
    let image = imageData.map { INImage(imageData: $0) }
    let sender = INPerson(
      personHandle: INPersonHandle(value: handle, type: .unknown),
      nameComponents: nil,
      displayName: name,
      image: image,
      contactIdentifier: nil,
      customIdentifier: handle)

    var recipients: [INPerson]? = nil
    var group: INSpeakableString? = nil
    let channelName = string(info, "channelName")
    if !dm && !channelName.isEmpty {
      // A group needs more than one other party: you and the sender.
      let me = INPerson(
        personHandle: INPersonHandle(value: "k2:me", type: .unknown),
        nameComponents: nil,
        displayName: nil,
        image: nil,
        contactIdentifier: nil,
        customIdentifier: nil,
        isMe: true)
      recipients = [me, sender]
      group = INSpeakableString(spokenPhrase: "#" + channelName)
    }

    let intent = INSendMessageIntent(
      recipients: recipients,
      outgoingMessageType: .outgoingMessageText,
      // Sealed: the decrypted text is shown, never donated (prd V28).
      content: sealed ? nil : content.body,
      speakableGroupName: group,
      conversationIdentifier: conversation,
      serviceName: nil,
      sender: sender,
      attachments: nil)
    if let image = image {
      intent.setImage(image, forParameterNamed: \.sender)
    }
    let note: DonationNote? = shareId.flatMap { id in
      // A DM is the sender; a channel is named by its name, and its
      // picture is initials (the sender's picture isn't the channel's).
      dm
        ? DonationNote(
          id: id, title: name, picture: picture,
          look: K2ShareTargets.DonatedLook(color: personColorHex(name), ext: ext.isEmpty ? nil : ext))
        : (channelName.isEmpty ? nil : DonationNote(id: id, title: channelName, picture: nil))
    }
    return (intent, note)
  }

  /// The app's person colours (homeChatModel.ts `PERSON_COLORS`, the
  /// daemon's palette), picked by the same string hash. The app hashes the
  /// username; a push carries only the name, so a DM's initials may sit on
  /// another of the eight colours than in the app.
  static let personColors = ["#3a9e96", "#3a87a8", "#6a6fc8", "#8c62c4", "#b25cb0", "#c45a86", "#9b7a95", "#64778f"]

  static func personColorHex(_ name: String) -> String {
    var h: UInt32 = 0
    for unit in name.utf16 { h = h &* 31 &+ UInt32(unit) }
    return personColors[Int(h % UInt32(personColors.count))]
  }

  // ── Badge (App Group, K2BadgeStore) ─────────────────────────────────

  /// Store this push's totals and count it as an alert delivery. Returns
  /// the new badge sum, or nil when the push has no numeric
  /// `unreadTotal` + a `badgeKey` or `subdomain` (or there is no App Group).
  static func applyBadgeTotals(_ info: [AnyHashable: Any]) -> Int? {
    K2BadgeStore.apply(push: info, source: .alert)?.sum
  }

  /// Home only (the owner's rule: notifications come from Home): a Thread
  /// message from an agent outside the person's Home groups, on a server
  /// the app gave a Home scope (K2BadgeStore), is delivered quietly: no
  /// sound, no screen wake, still in Notification Center. A card (a choice,
  /// a secret, a permission, an approval) is never quieted: it waits on the
  /// person.
  static func quietOutsideHome(_ info: [AnyHashable: Any]) -> Bool {
    // A card (permission, approval, choice, secret) is never quieted, and
    // the badge counts it (K2BadgeStore `buzzes`, the same rule).
    guard !K2BadgeStore.isCard(info) else { return false }
    return K2BadgeStore.outsideHome(info) == true
  }

  static func homeQuiet(_ content: UNNotificationContent, _ quiet: Bool) -> UNNotificationContent {
    guard quiet, let m = content.mutableCopy() as? UNMutableNotificationContent else { return content }
    m.sound = nil
    m.interruptionLevel = .passive
    m.relevanceScore = 0
    return m
  }

  /// `content` with `badge` set; unchanged when `badge` is nil.
  static func withBadge(_ content: UNNotificationContent, _ badge: Int?) -> UNNotificationContent {
    guard let badge = badge,
      let mutable = content.mutableCopy() as? UNMutableNotificationContent
    else { return content }
    mutable.badge = NSNumber(value: badge)
    return mutable
  }

  // ── Intent ──────────────────────────────────────────────────────────

  /// nil = leave the notification as it is.
  static func communicationIntent(for content: UNNotificationContent, sealed: Bool = false) -> INSendMessageIntent? {
    communicationDonation(for: content, sealed: sealed)?.intent
  }

  static func communicationDonation(
    for content: UNNotificationContent, sealed: Bool = false
  ) -> (intent: INSendMessageIntent, note: DonationNote?)? {
    let info = content.userInfo
    let title = content.title.trimmingCharacters(in: .whitespacesAndNewlines)
    let addr = string(info, "addr")
    guard !title.isEmpty, !addr.isEmpty else { return nil }

    let conversationId = string(info, "conversationId")
    let shareId = savedServerId(info).flatMap { K2ShareTargets.conversationId(server: $0, kind: .agent, key: addr) }
    let conversation = shareId ?? "thread:" + (conversationId.isEmpty ? addr : conversationId)

    // The app's picture for this agent (its share copy) before the
    // workspace key: it follows a new picture, and on any server.
    let cached =
      shareId.flatMap { K2ShareTargets.snapshotPicture($0) }
      ?? cachedAvatar(subdomain: string(info, "subdomain"), projectId: string(info, "projectId"))
    let imageData = cached ?? initialsAvatar(title: title, colorHex: string(info, "agentColor"))
    let image = imageData.map { INImage(imageData: $0) }

    let person = INPerson(
      personHandle: INPersonHandle(value: addr, type: .unknown),
      nameComponents: nil,
      displayName: title,
      image: image,
      contactIdentifier: nil,
      customIdentifier: addr)

    let intent = INSendMessageIntent(
      recipients: nil,
      outgoingMessageType: .outgoingMessageText,
      // Sealed: the decrypted text is shown, never donated (prd V28).
      content: sealed ? nil : content.body,
      speakableGroupName: nil,
      conversationIdentifier: conversation,
      serviceName: nil,
      sender: person,
      attachments: nil)
    if let image = image {
      intent.setImage(image, forParameterNamed: \.sender)
    }
    // A sidecar's push (`<agent>/<session>`) isn't a share sheet target.
    let agentColor = string(info, "agentColor")
    let note = shareId.flatMap {
      addr.contains("/")
        ? nil
        : DonationNote(
          id: $0, title: title, picture: cached,
          look: K2ShareTargets.DonatedLook(color: agentColor.isEmpty ? nil : agentColor))
    }
    return (intent, note)
  }

  /// The saved server a push is for (the share sheet's conversation ids):
  /// the key that opened it, else the saved hosted server with the push's
  /// tunnel label (the app's share snapshot). Never a partner's or any
  /// other non-hosted host by label, and nothing for a push whose `fqdn`
  /// is its label under a zone that isn't hosted. Nil when not known.
  static func savedServerId(_ info: [AnyHashable: Any]) -> String? {
    let saved = string(info, "k2ServerId")
    if !saved.isEmpty { return saved }
    let sub = string(info, "subdomain").lowercased()
    guard !sub.isEmpty, !K2HostedZones.fqdnOffHosted(info["fqdn"], subdomain: sub) else { return nil }
    return K2ShareTargets.serverId(subdomain: sub, labelOf: { K2HostedZones.hostedLabel(ofURL: $0) })
  }

  private static func string(_ info: [AnyHashable: Any], _ key: String) -> String {
    if let s = info[key] as? String { return s.trimmingCharacters(in: .whitespacesAndNewlines) }
    if let n = info[key] as? NSNumber { return n.stringValue }
    return ""
  }

  // ── Avatar cache (App Group) ────────────────────────────────────────

  private struct Entry: Decodable {
    let rev: String
    let file: String
  }

  private struct Index: Decodable {
    let entries: [String: Entry]
  }

  static func cachedAvatar(subdomain: String, projectId: String) -> Data? {
    guard !subdomain.isEmpty, !projectId.isEmpty,
      let container = FileManager.default.containerURL(
        forSecurityApplicationGroupIdentifier: appGroupId)
    else { return nil }
    let dir = container.appendingPathComponent("avatars", isDirectory: true)
    guard let raw = try? Data(contentsOf: dir.appendingPathComponent("index.json")),
      let index = try? JSONDecoder().decode(Index.self, from: raw)
    else { return nil }
    let key = "\(subdomain)|\(projectId)".lowercased()
    guard let entry = index.entries[key],
      !entry.file.isEmpty, !entry.file.contains("/"), !entry.file.hasPrefix(".")
    else { return nil }
    guard let data = try? Data(contentsOf: dir.appendingPathComponent(entry.file)),
      UIImage(data: data) != nil
    else { return nil }
    return data
  }

  // ── Fallback: initials on the agent colour ──────────────────────────

  static func initialsAvatar(title: String, colorHex: String) -> Data? {
    let letter = title.first.map { String($0).uppercased() } ?? "?"
    let fill = color(fromHex: colorHex) ?? UIColor(red: 0.42, green: 0.44, blue: 0.48, alpha: 1)
    let format = UIGraphicsImageRendererFormat.default()
    format.scale = 1
    format.opaque = false
    let size = CGSize(width: avatarSide, height: avatarSide)
    let renderer = UIGraphicsImageRenderer(size: size, format: format)
    return renderer.pngData { _ in
      fill.setFill()
      UIBezierPath(ovalIn: CGRect(origin: .zero, size: size)).fill()
      let font = UIFont.systemFont(ofSize: avatarSide * 0.46, weight: .semibold)
      let attrs: [NSAttributedString.Key: Any] = [
        .font: font,
        .foregroundColor: isLight(fill) ? UIColor(white: 0.1, alpha: 1) : UIColor.white,
      ]
      let text = letter as NSString
      let textSize = text.size(withAttributes: attrs)
      text.draw(
        at: CGPoint(x: (avatarSide - textSize.width) / 2, y: (avatarSide - textSize.height) / 2),
        withAttributes: attrs)
    }
  }

  /// `#RGB`, `#RRGGBB` or `#RRGGBBAA` (the `#` optional).
  static func color(fromHex hex: String) -> UIColor? {
    var s = hex.trimmingCharacters(in: .whitespacesAndNewlines)
    if s.hasPrefix("#") { s.removeFirst() }
    if s.count == 3 { s = s.map { "\($0)\($0)" }.joined() }
    guard s.count == 6 || s.count == 8, let value = UInt64(s, radix: 16) else { return nil }
    let hasAlpha = s.count == 8
    let r = CGFloat((value >> (hasAlpha ? 24 : 16)) & 0xff) / 255
    let g = CGFloat((value >> (hasAlpha ? 16 : 8)) & 0xff) / 255
    let b = CGFloat((value >> (hasAlpha ? 8 : 0)) & 0xff) / 255
    let a = hasAlpha ? CGFloat(value & 0xff) / 255 : 1
    return UIColor(red: r, green: g, blue: b, alpha: a)
  }

  private static func isLight(_ color: UIColor) -> Bool {
    var r: CGFloat = 0
    var g: CGFloat = 0
    var b: CGFloat = 0
    var a: CGFloat = 0
    guard color.getRed(&r, green: &g, blue: &b, alpha: &a) else { return false }
    return 0.299 * r + 0.587 * g + 0.114 * b > 0.7
  }
}
