// Outgoing message donations for the share sheet's suggestions row.
//
// When the person sends in an agent's Thread, a DM or a channel, the app
// (and K2Share, after a send from the sheet) donates an outgoing
// INSendMessageIntent whose `conversationIdentifier` is the shared id
// (K2ShareTargets). iOS then suggests that conversation, with its picture,
// in the share sheet; picking it opens K2Share with the intent set. iOS
// keeps the picture of the last donation, so the app donates again once a
// conversation's picture (`share|<id>` in the avatar cache) first lands.
//
//   - a DM: the other person as the recipient (their picture on them);
//   - a channel or an agent: a group name (the channel's `#name`, the
//     agent's name) with the picture on it; an agent is also the recipient.
//
// Every donation carries its conversation id as its `groupIdentifier`
// (before, the saved server id). So a conversation that no longer exists
// (an agent renamed to a new address or removed, a channel left, a DM
// gone) has its suggestion deleted alone (`prune`), after a complete,
// fresh list read in the app, and the others keep the history iOS ranks
// them by. Removing a server deletes its conversations' groups and the
// server's (`forget`).
//
// Donations from before carried the server id as their group and can't be
// deleted one by one (nor those from before the log, which it doesn't
// know). So each server gets ONE cleanup, at its first prune: its
// server-id group is deleted, then the logged conversations still there
// and the app's recent ones (`seed`) are donated again with their own
// groups. Their ranking history starts again once; a suggestion left from
// an old name is gone for good.
//
// Names and pictures change (an agent renamed, a new picture). iOS shows a
// suggestion as its LAST donation had it, so the app calls `refresh` with
// its current names and picture keys: each conversation iOS was told about
// (the log in K2ShareTargets) whose name or cached picture differs is
// donated again, the way it was last donated (sent or received), so the
// suggestion follows without a send or a push. Old interactions are not
// deleted first: that would also drop the history iOS ranks suggestions by.
// Once, in the minutes after the first refresh since the log appeared,
// conversations the person sent to and the most recent others are donated
// again too (they may hold names from before the log).
//
// ONE source: compiled into the app's k2-push plugin and into K2Share.

import Foundation
import Intents
import UIKit

public enum K2ShareDonations {
  public struct Target {
    public var id: String
    public var title: String
    public var avatarKey: String?
    public var color: String?
    public var initials: String?
    /// A DM: the other person's ext (their handle).
    public var ext: String?
    /// `refresh` only: how to donate it when the log doesn't know it yet
    /// and the one-time refresh runs ("out" sent to, "in" recent).
    public var seed: String?

    public init(
      id: String, title: String, avatarKey: String? = nil, color: String? = nil, initials: String? = nil, ext: String? = nil,
      seed: String? = nil
    ) {
      self.id = id
      self.title = title
      self.avatarKey = avatarKey
      self.color = color
      self.initials = initials
      self.ext = ext
      self.seed = seed
    }
  }

  /// "Received" seeds the one-time refresh donates at most (newest first).
  public static let seedIncomingMax = 20

  /// The cached picture for a target (nil: initials).
  static func cachedPicture(_ t: Target, index: K2ShareTargets.AvatarIndex? = nil) -> Data? {
    K2ShareTargets.avatarPNG(key: t.avatarKey, index: index)
  }

  static func pictureImage(_ t: Target, title: String, cached: Data?) -> INImage? {
    (cached ?? K2ShareTargets.initialsPNG(t.initials ?? K2ShareTargets.initials(title), colorHex: t.color))
      .map { INImage(imageData: $0) }
  }

  /// The intent for one sent message (nil: not a conversation id of ours,
  /// no name, or iOS before 14).
  public static func outgoingIntent(_ t: Target) -> INSendMessageIntent? {
    outgoingIntent(t, cached: cachedPicture(t))
  }

