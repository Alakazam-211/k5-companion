// Share targets: what the app tells its Share extension (K2Share) about
// the conversations the person can share into, and the one conversation id
// the app, the notification extension and the share sheet all use.
//
// ONE source: compiled into the app's k2-push plugin, the Notification
// Service Extension and K2Share (project.yml). Foundation + UIKit only.
//
// Conversation id (the same string on Android):
//   <serverId>|agent|<agent address>
//   <serverId>|dm|<Home chat conversation id>
//   <serverId>|channel|<Home chat conversation id>
// `serverId` is the phone's saved server id. It is the
// `conversationIdentifier` of every INSendMessageIntent the app donates
// (sent) and the notification extension donates (received), so iOS joins
// both into one suggestion in the share sheet.
//
// The snapshot (`<App Group>/share/targets.json`), written by the app
// (src/lib/shareTargets.ts) and read by K2Share: the saved servers that
// have a login (id, address, name, role) and the recent conversations,
// newest first, at most about 50. No message text, no tokens: the tokens
// are in the Keychain (K2SecureTokens).

import Foundation
import UIKit

public enum K2ShareTargets {
  public static let appGroupId = "group.com.alakazamlabs.k2so.companion"

  // ── Conversation ids ─────────────────────────────────────────────────

  public enum Kind: String, Codable {
    case agent
    case dm
    case channel
  }

  public static func conversationId(server: String, kind: Kind, key: String) -> String? {
    let s = server.trimmingCharacters(in: .whitespacesAndNewlines)
    let k = key.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !s.isEmpty, !k.isEmpty, !s.contains("|") else { return nil }
    return "\(s)|\(kind.rawValue)|\(k)"
  }

  /// `(server, kind, key)`, or nil when `id` isn't one of ours.
  public static func parse(_ id: String) -> (server: String, kind: Kind, key: String)? {
    let parts = id.split(separator: "|", maxSplits: 2, omittingEmptySubsequences: false)
    guard parts.count == 3, !parts[0].isEmpty, !parts[2].isEmpty, let kind = Kind(rawValue: String(parts[1])) else {
      return nil
    }
    return (String(parts[0]), kind, String(parts[2]))
  }

  // ── Snapshot ─────────────────────────────────────────────────────────

  public struct Server: Codable, Equatable {
    public var id: String
    /// The server's origin, `https://<name>.k2.dev` (or another zone).
    public var url: String
    public var label: String
    /// `voice_chat` for a Voice & Chat only login; nil otherwise.
    public var role: String?
    /// `thread-attachments-v1`: files go as attachments, not as paths in
    /// the text.
    public var attachments: Bool?
    /// `post-idempotency-v1`: a post may carry a `clientMsgId`.
    public var clientMsgId: Bool?
    /// `home-chat-attachments-v1`: photos and files go to DMs and channels
    /// (the chunked `/cli/home-chat/uploads/*` routes, then `attachments`
    /// on the send).
    public var homeChatFiles: Bool?

    public var isVoiceChat: Bool { role == "voice_chat" }
  }

  public struct Conversation: Codable, Equatable {
    /// The conversation id (above).
    public var id: String
    public var kind: Kind
    public var server: String
    public var title: String
    /// The App Group avatar cache key (`<subdomain>|<projectId>`,
    /// `<subdomain>|person:<ext>`), or nil.
    public var avatarKey: String?
    /// `#rrggbb` for the initials, or nil.
    public var color: String?
    public var initials: String?
    /// Last activity, ms since 1970, or nil when unknown.
    public var lastAt: Double?
    /// An agent: its address (what `/cli/thread/post` takes as `addr`, and
    /// a Voice & Chat login's `/cli/shared/thread/post` as `agent`).
    public var addr: String?
    /// An agent: the upload workspace handle and folder
    /// (`<workspace>/.k2/downloads`), nil when files can't go there.
    public var workspace: String?
    public var uploadDir: String?
    /// A DM or channel: Sew's conversation id.
    public var conv: String?
    /// A DM: the other person's ext, to open the DM again if it moved.
    public var ext: String?
    /// A DM or channel: false when this login may not add files there
    /// (its `myPerms` lack ATTACH_FILES); nil when they may or it isn't known.
    public var filesAllowed: Bool?
  }

  public struct Snapshot: Codable, Equatable {
    public var v: Int
    public var at: Double?
    public var servers: [Server]
    public var conversations: [Conversation]

    public func server(_ id: String) -> Server? { servers.first { $0.id == id } }
    public func conversation(_ id: String) -> Conversation? { conversations.first { $0.id == id } }
  }

  public static let snapshotVersion = 1

