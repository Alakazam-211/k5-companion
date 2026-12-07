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

    public init(id: String, title: String, avatarKey: String? = nil, color: String? = nil, initials: String? = nil, ext: String? = nil) {
      self.id = id
      self.title = title
      self.avatarKey = avatarKey
      self.color = color
      self.initials = initials
      self.ext = ext
    }
  }

  /// The intent for one sent message (nil: not a conversation id of ours,
  /// no name, or iOS before 14).
  public static func outgoingIntent(_ t: Target) -> INSendMessageIntent? {
    guard #available(iOS 14.0, *) else { return nil }
    let title = t.title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let parsed = K2ShareTargets.parse(t.id), !title.isEmpty else { return nil }
    let png =
      K2ShareTargets.avatarPNG(key: t.avatarKey)
      ?? K2ShareTargets.initialsPNG(t.initials ?? K2ShareTargets.initials(title), colorHex: t.color)
    let image = png.map { INImage(imageData: $0) }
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

  /// Donate one sent message. `done(true)` when iOS took it.
  public static func donateOutgoing(_ t: Target, done: ((Bool) -> Void)? = nil) {
    guard let intent = outgoingIntent(t), let parsed = K2ShareTargets.parse(t.id) else {
      done?(false)
      return
    }
    let interaction = INInteraction(intent: intent, response: nil)
    interaction.direction = .outgoing
    interaction.groupIdentifier = parsed.server
    interaction.donate { error in done?(error == nil) }
  }

  /// A removed server: its suggestions go.
  public static func forget(server: String, done: ((Bool) -> Void)? = nil) {
    let s = server.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !s.isEmpty else {
      done?(false)
      return
    }
    INInteraction.delete(with: s) { error in done?(error == nil) }
  }

  /// Every suggestion (no saved server left).
  public static func forgetAll(done: ((Bool) -> Void)? = nil) {
    INInteraction.deleteAll { error in done?(error == nil) }
  }
}