  static func outgoingIntent(_ t: Target, cached: Data?) -> INSendMessageIntent? {
    guard #available(iOS 14.0, *) else { return nil }
    let title = t.title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let parsed = K2ShareTargets.parse(t.id), !title.isEmpty else { return nil }
    let image = pictureImage(t, title: title, cached: cached)
    let handleValue: String
    switch parsed.kind {
    case .agent: handleValue = "k2-agent:" + parsed.key
    case .dm: handleValue = (t.ext?.isEmpty == false ? t.ext! : "k2-dm:" + parsed.key)
    case .channel: handleValue = "k2-channel:" + parsed.key
    }
    let recipient = INPerson(
      personHandle: INPersonHandle(value: handleValue, type: .unknown),
      nameComponents: nil,
      displayName: parsed.kind == .channel ? "#" + title : title,
      image: image,
      contactIdentifier: nil,
      customIdentifier: handleValue)
    let group: INSpeakableString? =
      parsed.kind == .dm ? nil : INSpeakableString(spokenPhrase: parsed.kind == .channel ? "#" + title : title)
    let intent = INSendMessageIntent(
      recipients: [recipient],
      outgoingMessageType: .outgoingMessageText,
      content: nil,
      speakableGroupName: group,
      conversationIdentifier: t.id,
      serviceName: nil,
      sender: nil,
      attachments: nil)
    if let image = image {
      if group != nil {
        intent.setImage(image, forParameterNamed: \.speakableGroupName)
      } else {
        intent.setImage(image, forParameterNamed: \.recipients)
      }
    }
    return intent
  }

  /// The intent for one received message, as the notification extension
  /// donates it (the agent or the person as the sender, no text). Nil for
  /// a channel (a received channel message names its sender, which isn't
  /// known here), an id that isn't ours, no name, or iOS before 14.
  static func incomingIntent(_ t: Target, cached: Data?) -> INSendMessageIntent? {
    guard #available(iOS 14.0, *) else { return nil }
    let title = t.title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let parsed = K2ShareTargets.parse(t.id), !title.isEmpty, parsed.kind != .channel else { return nil }
    let image = pictureImage(t, title: title, cached: cached)
    // The notification extension's handles: the agent's address, the
    // person's ext.
    let handleValue =
      parsed.kind == .agent ? parsed.key : (t.ext?.isEmpty == false ? t.ext! : "k2-dm:" + parsed.key)
    let sender = INPerson(
      personHandle: INPersonHandle(value: handleValue, type: .unknown),
      nameComponents: nil,
      displayName: title,
      image: image,
      contactIdentifier: nil,
      customIdentifier: handleValue)
    let intent = INSendMessageIntent(
      recipients: nil,
      outgoingMessageType: .outgoingMessageText,
      content: nil,
      speakableGroupName: nil,
      conversationIdentifier: t.id,
      serviceName: nil,
      sender: sender,
      attachments: nil)
    if let image = image {
      intent.setImage(image, forParameterNamed: \.sender)
    }
    return intent
  }

  /// Donate one sent message. `done(true)` when iOS took it.
  public static func donateOutgoing(_ t: Target, done: ((Bool) -> Void)? = nil) {
    donate(t, incoming: false, cached: cachedPicture(t), done: done)
  }

  static func donate(_ t: Target, incoming: Bool, cached: Data?, done: ((Bool) -> Void)? = nil) {
    guard K2ShareTargets.parse(t.id) != nil,
      let intent = incoming ? incomingIntent(t, cached: cached) : outgoingIntent(t, cached: cached)
    else {
      done?(false)
      return
    }
    let interaction = INInteraction(intent: intent, response: nil)
    interaction.direction = incoming ? .incoming : .outgoing
    // Its own group: deleted alone when the conversation is gone.
    interaction.groupIdentifier = t.id
    let title = t.title
    let look = K2ShareTargets.DonatedLook(avatarKey: t.avatarKey, color: t.color, initials: t.initials, ext: t.ext)
    interaction.donate { error in
      if error == nil {
        K2ShareTargets.noteDonated(id: t.id, title: title, picture: cached, incoming: incoming, look: look)
      }
      done?(error == nil)
    }
  }