  public static func directory() -> URL? {
    FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroupId)?
      .appendingPathComponent("share", isDirectory: true)
  }

  public static func snapshotURL() -> URL? {
    directory()?.appendingPathComponent("targets.json")
  }

  /// Write the app's snapshot (its JSON, checked first). False when it
  /// isn't a snapshot or there's no App Group.
  @discardableResult
  public static func writeSnapshot(json: String) -> Bool {
    guard let data = json.data(using: .utf8),
      let snap = try? JSONDecoder().decode(Snapshot.self, from: data), snap.v == snapshotVersion,
      let dir = directory(), let url = snapshotURL()
    else { return false }
    do {
      try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
      try data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
      return true
    } catch {
      return false
    }
  }

  public static func readSnapshot() -> Snapshot? {
    guard let url = snapshotURL(), let data = try? Data(contentsOf: url),
      let snap = try? JSONDecoder().decode(Snapshot.self, from: data), snap.v == snapshotVersion
    else { return nil }
    return snap
  }

  public static func clearSnapshot() {
    guard let url = snapshotURL() else { return }
    try? FileManager.default.removeItem(at: url)
  }

  /// The saved server whose address has the push's tunnel label (a push
  /// names only its label), from the snapshot. `labelOf` reads a saved
  /// server's label: only hosted apex hosts have one (the NSE passes
  /// K2HostedZones.hostedLabel), so a partner's or any other host is never
  /// matched by its label. Nil when none or several.
  public static func serverId(
    subdomain: String, in snap: Snapshot? = readSnapshot(), labelOf: (String) -> String?
  ) -> String? {
    let sub = subdomain.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    guard !sub.isEmpty, let snap = snap else { return nil }
    let hits = snap.servers.filter { labelOf($0.url) == sub }
    return hits.count == 1 ? hits[0].id : nil
  }

  // ── Pictures ─────────────────────────────────────────────────────────

  private struct AvatarEntry: Decodable {
    let file: String
  }

  private struct AvatarIndex: Decodable {
    let entries: [String: AvatarEntry]
  }

  /// The cached picture for an avatar key (the app's `avatars/` cache), or nil.
  public static func avatarPNG(key: String?) -> Data? {
    guard let key = key?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(), !key.isEmpty,
      let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroupId)
    else { return nil }
    let dir = container.appendingPathComponent("avatars", isDirectory: true)
    guard let raw = try? Data(contentsOf: dir.appendingPathComponent("index.json")),
      let index = try? JSONDecoder().decode(AvatarIndex.self, from: raw),
      let entry = index.entries[key], !entry.file.isEmpty, !entry.file.contains("/"), !entry.file.hasPrefix(".")
    else { return nil }
    guard let data = try? Data(contentsOf: dir.appendingPathComponent(entry.file)), UIImage(data: data) != nil else {
      return nil
    }
    return data
  }

  /// One or two letters from a name.
  public static func initials(_ name: String) -> String {
    let words = name.split { $0 == " " || $0 == "-" || $0 == "_" || $0 == "#" }.filter { !$0.isEmpty }
    let first = words.first?.first.map { String($0) } ?? "?"
    let second = words.count > 1 ? words[1].first.map { String($0) } ?? "" : ""
    return (first + second).uppercased()
  }

  /// Initials on a colour (a grey when `colorHex` doesn't parse), PNG.
  public static func initialsPNG(_ letters: String, colorHex: String?, side: CGFloat = 128) -> Data? {
    let text = letters.isEmpty ? "?" : String(letters.prefix(2))
    let fill = color(fromHex: colorHex ?? "") ?? UIColor(red: 0.42, green: 0.44, blue: 0.48, alpha: 1)
    let format = UIGraphicsImageRendererFormat.default()
    format.scale = 1
    format.opaque = false
    let size = CGSize(width: side, height: side)
    return UIGraphicsImageRenderer(size: size, format: format).pngData { _ in
      fill.setFill()
      UIBezierPath(ovalIn: CGRect(origin: .zero, size: size)).fill()
      let font = UIFont.systemFont(ofSize: side * (text.count > 1 ? 0.38 : 0.46), weight: .semibold)
      let attrs: [NSAttributedString.Key: Any] = [
        .font: font,
        .foregroundColor: isLight(fill) ? UIColor(white: 0.1, alpha: 1) : UIColor.white,
      ]
      let s = text as NSString
      let t = s.size(withAttributes: attrs)
      s.draw(at: CGPoint(x: (side - t.width) / 2, y: (side - t.height) / 2), withAttributes: attrs)
    }
  }

  /// The conversation's picture: the cached one, else its initials.
  public static func picture(_ c: Conversation, side: CGFloat = 128) -> Data? {
    avatarPNG(key: c.avatarKey) ?? initialsPNG(c.initials ?? initials(c.title), colorHex: c.color, side: side)
  }

  /// `#RGB`, `#RRGGBB` or `#RRGGBBAA` (the `#` optional).
  public static func color(fromHex hex: String) -> UIColor? {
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

  static func isLight(_ color: UIColor) -> Bool {
    var r: CGFloat = 0
    var g: CGFloat = 0
    var b: CGFloat = 0
    var a: CGFloat = 0
    guard color.getRed(&r, green: &g, blue: &b, alpha: &a) else { return false }
    return 0.299 * r + 0.587 * g + 0.114 * b > 0.7
  }
}
