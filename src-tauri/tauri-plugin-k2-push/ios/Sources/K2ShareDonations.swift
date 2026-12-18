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
// Every donation carries the saved server id as its `groupIdentifier`, so
// removing a server deletes its suggestions (`forget`).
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
    guard let parsed = K2ShareTargets.parse(t.id),
      let intent = incoming ? incomingIntent(t, cached: cached) : outgoingIntent(t, cached: cached)
    else {
      done?(false)
      return
    }
    let interaction = INInteraction(intent: intent, response: nil)
    interaction.direction = incoming ? .incoming : .outgoing
    interaction.groupIdentifier = parsed.server
    let title = t.title
    interaction.donate { error in
      if error == nil { K2ShareTargets.noteDonated(id: t.id, title: title, picture: cached, incoming: incoming) }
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

  /// A removed server: its suggestions go.
  public static func forget(server: String, done: ((Bool) -> Void)? = nil) {
    let s = server.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !s.isEmpty else {
      done?(false)
      return
    }
    K2ShareTargets.forgetDonated(server: s)
    INInteraction.delete(with: s) { error in done?(error == nil) }
  }

  /// Every suggestion (no saved server left).
  public static func forgetAll(done: ((Bool) -> Void)? = nil) {
    K2ShareTargets.clearDonated()
    INInteraction.deleteAll { error in done?(error == nil) }
  }
}