  /// The app's current names and picture keys: donate again each
  /// conversation iOS was told about whose name or cached picture changed
  /// since (as it was last donated: sent or received). In the window after
  /// the first call since the log appeared, also the `seed`ed ones it
  /// doesn't know yet. Returns how many it donated.
  @discardableResult
  public static func refresh(_ targets: [Target], now: Date = Date()) -> Int {
    let index = K2ShareTargets.readAvatarIndex()
    var plan: [(Target, Bool, Data?)] = []
    K2ShareTargets.withDonatedLog { log in
      let t0 = now.timeIntervalSince1970
      if log.seededAt == nil { log.seededAt = t0 }
      let began = log.seededAt ?? 0
      let seeding = began > 0 && t0 - began < K2ShareTargets.seedWindow
      var seededIn = log.seededIn ?? 0
      for t in targets {
        let title = t.title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let parsed = K2ShareTargets.parse(t.id), !title.isEmpty else { continue }
        let cached = cachedPicture(t, index: index)
        let incoming: Bool
        if let last = log.entries[t.id] {
          if last.t == title && last.p == K2ShareTargets.pictureFingerprint(cached) { continue }
          incoming = last.d == "in"
        } else if seeding, let seed = t.seed {
          if seed == "in" {
            guard parsed.kind != .channel, seededIn < seedIncomingMax else { continue }
            seededIn += 1
          } else if seed != "out" {
            continue
          }
          incoming = seed == "in"
        } else {
          continue
        }
        // A channel's received messages name their sender: not redone here.
        if incoming && parsed.kind == .channel { continue }
        plan.append((t, incoming, cached))
      }
      if seeding { log.seededIn = seededIn }
    }
    for (t, incoming, cached) in plan { donate(t, incoming: incoming, cached: cached) }
    return plan.count
  }

  /// What a prune did (for the app's diagnostics and tests).
  public struct PruneResult {
    public var gone: Int
    public var cleaned: Bool
    public var redonated: Int
  }

  /// A complete, fresh list read of one server (`req`): delete the
  /// suggestions of its logged conversations that the read doesn't list
  /// (`K2ShareTargets.planPrune`), each by its own group. At the server's
  /// first prune, its one-time cleanup: delete its server-id group (the
  /// donations from before conversation groups), then donate again, the
  /// way each was last donated, its logged conversations still there that
  /// were grouped that way, and the app's `seed`ed ones the log doesn't
  /// know (`targets`: the app's current names and pictures).
  ///
  /// `done` comes once everything is finished, the cleanup's donations
  /// too: the plugin starts the next share op only then. A cleanup re-reads
  /// the log when its delete is done (`cleanupNow`), and donates nothing
  /// for a server no longer saved (`stillSaved`: the snapshot lists it).
  public static func prune(
    _ req: K2ShareTargets.PruneRequest, targets: [Target] = [], now: Date = Date(),
    stillSaved: @escaping (String) -> Bool = { K2ShareTargets.readSnapshot()?.server($0) != nil },
    done: ((PruneResult) -> Void)? = nil
  ) {
    let t0 = now.timeIntervalSince1970
    guard let plan = K2ShareTargets.withDonatedLog({ K2ShareTargets.planPrune(&$0, req, now: t0) }) else {
      done?(PruneResult(gone: 0, cleaned: false, redonated: 0))
      return
    }
    let wait = DispatchGroup()
    for group in plan.deleteGroups {
      wait.enter()
      INInteraction.delete(with: group) { _ in wait.leave() }
    }
    guard plan.cleanup else {
      wait.notify(queue: .global(qos: .utility)) {
        done?(PruneResult(gone: plan.gone.count, cleaned: false, redonated: 0))
      }
      return
    }
    let server = req.server
    var redonated = 0
    var cleaned = false
    wait.enter()
    INInteraction.delete(with: server) { error in
      defer { wait.leave() }
      // Not deleted: tried again at the next prune.
      guard error == nil else {
        K2ShareTargets.withDonatedLog { K2ShareTargets.noteCleanupFailed(&$0, server: server) }
        return
      }
      cleaned = true
      // The log as it is now: what another prune found gone, or a forget
      // removed, meanwhile is not donated again.
      let current =
        K2ShareTargets.withDonatedLog { log -> K2ShareTargets.PrunePlan in
          K2ShareTargets.noteCleaned(&log, server: server, at: t0)
          return K2ShareTargets.cleanupNow(plan, log: log, server: server)
        } ?? plan
      guard stillSaved(server) else { return }
      let again = cleanupDonations(current, server: server, targets: targets)
      for (t, incoming) in again {
        wait.enter()
        donate(t, incoming: incoming, cached: cachedPicture(t)) { _ in wait.leave() }
      }
      redonated = again.count
    }
    wait.notify(queue: .global(qos: .utility)) {
      done?(PruneResult(gone: plan.gone.count, cleaned: cleaned, redonated: redonated))
    }
  }

  /// What the cleanup donates again (pure): each logged conversation still
  /// there whose interactions were grouped by the server id, oldest first,
  /// as it was last donated, drawn the way the app names it now (else as
  /// logged); then the app's seeded conversations the log doesn't know
  /// ("out" sent to, "in" recent, at most `seedIncomingMax`). A channel's
  /// received messages name their sender, so they aren't redone.
  public static func cleanupDonations(
    _ plan: K2ShareTargets.PrunePlan, server: String, targets: [Target]
  ) -> [(Target, Bool)] {
    let current = Dictionary(targets.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
    var out: [(Target, Bool)] = []
    var done = Set<String>()
    for id in plan.redonate {
      guard let e = plan.redonateEntries[id], let parsed = K2ShareTargets.parse(id) else { continue }
      let incoming = e.d == "in"
      if incoming && parsed.kind == .channel { continue }
      let t =
        current[id].map { Target(id: id, title: $0.title, avatarKey: $0.avatarKey, color: $0.color, initials: $0.initials, ext: $0.ext) }
        ?? Target(id: id, title: e.t, avatarKey: e.k, color: e.c, initials: e.i, ext: e.x)
      guard !t.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { continue }
      out.append((t, incoming))
      done.insert(id)
    }
    var seededIn = 0
    for t in targets {
      guard let parsed = K2ShareTargets.parse(t.id), parsed.server == server, !done.contains(t.id),
        !plan.known.contains(t.id), !plan.gone.contains(t.id), let seed = t.seed,
        !t.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      else { continue }
      if seed == "out" {
        out.append((t, false))
      } else if seed == "in", parsed.kind != .channel, seededIn < seedIncomingMax {
        seededIn += 1
        out.append((t, true))
      } else {
        continue
      }
      done.insert(t.id)
    }
    return out
  }

  /// A removed server: its suggestions go (its conversations' groups, and
  /// the server's own from before conversation groups).
  public static func forget(server: String, done: ((Bool) -> Void)? = nil) {
    let s = server.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !s.isEmpty else {
      done?(false)
      return
    }
    let groups = K2ShareTargets.forgetDonated(server: s)
    let wait = DispatchGroup()
    var ok = true
    let lock = NSLock()
    for group in [s] + groups {
      wait.enter()
      INInteraction.delete(with: group) { error in
        if error != nil {
          lock.lock()
          ok = false
          lock.unlock()
        }
        wait.leave()
      }
    }
    wait.notify(queue: .global(qos: .utility)) { done?(ok) }
  }

  /// Every suggestion (no saved server left).
  public static func forgetAll(done: ((Bool) -> Void)? = nil) {
    K2ShareTargets.clearDonated()
    INInteraction.deleteAll { error in done?(error == nil) }
  }
}
